//! Acute tangential confluence steering (Seybold et al. 2017 + yazoo floodplain deflection).
//! Truncates strictly upstream of any river/channel crossing in `grid`, strictly rejects
//! crossing or obtuse (`> 74°..80°`) joins, routes approaches with overshoot-free centripetal
//! Catmull-Rom (`alpha = 0.5`), and preserves pure tributary discharge (`Q_trib_own`).

use super::confluence_approach::{approach_end_directions, ConfluenceApproach};
use super::confluence_hydraulics::{
    ensure_min_pts, nearest_parent_vertex, parent_tangent, truncate_before_crossing, unit_vec,
};
use super::confluence_join_search::{find_non_crossing_join, JoinSearch};
use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use crate::core::River;
use crate::gen::spline::Point2D;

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
    attach_acute_confluence_to_parent(
        surf,
        grid,
        rivers,
        ParentJoinHint { parent_slot: parent_idx, raw_v_hint: raw_v_idx, max_parent_v: None },
        pts,
        flux,
    )
}

/// Where a tributary is expected to join: its parent's slot, the parent vertex it was traced to, and
/// the last parent vertex it may join at.
#[derive(Clone, Copy)]
pub struct ParentJoinHint {
    pub parent_slot: usize,
    pub raw_v_hint: usize,
    pub max_parent_v: Option<usize>,
}

/// Re-routes a tributary's approach cleanly onto an ALREADY-FINALIZED `parent` river in strict
/// topological order (truncating upstream of any crossing in `grid` and NEVER emitting an unchecked
/// crossing fallback!).
pub fn attach_acute_confluence_to_parent(
    surf: &HydroSurface<'_>,
    grid: &RiverSpatialGrid,
    rivers: &[River],
    hint: ParentJoinHint,
    pts: &mut Vec<Point2D>,
    flux: &mut Vec<f64>,
) -> Option<ConfluenceResult> {
    let ParentJoinHint { mut parent_slot, mut raw_v_hint, max_parent_v } = hint;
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
    let raw_v_idx = parent_vertex_nearest_tip(surf, &parent_pt, tip, raw_v_hint, pv_max);

    let cell = surf.nearest_cell(tip[0], tip[1], 0);
    let precip = surf.state.cells.precip_mm[cell] as f64;
    let target_angle_deg: f64 = if precip < 500.0 { 28.0 } else { 36.0 };

    let search =
        JoinSearch { surf, grid, parent_pt: &parent_pt, pv_count, pv_max, parent_slot, raw_v_idx, pts, target_angle_deg };
    let (chosen_anchor, chosen_v) = find_non_crossing_join(&search)?;

    let p_anchor = pts[chosen_anchor];
    let p_join = parent_pt(chosen_v);
    let parent_dir = parent_tangent(surf, &parent_pt, pv_count, chosen_v);
    let chord_dir = unit_vec(surf, p_anchor, p_join);
    let chord_m = surf.dist_m(p_anchor, p_join).max(120.0);
    let p_before = pts[chosen_anchor.saturating_sub(1)];
    let (dir0, dir1) = approach_end_directions(surf, p_before, p_anchor, p_join, parent_dir, chord_dir);
    let steps = ((chord_m / 280.0).round() as usize).clamp(4, 22);
    let approach = ConfluenceApproach { surf, grid, p_anchor, p_join, chord_dir, chord_m, dir0, dir1, steps, cell, parent_slot, chosen_v };

    let final_tail = approach.route()?;
    append_approach_tail(pts, flux, chosen_anchor, final_tail);
    approach.smooth_junction(pts, chosen_anchor);

    Some(ConfluenceResult {
        parent_river_id: parent.id,
        parent_slot,
        confluence_vertex_index: chosen_v as u32,
    })
}

/// The parent vertex in `1..=pv_max` nearest the tributary's `tip`; `raw_v_hint` wins ties
/// with later vertices.
fn parent_vertex_nearest_tip(
    surf: &HydroSurface<'_>,
    parent_pt: &impl Fn(usize) -> Point2D,
    tip: Point2D,
    raw_v_hint: usize,
    pv_max: usize,
) -> usize {
    let mut raw_v_idx = raw_v_hint.clamp(1, pv_max);
    let mut best_tip_d = surf.dist_m(tip, parent_pt(raw_v_idx));
    for vi in 1..=pv_max {
        let d = surf.dist_m(tip, parent_pt(vi));
        if d < best_tip_d {
            best_tip_d = d;
            raw_v_idx = vi;
        }
    }
    raw_v_idx
}

/// Replaces everything after vertex `chosen_anchor` with the routed approach `final_tail`,
/// carrying the tributary's own discharge along it.
fn append_approach_tail(pts: &mut Vec<Point2D>, flux: &mut Vec<f64>, chosen_anchor: usize, final_tail: Vec<Point2D>) {
    let own_end_flux = flux[chosen_anchor].max(*flux.last().unwrap_or(&flux[chosen_anchor]));
    let f_start = flux[chosen_anchor];
    let f_end = own_end_flux.min(f_start * 1.05);

    let tail_n = final_tail.len().max(1);
    pts.truncate(chosen_anchor + 1);
    flux.truncate(chosen_anchor + 1);
    for (k, p) in final_tail.into_iter().enumerate() {
        let u = (k + 1) as f64 / tail_n as f64;
        pts.push(p);
        flux.push(f_start + (f_end - f_start) * u);
    }
}
