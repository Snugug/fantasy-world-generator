//! Port of packages/generator/src/road-economy/reroute-onto-existing-road.ts.

use crate::gen::road_economy::EdgeSurfacesExt;
use super::{surface_rank, REDUNDANT_DETOUR_RATIO};
use super::consolidate_redundant_roads::{
    bend_lines_through_towns, consolidate_redundant_roads, median_dry_edge_km, trace_back, SMALL_LOOP_EDGES,
};
use super::find_upgrade_line::{build_edge_users, edge_keys_of, move_link, settle_surfaces, EdgeUsers};
pub use super::post_roads::{build_post_roads, clamp, PostRoadPair};
use super::run_paved_step::{links_by_id, without_loops};
use super::through_towns_on_the_way::pop_cell;
use crate::core::WorldState;
use crate::gen::land_network::{LandNetwork, RoadSurface};
use crate::gen::min_heap::MinHeap;
use crate::gen::road_graph::{get_route_spatial_cache, half_edge_index, road_edge_key, RoadEdgeKey, RouteSpatialCache};
use rustc_hash::FxHashSet;
use std::rc::Rc;

/// What the pass reads from the world for every link.
struct Reroute<'a> {
    state: &'a WorldState,
    spatial: Rc<RouteSpatialCache>,
    settlement_cells: FxHashSet<usize>,
    small_loop_km: f64,
}

impl Reroute<'_> {
    fn km(&self, u: usize, v: usize) -> f64 {
        self.spatial.half_edge_dist_meters[half_edge_index(self.state, u, v)] as f64 / 1000.0
    }

    /// Moves link `li` off runs of road only it uses, one run at a time, until none can go.
    /// Returns the number of runs given up.
    fn reroute_link(&self, net: &mut LandNetwork, users: &mut EdgeUsers, li: usize) -> u32 {
        let mut moved = 0u32;
        let mut again = true;
        let mut guard = 0usize;
        while again && guard < 64 {
            guard += 1;
            again = self.give_up_one_run(net, users, li);
            if again {
                moved += 1;
            }
        }
        moved
    }

    /// Gives up the first run of road only link `li` uses that other road can stand in for.
    /// True when a run was given up.
    fn give_up_one_run(&self, net: &mut LandNetwork, users: &mut EdgeUsers, li: usize) -> bool {
        let cells = net.links[li].cells.clone();
        let keys: Vec<RoadEdgeKey> = edge_keys_of(&cells);
        if keys.iter().any(|key| net.pinned_edges.contains(key)) {
            return false;
        }
        let mut tier = RoadSurface::PavedRoad;
        for key in &keys {
            let sf = net.surface_of_edge.surface(key).unwrap_or(RoadSurface::Trail);
            if surface_rank(sf) < surface_rank(tier) {
                tier = sf;
            }
        }
        if tier == RoadSurface::Trail {
            return false;
        }
        let mut line_km = 0.0;
        for k in 0..cells.len() - 1 {
            line_km += self.km(cells[k], cells[k + 1]);
        }
        let line = LinkLine { pass: self, li, link_id: net.links[li].id as u32, cells: &cells, keys: &keys, tier, line_km };

        // Maximal runs of edges only this link uses.
        let mut k = 0usize;
        while k < keys.len() {
            if users.users_of[&keys[k]].len() != 1 {
                k += 1;
                continue;
            }
            let mut e = k;
            while e + 1 < keys.len() && users.users_of[&keys[e + 1]].len() == 1 {
                e += 1;
            }
            let run_start = k;
            let run_end = e + 1;
            k = e + 1;
            for [i, j] in line.stretches_of_run(net, run_start, run_end) {
                if line.try_stretch(net, users, i, j - 1) {
                    return true;
                }
            }
        }
        false
    }
}

/// One link's line as the pass looks at it: its cells and edge keys, its lowest surface `tier`
/// and its length.
struct LinkLine<'a> {
    pass: &'a Reroute<'a>,
    li: usize,
    link_id: u32,
    cells: &'a [usize],
    keys: &'a [RoadEdgeKey],
    tier: RoadSurface,
    line_km: f64,
}

