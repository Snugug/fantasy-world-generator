//! Port of packages/generator/src/road-economy/consolidate-redundant-roads.ts.

use crate::gen::road_economy::EdgeSurfacesExt;
use super::build_transport::{surface_of, surface_rank, REDUNDANT_DETOUR_RATIO};
use super::find_upgrade_line::{build_edge_users, edge_keys_of, move_link, settle_surfaces, EdgeUsers};
use super::run_paved_step::{links_by_id, without_loops};
use super::through_towns_on_the_way::{mesh_step, pop_cell, through_towns_on_the_way};
use crate::core::WorldState;
use crate::gen::land_network::{build_cost, LandNetwork, RoadSurface};
use crate::gen::min_heap::MinHeap;
use crate::gen::road_graph::{
    get_route_spatial_cache, half_edge_index, is_dry_land_cell, road_edge_key, RoadEdgeKey, RouteSpatialCache,
};
use rustc_hash::FxHashSet;
use std::cell::RefCell;
use std::rc::{Rc, Weak};

/// A planned move of a link onto other road: link index and its new cells.
struct Move {
    link_idx: usize,
    cells: Vec<usize>,
}

/// Fix round 1, rule 1 after the fact (see the TS). Returns the number of stretches given up.
pub fn consolidate_redundant_roads(state: &WorldState, net: &mut LandNetwork, river_threshold: f64) -> u32 {
    let spatial = get_route_spatial_cache(state);
    let dist = &spatial.half_edge_dist_meters;
    let settlement_cells: FxHashSet<usize> = state.settlements.iter().map(|s| s.cell_id as usize).collect();
    let km = |u: usize, v: usize| -> f64 { dist[half_edge_index(state, u, v)] as f64 / 1000.0 };
    let mut removed = 0u32;
    let mut users: EdgeUsers = build_edge_users(net);
    let mut changed = true;
    while changed {
        changed = false;
        for li in links_by_id(net) {
            let cells = net.links[li].cells.clone();
            let cell_keys = edge_keys_of(&cells);
            let lowest_user = |users: &EdgeUsers, key: &RoadEdgeKey| -> f64 {
                let mut low = f64::INFINITY;
                for &id in &users.users_of[key] {
                    if (id as f64) < low {
                        low = id as f64;
                    }
                }
                low
            };
            let mut start = 0usize;
            let mut k = 1usize;
            while k < cells.len() && !changed {
                let is_break = k == 0
                    || k == cells.len() - 1
                    || settlement_cells.contains(&cells[k])
                    || {
                        let before = &cell_keys[k - 1];
                        let after = &cell_keys[k];
                        net.surface_of_edge.surface(before).unwrap_or(RoadSurface::Trail)
                            != net.surface_of_edge.surface(after).unwrap_or(RoadSurface::Trail)
                            || lowest_user(&users, before) != lowest_user(&users, after)
                    };
                if !is_break {
                    k += 1;
                    continue;
                }
                let a = start;
                start = k;
                let stretch: Vec<usize> = cells[a..=k].to_vec();
                k += 1;
                let keys: Vec<RoadEdgeKey> = edge_keys_of(&stretch);
                let surface = net.surface_of_edge.surface(&keys[0]).unwrap_or(RoadSurface::Trail);
                if surface == RoadSurface::Trail {
                    continue;
                }
                if keys.iter().any(|key| net.pinned_edges.contains(key)) {
                    continue;
                }
                let mut len = 0.0;
                for j in 0..stretch.len() - 1 {
                    len += km(stretch[j], stretch[j + 1]);
                }
                let own: FxHashSet<RoadEdgeKey> = keys.iter().copied().collect();
                let from = stretch[0];
                let to = stretch[stretch.len() - 1];
                if from == to {
                    continue;
                }
                let limit = REDUNDANT_DETOUR_RATIO * len * (1.0 + 1e-12);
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
                                let sf = net.surface_of_edge.surface(&ek).unwrap_or(RoadSurface::Trail);
                                if own.contains(&ek) || sf == RoadSurface::Trail || net.pinned_edges.contains(&ek) {
                                    continue;
                                }
                                if surface_rank(sf) < surface_rank(surface)
                                    && !build_cost(state, c, nb, half_edge_index(state, c, nb), surface, river_threshold).is_finite()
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
                let Some(alt) = alt else { continue };
                let on_alt: FxHashSet<usize> = alt.iter().copied().collect();
                let mesh = &state.mesh;
                let skirts = alt[1..alt.len() - 1].iter().any(|&c| {
                    for q in mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize {
                        let nb = mesh.cell_neighbor_ids[q] as usize;
                        if settlement_cells.contains(&nb) && !on_alt.contains(&nb) {
                            return true;
                        }
                    }
                    false
                });
                if skirts {
                    continue;
                }
                let net_r: &LandNetwork = net;
                let spur_stays = |town: usize, except: u32| -> bool {
                    let Some(nbs) = net_r.road_graph.node_neighbors.get(&town) else { return false };
                    for &nb in nbs.iter() {
                        let ek = road_edge_key(town, nb);
                        if own.contains(&ek)
                            || surface_rank(net_r.surface_of_edge.surface(&ek).unwrap_or(RoadSurface::Trail)) < surface_rank(surface)
                        {
                            continue;
                        }
                        if let Some(u) = users.users_of.get(&ek) {
                            if u.iter().any(|&id| id != except) {
                                return true;
                            }
                        }
                    }
                    false
                };
                let all_paved = |line: &[usize]| -> bool {
                    (1..line.len()).all(|q| {
                        let c = line[q];
                        let ek = road_edge_key(line[q - 1], c);
                        (if own.contains(&ek) { surface } else { surface_of(net_r, line[q - 1], c) }) == RoadSurface::PavedRoad
                            || (alt.contains(&line[q - 1]) && alt.contains(&c) && surface == RoadSurface::PavedRoad)
                    })
                };
                let passes_next = |line: &[usize], town: usize| -> bool {
                    line.len() >= 2 && line[1..line.len() - 1].iter().any(|&c| mesh_step(state, c, town) >= 0)
                };
                let plan_moves = |give: &[usize], take: &[usize]| -> Option<Vec<Move>> {
                    let give_keys = edge_keys_of(give);
                    let us = users.users_of.get(&give_keys[0])?;
                    let mut whole: Vec<u32> = us
                        .iter()
                        .copied()
                        .filter(|id| give_keys.iter().all(|key| users.users_of.get(key).is_some_and(|s| s.contains(id))))
                        .collect();
                    if whole.is_empty() {
                        return None;
                    }
                    let mut out: Vec<Move> = Vec::new();
                    fmg_js::sort::v8_sort_copy(&mut whole, |x, y| x as f64 - y as f64);
                    for id in whole {
                        let ui = users.link_by_id[&id];
                        let user_cells = &net_r.links[ui].cells;
                        let i = user_cells.iter().position(|&c| c == give[0]);
                        let j = user_cells.iter().position(|&c| c == give[give.len() - 1]);
                        let (Some(i), Some(j)) = (i, j) else { return None };
                        if (i as i64 - j as i64).unsigned_abs() as usize != give.len() - 1 {
                            return None;
                        }
                        let lo = i.min(j);
                        let hi = i.max(j);
                        let middle: Vec<usize> = if i < j { take.to_vec() } else { take.iter().rev().copied().collect() };
                        let mut joined: Vec<usize> = user_cells[..lo].to_vec();
                        joined.extend_from_slice(&middle);
                        joined.extend_from_slice(&user_cells[hi + 1..]);
                        let moved = without_loops(&joined);
                        let kept: FxHashSet<usize> = moved.iter().copied().collect();
                        let dropped: Vec<usize> =
                            user_cells.iter().copied().filter(|c| settlement_cells.contains(c) && !kept.contains(c)).collect();
                        if dropped
                            .iter()
                            .any(|&town| !spur_stays(town, id) || (all_paved(&moved) && passes_next(&moved, town)))
                        {
                            return None;
                        }
                        out.push(Move { link_idx: ui, cells: moved });
                    }
                    Some(out)
                };
                let mut moves = plan_moves(&stretch, &alt);
                let mut take: &[usize] = &alt;
                let mut give: Vec<RoadEdgeKey> = keys.clone();
                if moves.is_none() {
                    let alt_keys = edge_keys_of(&alt);
                    let same_surface = alt_keys
                        .iter()
                        .all(|key| net_r.surface_of_edge.surface(key) == Some(surface) && !net_r.pinned_edges.contains(key));
                    let reverse = if same_surface { plan_moves(&alt, &stretch) } else { None };
                    if reverse.is_none() {
                        continue;
                    }
                    moves = reverse;
                    take = &stretch;
                    give = alt_keys;
                }
                let moves = moves.unwrap();
                let take: Vec<usize> = take.to_vec();
                for q in 0..take.len() - 1 {
                    let ek = road_edge_key(take[q], take[q + 1]);
                    if surface_rank(net.surface_of_edge.surface(&ek).unwrap_or(RoadSurface::Trail)) < surface_rank(surface) {
                        net.surface_of_edge.set(ek, surface);
                    }
                }
                // `before`: a Set of keys (insertion order kept for settleSurfaces' `wanted`).
                let mut before: Vec<RoadEdgeKey> = Vec::new();
                let mut before_seen: FxHashSet<RoadEdgeKey> = FxHashSet::default();
                for key in give {
                    if before_seen.insert(key) {
                        before.push(key);
                    }
                }
                for m in moves {
                    for key in edge_keys_of(&net.links[m.link_idx].cells) {
                        if before_seen.insert(key) {
                            before.push(key);
                        }
                    }
                    move_link(&mut users, net, m.link_idx, m.cells);
                }
                settle_surfaces(net, &before, Some(&users));
                removed += 1;
                changed = true;
            }
            if changed {
                break;
            }
        }
    }
    removed
}

