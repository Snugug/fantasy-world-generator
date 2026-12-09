//! Graph-aware river navigation router (`RiverNavigationGraph`):
//! - Traverses navigable tributaries -> parent stems (via `parent_river_id` / `confluence_vertex_index`)
//!   -> ocean estuaries / primary navigable delta channels
//! - Halts navigation cleanly at `blocks_navigation == true` waterfalls
//! - Snaps settlements by distance to `water_polygons` banks OR centerlines (works on 2-4 km estuaries)
//! - Emits both inland-to-inland river trade legs and river-to-harbor / river-to-sea trade routes.

use super::emit_sea_route::{new_route, pair_key_for, RoutesEmitSeaRoute};
use super::resolve_river_mouth_exit_2::RoutesResolveRiverMouthExitResolveRiverMouthExit;
use crate::core::{River, RouteMedium, RouteTraffic, Settlement, WorldState};
use crate::gen::det_geo::{haversine_lat_lower_bound_meters, haversine_meters};
use crate::gen::voronoi_geom::find_nearest_cell;
use fmg_js::jsb::{Float32Array, Uint32Array};
use rustc_hash::FxHashMap;

struct SnappedSettlement<'s> {
    settlement: &'s Settlement,
    river_idx: usize,
    vertex_idx: usize,
}

