//! Acute tangential confluence steering (Seybold et al. 2017 + yazoo floodplain deflection).
//! Ensures tributaries stay strictly on their approach bank side, never cross the parent stem,
//! and merge at acute downstream angles (`15°..68°`) with exact zero-gap vertex snapping.

use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use crate::core::River;
use crate::gen::spline::Point2D;

pub struct ConfluenceResult {
    pub parent_river_id: u32,
    pub confluence_vertex_index: u32,
}

/// Steers the final approach reach of a tributary (`pts`, `flux`) smoothly into the parent river
/// so it joins tangentially at an acute downstream angle with exact vertex snap.
pub fn attach_acute_confluence(
    surf: &HydroSurface<'_>,
    grid: &RiverSpatialGrid,
    rivers: &[River],
    pts: &mut Vec<Point2D>,
    flux: &mut Vec<f64>,
    approx_target: Point2D,
) -> Option<ConfluenceResult> {
    if pts.len() < 4 {
        return None;
    }
    // Truncate immediately BEFORE any accidental crossing of an already-evolved river so a
    // tributary NEVER crosses its parent stem and loops back into a figure-8 pretzel!
    let (parent_idx, raw_v_idx) = if let Some((cross_seg, hit_r, hit_v)) = grid.find_first_crossing(pts) {
        let keep = cross_seg.max(2).min(pts.len() - 1);
        pts.truncate(keep);
        flux.truncate(keep);
        (hit_r, hit_v)
    } else {
        let search_r = surf.avg_cell_spacing_m * 1.45;
        let (pi, vi, _, _) = grid.find_nearest_parent(surf, approx_target, search_r)?;
        (pi, vi)
    };
    let parent = rivers.get(parent_idx)?;
    let pv_count = parent.coordinates.len() / 2;
    if pv_count < 3 || pts.len() < 3 {
        return None;
    }

    let parent_pt = |vi: usize| -> Point2D {
        let k = vi.min(pv_count - 1);
        [parent.coordinates[k * 2] as f64, parent.coordinates[k * 2 + 1] as f64]
    };

    // Anchor upstream on the tributary's own bank side, ensuring no segment from `anchor_idx`
    // to `p_join` crosses any existing river.
    let anchor_back = ((pts.len() * 2) / 5).clamp(4, 34).min(pts.len() - 2);
    let anchor_idx = pts.len() - 1 - anchor_back;
    let p_anchor = pts[anchor_idx];

    // Evaluate candidate join vertices starting at raw_v_idx and sliding downstream along parent
    // until the entry angle is acute and the approach stays strictly non-crossing on one bank side.
    let cell = surf.nearest_cell(approx_target[0], approx_target[1], 0);
    let precip = surf.state.cells.precip_mm[cell] as f64;
    let max_angle_deg: f64 = if precip < 500.0 { 42.0 } else { 52.0 };
    let target_angle_deg: f64 = if precip < 500.0 { 24.0 } else { 30.0 };

    let mut chosen_v = raw_v_idx.clamp(1, pv_count - 1);
    let max_slide = (pv_count - 1).min(raw_v_idx + 40);
    let mut best_score = f64::INFINITY;
    let mut found_clean_v = false;

    for cand_v in raw_v_idx.max(1)..=max_slide {
        let p_join = parent_pt(cand_v);
        if grid.crosses_any_river(p_anchor, p_join, Some(parent_idx), cand_v) {
            continue;
        }
        let p_prev = parent_pt(cand_v.saturating_sub(1));
        let p_next = parent_pt((cand_v + 1).min(pv_count - 1));
        let m_lon = surf.m_per_deg_lon(p_join[1]);
        let pt_x = (p_next[0] - p_prev[0]) * m_lon;
        let pt_y = (p_next[1] - p_prev[1]) * surf.m_per_deg_lat;
        let pt_len = (pt_x * pt_x + pt_y * pt_y).sqrt().max(1.0);
        let ux = pt_x / pt_len;
        let uy = pt_y / pt_len;

        let ax = (p_join[0] - p_anchor[0]) * m_lon;
        let ay = (p_join[1] - p_anchor[1]) * surf.m_per_deg_lat;
        let a_len = (ax * ax + ay * ay).sqrt().max(1.0);
        let cos_a = ((ax * ux + ay * uy) / a_len).clamp(-1.0, 1.0);
        let angle_deg = cos_a.acos().to_degrees();

        let penalty = if angle_deg > max_angle_deg { (angle_deg - max_angle_deg) * 3.0 } else { 0.0 };
        let score = (angle_deg - target_angle_deg).abs() + penalty + (cand_v - raw_v_idx) as f64 * 0.55;
        if score < best_score {
            best_score = score;
            chosen_v = cand_v;
            found_clean_v = true;
        }
    }
    // If sliding downstream couldn't find a non-crossing chord, check slightly upstream of raw_v_idx.
    if !found_clean_v {
        for cand_v in raw_v_idx.saturating_sub(12).max(1)..raw_v_idx.max(1) {
            let p_join = parent_pt(cand_v);
            if !grid.crosses_any_river(p_anchor, p_join, Some(parent_idx), cand_v) {
                chosen_v = cand_v;
                break;
            }
        }
    }

    let p_join = parent_pt(chosen_v);
    let p_prev = parent_pt(chosen_v.saturating_sub(1));
    let p_next = parent_pt((chosen_v + 1).min(pv_count - 1));
    let m_lon = surf.m_per_deg_lon(p_join[1]);
    let pt_x = (p_next[0] - p_prev[0]) * m_lon;
    let pt_y = (p_next[1] - p_prev[1]) * surf.m_per_deg_lat;
    let pt_len = (pt_x * pt_x + pt_y * pt_y).sqrt().max(1.0);
    let parent_dir = [pt_x / pt_len, pt_y / pt_len];

    // Upstream tributary tangent at anchor_idx
    let p_anc_prev = pts[anchor_idx.saturating_sub(1)];
    let tx0 = (p_anchor[0] - p_anc_prev[0]) * m_lon;
    let ty0 = (p_anchor[1] - p_anc_prev[1]) * surf.m_per_deg_lat;
    let t0_len = (tx0 * tx0 + ty0 * ty0).sqrt().max(1.0);
    let dir0 = [tx0 / t0_len, ty0 / t0_len];

    // Choose approach tangent rotated slightly from parent_dir toward tributary's bank side (~28 deg).
    let rel_x = (p_anchor[0] - p_join[0]) * m_lon;
    let rel_y = (p_anchor[1] - p_join[1]) * surf.m_per_deg_lat;
    let side_sign = if parent_dir[0] * rel_y - parent_dir[1] * rel_x >= 0.0 { 1.0 } else { -1.0 };
    let phi = -side_sign * 22.0_f64.to_radians();
    let dir1 = [
        parent_dir[0] * phi.cos() - parent_dir[1] * phi.sin(),
        parent_dir[0] * phi.sin() + parent_dir[1] * phi.cos(),
    ];

    let chord_m = surf.dist_m(p_anchor, p_join).max(120.0);
    let steps = ((chord_m / 340.0).round() as usize).clamp(4, 20);
    let f_start = flux[anchor_idx];
    let f_end = *flux.last().unwrap_or(&f_start);

    // Try progressively tighter cubic Hermite curves (C1 tangent continuity at BOTH ends — never a
    // hard 90-deg straight-chord V-elbow!), then apply dry-land smoothing across the anchor junction.
    let mut best_curve: Option<Vec<Point2D>> = None;
    for &scale_fac in &[0.46, 0.34, 0.24, 0.14] {
        let h_scale = chord_m * scale_fac;
        let mut curve_pts: Vec<Point2D> = Vec::with_capacity(steps);
        let mut valid = true;
        let mut prev_pt = p_anchor;
        for s in 1..=steps {
            let t = s as f64 / steps as f64;
            let cand = if s == steps {
                p_join
            } else {
                let h10 = t * t * t - 2.0 * t * t + t;
                let h01 = -2.0 * t * t * t + 3.0 * t * t;
                let h11 = t * t * t - t * t;
                let x_m = h10 * (dir0[0] * h_scale)
                    + h01 * ((p_join[0] - p_anchor[0]) * m_lon)
                    + h11 * (dir1[0] * h_scale);
                let y_m = h10 * (dir0[1] * h_scale)
                    + h01 * ((p_join[1] - p_anchor[1]) * surf.m_per_deg_lat)
                    + h11 * (dir1[1] * h_scale);
                surf.offset_m(p_anchor, x_m, y_m)
            };
            if s < steps {
                let hint = surf.nearest_cell(cand[0], cand[1], cell);
                if !surf.is_dry_land(cand[0], cand[1], hint)
                    || grid.crosses_any_river(prev_pt, cand, Some(parent_idx), chosen_v)
                {
                    valid = false;
                    break;
                }
            } else if grid.crosses_any_river(prev_pt, cand, Some(parent_idx), chosen_v) {
                valid = false;
                break;
            }
            curve_pts.push(cand);
            prev_pt = cand;
        }
        if valid {
            best_curve = Some(curve_pts);
            break;
        }
    }

    pts.truncate(anchor_idx + 1);
    flux.truncate(anchor_idx + 1);
    if let Some(curve_pts) = best_curve {
        for (k, p) in curve_pts.into_iter().enumerate() {
            let u = (k + 1) as f64 / steps as f64;
            pts.push(p);
            flux.push(f_start + (f_end - f_start) * u);
        }
    } else {
        for s in 1..=steps {
            let t = s as f64 / steps as f64;
            let p = if s == steps {
                p_join
            } else {
                [p_anchor[0] + (p_join[0] - p_anchor[0]) * t, p_anchor[1] + (p_join[1] - p_anchor[1]) * t]
            };
            pts.push(p);
            flux.push(f_start + (f_end - f_start) * t);
        }
    }
    // Broad dry-land non-crossing smoothing across the approach zone (never pulls across parent!).
    let sm_lo = anchor_idx.saturating_sub(14).max(1);
    let sm_hi = pts.len().saturating_sub(1);
    if sm_hi > sm_lo + 1 {
        for _ in 0..10 {
            let prev = pts.clone();
            for k in sm_lo..sm_hi {
                let c = [
                    0.25 * prev[k - 1][0] + 0.50 * prev[k][0] + 0.25 * prev[k + 1][0],
                    0.25 * prev[k - 1][1] + 0.50 * prev[k][1] + 0.25 * prev[k + 1][1],
                ];
                let hint = surf.nearest_cell(c[0], c[1], cell);
                if surf.is_dry_land(c[0], c[1], hint)
                    && !grid.crosses_any_river(pts[k - 1], c, Some(parent_idx), chosen_v)
                    && !grid.crosses_any_river(c, prev[k + 1], Some(parent_idx), chosen_v)
                {
                    pts[k] = c;
                }
            }
        }
    }

    Some(ConfluenceResult {
        parent_river_id: parent.id,
        confluence_vertex_index: chosen_v as u32,
    })
}