/// Fix round 1, rule 2 after the fact (see the TS). Returns the number of lines bent.
pub fn bend_lines_through_towns(state: &WorldState, net: &mut LandNetwork, river_threshold: f64) -> u32 {
    let settlement_cells: FxHashSet<usize> = state.settlements.iter().map(|s| s.cell_id as usize).collect();
    let mut bent = 0u32;
    for li in links_by_id(net) {
        let mut link_tier = RoadSurface::PavedRoad;
        {
            let link = &net.links[li];
            for k in 0..link.cells.len() - 1 {
                let sf = net
                    .surface_of_edge
                    .surface(&road_edge_key(link.cells[k], link.cells[k + 1]))
                    .unwrap_or(RoadSurface::Trail);
                if surface_rank(sf) < surface_rank(link_tier) {
                    link_tier = sf;
                }
            }
        }
        if link_tier == RoadSurface::Trail {
            continue;
        }
        let window_tier = |net: &LandNetwork, p: &[usize], a: usize, b: usize| -> Option<RoadSurface> {
            let mut t = link_tier;
            for k in a..b {
                let key = road_edge_key(p[k], p[k + 1]);
                if net.pinned_edges.contains(&key) {
                    return None;
                }
                let sf = net.surface_of_edge.surface(&key).unwrap_or(RoadSurface::Trail);
                if surface_rank(sf) < surface_rank(t) {
                    t = sf;
                }
            }
            if t == RoadSurface::Trail {
                None
            } else {
                Some(t)
            }
        };
        let link_cells = net.links[li].cells.clone();
        let (cells, raised) = through_towns_on_the_way(
            state,
            net,
            &link_cells,
            &settlement_cells,
            &|net, u, v, i, t| {
                t != RoadSurface::Trail
                    && (surface_rank(surface_of(net, u, v)) >= surface_rank(t)
                        || build_cost(state, u, v, i, t, river_threshold).is_finite())
            },
            &window_tier,
        );
        if raised.is_empty() {
            continue;
        }
        net.road_graph.add_path(state, &cells);
        for (&key, &t) in &raised {
            if surface_rank(net.surface_of_edge.surface(&key).unwrap_or(RoadSurface::Trail)) < surface_rank(t) {
                net.surface_of_edge.set(key, t);
            }
        }
        let before = std::mem::replace(&mut net.links[li].cells, cells);
        let keys = edge_keys_of(&before);
        settle_surfaces(net, &keys, None);
        bent += 1;
    }
    bent
}

