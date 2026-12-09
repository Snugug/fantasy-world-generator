//! Planar non-crossing Nile / Mississippi-style river deltas with wide prograded arcuate fans,
//! strictly tangential Y-fork bifurcations (zero 90-deg spurs), hierarchical channel tapering,
//! and exact shoreline mouth spans for coastline clipping.

use super::bank_polygons::sweep_river_ribbon;
use super::delta_trace::{
    build_delta_mouth_bars, compute_delta_arm_profile, compute_delta_opening_span, trace_sinuous_distributary,
    weld_delta_arm_to_parent,
};
use super::terrain_surface::HydroSurface;
use crate::core::{
    compute_river_width_meters, Prng, RiverChannel, RiverChannelKind, RiverWaterPolygon,
};
use crate::gen::spline::Point2D;
use fmg_js::jsb::Float32Array;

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

/// Builds a Nile/Mississippi-style multi-island sinuous delta network across the coastal fan.
pub fn build_organic_delta(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    flux: &[f64],
    mouth_wid: i32,
    shore_pt: Point2D,
    nav_threshold: f64,
    rng: &mut Prng,
) -> Option<DeltaResult> {
    let n = pts.len();
    if n < 12 {
        return None;
    }
    let mouth_flux = *flux.last().unwrap_or(&0.0);
    // Nile/Mississippi delta apex starts well inland (26..56 km upstream of the outer delta rim).
    let apex_dist_m = (surf.avg_cell_spacing_m * (2.05 + (mouth_flux / 240.0).clamp(0.0, 1.8)))
        .clamp(24_000.0, 56_000.0);

    let mut acc = 0.0;
    let mut apex_idx = n - 2;
    while apex_idx > 4 && acc < apex_dist_m {
        acc += surf.dist_m(pts[apex_idx], pts[apex_idx - 1]);
        apex_idx -= 1;
    }
    if apex_idx >= n - 4 {
        return None;
    }

    let apex_pt = pts[apex_idx];
    let apex_prev = pts[apex_idx.saturating_sub(2)];
    let apex_flux = flux[apex_idx].max(mouth_flux * 0.92);
    let m_lon = surf.m_per_deg_lon(apex_pt[1]);
    let base_dx = (shore_pt[0] - apex_pt[0]) * m_lon;
    let base_dy = (shore_pt[1] - apex_pt[1]) * surf.m_per_deg_lat;
    let fan_len = (base_dx * base_dx + base_dy * base_dy).sqrt().max(12_000.0);
    let base_angle = base_dy.atan2(base_dx);
    let init_tangent = ((apex_pt[1] - apex_prev[1]) * surf.m_per_deg_lat)
        .atan2((apex_pt[0] - apex_prev[0]) * m_lon);

    struct ArmSpec {
        start: Point2D,
        start_heading: f64,
        target_angle: f64,
        ang_min: f64,
        ang_max: f64,
        len_m: f64,
        flux: f64,
        parent_end_w: f64,
        depth: u8,
        is_primary: bool,
        parent_idx: Option<usize>,
    }
    struct BuiltArm {
        pts: Vec<Point2D>,
        flux: f64,
        widths: Vec<f64>,
        blends: Vec<f64>,
        opening_span: Option<[[f64; 2]; 2]>,
        is_primary: bool,
        reaches_water: bool,
        parent_idx: Option<usize>,
        alive: bool,
    }

    // Arcuate Nile-like fan span (~90..112 deg total spread across the prograded delta plain).
    let fan_half = (0.78 + 0.18 * rng.next()).min(0.98);
    let apex_w = compute_river_width_meters(apex_flux, surf.map_width_km);
    let mut queue = vec![ArmSpec {
        start: apex_pt,
        start_heading: init_tangent,
        target_angle: base_angle,
        ang_min: base_angle - fan_half,
        ang_max: base_angle + fan_half,
        len_m: fan_len * 1.45,
        flux: apex_flux,
        parent_end_w: apex_w,
        depth: 0,
        is_primary: true,
        parent_idx: None,
    }];
    let mut built_arms: Vec<BuiltArm> = Vec::new();
    let max_arms = if apex_flux >= 150.0 { 13 } else { 9 };

    while let Some(arm) = queue.pop() {
        let sector_span = arm.ang_max - arm.ang_min;
        let dist_to_shore_est = surf.dist_m(arm.start, shore_pt);
        // Never split near the shoreline (< 7 km) — prevents tiny 1-2 km stub cones glued onto the coast!
        let should_split = arm.depth < 3
            && arm.flux >= 26.0
            && sector_span >= 0.24
            && dist_to_shore_est >= 7000.0
            && built_arms.len() + queue.len() + 2 <= max_arms;
        let run_len = if should_split {
            (arm.len_m * (0.28 + 0.14 * rng.next())).clamp(4200.0, (dist_to_shore_est * 0.52).max(4200.0))
        } else {
            arm.len_m * 1.55
        };

        let existing: Vec<Vec<Point2D>> = built_arms.iter().map(|b| b.pts.clone()).collect();
        let (arm_pts, reached_water, exact_shore, end_heading) = trace_sinuous_distributary(
            surf,
            arm.start,
            arm.start_heading,
            arm.target_angle,
            arm.ang_min,
            arm.ang_max,
            run_len,
            mouth_wid,
            !should_split,
            &existing,
            rng.next() * 83.0,
        );
        if arm_pts.len() < 4 {
            continue;
        }
        // Prepend a short overlap vertex back inside the parent's channel ONLY when sweeping the
        // water polygon later — keep `arm.pts` starting cleanly at `arm.start` so `crosses_existing`
        // recognizes the shared bifurcation vertex and never falsely rejects sibling arms!
        let end_pt = *arm_pts.last().unwrap();
        let w_base = compute_river_width_meters(arm.flux, surf.map_width_km);
        let (widths, blends) =
            compute_delta_arm_profile(arm_pts.len(), w_base, arm.parent_end_w, arm.depth, reached_water);
        let arm_end_w = *widths.last().unwrap_or(&w_base);

        let opening_span = if reached_water {
            compute_delta_opening_span(surf, &arm_pts, &widths, exact_shore)
        } else {
            None
        };

        let cur_arm_idx = built_arms.len();
        built_arms.push(BuiltArm {
            pts: arm_pts,
            flux: arm.flux,
            widths,
            blends,
            opening_span,
            is_primary: arm.is_primary,
            reaches_water: reached_water,
            parent_idx: arm.parent_idx,
            alive: true,
        });

        if should_split && !reached_water {
            if arm.depth >= 1 && surf.dist_m(end_pt, shore_pt) < 5200.0 {
                // Close to the coast: continue cleanly to open water instead of splitting into tiny stub cones!
                queue.push(ArmSpec {
                    start: end_pt,
                    start_heading: end_heading,
                    target_angle: arm.target_angle,
                    ang_min: arm.ang_min,
                    ang_max: arm.ang_max,
                    len_m: 12_000.0,
                    flux: arm.flux,
                    parent_end_w: arm_end_w,
                    depth: 3,
                    is_primary: arm.is_primary,
                    parent_idx: Some(cur_arm_idx),
                });
                continue;
            }
            let mid_ang = 0.5 * (arm.ang_min + arm.ang_max) + (rng.next() - 0.5) * sector_span * 0.14;
            let gap = (sector_span * 0.08).clamp(0.05, 0.12);
            let left_lo = arm.ang_min;
            let left_hi = (mid_ang - gap).max(left_lo + 0.06);
            let right_lo = (mid_ang + gap).min(arm.ang_max - 0.06);
            let right_hi = arm.ang_max;
            let left_ang = 0.5 * (left_lo + left_hi);
            let right_ang = 0.5 * (right_lo + right_hi);

            let dom_share = 0.55 + 0.12 * rng.next();
            let shore_ang = ((shore_pt[1] - end_pt[1]) * surf.m_per_deg_lat)
                .atan2((shore_pt[0] - end_pt[0]) * surf.m_per_deg_lon(end_pt[1]));
            let dom_is_left = if arm.is_primary {
                (left_ang - shore_ang).sin().abs() <= (right_ang - shore_ang).sin().abs()
            } else {
                rng.next() < 0.5
            };
            let rem = (arm.len_m - run_len).max(surf.avg_cell_spacing_m * 0.85);

            let (dom_lo, dom_hi, dom_a, sec_lo, sec_hi, sec_a) = if dom_is_left {
                (left_lo, left_hi, left_ang, right_lo, right_hi, right_ang)
            } else {
                (right_lo, right_hi, right_ang, left_lo, left_hi, left_ang)
            };

            // Both children start STRICTLY tangent to `end_heading` (+/- gentle 12 deg seed)
            // and diverge gracefully over several km -> true Nile/Mississippi curved Y-forks!
            let dom_seed = end_heading + (dom_a - end_heading).clamp(-0.20, 0.20);
            let sec_seed = end_heading + (sec_a - end_heading).clamp(-0.20, 0.20);

            queue.push(ArmSpec {
                start: end_pt,
                start_heading: sec_seed,
                target_angle: sec_a,
                ang_min: sec_lo,
                ang_max: sec_hi,
                len_m: rem * (1.05 + 0.22 * rng.next()),
                flux: arm.flux * (1.0 - dom_share),
                parent_end_w: arm_end_w * (1.0 - dom_share).powf(0.45),
                depth: arm.depth + 1,
                is_primary: false,
                parent_idx: Some(cur_arm_idx),
            });
            queue.push(ArmSpec {
                start: end_pt,
                start_heading: dom_seed,
                target_angle: dom_a,
                ang_min: dom_lo,
                ang_max: dom_hi,
                len_m: rem * 1.08,
                flux: arm.flux * dom_share,
                parent_end_w: arm_end_w * dom_share.powf(0.45),
                depth: arm.depth + 1,
                is_primary: arm.is_primary,
                parent_idx: Some(cur_arm_idx),
            });
        }
    }

    // Prune ANY dead-end inland leaf distributary that never reached open water.
    loop {
        let mut child_alive = vec![false; built_arms.len()];
        for arm in &built_arms {
            if arm.alive {
                if let Some(p) = arm.parent_idx {
                    child_alive[p] = true;
                }
            }
        }
        let mut pruned = false;
        for i in 0..built_arms.len() {
            if built_arms[i].alive && !built_arms[i].reaches_water && !child_alive[i] {
                built_arms[i].alive = false;
                pruned = true;
            }
        }
        if !pruned {
            break;
        }
    }
    built_arms.retain(|a| a.alive);

    if built_arms.len() < 2 || !built_arms.iter().any(|a| a.is_primary && a.reaches_water) {
        return None;
    }

    let mut main_tail_pts = Vec::new();
    let mut main_tail_flux = Vec::new();
    let mut main_tail_widths = Vec::new();
    let mut main_tail_blends = Vec::new();
    let mut main_opening_span = None;
    let mut channels = Vec::new();
    let mut water_polygons = Vec::new();
    let mouth_target = if mouth_wid == 0 { 0u8 } else { 1u8 };

    for arm in &built_arms {
        let (sweep_pts, lhw, sweep_blends) =
            weld_delta_arm_to_parent(surf, &arm.pts, &arm.widths, &arm.blends, arm.parent_idx.is_some());
        let islands = build_delta_mouth_bars(surf, &sweep_pts, &arm.widths, arm.reaches_water, rng);
        if let Some(poly) = sweep_river_ribbon(surf, &sweep_pts, &lhw, &lhw, &sweep_blends, mouth_target, islands) {
            water_polygons.push(poly);
        }

        if arm.is_primary {
            let skip = if main_tail_pts.is_empty() { 0 } else { 1 };
            for k in skip..arm.pts.len() {
                main_tail_pts.push(arm.pts[k]);
                main_tail_flux.push(arm.flux);
                main_tail_widths.push(arm.widths[k]);
                main_tail_blends.push(arm.blends[k]);
            }
            if arm.opening_span.is_some() {
                main_opening_span = arm.opening_span;
            }
        } else {
            let mut coords = Vec::with_capacity(arm.pts.len() * 2);
            for p in &arm.pts {
                coords.push(p[0] as f32);
                coords.push(p[1] as f32);
            }
            channels.push(RiverChannel {
                kind: RiverChannelKind::Delta,
                coordinates: Float32Array::from(coords),
                discharge_at_vertex: Float32Array::from(vec![arm.flux as f32; arm.pts.len()]),
                width_meters_at_vertex: Float32Array::from(arm.widths.iter().map(|&w| w as f32).collect::<Vec<_>>()),
                mouth_blend_at_vertex: Some(Float32Array::from(arm.blends.iter().map(|&b| b as f32).collect::<Vec<_>>())),
                mouth_waterbody_id: if arm.reaches_water { mouth_wid } else { -1 },
                mouth_opening_span: arm.opening_span,
                navigable: arm.reaches_water && arm.flux >= nav_threshold,
            });
        }
    }

    if main_tail_pts.len() < 3 {
        return None;
    }
    Some(DeltaResult {
        apex_idx,
        main_tail_pts,
        main_tail_flux,
        main_tail_widths,
        main_tail_blends,
        main_opening_span,
        channels,
        water_polygons,
    })
}