impl LinkLine<'_> {
    /// The stretches `[i, j]` (cell positions) of the run of cells `run_start..=run_end` that
    /// start and end at the run's ends or at junctions with other road: longest first.
    fn stretches_of_run(&self, net: &LandNetwork, run_start: usize, run_end: usize) -> Vec<[usize; 2]> {
        let (cells, tier) = (self.cells, self.tier);
        let run_keys: FxHashSet<RoadEdgeKey> = self.keys[run_start..run_end].iter().copied().collect();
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
        stretches.sort_by_key(|s| (std::cmp::Reverse(s[1] - s[0]), s[0]));
        stretches
    }

    /// The shortest way from `from` to `to`, of at most `limit` km, over road of the line's
    /// tier or better that is not the run's own.
    fn alternative_road(&self, net: &LandNetwork, run_keys: &FxHashSet<RoadEdgeKey>, (from, to): (usize, usize), limit: f64) -> Option<Vec<usize>> {
        let tier = self.tier;
        crate::dense::with_f64_map(|best| {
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
                        let d = key + self.pass.km(c, nb);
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
                Some(trace_back(prev, from, to))
            })
        })
    }

    /// True when giving up edges `start..=e` would leave a settlement on them, not among the
    /// cells `kept`, with no road of the line's tier that another link uses.
    fn strands_a_town(&self, net: &LandNetwork, users: &EdgeUsers, run_keys: &FxHashSet<RoadEdgeKey>, kept: &FxHashSet<usize>, (start, e): (usize, usize)) -> bool {
        let (tier, link_id) = (self.tier, self.link_id);
        self.cells[start + 1..e + 1].iter().any(|&town| {
            if !self.pass.settlement_cells.contains(&town) || kept.contains(&town) {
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
        })
    }

    /// tryStretch(start, e): give up edges start..=e of the line for other road, if allowed.
    fn try_stretch(&self, net: &mut LandNetwork, users: &mut EdgeUsers, start: usize, e: usize) -> bool {
        let (cells, keys) = (self.cells, self.keys);
        let run_keys: FxHashSet<RoadEdgeKey> = keys[start..=e].iter().copied().collect();
        let from = cells[start];
        let to = cells[e + 1];
        let mut run_km = 0.0;
        for q in start..=e {
            run_km += self.pass.km(cells[q], cells[q + 1]);
        }
        let alt_limit = [REDUNDANT_DETOUR_RATIO * run_km, self.pass.small_loop_km - run_km, 0.0].iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let limit = alt_limit * (1.0 + 1e-12);
        if !(limit > 0.0) || from == to {
            return false;
        }
        let Some(alt) = self.alternative_road(net, &run_keys, (from, to), limit) else { return false };
        let mut joined: Vec<usize> = cells[..start].to_vec();
        joined.extend_from_slice(&alt);
        joined.extend_from_slice(&cells[e + 2..]);
        let next = without_loops(&joined);
        let mut next_km = 0.0;
        for q in 0..next.len() - 1 {
            next_km += self.pass.km(next[q], next[q + 1]);
        }
        if next_km > REDUNDANT_DETOUR_RATIO * self.line_km * (1.0 + 1e-12) {
            return false;
        }
        let kept: FxHashSet<usize> = next.iter().copied().collect();
        let stranded = self.strands_a_town(net, users, &run_keys, &kept, (start, e));
        if stranded || next[0] != cells[0] || next[next.len() - 1] != cells[cells.len() - 1] {
            return false;
        }
        move_link(users, net, self.li, next);
        settle_surfaces(net, keys, Some(users));
        true
    }
}

/// Fix round 2 (see the TS). Returns the number of runs given up.
pub fn reroute_onto_existing_road(state: &WorldState, net: &mut LandNetwork) -> u32 {
    let pass = Reroute {
        state,
        spatial: get_route_spatial_cache(state),
        settlement_cells: state.settlements.iter().map(|s| s.cell_id as usize).collect(),
        small_loop_km: SMALL_LOOP_EDGES * median_dry_edge_km(state),
    };
    let mut moved = 0u32;
    let mut users: EdgeUsers = build_edge_users(net);
    for li in links_by_id(net) {
        moved += pass.reroute_link(net, &mut users, li);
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