pub const SMALL_LOOP_EDGES: f64 = 7.0;

thread_local! {
    static MEDIAN_EDGE_KM: RefCell<Option<(Weak<RouteSpatialCache>, f64)>> = const { RefCell::new(None) };
}

/// Median length (km) of a half-edge between two dry land cells (memoised per spatial cache).
pub fn median_dry_edge_km(state: &WorldState) -> f64 {
    let spatial = get_route_spatial_cache(state);
    // Keyed by the cache object (a held Weak keeps its address from being reused), as the TS WeakMap.
    let hit = MEDIAN_EDGE_KM.with(|c| {
        c.borrow().as_ref().filter(|(w, _)| std::ptr::eq(w.as_ptr(), Rc::as_ptr(&spatial))).map(|(_, km)| *km)
    });
    if let Some(km) = hit {
        return km;
    }
    let mesh = &state.mesh;
    let mut all: Vec<f64> = Vec::new();
    for u in 0..mesh.cell_count as usize {
        if !is_dry_land_cell(state, u) {
            continue;
        }
        for i in mesh.cell_neighbor_offsets[u] as usize..mesh.cell_neighbor_offsets[u + 1] as usize {
            if is_dry_land_cell(state, mesh.cell_neighbor_ids[i] as usize) {
                all.push(spatial.half_edge_dist_meters[i] as f64);
            }
        }
    }
    fmg_js::sort::v8_sort_copy(&mut all, |x, y| x - y);
    let km = if all.is_empty() { 0.0 } else { all[all.len() >> 1] / 1000.0 };
    MEDIAN_EDGE_KM.with(|c| *c.borrow_mut() = Some((Rc::downgrade(&spatial), km)));
    km
}
