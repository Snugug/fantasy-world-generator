//! Port of packages/generator/src/road-economy/reroute-onto-existing-road.ts.

use crate::gen::road_economy::EdgeSurfacesExt;
use super::build_transport::{surface_rank, REDUNDANT_DETOUR_RATIO};
use super::consolidate_redundant_roads::{
    bend_lines_through_towns, consolidate_redundant_roads, median_dry_edge_km, SMALL_LOOP_EDGES,
};
use super::find_upgrade_line::{build_edge_users, edge_keys_of, move_link, settle_surfaces, EdgeUsers};
pub use super::post_roads::{build_post_roads, clamp, PostRoadPair};
use super::run_paved_step::{links_by_id, without_loops};
use super::through_towns_on_the_way::pop_cell;
use crate::core::WorldState;
use crate::gen::land_network::{LandNetwork, RoadSurface};
use crate::gen::min_heap::MinHeap;
use crate::gen::road_graph::{get_route_spatial_cache, half_edge_index, road_edge_key, RoadEdgeKey};
use rustc_hash::FxHashSet;

/// Fix round 2 (see the TS). Returns the number of runs given up.
pub fn reroute_onto_existing_road(state: &WorldState, net: &mut LandNetwork) -> u32 {
    let spatial = get_route_spatial_cache(state);
    let dist = &spatial.half_edge_dist_meters;
    let settlement_cells: FxHashSet<usize> = state.settlements.iter().map(|s| s.cell_id as usize).collect();
    let km = |u: usize, v: usize| -> f64 { dist[half_edge_index(state, u, v)] as f64 / 1000.0 };
    let small_loop_km = SMALL_LOOP_EDGES * median_dry_edge_km(state);
    let mut moved = 0u32;
    let mut users: EdgeUsers = build_edge_users(net);
    for li in links_by_id(net) {
        let link_id = net.links[li].id as u32;
        let mut again = true;
        let mut guard = 0usize;
        while again && guard < 64 {
            guard += 1;
            again = false;
            let cells = net.links[li].cells.clone();
            let keys: Vec<RoadEdgeKey> = edge_keys_of(&cells);
            if keys.iter().any(|key| net.pinned_edges.contains(key)) {
                break;
            }
            let mut tier = RoadSurface::PavedRoad;
            for key in &keys {
                let sf = net.surface_of_edge.surface(key).unwrap_or(RoadSurface::Trail);
                if surface_rank(sf) < surface_rank(tier) {
                    tier = sf;
                }
            }
            if tier == RoadSurface::Trail {
                break;
            }
            let mut line_km = 0.0;
            for k in 0..cells.len() - 1 {
                line_km += km(cells[k], cells[k + 1]);
            }

            // tryStretch(start, e): give up edges start..=e of the line for other road, if allowed.
            let try_stretch = |net: &mut LandNetwork, users: &mut EdgeUsers, start: usize, e: usize| -> bool {
                let run_keys: FxHashSet<RoadEdgeKey> = keys[start..=e].iter().copied().collect();
                let from = cells[start];
                let to = cells[e + 1];
                let mut run_km = 0.0;
                for q in start..=e {
                    run_km += km(cells[q], cells[q + 1]);
                }
                let alt_limit = [REDUNDANT_DETOUR_RATIO * run_km, small_loop_km - run_km, 0.0].iter().copied().fold(f64::NEG_INFINITY, f64::max);
                let limit = alt_limit * (1.0 + 1e-12);
                if !(limit > 0.0) || from == to {
                    return false;
                }
                let alt = crate::dense::with_f64_map(|best| {
                    crate::dense::with_usize_map(|prev| {
                        best.insert(from, 0.0);
                        let mut heap = MinHeap::new();
                        heap.push(from as u32, 0.0);
                        let mut reached = false;
                        while heap.size() > 0 {
                            let (c, key) = pop_cell(&mut heap).unwrap();
                            if key > best.get(c).unwrap() {
                                continue;
                            }
                            if c == to {
                                reached = true;
                                break;
                            }
                            let Some(nbs) = net.road_graph.node_neighbors.get(&c) else { continue };
                            for &nb in nbs.iter() {
                                let ek = road_edge_key(c, nb);
                                if run_keys.contains(&ek)
                                    || surface_rank(net.surface_of_edge.surface(&ek).unwrap_or(RoadSurface::Trail))
                                        < surface_rank(tier)
                                {
                                    continue;
                                }
                                let d = key + km(c, nb);
                                if d > limit || d >= best.get(nb).unwrap_or(f64::INFINITY) {
                                    continue;
                                }
                                best.insert(nb, d);
                                prev.insert(nb, c);
                                heap.push(nb as u32, d);
                            }
                        }
                        if !reached {
                            return None;
                        }
                        let mut alt = vec![to];
                        while alt[alt.len() - 1] != from {
                            alt.push(prev.get(alt[alt.len() - 1]).unwrap());
                        }
                        alt.reverse();
                        Some(alt)
                    })
                });
                let Some(alt) = alt else { return false };
                let mut joined: Vec<usize> = cells[..start].to_vec();
                joined.extend_from_slice(&alt);
                joined.extend_from_slice(&cells[e + 2..]);
                let next = without_loops(&joined);
                let mut next_km = 0.0;
                for q in 0..next.len() - 1 {
                    next_km += km(next[q], next[q + 1]);
                }
                if next_km > REDUNDANT_DETOUR_RATIO * line_km * (1.0 + 1e-12) {
                    return false;
                }
                let kept: FxHashSet<usize> = next.iter().copied().collect();
                let stranded = cells[start + 1..e + 1].iter().any(|&town| {
                    if !settlement_cells.contains(&town) || kept.contains(&town) {
                        return false;
                    }
                    if let Some(nbs) = net.road_graph.node_neighbors.get(&town) {
                        for &nb in nbs.iter() {
                            let ek = road_edge_key(town, nb);
                            if run_keys.contains(&ek)
                                || surface_rank(net.surface_of_edge.surface(&ek).unwrap_or(RoadSurface::Trail))
                                    < surface_rank(tier)
                            {
                                continue;
                            }
                            if users.users_of.get(&ek).is_some_and(|s| s.iter().any(|&id| id != link_id)) {
                                return false;
                            }
                        }
                    }
                    true
                });
                if stranded || next[0] != cells[0] || next[next.len() - 1] != cells[cells.len() - 1] {
                    return false;
                }
                move_link(users, net, li, next);
                settle_surfaces(net, &keys, Some(users));
                true
            };

            // Maximal runs of edges only this link uses.
            let mut k = 0usize;
            while k < keys.len() && !again {
                if users.users_of[&keys[k]].len() != 1 {
                    k += 1;
                    continue;
                }
                let mut e = k;
                while e + 1 < keys.len() && users.users_of[&keys[e + 1]].len() == 1 {
                    e += 1;
                }
                let run_keys: FxHashSet<RoadEdgeKey> = keys[k..=e].iter().copied().collect();
                let run_start = k;
                let run_end = e + 1;
                k = e + 1;
                let at_junction = |net: &LandNetwork, q: usize| -> bool {
                    if let Some(nbs) = net.road_graph.node_neighbors.get(&cells[q]) {
                        for &nb in nbs.iter() {
                            let ek = road_edge_key(cells[q], nb);
                            if !run_keys.contains(&ek)
                                && surface_rank(net.surface_of_edge.surface(&ek).unwrap_or(RoadSurface::Trail))
                                    >= surface_rank(tier)
                            {
                                return true;
                            }
                        }
                    }
                    false
                };
                let mut cuts: Vec<usize> = Vec::new();
                for q in run_start..=run_end {
                    if q == run_start || q == run_end || at_junction(net, q) {
                        cuts.push(q);
                    }
                }
                let mut stretches: Vec<[usize; 2]> = Vec::new();
                for a in 0..cuts.len() {
                    for b in a + 1..cuts.len() {
                        stretches.push([cuts[a], cuts[b]]);
                    }
                }
                stretches.sort_by(|&x, &y| crate::ord({
                    let d = (y[1] as f64 - y[0] as f64) - (x[1] as f64 - x[0] as f64);
                    if d != 0.0 {
                        d
                    } else {
                        x[0] as f64 - y[0] as f64
                    }
                }));
                for [i, j] in stretches {
                    if try_stretch(net, &mut users, i, j - 1) {
                        again = true;
                        break;
                    }
                }
            }
            if again {
                moved += 1;
            }
        }
    }
    moved
}

/// Bends lines through towns, gives up redundant stretches and moves links onto existing road, in
/// turn, until none of them changes anything (at most 8 rounds).
pub fn tidy_roads(state: &WorldState, net: &mut LandNetwork, river_threshold: f64) {
    for _round in 0..8 {
        let bent = bend_lines_through_towns(state, net, river_threshold);
        let removed = consolidate_redundant_roads(state, net, river_threshold);
        let rerouted = reroute_onto_existing_road(state, net);
        if bent + removed + rerouted == 0 {
            return;
        }
    }
}
