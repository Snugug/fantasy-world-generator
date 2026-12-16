//! Planar, world-grid-aware, non-crossing Nile / Mississippi-style river deltas with real
//! coastal-fan arc discovery, true apex sector splitting (Cairo / Head of Passes), strictly
//! tangent (`0°`) curved Y-fork bifurcations, enforced mouth spacing, and exact shoreline spans.

use super::delta_clearance::{arm_retouches_existing, pick_seaward_apex_idx, ExistingDeltaArm};
use super::delta_emit::{finalize_and_emit_delta, BuiltDeltaArm};
use super::delta_fan::{angle_diff, discover_coastal_fan_arc};
use super::delta_profile::{compute_delta_arm_profile, compute_delta_opening_span};
use super::delta_sectors::{build_apex_sectors, split_midfan_sectors};
use super::delta_trace::trace_sinuous_distributary;
use super::river_grid::{prune_local_self_crossings, relax_sharp_bends, RiverSpatialGrid};
use super::terrain_surface::HydroSurface;
use crate::core::{compute_river_width_meters, Prng, RiverChannel, RiverWaterPolygon};
use crate::gen::spline::Point2D;

pub struct DeltaResult {
    pub apex_idx: usize,
    pub main_tail_pts: Vec<Point2D>,
    pub main_tail_flux: Vec<f64>,
    pub main_tail_widths: Vec<f64>,
    pub main_tail_blends: Vec<f64>,
    pub main_opening_span: Option<[[f64; 2]; 2]>,
    pub channels: Vec<RiverChannel>,
    pub water_polygons: Vec<RiverWaterPolygon>,
}