/// Builds downstream navigable river routes (inland-to-inland and inland-to-sea/harbor) across
/// the full river network graph while respecting navigation-blocking waterfalls.
pub fn route_river_network<'s>(
    state: &'s WorldState,
    part: &mut RoutesEmitSeaRoute<'s>,
    rme: &RoutesResolveRiverMouthExitResolveRiverMouthExit,
) {
    let r = state.meta.planet_radius_meters;
    let nav_q = part.river_threshold * 0.55;
    let river_idx_by_id: FxHashMap<u32, usize> =
        state.rivers.iter().enumerate().map(|(i, rv)| (rv.id, i)).collect();

    // Map each river_id -> sorted list of navigation-blocking waterfall vertex indices.
    let mut blocked_wf_by_river: FxHashMap<u32, Vec<usize>> = FxHashMap::default();
    if let Some(ref waterfalls) = state.waterfalls {
        for wf in waterfalls {
            if wf.blocks_navigation {
                blocked_wf_by_river.entry(wf.river_id).or_default().push(wf.vertex_index as usize);
            }
        }
        for list in blocked_wf_by_river.values_mut() {
            list.sort_unstable();
        }
    }

    let is_blocked_between = |river_id: u32, v_from: usize, v_to: usize| -> bool {
        let Some(list) = blocked_wf_by_river.get(&river_id) else { return false };
        let lo = v_from.min(v_to);
        let hi = v_from.max(v_to);
        list.iter().any(|&wf_v| wf_v > lo && wf_v <= hi)
    };

    // 1. Snap non-harbor (and harbor) settlements onto nearest navigable river vertex,
    //    accounting for wide estuary/trunk water_polygons bank widths!
    let ordered: Vec<&'s Settlement> = part.ordered_settlements.clone();
    let harbors: Vec<&'s Settlement> = part.harbors.clone();
    let mut snapped: Vec<SnappedSettlement<'s>> = Vec::new();

    for &s in &ordered {
        let mut best: Option<(usize, usize, f64)> = None;
        for (ri, rv) in state.rivers.iter().enumerate() {
            let v_count = rv.coordinates.len() / 2;
            if v_count < 3 {
                continue;
            }
            for vi in 0..v_count - 1 {
                let q = rv.discharge_at_vertex.get(vi).copied().unwrap_or(0.0) as f64;
                if q < nav_q {
                    continue;
                }
                let rx = rv.coordinates[vi * 2] as f64;
                let ry = rv.coordinates[vi * 2 + 1] as f64;
                let half_w = rv
                    .width_meters_at_vertex
                    .as_ref()
                    .and_then(|w| w.get(vi).copied())
                    .map_or(80.0, |w| (w as f64) * 0.5);
                let limit = rme.max_river_bank_snap_meters + half_w;
                if haversine_lat_lower_bound_meters(s.lon, s.lat, rx, ry, r) >= limit {
                    continue;
                }
                let d = haversine_meters(s.lon, s.lat, rx, ry, r);
                let bank_dist = (d - half_w).max(0.0);
                if bank_dist >= rme.max_river_bank_snap_meters {
                    continue;
                }
                if bank_dist > rme.max_cross_cell_river_snap_meters
                    && find_nearest_cell(&state.mesh, rx, ry, s.cell_id as f64) != s.cell_id as usize
                {
                    continue;
                }
                if best.is_none_or(|(_, _, bd)| bank_dist < bd) {
                    best = Some((ri, vi, bank_dist));
                }
            }
        }
        if let Some((ri, vi, _)) = best {
            snapped.push(SnappedSettlement { settlement: s, river_idx: ri, vertex_idx: vi });
        }
    }

    // Index snapped settlements per river sorted upstream -> downstream.
    let mut settlements_on_river: FxHashMap<usize, Vec<(usize, &'s Settlement)>> = FxHashMap::default();
    for sn in &snapped {
        settlements_on_river.entry(sn.river_idx).or_default().push((sn.vertex_idx, sn.settlement));
    }
    for list in settlements_on_river.values_mut() {
        list.sort_by_key(|&(vi, _)| vi);
    }

    // 2. Emit inland-to-inland river trade legs between consecutive settlements on the same
    //    unblocked navigable reach (including across confluences into parent stems!).
    for sn in &snapped {
        let s = sn.settlement;
        let mut cur_ri = sn.river_idx;
        let mut cur_vi = sn.vertex_idx;
        let mut coords: Vec<f32> = Vec::new();
        let mut hops = 0usize;
        let mut linked_downstream: Option<&'s Settlement> = None;

        while hops < 6 {
            hops += 1;
            let rv = &state.rivers[cur_ri];
            let v_count = rv.coordinates.len() / 2;
            // Check if another settlement sits downstream on this same river without a blocking waterfall.
            if let Some(list) = settlements_on_river.get(&cur_ri) {
                if let Some(&(next_vi, next_s)) = list.iter().find(|&&(vi, other)| vi > cur_vi && other.id != s.id) {
                    if !is_blocked_between(rv.id, cur_vi, next_vi) {
                        append_river_span(rv, cur_vi, next_vi, &mut coords);
                        linked_downstream = Some(next_s);
                        break;
                    } else {
                        break;
                    }
                }
            }
            // Otherwise, if this river is a tributary with an unblocked path to its parent confluence,
            // continue downstream onto the parent river!
            if rv.mouth_waterbody_id == -1 {
                if let (Some(pid), Some(p_vi)) = (rv.parent_river_id, rv.confluence_vertex_index) {
                    let end_vi = v_count.saturating_sub(1);
                    if is_blocked_between(rv.id, cur_vi, end_vi) {
                        break;
                    }
                    append_river_span(rv, cur_vi, end_vi, &mut coords);
                    let Some(&parent_ri) = river_idx_by_id.get(&pid) else { break };
                    cur_ri = parent_ri;
                    cur_vi = (p_vi as usize).min(state.rivers[parent_ri].coordinates.len() / 2 - 1);
                    continue;
                }
            }
            break;
        }

        if let Some(dst) = linked_downstream {
            let r_key = pair_key_for(RouteMedium::River, s.id as i64, dst.id as i64);
            if !part.connected_pairs.contains(&r_key) && coords.len() >= 4 {
                let id = part.next_route_id;
                part.next_route_id += 1;
                part.routes.push(new_route(
                    id,
                    RouteMedium::River,
                    Uint32Array::from(vec![s.cell_id, dst.cell_id]),
                    Float32Array::from(coords),
                    s.id as i32,
                    dst.id as i32,
                    RouteTraffic { trade: 0.72, administrative: 0.25, pilgrimage: 0.18, military: 0.2 },
                ));
                part.connected_pairs.insert(r_key);
            }
        }
    }

    // 3. Emit river-to-mouth-harbor / river-to-sea trade routes traversing the full graph
    //    (tributary -> parent trunk -> estuary/primary delta mouth), halted at blocking waterfalls!
    for sn in &snapped {
        let s = sn.settlement;
        if part.harbor_id_set.contains(&s.id) {
            continue;
        }
        let mut cur_ri = sn.river_idx;
        let mut cur_vi = sn.vertex_idx;
        let mut full_coords: Vec<f32> = Vec::new();
        let mut ocean_river: Option<usize> = None;
        let mut hops = 0usize;

        while hops < 6 {
            hops += 1;
            let rv = &state.rivers[cur_ri];
            let end_vi = (rv.coordinates.len() / 2).saturating_sub(1);
            if is_blocked_between(rv.id, cur_vi, end_vi) {
                break;
            }
            if rv.mouth_waterbody_id == 0 {
                append_river_span(rv, cur_vi, end_vi, &mut full_coords);
                ocean_river = Some(cur_ri);
                break;
            }
            if rv.mouth_waterbody_id == -1 {
                if let (Some(pid), Some(p_vi)) = (rv.parent_river_id, rv.confluence_vertex_index) {
                    append_river_span(rv, cur_vi, end_vi, &mut full_coords);
                    let Some(&parent_ri) = river_idx_by_id.get(&pid) else { break };
                    cur_ri = parent_ri;
                    cur_vi = (p_vi as usize).min(state.rivers[parent_ri].coordinates.len() / 2 - 1);
                    continue;
                }
            }
            break;
        }

        let Some(mouth_ri) = ocean_river else { continue };
        if full_coords.len() < 4 {
            continue;
        }
        let mouth_rv = &state.rivers[mouth_ri];
        let last_lon = full_coords[full_coords.len() - 2] as f64;
        let last_lat = full_coords[full_coords.len() - 1] as f64;
        let max_dist = rme.diag_meters * 0.42;
        if haversine_meters(s.lon, s.lat, last_lon, last_lat, r) > max_dist {
            continue;
        }
        let Some(mouth_exit) = rme.resolve_river_mouth_exit(state, mouth_rv, s.cell_id as usize) else { continue };

        // Check for a harbor settlement sitting along the mouth/delta reach (so river boats dock
        // directly at the mouth port rather than overshooting out to sea and U-turning back).
        let mut mouth_port: Option<(&'s Settlement, usize)> = None;
        let mut best_port_dist = f64::INFINITY;
        let pt_count = full_coords.len() / 2;
        for &h in &harbors {
            if h.id == s.id {
                continue;
            }
            let mut closest_k = pt_count.saturating_sub(1);
            let mut closest_d = f64::INFINITY;
            for k in 0..pt_count {
                let d = haversine_meters(h.lon, h.lat, full_coords[k * 2] as f64, full_coords[k * 2 + 1] as f64, r);
                if d < closest_d {
                    closest_d = d;
                    closest_k = k;
                }
            }
            let near_mouth = h.cell_id as usize == mouth_exit.mouth_cell
                || closest_d <= rme.max_mouth_port_snap_meters * 1.6;
            if near_mouth && closest_d < best_port_dist {
                best_port_dist = closest_d;
                mouth_port = Some((h, closest_k));
            }
        }

        if let Some((mp, dock_k)) = mouth_port {
            let r_key = pair_key_for(RouteMedium::River, s.id as i64, mp.id as i64);
            if !part.connected_pairs.contains(&r_key) {
                let trim_len = ((dock_k + 1) * 2).min(full_coords.len()).max(4);
                full_coords.truncate(trim_len);
                let id = part.next_route_id;
                part.next_route_id += 1;
                part.routes.push(new_route(
                    id,
                    RouteMedium::River,
                    Uint32Array::from(vec![s.cell_id, mp.cell_id]),
                    Float32Array::from(full_coords),
                    s.id as i32,
                    mp.id as i32,
                    RouteTraffic { trade: 0.85, administrative: 0.32, pilgrimage: 0.22, military: 0.25 },
                ));
                part.connected_pairs.insert(r_key);
            }
        } else {
            super::step2::connect_mouth_to_sea_harbor(state, part, rme, s, &harbors, &mouth_exit, &full_coords);
        }
    }
}

fn append_river_span(rv: &River, from_vi: usize, to_vi: usize, out: &mut Vec<f32>) {
    if from_vi > to_vi {
        return;
    }
    let start = if !out.is_empty() { from_vi + 1 } else { from_vi };
    for vi in start..=to_vi {
        if vi * 2 + 1 < rv.coordinates.len() {
            out.push(rv.coordinates[vi * 2]);
            out.push(rv.coordinates[vi * 2 + 1]);
        }
    }
}
