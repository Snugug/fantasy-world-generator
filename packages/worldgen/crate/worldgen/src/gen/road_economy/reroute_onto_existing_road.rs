//! Port of packages/generator/src/road-economy/reroute-onto-existing-road.ts.

use crate::gen::road_economy::EdgeSurfacesExt;
use super::build_transport::{link_current_cost, surface_of, surface_rank, WaterLane, REDUNDANT_DETOUR_RATIO};
use super::consolidate_redundant_roads::{
    bend_lines_through_towns, consolidate_redundant_roads, median_dry_edge_km, SMALL_LOOP_EDGES,
};
use super::find_upgrade_line::{
    apply_upgrade_line, build_edge_users, edge_keys_of, find_upgrade_line, move_link, settle_surfaces, EdgeUsers,
};
use super::run_paved_step::{bordering_capital_pairs, links_by_id, without_loops};
use super::through_towns_on_the_way::{ends_joined_by_road, link_is_at_least, pop_cell};
use crate::core::{Settlement, WorldState};
use crate::gen::economy_trade::UpgradeTier;
use crate::gen::land_network::{LandNetwork, RoadSurface};
use crate::gen::min_heap::MinHeap;
use crate::gen::road_graph::{compute_dry_land_components, get_route_spatial_cache, half_edge_index, road_edge_key, RoadEdgeKey};
use rustc_hash::{FxHashMap, FxHashSet};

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
        while again {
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
                let alt_limit = fmg_js::max_n(&[REDUNDANT_DETOUR_RATIO * run_km, small_loop_km - run_km, 0.0]);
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
                fmg_js::sort::v8_sort_copy(&mut stretches, |x, y| {
                    let d = (y[1] as f64 - y[0] as f64) - (x[1] as f64 - x[0] as f64);
                    if d != 0.0 {
                        d
                    } else {
                        x[0] as f64 - y[0] as f64
                    }
                });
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

// ---------------------------------------------------------------------------
// Post roads between bordering capitals (rework E)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PostRoadStatus {
    Road,
    Water,
    Built,
    Blocked,
    NoLandPath,
}

#[derive(Clone, Debug)]
pub struct PostRoadPair {
    pub capitals: [u32; 2],
    pub status: PostRoadStatus,
    pub built_link_ids: Vec<u32>,
    pub blocked_link_ids: Vec<u32>,
}

/// True when cells a and b are joined over network edges of cart road or better.
fn joined_by_road(net: &LandNetwork, a: usize, b: usize) -> bool {
    let mut seen: FxHashSet<usize> = FxHashSet::default();
    seen.insert(a);
    let mut queue = vec![a];
    let mut q = 0;
    while q < queue.len() {
        let c = queue[q];
        q += 1;
        if c == b {
            return true;
        }
        if let Some(nbs) = net.road_graph.node_neighbors.get(&c) {
            for &nb in nbs.iter() {
                if seen.contains(&nb) || surface_of(net, c, nb) == RoadSurface::Trail {
                    continue;
                }
                seen.insert(nb);
                queue.push(nb);
            }
        }
    }
    false
}

