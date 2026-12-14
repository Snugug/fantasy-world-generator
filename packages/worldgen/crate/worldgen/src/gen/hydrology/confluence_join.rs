//! Acute tangential confluence steering (Seybold et al. 2017 + yazoo floodplain deflection).
//! Truncates strictly upstream of any river/channel crossing in `grid`, strictly rejects
//! crossing or obtuse (`> 74°..80°`) joins, routes approaches with overshoot-free centripetal
//! Catmull-Rom (`alpha = 0.5`), and preserves pure tributary discharge (`Q_trib_own`).

use super::confluence_hydraulics::{
    ensure_min_pts, find_non_crossing_join, nearest_parent_vertex, norm2, parent_tangent, truncate_before_crossing,
    unit_vec,
};
use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use crate::core::River;
use crate::gen::spline::{eval_barry_goldman, Point2D};

pub struct ConfluenceResult {
    pub parent_river_id: u32,
    pub parent_slot: usize,
    pub confluence_vertex_index: u32,
}

/// Steers the final approach reach of a tributary (`pts`, `flux`) smoothly into its parent river
/// so it joins tangentially at an acute downstream angle with exact vertex snap and zero crossings.
pub fn attach_acute_confluence(
    surf: &HydroSurface<'_>,
    grid: &RiverSpatialGrid,
    rivers: &[River],
    pts: &mut Vec<Point2D>,
    flux: &mut Vec<f64>,
    approx_target: Point2D,
    preferred_parent_id: Option<u32>,
) -> Option<ConfluenceResult> {
    ensure_min_pts(pts, flux, 4);
    if pts.len() < 4 {
        return None;
    }
    let (parent_idx, raw_v_idx) = if let Some((cross_seg, hit_r, hit_v, true)) = grid.find_first_crossing(pts) {
        truncate_before_crossing(pts, flux, cross_seg);
        (hit_r, hit_v)
    } else if let Some(pid) = preferred_parent_id {
        if let Some(pi) = rivers.iter().position(|r| r.id == pid) {
            let vi = nearest_parent_vertex(surf, &rivers[pi], approx_target, None);
            (pi, vi)
        } else {
            let (pi, vi, _, _) = grid.find_nearest_parent(surf, approx_target, surf.avg_cell_spacing_m * 2.4)?;
            (pi, vi)
        }
    } else {
        let search_r = surf.avg_cell_spacing_m * 2.2;
        let (pi, vi, _, _) = grid.find_nearest_parent(surf, approx_target, search_r)?;
        (pi, vi)
    };
    attach_acute_confluence_to_parent(surf, grid, rivers, parent_idx, raw_v_idx, None, pts, flux)
}

