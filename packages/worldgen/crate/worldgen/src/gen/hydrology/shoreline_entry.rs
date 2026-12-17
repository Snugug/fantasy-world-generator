//! Rendered-shoreline entry & exit alignment for ocean and lake mouths (`shoreline_entry.rs`).
//! Runs strictly BEFORE centerline pruning and polygon sweeping, keeping `(pts, flux, widths,
//! slopes, mouth_blends)` length-locked atomically so `pts.len() == mouth_blends.len()` ALWAYS.

use super::coastal_approach::resolve_ocean_coastal_approach;
use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use crate::core::RiverMouthKind;
use crate::gen::spline::Point2D;

pub struct EndpointAlignResult {
    pub prepended_lake_start: bool,
    pub source_opening_span: Option<[[f64; 2]; 2]>,
    pub shore_pt: Option<Point2D>,
    pub shore_outward_normal: Option<[f64; 2]>,
}

/// Aligns a river's lake source head (if `source_lake_wid.is_some()`) and ocean/lake mouth tail
/// (if `mouth_wid >= 0 && mouth_kind != Delta`) strictly against rendered `WaterBoundaryIndex`
/// rings. Mutates all parallel per-vertex vectors atomically!
#[allow(clippy::too_many_arguments)]
pub fn align_river_endpoints(
    surf: &HydroSurface<'_>,
    finalized_grid: &RiverSpatialGrid,
    pts: &mut Vec<Point2D>,
    flux: &mut Vec<f64>,
    widths: &mut Vec<f64>,
    slopes: &mut Vec<f64>,
    mouth_blends: &mut Vec<f64>,
    source_lake_wid: Option<i32>,
    mouth_wid: i32,
    mouth_kind: RiverMouthKind,
    last_conf_idx: Option<usize>,
) -> EndpointAlignResult {
    let mut prepended_lake_start = false;
    let mut source_opening_span = None;
    let mut shore_pt = None;
    let mut shore_outward_normal = None;

    // 0. Lake outflow head: snap onto rendered lake ring, record `source_opening_span` for ALL widths,
    //    and extend ~110 m strictly INSIDE the rendered lake polygon (verified by `is_inside_target_water`).
    if let (Some(lwid), true) = (source_lake_wid, pts.len() >= 3) {
        let scan_end = pts.len().min(12);
        let mut head_hit: Option<(usize, Point2D, [f64; 2])> = None;
        for i in 0..scan_end - 1 {
            if let Some((_, sp, _, _, wn)) = surf.water_boundary.exact_segment_crossing(surf.state, pts[i], pts[i + 1], lwid) {
                head_hit = Some((i, sp, wn));
            }
        }
        let resolved = if let Some((seg_i, sp, wn)) = head_hit {
            if seg_i > 0 {
                pts.drain(0..seg_i);
                flux.drain(0..seg_i);
                widths.drain(0..seg_i);
                slopes.drain(0..seg_i);
                mouth_blends.drain(0..seg_i);
            }
            pts[0] = sp;
            Some((sp, wn))
        } else {
            surf.water_boundary
                .nearest_ring_point_and_normal(surf.state, pts[0], surf.avg_cell_spacing_m * 0.85, lwid)
                .map(|(sp, _, _, wn, _)| {
                    pts[0] = sp;
                    (sp, wn)
                })
        };

        if let Some((sp, wn)) = resolved {
            // `wn` points INTO the lake; bank tangent is perpendicular to `wn`.
            let tx = -wn[1];
            let ty = wn[0];
            let w0 = widths[0].max(16.0);
            let span_hw = (w0 * 0.5 * 1.18).max(16.0);
            source_opening_span = Some([
                surf.offset_m(sp, tx * span_hw, ty * span_hw),
                surf.offset_m(sp, -tx * span_hw, -ty * span_hw),
            ]);
            let mut in_lake = surf.offset_m(sp, wn[0] * 110.0, wn[1] * 110.0);
            if !surf.is_inside_target_water(in_lake, lwid) {
                in_lake = surf.offset_m(sp, wn[0] * 55.0, wn[1] * 55.0);
            }
            if surf.is_inside_target_water(in_lake, lwid) {
                pts.insert(0, in_lake);
                flux.insert(0, flux[0]);
                widths.insert(0, w0);
                slopes.insert(0, slopes[0]);
                mouth_blends.insert(0, 0.0);
                prepended_lake_start = true;
            }
        }
    }

    // 1. Ocean / Lake mouth tail (non-delta): scan the FULL inland stem from after any source lake
    //    exit for the FIRST rendered shoreline crossing (zero earlier coastal graze re-entries!);
    //    if short of rendered lake/ocean ring (`Halda` class), steer inward along normal;
    //    if grazing `< 35°` (`Daoding`/`Smozhal` class), steer approach toward outward normal!
    if mouth_wid >= 0 && pts.len() >= 3 && mouth_kind != RiverMouthKind::Delta {
        let scan_start = if prepended_lake_start { 2.min(pts.len() - 2) } else { 0 };
        if let Some((seg_i, _, sp, _, _, wn)) =
            surf.water_boundary.find_first_shoreline_crossing(surf.state, pts, scan_start, mouth_wid)
        {
            // Truncate strictly at the FIRST rendered shoreline crossing (zero coastal U-turn re-crossings!).
            let keep = (seg_i + 2).min(pts.len());
            pts.truncate(keep);
            flux.truncate(keep);
            widths.truncate(keep);
            slopes.truncate(keep);
            mouth_blends.truncate(keep);
            *pts.last_mut().unwrap() = sp;
            shore_pt = Some(sp);
            shore_outward_normal = Some(wn);
        } else {
            // Fell short of rendered lake/ocean ring: steer smoothly toward nearest ring point along inward normal!
            let tip = *pts.last().unwrap();
            let search_r = surf.avg_cell_spacing_m * 1.25;
            if let Some((sp, _, _, wn, dist_m)) =
                surf.water_boundary.nearest_ring_point_and_normal(surf.state, tip, search_r, mouth_wid)
            {
                let steps = ((dist_m / 240.0).ceil() as usize).clamp(1, 8);
                let f_last = *flux.last().unwrap_or(&1.0);
                let w_last = *widths.last().unwrap_or(&16.0);
                let s_last = *slopes.last().unwrap_or(&0.0005);
                let b_last = *mouth_blends.last().unwrap_or(&0.0);
                // Approach point slightly landward of `sp` along `-wn` so entry is perpendicular to shore!
                let land_pre = surf.offset_m(sp, -wn[0] * (dist_m * 0.35).min(380.0), -wn[1] * (dist_m * 0.35).min(380.0));
                for s in 1..=steps {
                    let t = s as f64 / steps as f64;
                    let p = if s == steps {
                        sp
                    } else {
                        // Quadratic Bezier `tip -> land_pre -> sp` curves smoothly into normal entry.
                        let om = 1.0 - t;
                        [
                            om * om * tip[0] + 2.0 * om * t * land_pre[0] + t * t * sp[0],
                            om * om * tip[1] + 2.0 * om * t * land_pre[1] + t * t * sp[1],
                        ]
                    };
                    pts.push(p);
                    flux.push(f_last);
                    widths.push(w_last);
                    slopes.push(s_last);
                    mouth_blends.push(b_last);
                }
                shore_pt = Some(sp);
                shore_outward_normal = Some(wn);
            }
        }

        // Resolve any near-mouth or upstream ocean coastline grazing (breach-exit / inland deflection)
        // and relax estuary funnel curvature BEFORE appending the submarine overlap tip!
        if mouth_wid == 0 {
            resolve_ocean_coastal_approach(
                surf,
                finalized_grid,
                pts,
                flux,
                widths,
                slopes,
                mouth_blends,
                mouth_kind,
                prepended_lake_start,
                last_conf_idx,
                &mut shore_pt,
                &mut shore_outward_normal,
            );
        }

        // Steer `< 35°` oblique grazing approaches (lake mouths & residual ocean) smoothly toward normal!
        if let (Some(sp), Some(wn)) = (shore_pt, shore_outward_normal) {
            let n = pts.len();
            if mouth_wid >= 1 && n >= 5 {
                let p_prev = pts[n - 2];
                let m_lon = surf.m_per_deg_lon(sp[1]);
                let vx = (sp[0] - p_prev[0]) * m_lon;
                let vy = (sp[1] - p_prev[1]) * surf.m_per_deg_lat;
                let vl = crate::math::len2(vx, vy).max(1.0);
                let cos_n = ((vx * wn[0] + vy * wn[1]) / vl).clamp(-1.0, 1.0);
                // Incidence angle with shoreline tangent is `asin(|cos_n|)`; grazing `< 35°` means `cos_n < sin(35°) = 0.574`.
                if cos_n < 0.58 {
                    let pull_len = (surf.dist_m(pts[n - 2], sp) * 1.4).clamp(180.0, 620.0);
                    let anchor_k = n.saturating_sub(7).max(usize::from(prepended_lake_start) + 1);
                    let p_anc = pts[anchor_k];
                    let land_entry = surf.offset_m(sp, -wn[0] * pull_len, -wn[1] * pull_len);
                    let steps = (n - 1) - anchor_k;
                    if steps >= 2 && surf.is_strictly_inland(land_entry, surf.nearest_cell(land_entry[0], land_entry[1], 0)) {
                        let mut cand_tail = Vec::with_capacity(steps);
                        let mut all_inland = true;
                        for s in 1..steps {
                            let t = s as f64 / steps as f64;
                            let om = 1.0 - t;
                            let p = [
                                om * om * p_anc[0] + 2.0 * om * t * land_entry[0] + t * t * sp[0],
                                om * om * p_anc[1] + 2.0 * om * t * land_entry[1] + t * t * sp[1],
                            ];
                            if !surf.is_strictly_inland(p, surf.nearest_cell(p[0], p[1], 0)) {
                                all_inland = false;
                                break;
                            }
                            cand_tail.push(p);
                        }
                        if all_inland {
                            for (k, p) in cand_tail.into_iter().enumerate() {
                                pts[anchor_k + 1 + k] = p;
                            }
                        }
                    }
                }
            }

            // Short `<= 60 m` beveled submarine overlap verified strictly inside rendered target water!
            let p_ref = pts[pts.len() - 2];
            let m_lon = surf.m_per_deg_lon(sp[1]);
            let dx = (sp[0] - p_ref[0]) * m_lon;
            let dy = (sp[1] - p_ref[1]) * surf.m_per_deg_lat;
            let dl = crate::math::len2(dx, dy).max(1.0);
            let bx = (dx / dl) * 0.35 + wn[0] * 0.65;
            let by = (dy / dl) * 0.35 + wn[1] * 0.65;
            let bl = crate::math::len2(bx, by).max(1e-6);
            let (ex, ey) = (bx / bl, by / bl);

            let mut ext_ok = None;
            for &(step, dir) in &[(55.0, [ex, ey]), (55.0, wn), (85.0, wn), (140.0, wn)] {
                let cand = surf.offset_m(sp, dir[0] * step, dir[1] * step);
                if surf.is_inside_target_water(cand, mouth_wid) {
                    ext_ok = Some(cand);
                    break;
                }
            }
            if let Some(ext_pt) = ext_ok {
                pts.push(ext_pt);
                flux.push(*flux.last().unwrap_or(&0.6));
                widths.push(*widths.last().unwrap_or(&12.0));
                slopes.push(*slopes.last().unwrap_or(&0.0005));
                mouth_blends.push(1.0);
            }
        }
    }

    EndpointAlignResult {
        prepended_lake_start,
        source_opening_span,
        shore_pt,
        shore_outward_normal,
    }
}