/// Rework E, the post road (see the TS).
pub fn build_post_roads(
    state: &WorldState,
    net: &mut LandNetwork,
    lanes: &[WaterLane],
    weight_by_link: &FxHashMap<u32, f64>,
    river_threshold: f64,
) -> Vec<PostRoadPair> {
    let mut by_id: FxHashMap<u32, &Settlement> = FxHashMap::default();
    for s in &state.settlements {
        by_id.insert(s.id, s);
    }
    let land_comp = compute_dry_land_components(state);
    let mut parent: FxHashMap<i32, i32> = FxHashMap::default();
    fn find(parent: &FxHashMap<i32, i32>, mut x: i32) -> i32 {
        while parent[&x] != x {
            x = parent[&x];
        }
        x
    }
    for lane in lanes {
        for id in [lane.from_settlement_id, lane.to_settlement_id] {
            parent.entry(id).or_insert(id);
        }
        let ra = find(&parent, lane.from_settlement_id);
        let rb = find(&parent, lane.to_settlement_id);
        if ra != rb {
            parent.insert(ra.max(rb), ra.min(rb));
        }
    }
    let links = links_by_id(net);
    let mut out: Vec<PostRoadPair> = Vec::new();
    for [ida, idb] in bordering_capital_pairs(state) {
        let a = by_id[&ida];
        let b = by_id[&idb];
        if a.population <= 0.0 || b.population <= 0.0 {
            continue;
        }
        let (ca, cb) = (a.cell_id as usize, b.cell_id as usize);
        if land_comp[ca] < 0 || land_comp[ca] != land_comp[cb] {
            continue;
        }
        let mut entry = PostRoadPair {
            capitals: [ida, idb],
            status: PostRoadStatus::Road,
            built_link_ids: Vec::new(),
            blocked_link_ids: Vec::new(),
        };
        if joined_by_road(net, ca, cb) {
            out.push(entry);
            continue;
        }
        let (ia, ib) = (ida as i32, idb as i32);
        if parent.contains_key(&ia) && parent.contains_key(&ib) && find(&parent, ia) == find(&parent, ib) {
            entry.status = PostRoadStatus::Water;
            out.push(entry);
            continue;
        }
        // Cheapest path over trail-web links between the two capital cells.
        let mut adj: FxHashMap<usize, Vec<(usize, usize, f64)>> = FxHashMap::default();
        for &li in &links {
            let link = &net.links[li];
            let u = link.cells[0];
            let v = link.cells[link.cells.len() - 1];
            let cost = link_current_cost(state, net, link, river_threshold).1;
            adj.entry(u).or_default().push((v, li, cost));
            adj.entry(v).or_default().push((u, li, cost));
        }
        let mut dist: FxHashMap<usize, f64> = FxHashMap::default();
        dist.insert(ca, 0.0);
        let mut via: FxHashMap<usize, (usize, usize)> = FxHashMap::default();
        let mut heap = MinHeap::new();
        heap.push(ca as u32, 0.0);
        while heap.size() > 0 {
            let (c, key) = pop_cell(&mut heap).unwrap();
            if key > dist[&c] {
                continue;
            }
            if c == cb {
                break;
            }
            if let Some(list) = adj.get(&c) {
                for &(to, li, cost) in list {
                    let d = key + cost;
                    if d < dist.get(&to).copied().unwrap_or(f64::INFINITY) {
                        dist.insert(to, d);
                        via.insert(to, (c, li));
                        heap.push(to as u32, d);
                    }
                }
            }
        }
        if !dist.contains_key(&cb) {
            entry.status = PostRoadStatus::NoLandPath;
            out.push(entry);
            continue;
        }
        let mut path: Vec<usize> = Vec::new();
        let mut c = cb;
        while c != ca {
            let (from, li) = via[&c];
            path.push(li);
            c = from;
        }
        path.reverse();
        for li in path {
            if link_is_at_least(net, &net.links[li], RoadSurface::UnpavedRoad)
                || ends_joined_by_road(state, net, &net.links[li], RoadSurface::UnpavedRoad)
            {
                continue;
            }
            let id = net.links[li].id as u32;
            let w = fmg_js::max(1.0, weight_by_link.get(&id).copied().unwrap_or(0.0));
            let Some(line) = find_upgrade_line(state, net, li, UpgradeTier::UnpavedRoad, w, river_threshold, true) else {
                entry.blocked_link_ids.push(id);
                continue;
            };
            apply_upgrade_line(state, net, li, &line, UpgradeTier::UnpavedRoad);
            entry.built_link_ids.push(id);
        }
        entry.status = if !entry.blocked_link_ids.is_empty() { PostRoadStatus::Blocked } else { PostRoadStatus::Built };
        out.push(entry);
    }
    out
}

/// `clamp(lo, hi, x)` = `Math.min(hi, Math.max(lo, x))`.
pub fn clamp(lo: f64, hi: f64, x: f64) -> f64 {
    fmg_js::min(hi, fmg_js::max(lo, x))
}
