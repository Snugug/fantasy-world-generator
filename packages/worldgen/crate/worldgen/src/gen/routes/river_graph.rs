//! Graph-aware river navigation router (`RiverNavigationGraph`):
//! - Traverses navigable tributaries -> parent stems (via `parent_river_id` / `confluence_vertex_index`)
//!   -> ocean estuaries / primary navigable delta channels
//! - Halts navigation cleanly at `blocks_navigation == true` waterfalls
//! - Snaps settlements by distance to `water_polygons` banks OR centerlines (works on 2-4 km estuaries)
//! - Emits both inland-to-inland river trade legs and river-to-harbor / river-to-sea trade routes.

use super::emit_sea_route::{new_route, pair_key_for, RoutesEmitSeaRoute};
use super::resolve_river_mouth_exit_2::{RiverMouthExit, RoutesResolveRiverMouthExitResolveRiverMouthExit};
use super::resolve_settlement_harbor::resolve_settlement_harbor;
use super::river_graph_snap::{find_mouth_port_along_reach, snap_settlements_to_rivers, MIN_NAVIGABLE_RIVER_WIDTH_M};
use super::river_mouth_link::{append_mouth_to_harbor_connector, append_river_span_thalweg};
use crate::core::{river_vertex_width_meters, RouteMedium, RouteTraffic, Settlement, WorldState};
use crate::gen::det_geo::haversine_meters;
use fmg_js::jsb::{Float32Array, Uint32Array};
use rustc_hash::FxHashMap;