/// Re-routes a tributary's approach cleanly onto an ALREADY-FINALIZED `parent` river in strict
/// topological order (truncating upstream of any crossing in `grid` and NEVER emitting an unchecked
/// crossing fallback!).
#[allow(clippy::too_many_arguments)]
pub fn attach_acute_confluence_to_parent(
    surf: &HydroSurface<'_>,
    grid: &RiverSpatialGrid,
    rivers: &[River],
    mut parent_slot: usize,
    mut raw_v_hint: usize,
    max_parent_v: Option<usize>,
    pts: &mut Vec<Point2D>,
    flux: &mut Vec<f64>,
) -> Option<ConfluenceResult> {
    // 1. Scan `pts` against `grid` (all finalized stems & channels): truncate strictly upstream
    //    of the earliest crossing so NO tributary stem ever crosses its parent or another river!
    let mut eff_max_v = max_parent_v;
    if let Some((cross_seg, hit_r, hit_v, is_main_stem)) = grid.find_first_crossing(pts) {
        truncate_before_crossing(pts, flux, cross_seg);
        if is_main_stem && hit_r < rivers.len() {
            if hit_r != parent_slot {
                eff_max_v = None;
            }
            parent_slot = hit_r;
            raw_v_hint = hit_v;
        }
    }
    ensure_min_pts(pts, flux, 4);
    let parent = rivers.get(parent_slot)?;
    let pv_count = parent.coordinates.len() / 2;
    if pv_count < 3 || pts.len() < 4 {
        return None;
    }
    let parent_pt = |vi: usize| -> Point2D {
        let k = vi.min(pv_count - 1);
        [parent.coordinates[k * 2] as f64, parent.coordinates[k * 2 + 1] as f64]
    };

    let pv_max = eff_max_v.map(|mv| mv.min(pv_count - 2)).unwrap_or(pv_count - 2).max(1);
    let tip = *pts.last().unwrap();
    let mut raw_v_idx = raw_v_hint.clamp(1, pv_max);
    let mut best_tip_d = surf.dist_m(tip, parent_pt(raw_v_idx));
    for vi in 1..=pv_max {
        let d = surf.dist_m(tip, parent_pt(vi));
        if d < best_tip_d {
            best_tip_d = d;
            raw_v_idx = vi;
        }
    }

    let cell = surf.nearest_cell(tip[0], tip[1], 0);
    let precip = surf.state.cells.precip_mm[cell] as f64;
    let target_angle_deg: f64 = if precip < 500.0 { 28.0 } else { 36.0 };

    let (chosen_anchor, chosen_v) = find_non_crossing_join(
        surf,
        grid,
        &parent_pt,
        pv_count,
        pv_max,
        parent_slot,
        raw_v_idx,
        pts,
        target_angle_deg,
    )?;

    let p_anchor = pts[chosen_anchor];
    let p_join = parent_pt(chosen_v);
    let parent_dir = parent_tangent(surf, &parent_pt, pv_count, chosen_v);
    let chord_dir = unit_vec(surf, p_anchor, p_join);
    let chord_m = surf.dist_m(p_anchor, p_join).max(120.0);

    let raw_dir0 = unit_vec(surf, pts[chosen_anchor.saturating_sub(1)], p_anchor);
    let dot0 = raw_dir0[0] * chord_dir[0] + raw_dir0[1] * chord_dir[1];
    let dir0 = if dot0 < 0.45 {
        norm2([raw_dir0[0] * 0.25 + chord_dir[0] * 0.75, raw_dir0[1] * 0.25 + chord_dir[1] * 0.75])
    } else {
        raw_dir0
    };

    let m_lon = surf.m_per_deg_lon(p_join[1]);
    let rel_x = (p_anchor[0] - p_join[0]) * m_lon;
    let rel_y = (p_anchor[1] - p_join[1]) * surf.m_per_deg_lat;
    let side_sign = if parent_dir[0] * rel_y - parent_dir[1] * rel_x >= 0.0 { 1.0 } else { -1.0 };
    let chord_ang = (chord_dir[0] * parent_dir[0] + chord_dir[1] * parent_dir[1]).clamp(-1.0, 1.0).acos();
    let phi_mag = (chord_ang * 0.65).clamp(20.0_f64.to_radians(), 44.0_f64.to_radians());
    let phi = -side_sign * phi_mag;
    let mut dir1 = [
        parent_dir[0] * phi.cos() - parent_dir[1] * phi.sin(),
        parent_dir[0] * phi.sin() + parent_dir[1] * phi.cos(),
    ];
    if dir1[0] * chord_dir[0] + dir1[1] * chord_dir[1] < 0.25 {
        dir1 = norm2([dir1[0] * 0.45 + chord_dir[0] * 0.55, dir1[1] * 0.45 + chord_dir[1] * 0.55]);
    }

    let steps = ((chord_m / 280.0).round() as usize).clamp(4, 22);
    let own_end_flux = flux[chosen_anchor].max(*flux.last().unwrap_or(&flux[chosen_anchor]));
    let f_start = flux[chosen_anchor];
    let f_end = own_end_flux.min(f_start * 1.05);

    let mut best_curve: Option<Vec<Point2D>> = None;
    for &bend in &[0.28_f64, 0.18, 0.10, 0.0] {
        let p_m1 = surf.offset_m(
            [p_anchor[0] * 0.66 + p_join[0] * 0.34, p_anchor[1] * 0.66 + p_join[1] * 0.34],
            (dir0[0] - chord_dir[0]) * chord_m * bend,
            (dir0[1] - chord_dir[1]) * chord_m * bend,
        );
        let p_m2 = surf.offset_m(
            [p_anchor[0] * 0.30 + p_join[0] * 0.70, p_anchor[1] * 0.30 + p_join[1] * 0.70],
            (chord_dir[0] - dir1[0]) * chord_m * bend,
            (chord_dir[1] - dir1[1]) * chord_m * bend,
        );
        let ctrl = [p_anchor, p_m1, p_m2, p_join];
        let p_pre = surf.offset_m(p_anchor, -dir0[0] * chord_m * 0.3, -dir0[1] * chord_m * 0.3);
        let p_post = surf.offset_m(p_join, dir1[0] * chord_m * 0.3, dir1[1] * chord_m * 0.3);

        let mut curve_pts = Vec::with_capacity(steps);
        let mut valid = true;
        let mut prev_pt = p_anchor;
        let mut prev_proj = 0.0_f64;
        for s in 1..=steps {
            let cand = if s == steps {
                p_join
            } else if bend > 0.0 {
                let u_total = (s as f64 / steps as f64) * 3.0;
                let seg = (u_total.floor() as usize).min(2);
                let local_t = (u_total - seg as f64).clamp(0.0, 1.0);
                let c0 = if seg == 0 { p_pre } else { ctrl[seg - 1] };
                let c1 = ctrl[seg];
                let c2 = ctrl[seg + 1];
                let c3 = if seg == 2 { p_post } else { ctrl[seg + 2] };
                eval_barry_goldman(c0, c1, c2, c3, local_t)
            } else {
                let t = s as f64 / steps as f64;
                [p_anchor[0] + (p_join[0] - p_anchor[0]) * t, p_anchor[1] + (p_join[1] - p_anchor[1]) * t]
            };
            let proj = ((cand[0] - p_anchor[0]) * m_lon) * chord_dir[0]
                + ((cand[1] - p_anchor[1]) * surf.m_per_deg_lat) * chord_dir[1];
            if proj < prev_proj - 5.0 {
                valid = false;
                break;
            }
            prev_proj = proj;
            let seg_ignore = if s == steps { Some(parent_slot) } else { None };
            if grid.crosses_any_river(prev_pt, cand, seg_ignore, chosen_v) {
                valid = false;
                break;
            }
            if bend > 0.0 && s < steps {
                let hint = surf.nearest_cell(cand[0], cand[1], cell);
                if !surf.is_strictly_inland(cand, hint) {
                    valid = false;
                    break;
                }
            }
            curve_pts.push(cand);
            prev_pt = cand;
        }
        if valid {
            best_curve = Some(curve_pts);
            break;
        }
    }

    // Verified non-crossing direct chord fallback (guaranteed non-crossing by `find_non_crossing_join`).
    let final_tail = match best_curve {
        Some(c) => c,
        None if !grid.crosses_any_river(p_anchor, p_join, Some(parent_slot), chosen_v) => vec![p_join],
        None => return None,
    };

    let tail_n = final_tail.len().max(1);
    pts.truncate(chosen_anchor + 1);
    flux.truncate(chosen_anchor + 1);
    for (k, p) in final_tail.into_iter().enumerate() {
        let u = (k + 1) as f64 / tail_n as f64;
        pts.push(p);
        flux.push(f_start + (f_end - f_start) * u);
    }

    // Elevation-guarded, non-crossing smoothing across the approach junction.
    let sm_lo = chosen_anchor.saturating_sub(10).max(1);
    let sm_hi = pts.len().saturating_sub(1);
    if sm_hi > sm_lo + 1 {
        for _ in 0..6 {
            let prev = pts.clone();
            for k in sm_lo..sm_hi {
                let c = [
                    0.25 * prev[k - 1][0] + 0.50 * prev[k][0] + 0.25 * prev[k + 1][0],
                    0.25 * prev[k - 1][1] + 0.50 * prev[k][1] + 0.25 * prev[k + 1][1],
                ];
                let hint = surf.nearest_cell(c[0], c[1], cell);
                let h_prev = surf.sample_elev(prev[k][0], prev[k][1]);
                let next_ignore = if k + 1 == sm_hi { Some(parent_slot) } else { None };
                if surf.is_strictly_inland(c, hint)
                    && surf.sample_elev(c[0], c[1]) <= h_prev + 0.6
                    && !grid.crosses_any_river(pts[k - 1], c, None, 0)
                    && !grid.crosses_any_river(c, prev[k + 1], next_ignore, chosen_v)
                {
                    pts[k] = c;
                }
            }
        }
    }

    Some(ConfluenceResult {
        parent_river_id: parent.id,
        parent_slot,
        confluence_vertex_index: chosen_v as u32,
    })
}