/// Builds a Nile/Mississippi-style multi-island sinuous delta network across the discovered
/// seaward prograded coastal fan arc (strictly downstream of `last_conf`).
#[allow(clippy::too_many_arguments)]
pub fn build_organic_delta(
    surf: &HydroSurface<'_>,
    world_grid: &RiverSpatialGrid,
    self_river_idx: usize,
    pts: &[Point2D],
    flux: &[f64],
    parent_widths: &[f64],
    mouth_wid: i32,
    shore_pt: Point2D,
    last_conf: Option<usize>,
    nav_threshold: f64,
    rng: &mut Prng,
) -> Option<DeltaResult> {
    let n = pts.len();
    if n < 12 {
        return None;
    }
    let mouth_flux = *flux.last().unwrap_or(&0.0);
    let apex_dist_m = (surf.avg_cell_spacing_m * (2.0 + (mouth_flux / 240.0).clamp(0.0, 1.8)))
        .clamp(22_000.0, 54_000.0);

    // Delta apex MUST remain strictly downstream of the last tributary confluence so tributaries
    // never crash sideways into delta distributaries or meet a shifted delta tail!
    let min_apex_idx = last_conf.map(|c| c + 3).unwrap_or(5);
    let mut acc = 0.0;
    let mut apex_idx = n - 2;
    while apex_idx > min_apex_idx && acc < apex_dist_m {
        acc += surf.dist_m(pts[apex_idx], pts[apex_idx - 1]);
        apex_idx -= 1;
    }
    if apex_idx >= n - 4 || surf.dist_m(pts[apex_idx], shore_pt) < 7_000.0 {
        return None;
    }
    apex_idx = pick_seaward_apex_idx(surf, pts, shore_pt, apex_idx, min_apex_idx);

    let apex_pt = pts[apex_idx];
    let apex_prev = if surf.dist_m(pts[apex_idx - 1], apex_pt) >= 30.0 {
        pts[apex_idx - 1]
    } else {
        pts[apex_idx.saturating_sub(2)]
    };
    let apex_flux = flux[apex_idx].max(mouth_flux * 0.92);
    let apex_w = parent_widths
        .get(apex_idx)
        .copied()
        .unwrap_or_else(|| compute_river_width_meters(apex_flux, surf.map_width_km));
    let m_lon = surf.m_per_deg_lon(apex_pt[1]);
    let base_dx = (shore_pt[0] - apex_pt[0]) * m_lon;
    let base_dy = (shore_pt[1] - apex_pt[1]) * surf.m_per_deg_lat;
    let fan_len = crate::math::len2(base_dx, base_dy).max(12_000.0);
    let shore_ang = base_dy.atan2(base_dx);
    let init_tangent = ((apex_pt[1] - apex_prev[1]) * surf.m_per_deg_lat)
        .atan2((apex_pt[0] - apex_prev[0]) * m_lon);

    // 1. Discover the REAL seaward prograded cape arc `[fan_min, fan_max]` from `apex_pt`.
    let fan = discover_coastal_fan_arc(surf, world_grid, self_river_idx, apex_pt, init_tangent, shore_pt, fan_len, mouth_wid);
    let apex_sectors = build_apex_sectors(&fan, init_tangent, shore_ang, fan_len, apex_flux, rng);

    struct ArmSpec {
        start: Point2D,
        start_heading: f64,
        target_angle: f64,
        ang_min: f64,
        ang_max: f64,
        ray_dist_m: f64,
        flux: f64,
        parent_end_w: f64,
        parent_collar: Vec<(Point2D, f64)>,
        depth: u8,
        is_primary: bool,
        is_dominant: bool,
        parent_idx: Option<usize>,
    }

    let root_collar: Vec<(Point2D, f64)> = if apex_idx >= 2 {
        (apex_idx - 2..apex_idx)
            .map(|k| (pts[k], parent_widths.get(k).copied().unwrap_or(apex_w)))
            .collect()
    } else {
        Vec::new()
    };

    // 2. Partition `[fan_min, fan_max]` right at `apex_pt` into 2–3 well-spaced initial sectors!
    let mut queue: Vec<ArmSpec> = Vec::with_capacity(12);
    for sec in apex_sectors {
        let arm_flux = apex_flux * sec.flux_share;
        let start_w = if sec.is_primary {
            apex_w
        } else {
            (apex_w * sec.flux_share.powf(0.45)).min(apex_w * 0.86)
        };
        queue.push(ArmSpec {
            start: apex_pt,
            start_heading: init_tangent,
            target_angle: sec.target_angle,
            ang_min: sec.ang_min,
            ang_max: sec.ang_max,
            ray_dist_m: sec.ray_dist_m,
            flux: arm_flux,
            parent_end_w: start_w,
            parent_collar: root_collar.clone(),
            depth: 1,
            is_primary: sec.is_primary,
            is_dominant: sec.is_primary,
            parent_idx: None,
        });
    }

    let mut built_arms: Vec<BuiltDeltaArm> = Vec::new();
    let max_arms = if apex_flux >= 150.0 { 13 } else { 10 };

    while let Some(arm) = queue.pop() {
        let sector_span = (arm.ang_max - arm.ang_min).abs();
        let max_ray = fan_len * 2.25;
        let ray_end = surf.offset_m(arm.start, arm.target_angle.cos() * max_ray, arm.target_angle.sin() * max_ray);
        let ray_dist_m = surf
            .water_boundary
            .exact_segment_crossing(surf.state, arm.start, ray_end, mouth_wid)
            .map(|(t, _, _, _, _)| t * max_ray)
            .unwrap_or(arm.ray_dist_m)
            .max(2_600.0);

        // Require generous remaining coastal distance before mid-fan splits so short primary
        // arms never fragment into back-to-back 5 km zigzags, while wide cape flanks split freely.
        let min_split_dist = if arm.is_primary || sector_span < 0.62 { 10_500.0 } else { 6_200.0 };
        let should_split = arm.depth < 3
            && arm.flux >= 18.0
            && sector_span >= 0.28
            && ray_dist_m >= min_split_dist
            && built_arms.len() + queue.len() + 2 <= max_arms;

        let expected_len = if should_split {
            (ray_dist_m * (0.36 + 0.14 * rng.next())).clamp(4_200.0, (ray_dist_m - 4_200.0).max(4_200.0))
        } else {
            ray_dist_m
        };

        let existing: Vec<ExistingDeltaArm<'_>> = built_arms
            .iter()
            .map(|b| ExistingDeltaArm { pts: &b.pts, widths: &b.widths })
            .collect();
        let w_base = compute_river_width_meters(arm.flux, surf.map_width_km);
        let (mut arm_pts, mut reached_water, mut exact_shore, mut end_heading) = trace_sinuous_distributary(
            surf,
            world_grid,
            self_river_idx,
            arm.start,
            arm.start_heading,
            arm.target_angle,
            arm.ang_min,
            arm.ang_max,
            expected_len,
            w_base,
            mouth_wid,
            !should_split,
            1.0,
            &existing,
            rng.next() * 83.0,
        );

        if !should_split && !reached_water {
            let alt_ang = if arm.is_primary {
                let sh_a = ((shore_pt[1] - arm.start[1]) * surf.m_per_deg_lat)
                    .atan2((shore_pt[0] - arm.start[0]) * surf.m_per_deg_lon(arm.start[1]));
                arm.target_angle + angle_diff(sh_a, arm.target_angle) * 0.75
            } else {
                let shift = if angle_diff(arm.target_angle, arm.start_heading) >= 0.0 { 0.12 } else { -0.12 };
                (arm.target_angle + shift).clamp(arm.ang_min, arm.ang_max)
            };
            let retry = trace_sinuous_distributary(
                surf,
                world_grid,
                self_river_idx,
                arm.start,
                arm.start_heading,
                alt_ang,
                arm.ang_min,
                arm.ang_max,
                expected_len,
                w_base,
                mouth_wid,
                true,
                0.94,
                &existing,
                rng.next() * 97.0 + 5.0,
            );
            if retry.1 && retry.0.len() >= 4 {
                arm_pts = retry.0;
                reached_water = retry.1;
                exact_shore = retry.2;
                end_heading = retry.3;
            }
        }
        if arm_pts.len() < 4 {
            continue;
        }

        let (mut widths, mut blends) = compute_delta_arm_profile(
            arm_pts.len(),
            w_base,
            arm.parent_end_w,
            if arm.is_primary && arm.parent_idx.is_none() { 0 } else { arm.depth },
            arm.is_dominant,
            reached_water,
        );
        let mut arm_flux_vec = vec![arm.flux; arm_pts.len()];
        prune_local_self_crossings(&mut arm_pts, &mut arm_flux_vec, &mut widths, &mut blends);
        relax_sharp_bends(surf, &mut arm_pts, &mut arm_flux_vec, &mut widths, &mut blends, 66.0);
        if arm_pts.len() < 4 {
            continue;
        }
        // Drop any non-primary arm that violates sibling finite-width clearance or crosses another river!
        if !arm.is_primary
            && (arm_retouches_existing(surf, &arm_pts, &widths, arm.start, &existing)
                || arm_pts.windows(2).any(|w| world_grid.crosses_any_river(w[0], w[1], Some(self_river_idx), usize::MAX)))
        {
            continue;
        }
        if !arm.is_primary {
            let arm_len: f64 = arm_pts.windows(2).map(|w| surf.dist_m(w[0], w[1])).sum();
            let arm_str = surf.dist_m(arm_pts[0], *arm_pts.last().unwrap()).max(1.0);
            if arm_len >= 4_500.0 && arm_len / arm_str < 1.038 {
                continue;
            }
        }

        let end_pt = *arm_pts.last().unwrap();
        let arm_end_w = *widths.last().unwrap_or(&w_base);
        let child_collar: Vec<(Point2D, f64)> = if arm_pts.len() >= 3 {
            let m = arm_pts.len();
            vec![(arm_pts[m - 3], widths[m - 3]), (arm_pts[m - 2], widths[m - 2])]
        } else {
            Vec::new()
        };
        let opening_span = if reached_water {
            compute_delta_opening_span(surf, &arm_pts, &widths, exact_shore)
        } else {
            None
        };

        let cur_arm_idx = built_arms.len();
        built_arms.push(BuiltDeltaArm {
            pts: arm_pts,
            flux: arm.flux,
            widths,
            blends,
            parent_collar: arm.parent_collar,
            shore_pt: exact_shore,
            opening_span,
            is_primary: arm.is_primary,
            is_dominant: arm.is_dominant,
            reaches_water: reached_water,
            parent_idx: arm.parent_idx,
            alive: true,
        });

        if should_split && !reached_water {
            let split = split_midfan_sectors(
                surf,
                end_pt,
                end_heading,
                arm.ang_min,
                arm.ang_max,
                (ray_dist_m - expected_len).max(4_200.0),
                fan_len * 2.1,
                mouth_wid,
                arm.is_primary,
                rng,
            );
            queue.push(ArmSpec {
                start: end_pt,
                start_heading: end_heading,
                target_angle: split.sec_ang,
                ang_min: split.sec_lo,
                ang_max: split.sec_hi,
                ray_dist_m: split.sec_dist,
                flux: arm.flux * (1.0 - split.dom_share),
                parent_end_w: (arm_end_w * (1.0 - split.dom_share).powf(0.45)).min(arm_end_w * 0.86),
                parent_collar: child_collar.clone(),
                depth: arm.depth + 1,
                is_primary: false,
                is_dominant: false,
                parent_idx: Some(cur_arm_idx),
            });
            queue.push(ArmSpec {
                start: end_pt,
                start_heading: end_heading,
                target_angle: split.dom_ang,
                ang_min: split.dom_lo,
                ang_max: split.dom_hi,
                ray_dist_m: split.dom_dist,
                flux: arm.flux * split.dom_share,
                parent_end_w: arm_end_w,
                parent_collar: child_collar,
                depth: arm.depth + 1,
                is_primary: arm.is_primary,
                is_dominant: true,
                parent_idx: Some(cur_arm_idx),
            });
        }
    }

    finalize_and_emit_delta(surf, pts, apex_idx, mouth_wid, nav_threshold, built_arms, rng)
}