/// Builds downstream navigable river routes (inland-to-inland and inland-to-sea/harbor) across
/// the full river network graph while respecting navigation-blocking waterfalls.
pub fn route_river_network<'s>(
    state: &'s WorldState,
    part: &mut RoutesEmitSeaRoute<'s>,
    rme: &RoutesResolveRiverMouthExitResolveRiverMouthExit,
) {
    let r = state.meta.planet_radius_meters;
    let map_w_km = state.meta.params.map_width_km.unwrap_or(3200.0);
    let nav_q = part.river_threshold * 0.55;
    let is_span_navigable = |rv: &crate::core::River, v0: usize, v1: usize| -> bool {
        let lo = v0.min(v1);
        let hi = v0.max(v1);
        for vi in lo..=hi {
            let model_w = river_vertex_width_meters(rv, vi, map_w_km);
            let w = rv
                .width_meters_at_vertex
                .as_ref()
                .and_then(|ws| ws.get(vi).copied())
                .map(|w| (w as f64).min(model_w))
                .unwrap_or(model_w);
            if w < MIN_NAVIGABLE_RIVER_WIDTH_M {
                return false;
            }
        }
        true
    };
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

    // 1. Snap non-harbor (and harbor) settlements onto nearest navigable river vertex.
    let ordered: Vec<&'s Settlement> = part.ordered_settlements.clone();
    let harbors: Vec<&'s Settlement> = part.harbors.clone();
    let snapped = snap_settlements_to_rivers(state, &ordered, rme, nav_q);

    // Index snapped settlements per river sorted upstream -> downstream.
    let mut settlements_on_river: FxHashMap<usize, Vec<(usize, &'s Settlement)>> = FxHashMap::default();
    for sn in &snapped {
        settlements_on_river.entry(sn.river_idx).or_default().push((sn.vertex_idx, sn.settlement));
    }
    for list in settlements_on_river.values_mut() {
        list.sort_by_key(|&(vi, _)| vi);
    }

    // Cache mouth exits per ocean-draining river (independent of upstream settlement cell!).
    let mut mouth_exit_cache: FxHashMap<usize, Option<RiverMouthExit>> = FxHashMap::default();
    let mut get_mouth_exit = |ri: usize, hint_cell: usize| -> Option<RiverMouthExit> {
        *mouth_exit_cache
            .entry(ri)
            .or_insert_with(|| rme.resolve_river_mouth_exit(state, &state.rivers[ri], hint_cell))
    };

    // 2. Emit inland-to-inland river trade legs between consecutive settlements on the same
    //    unblocked navigable reach (including across confluences into parent stems!).
    for sn in &snapped {
        let s = sn.settlement;
        let mut cur_ri = sn.river_idx;
        let mut cur_vi = sn.vertex_idx;
        let mut coords: Vec<f32> = Vec::new();
        let mut hops = 0usize;
        let mut linked_downstream: Option<(&'s Settlement, usize, usize)> = None;

        while hops < 6 {
            hops += 1;
            let rv = &state.rivers[cur_ri];
            let v_count = rv.coordinates.len() / 2;
            if let Some(list) = settlements_on_river.get(&cur_ri) {
                if let Some(&(next_vi, next_s)) = list.iter().find(|&&(vi, other)| vi > cur_vi && other.id != s.id) {
                    if !is_blocked_between(rv.id, cur_vi, next_vi) && is_span_navigable(rv, cur_vi, next_vi) {
                        append_river_span_thalweg(rv, cur_vi, next_vi, r, &mut coords);
                        linked_downstream = Some((next_s, cur_ri, next_vi));
                        break;
                    } else {
                        break;
                    }
                }
            }
            if rv.mouth_waterbody_id == -1 {
                if let (Some(pid), Some(p_vi)) = (rv.parent_river_id, rv.confluence_vertex_index) {
                    let end_vi = v_count.saturating_sub(1);
                    if is_blocked_between(rv.id, cur_vi, end_vi) || !is_span_navigable(rv, cur_vi, end_vi) {
                        break;
                    }
                    append_river_span_thalweg(rv, cur_vi, end_vi, r, &mut coords);
                    let Some(&parent_ri) = river_idx_by_id.get(&pid) else { break };
                    cur_ri = parent_ri;
                    cur_vi = (p_vi as usize).min(state.rivers[parent_ri].coordinates.len() / 2 - 1);
                    continue;
                }
            }
            break;
        }

        if let Some((dst, dst_ri, dst_vi)) = linked_downstream {
            let r_key = pair_key_for(RouteMedium::River, s.id as i64, dst.id as i64);
            if !part.connected_pairs.contains(&r_key) && coords.len() >= 4 {
                let mut stitch_ri = dst_ri;
                let mut stitch_vi = dst_vi;
                let mut trib_tail: Vec<f32> = Vec::new();
                if part.harbor_id_set.contains(&dst.id) {
                    // If `dst` sits on a tributary just upstream of a coastal trunk, follow to the
                    // ocean-draining stem so the route stitches cleanly into `dst`'s harbor sea_pt.
                    let mut thops = 0usize;
                    while state.rivers[stitch_ri].mouth_waterbody_id == -1 && thops < 4 {
                        thops += 1;
                        let trv = &state.rivers[stitch_ri];
                        let tend = (trv.coordinates.len() / 2).saturating_sub(1);
                        if is_blocked_between(trv.id, stitch_vi, tend) {
                            break;
                        }
                        if let (Some(pid), Some(p_vi)) = (trv.parent_river_id, trv.confluence_vertex_index) {
                            let Some(&pri) = river_idx_by_id.get(&pid) else { break };
                            append_river_span_thalweg(trv, stitch_vi, tend, r, &mut trib_tail);
                            stitch_ri = pri;
                            stitch_vi = (p_vi as usize).min(state.rivers[pri].coordinates.len() / 2 - 1);
                        } else {
                            break;
                        }
                    }
                }
                let dst_rv = &state.rivers[stitch_ri];
                let mouth_end_vi = (dst_rv.coordinates.len() / 2).saturating_sub(1);
                let dist_to_mouth_m = if dst_rv.mouth_waterbody_id == 0 && dst_rv.coordinates.len() >= 4 {
                    haversine_meters(
                        dst.lon,
                        dst.lat,
                        dst_rv.coordinates[mouth_end_vi * 2] as f64,
                        dst_rv.coordinates[mouth_end_vi * 2 + 1] as f64,
                        r,
                    )
                } else {
                    f64::INFINITY
                };
                let is_last_on_ocean_river = dst_rv.mouth_waterbody_id == 0
                    && part.harbor_id_set.contains(&dst.id)
                    && (dist_to_mouth_m <= 20_000.0
                        || settlements_on_river
                            .get(&stitch_ri)
                            .is_none_or(|list| !list.iter().any(|&(vi, o)| vi > stitch_vi && o.id != dst.id)));
                if is_last_on_ocean_river && !is_blocked_between(dst_rv.id, stitch_vi, mouth_end_vi) {
                    if let (Some(mouth_exit), Some(dst_harbor)) = (
                        get_mouth_exit(stitch_ri, dst.cell_id as usize),
                        resolve_settlement_harbor(state, dst, Some(&mut part.harbor_cache)),
                    ) {
                        for k in (0..trib_tail.len()).step_by(2) {
                            super::river_mouth_link::push_dedup_f32(&mut coords, [trib_tail[k] as f64, trib_tail[k + 1] as f64]);
                        }
                        append_mouth_to_harbor_connector(
                            state,
                            part,
                            dst_rv,
                            stitch_vi,
                            &mouth_exit,
                            dst,
                            &dst_harbor,
                            &mut coords,
                        );
                    }
                }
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
        let mut cur_ri = sn.river_idx;
        let mut cur_vi = sn.vertex_idx;
        let mut full_coords: Vec<f32> = Vec::new();
        let mut ocean_river: Option<(usize, usize)> = None;
        let mut hops = 0usize;

        while hops < 6 {
            hops += 1;
            let rv = &state.rivers[cur_ri];
            let end_vi = (rv.coordinates.len() / 2).saturating_sub(1);
            if is_blocked_between(rv.id, cur_vi, end_vi) || !is_span_navigable(rv, cur_vi, end_vi) {
                break;
            }
            if rv.mouth_waterbody_id == 0 {
                ocean_river = Some((cur_ri, cur_vi));
                break;
            }
            if rv.mouth_waterbody_id == -1 {
                if let (Some(pid), Some(p_vi)) = (rv.parent_river_id, rv.confluence_vertex_index) {
                    append_river_span_thalweg(rv, cur_vi, end_vi, r, &mut full_coords);
                    let Some(&parent_ri) = river_idx_by_id.get(&pid) else { break };
                    cur_ri = parent_ri;
                    cur_vi = (p_vi as usize).min(state.rivers[parent_ri].coordinates.len() / 2 - 1);
                    continue;
                }
            }
            break;
        }

        let Some((mouth_ri, mouth_start_vi)) = ocean_river else { continue };
        let mouth_rv = &state.rivers[mouth_ri];
        let Some(mouth_exit) = get_mouth_exit(mouth_ri, s.cell_id as usize) else { continue };
        let end_vi = mouth_exit.river_end_idx.min((mouth_rv.coordinates.len() / 2).saturating_sub(1));
        if mouth_start_vi <= end_vi {
            append_river_span_thalweg(mouth_rv, mouth_start_vi, end_vi, r, &mut full_coords);
        }
        if full_coords.len() < 4 {
            continue;
        }

        let mouth_port = find_mouth_port_along_reach(
            &harbors,
            s.id,
            &mouth_exit,
            &full_coords,
            rme.max_mouth_port_snap_meters,
            r,
        );

        if let Some((mp, dock_k)) = mouth_port {
            let r_key = pair_key_for(RouteMedium::River, s.id as i64, mp.id as i64);
            if !part.connected_pairs.contains(&r_key) {
                let trim_len = ((dock_k + 1) * 2).min(full_coords.len()).max(4);
                let mut route_coords = full_coords[..trim_len].to_vec();
                if let Some(mp_harbor) = resolve_settlement_harbor(state, mp, Some(&mut part.harbor_cache)) {
                    let dock_pt = [
                        route_coords[route_coords.len() - 2] as f64,
                        route_coords[route_coords.len() - 1] as f64,
                    ];
                    let mut dock_vi = end_vi;
                    let mut best_d = f64::INFINITY;
                    for vi in mouth_start_vi..=end_vi {
                        let d = haversine_meters(
                            dock_pt[0],
                            dock_pt[1],
                            mouth_rv.coordinates[vi * 2] as f64,
                            mouth_rv.coordinates[vi * 2 + 1] as f64,
                            r,
                        );
                        if d < best_d {
                            best_d = d;
                            dock_vi = vi;
                        }
                    }
                    append_mouth_to_harbor_connector(
                        state,
                        part,
                        mouth_rv,
                        dock_vi,
                        &mouth_exit,
                        mp,
                        &mp_harbor,
                        &mut route_coords,
                    );
                }
                let id = part.next_route_id;
                part.next_route_id += 1;
                part.routes.push(new_route(
                    id,
                    RouteMedium::River,
                    Uint32Array::from(vec![s.cell_id, mp.cell_id]),
                    Float32Array::from(route_coords),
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
