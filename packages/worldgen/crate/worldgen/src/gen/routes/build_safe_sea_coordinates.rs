//! Port of packages/generator/src/routes/build-safe-sea-coordinates.ts.

use super::resolve_settlement_harbor::{resolve_settlement_harbor, HarborCache};
use super::sea_loop_prune::{eliminate_offshore_hairpins, prune_sea_self_crossings, shortcut_ocean_anchors};
use super::sea_smooth::{pick_tangent_lead_to_target, relax_sharp_sea_corners};
use super::segment_stays_ocean::{find_safe_ocean_crossing, pick_safe_harbor_point, segment_stays_ocean, OceanCrossing};
use crate::core::{Settlement, WorldState};
use crate::gen::road_graph::is_ocean_cell;
use crate::gen::spline::Point2D;
use crate::gen::voronoi_geom::get_shared_voronoi_edge;
use fmg_js::jsb::Float32Array;

#[allow(clippy::too_many_arguments)]
pub fn build_safe_sea_coordinates(
    state: &WorldState,
    ocean_path: &[usize],
    from_settlement: &Settlement,
    to_settlement: &Settlement,
    from_sea_pt_override: Option<Point2D>,
    to_sea_pt_override: Option<Point2D>,
    harbor_cache: Option<&mut HarborCache>,
) -> Float32Array {
    build_safe_sea_coordinates_with_tangent(
        state,
        ocean_path,
        from_settlement,
        to_settlement,
        from_sea_pt_override,
        to_sea_pt_override,
        harbor_cache,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn build_safe_sea_coordinates_with_tangent(
    state: &WorldState,
    ocean_path: &[usize],
    from_settlement: &Settlement,
    to_settlement: &Settlement,
    from_sea_pt_override: Option<Point2D>,
    to_sea_pt_override: Option<Point2D>,
    mut harbor_cache: Option<&mut HarborCache>,
    from_tangent: Option<[f64; 2]>,
) -> Float32Array {
    let mesh = &state.mesh;
    let first_ocean = ocean_path[0];
    let last_ocean = ocean_path[ocean_path.len() - 1];

    let start_edge = get_shared_voronoi_edge(mesh, from_settlement.cell_id as usize, first_ocean);
    let end_edge = get_shared_voronoi_edge(mesh, last_ocean, to_settlement.cell_id as usize);

    let first_center: Point2D = [((mesh.cell_lon[first_ocean] as f64) as f32 as f64), ((mesh.cell_lat[first_ocean] as f64) as f32 as f64)];
    let last_center: Point2D = [((mesh.cell_lon[last_ocean] as f64) as f32 as f64), ((mesh.cell_lat[last_ocean] as f64) as f32 as f64)];

    let from_harbor_pt = pick_safe_harbor_point(state, first_ocean, start_edge.as_ref());
    let to_harbor_pt = pick_safe_harbor_point(state, last_ocean, end_edge.as_ref());

    let from_harbor = resolve_settlement_harbor(state, from_settlement, harbor_cache.as_deref_mut());
    let to_harbor = resolve_settlement_harbor(state, to_settlement, harbor_cache.as_deref_mut());
    let from_sea_pt = from_sea_pt_override.or_else(|| from_harbor.as_ref().map(|h| h.sea_pt));
    let to_sea_pt = to_sea_pt_override.or_else(|| to_harbor.as_ref().map(|h| h.sea_pt));
    let eff_from_tan = from_tangent.or_else(|| from_harbor.as_ref().map(|h| h.outward_normal));
    let eff_to_tan = to_harbor.as_ref().map(|h| h.outward_normal);

    let mut ocean_anchors: Vec<Point2D> = Vec::new();
    let mut ocean_hints: Vec<usize> = Vec::new();
    let push_anchor = |pt: Point2D, hint: usize, anchors: &mut Vec<Point2D>, hints: &mut Vec<usize>| {
        let differs = match anchors.last() {
            None => true,
            Some(prev) => prev[0] != pt[0] || prev[1] != pt[1],
        };
        if differs {
            anchors.push(pt);
            hints.push(hint);
        }
    };
    macro_rules! push {
        ($pt:expr, $hint:expr) => {
            push_anchor($pt, $hint, &mut ocean_anchors, &mut ocean_hints)
        };
    }

    // Use outward shore-normal / river-exit tangent lead-out to skip arbitrary lateral `first_center`
    // Voronoi detours whenever an ocean-clear direct offshore curve exists!
    let mut skip_first_center = false;
    if let (Some(fsp), Some(tan)) = (from_sea_pt, eff_from_tan) {
        let next_target: Option<Point2D> = if ocean_path.len() >= 2 {
            match find_safe_ocean_crossing(state, ocean_path[0], ocean_path[1]) {
                Some(OceanCrossing::Point(pt)) => Some(pt),
                _ => {
                    let v = ocean_path[1];
                    Some([((mesh.cell_lon[v] as f64) as f32 as f64), ((mesh.cell_lat[v] as f64) as f32 as f64)])
                }
            }
        } else {
            to_sea_pt
        };
        if let Some(nt) = next_target {
            if let Some(p_lead) = pick_tangent_lead_to_target(state, fsp, tan, nt, first_ocean) {
                push!(fsp, first_ocean);
                push!(p_lead, first_ocean);
                skip_first_center = true;
            } else if segment_stays_ocean(state, fsp, nt, first_ocean) {
                push!(fsp, first_ocean);
                skip_first_center = true;
            }
        }
        if !skip_first_center {
            if let Some(p_lead) = pick_tangent_lead_to_target(state, fsp, tan, first_center, first_ocean) {
                push!(fsp, first_ocean);
                push!(p_lead, first_ocean);
                push!(first_center, first_ocean);
                skip_first_center = true;
            }
        }
    }

    if !skip_first_center {
        match from_sea_pt {
            Some(fsp) if segment_stays_ocean(state, fsp, first_center, first_ocean) => push!(fsp, first_ocean),
            Some(fsp)
                if segment_stays_ocean(state, fsp, from_harbor_pt, first_ocean)
                    && segment_stays_ocean(state, from_harbor_pt, first_center, first_ocean) =>
            {
                push!(fsp, first_ocean);
                push!(from_harbor_pt, first_ocean);
            }
            _ => {
                if (from_harbor_pt[0] != first_center[0] || from_harbor_pt[1] != first_center[1])
                    && segment_stays_ocean(state, from_harbor_pt, first_center, first_ocean)
                {
                    push!(from_harbor_pt, first_ocean);
                }
            }
        }
        push!(first_center, first_ocean);
    }

    for i in 0..ocean_path.len() - 1 {
        let u = ocean_path[i];
        let v = ocean_path[i + 1];
        let p_v: Point2D = [((mesh.cell_lon[v] as f64) as f32 as f64), ((mesh.cell_lat[v] as f64) as f32 as f64)];
        if let Some(OceanCrossing::Point(crossing)) = find_safe_ocean_crossing(state, u, v) {
            push!(crossing, u);
        }
        // On the final leg, allow shore-normal arrival lead-in to skip lateral `last_center`!
        let is_last_step = i + 2 == ocean_path.len();
        if !is_last_step {
            push!(p_v, v);
        }
    }

    let mut arrived_via_lead = false;
    if let (Some(tsp), Some(tan)) = (to_sea_pt, eff_to_tan) {
        if let Some(&prev_pt) = ocean_anchors.last() {
            if let Some(p_lead) = pick_tangent_lead_to_target(state, tsp, tan, prev_pt, last_ocean) {
                push!(p_lead, last_ocean);
                push!(tsp, last_ocean);
                arrived_via_lead = true;
            } else if segment_stays_ocean(state, prev_pt, tsp, last_ocean) {
                push!(tsp, last_ocean);
                arrived_via_lead = true;
            }
        }
    }
    if !arrived_via_lead {
        if ocean_path.len() >= 2 {
            push!(last_center, last_ocean);
        }
        let mut arrived_via_center_lead = false;
        if let (Some(tsp), Some(tan)) = (to_sea_pt, eff_to_tan) {
            if let Some(p_lead) = pick_tangent_lead_to_target(state, tsp, tan, last_center, last_ocean) {
                push!(p_lead, last_ocean);
                push!(tsp, last_ocean);
                arrived_via_center_lead = true;
            }
        }
        if !arrived_via_center_lead {
            match to_sea_pt {
                Some(tsp) if segment_stays_ocean(state, last_center, tsp, last_ocean) => push!(tsp, last_ocean),
                Some(tsp)
                    if segment_stays_ocean(state, last_center, to_harbor_pt, last_ocean)
                        && segment_stays_ocean(state, to_harbor_pt, tsp, last_ocean) =>
                {
                    push!(to_harbor_pt, last_ocean);
                    push!(tsp, last_ocean);
                }
                _ => {
                    if (to_harbor_pt[0] != last_center[0] || to_harbor_pt[1] != last_center[1])
                        && segment_stays_ocean(state, last_center, to_harbor_pt, last_ocean)
                    {
                        push!(to_harbor_pt, last_ocean);
                    }
                }
            }
        }
    }

    let mut ocean_pts = ocean_anchors;
    let mut cur_hints = ocean_hints;
    shortcut_ocean_anchors(state, &mut ocean_pts, &mut cur_hints);
    prune_sea_self_crossings(state, &mut ocean_pts, &mut cur_hints);
    // Per-corner localized Chaikin smoothing: a single headland clip never aborts smoothing
    // on the rest of the sea lane.
    for _pass in 0..3 {
        if ocean_pts.len() < 3 {
            break;
        }
        let mut next_pts: Vec<Point2D> = vec![ocean_pts[0]];
        let mut next_hints: Vec<usize> = vec![cur_hints[0]];
        let mut changed = false;
        for i in 0..ocean_pts.len() - 1 {
            let a = ocean_pts[i];
            let b = ocean_pts[i + 1];
            let h_a = cur_hints[i];
            let h_b = cur_hints[i + 1];
            let q: Point2D = [((a[0] * 0.75 + b[0] * 0.25) as f32 as f64), ((a[1] * 0.75 + b[1] * 0.25) as f32 as f64)];
            let r: Point2D = [((a[0] * 0.25 + b[0] * 0.75) as f32 as f64), ((a[1] * 0.25 + b[1] * 0.75) as f32 as f64)];
            let prev_acc = *next_pts.last().unwrap();
            if i == 0 {
                if segment_stays_ocean(state, a, r, h_a) && segment_stays_ocean(state, r, b, h_b) {
                    next_pts.push(r);
                    next_hints.push(h_b);
                    changed = true;
                }
            } else if i == ocean_pts.len() - 2 {
                if segment_stays_ocean(state, prev_acc, q, h_a) && segment_stays_ocean(state, q, b, h_b) {
                    next_pts.push(q);
                    next_hints.push(h_a);
                    changed = true;
                } else if segment_stays_ocean(state, prev_acc, a, h_a) {
                    next_pts.push(a);
                    next_hints.push(h_a);
                }
            } else if segment_stays_ocean(state, prev_acc, q, h_a)
                && segment_stays_ocean(state, q, r, h_a)
                && segment_stays_ocean(state, r, b, h_b)
            {
                next_pts.push(q);
                next_pts.push(r);
                next_hints.push(h_a);
                next_hints.push(h_b);
                changed = true;
            } else if segment_stays_ocean(state, prev_acc, a, h_a) {
                next_pts.push(a);
                next_hints.push(h_a);
            }
        }
        let last_pt = *ocean_pts.last().unwrap();
        let last_hint = *cur_hints.last().unwrap();
        let fallback_prev = ocean_pts[ocean_pts.len() - 2];
        let tail_pt = *next_pts.last().unwrap();
        if (tail_pt[0] != fallback_prev[0] || tail_pt[1] != fallback_prev[1])
            && !segment_stays_ocean(state, tail_pt, last_pt, last_hint)
        {
            next_pts.push(fallback_prev);
            next_hints.push(cur_hints[cur_hints.len() - 2]);
        }
        next_pts.push(last_pt);
        next_hints.push(last_hint);
        if !changed {
            break;
        }
        ocean_pts = next_pts;
        cur_hints = next_hints;
    }

    prune_sea_self_crossings(state, &mut ocean_pts, &mut cur_hints);
    eliminate_offshore_hairpins(state, &mut ocean_pts, &mut cur_hints, 85.0);
    relax_sharp_sea_corners(state, &mut ocean_pts, &mut cur_hints);

    let min_ocean_pts = (ocean_path.len() + 1) * 3 + 2;
    let mut sub_guard = 0;
    while ocean_pts.len() < min_ocean_pts && ocean_pts.len() >= 2 && {
        let g = sub_guard;
        sub_guard += 1;
        g < 5
    } {
        let mut exp: Vec<Point2D> = vec![ocean_pts[0]];
        let mut exp_hints: Vec<usize> = vec![cur_hints[0]];
        for i in 0..ocean_pts.len() - 1 {
            let a = ocean_pts[i];
            let b = ocean_pts[i + 1];
            let h_a = cur_hints[i];
            let h_b = cur_hints[i + 1];
            let mid: Point2D = [(((a[0] + b[0]) * 0.5) as f32 as f64), (((a[1] + b[1]) * 0.5) as f32 as f64)];
            if segment_stays_ocean(state, a, mid, h_a) && segment_stays_ocean(state, mid, b, h_b) {
                exp.push(mid);
                exp.push(b);
                exp_hints.push(h_a);
                exp_hints.push(h_b);
            } else {
                exp.push(b);
                exp_hints.push(h_b);
            }
        }
        if exp.len() == ocean_pts.len() {
            break;
        }
        ocean_pts = exp;
        cur_hints = exp_hints;
    }

    // Midpoint subdivision preserves collinearity; re-run hairpin/corner cleanup ONLY if any
    // crossing or hairpin actually exists after subdivision.
    if prune_sea_self_crossings(state, &mut ocean_pts, &mut cur_hints)
        || eliminate_offshore_hairpins(state, &mut ocean_pts, &mut cur_hints, 85.0)
    {
        relax_sharp_sea_corners(state, &mut ocean_pts, &mut cur_hints);
        prune_sea_self_crossings(state, &mut ocean_pts, &mut cur_hints);
    }

    let mut full: Vec<f32> = Vec::with_capacity(ocean_pts.len() * 2);
    for pt in &ocean_pts {
        full.push(pt[0] as f32);
        full.push(pt[1] as f32);
    }
    Float32Array::from(full)
}

pub fn get_adjacent_ocean_cells(state: &WorldState, land_cell: usize) -> Vec<usize> {
    let mesh = &state.mesh;
    let mut out = Vec::new();
    let s = mesh.cell_neighbor_offsets[land_cell] as usize;
    let e = mesh.cell_neighbor_offsets[land_cell + 1] as usize;
    for i in s..e {
        let nb = mesh.cell_neighbor_ids[i] as usize;
        if is_ocean_cell(state, nb) && get_shared_voronoi_edge(mesh, land_cell, nb).is_some() {
            out.push(nb);
        }
    }
    out
}
