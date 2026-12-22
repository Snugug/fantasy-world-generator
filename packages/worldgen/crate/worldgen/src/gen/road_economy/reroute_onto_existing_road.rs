//! Fix round 2 (see the TS). Returns the number of runs given up.

use crate::gen::road_economy::EdgeSurfacesExt;
use super::surface_rank;
use super::consolidate_redundant_roads::{
    bend_lines_through_towns, consolidate_redundant_roads, median_dry_edge_km, SMALL_LOOP_EDGES,
};
use super::find_upgrade_line::{build_edge_users, edge_keys_of, EdgeUsers};
pub use super::post_roads::{build_post_roads, clamp, PostRoadPair};
use super::reroute_link_line::LinkLine;
use super::run_paved_step::links_by_id;
use crate::core::WorldState;
use crate::gen::land_network::{LandNetwork, RoadSurface};
use crate::gen::road_graph::{get_route_spatial_cache, half_edge_index, road_edge_key, RoadEdgeKey, RouteSpatialCache};
use rustc_hash::FxHashSet;
use std::rc::Rc;

/// What the pass reads from the world for every link.
pub(super) struct Reroute<'a> {
    pub(super) state: &'a WorldState,
    pub(super) spatial: Rc<RouteSpatialCache>,
    pub(super) settlement_cells: FxHashSet<usize>,
    pub(super) small_loop_km: f64,
    pub(super) heap: std::cell::RefCell<crate::gen::min_heap::MinHeap>,
}

impl Reroute<'_> {
    pub(super) fn km(&self, u: usize, v: usize) -> f64 {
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

    /// Gives up the first run of road only link `li` uses (or a trail run paralleling a road)
    /// that other road can stand in for. True when a run was given up.
    fn give_up_one_run(&self, net: &mut LandNetwork, users: &mut EdgeUsers, li: usize) -> bool {
        let raw_cells = &net.links[li].cells;
        let mut tier = RoadSurface::PavedRoad;
        for k in 0..raw_cells.len().saturating_sub(1) {
            let key = road_edge_key(raw_cells[k], raw_cells[k + 1]);
            if net.pinned_edges.contains(&key) {
                return false;
            }
            let sf = net.surface_of_edge.surface(&key).unwrap_or(RoadSurface::Trail);
            if surface_rank(sf) < surface_rank(tier) {
                tier = sf;
            }
        }
        if tier == RoadSurface::Trail && !has_two_road_junctions(net, raw_cells) {
            return false;
        }
        let cells = raw_cells.to_vec();
        let keys: Vec<RoadEdgeKey> = edge_keys_of(&cells);
        let mut prefix_km = Vec::with_capacity(cells.len());
        prefix_km.push(0.0);
        let mut line_km = 0.0;
        for k in 0..cells.len() - 1 {
            line_km += self.km(cells[k], cells[k + 1]);
            prefix_km.push(line_km);
        }
        let line = LinkLine { pass: self, li, link_id: net.links[li].id as u32, cells: &cells, keys: &keys, prefix_km: &prefix_km, tier, line_km };

        if tier == RoadSurface::Trail {
            if self.try_runs_matching(net, users, &line, true, |n, u, key| {
                u.users_of[key].len() == 1 && n.surface_of_edge.surface(key).unwrap_or(RoadSurface::Trail) != RoadSurface::Trail
            }) {
                return true;
            }
            return self.try_runs_matching(net, users, &line, true, |n, _, key| {
                n.surface_of_edge.surface(key).unwrap_or(RoadSurface::Trail) == RoadSurface::Trail
            });
        }
        self.try_runs_matching(net, users, &line, false, |_, u, key| u.users_of[key].len() == 1)
    }

    /// Scans maximal contiguous runs satisfying `pred` and attempts to reroute each onto existing road.
    fn try_runs_matching(
        &self,
        net: &mut LandNetwork,
        users: &mut EdgeUsers,
        line: &LinkLine<'_>,
        junctions_only: bool,
        pred: impl Fn(&LandNetwork, &EdgeUsers, &RoadEdgeKey) -> bool,
    ) -> bool {
        let mut k = 0usize;
        while k < line.keys.len() {
            if !pred(net, users, &line.keys[k]) {
                k += 1;
                continue;
            }
            let mut e = k;
            while e + 1 < line.keys.len() && pred(net, users, &line.keys[e + 1]) {
                e += 1;
            }
            let (run_start, run_end) = (k, e + 1);
            k = e + 1;
            for [i, j] in line.stretches_of_run(net, run_start, run_end, junctions_only) {
                if line.try_stretch(net, users, i, j - 1) {
                    return true;
                }
            }
        }
        false
    }
}

/// True when at least two cells along `cells` touch a cart-or-better road edge.
fn has_two_road_junctions(net: &LandNetwork, cells: &[usize]) -> bool {
    let mut count = 0usize;
    for &c in cells {
        if let Some(nbs) = net.road_graph.node_neighbors.get(&c) {
            if nbs.iter().any(|&nb| {
                net.surface_of_edge.surface(&road_edge_key(c, nb)).unwrap_or(RoadSurface::Trail) != RoadSurface::Trail
            }) {
                count += 1;
                if count >= 2 {
                    return true;
                }
            }
        }
    }
    false
}

/// Fix round 2 (see the TS). Returns the number of runs given up.
pub fn reroute_onto_existing_road(state: &WorldState, net: &mut LandNetwork) -> u32 {
    let pass = Reroute {
        state,
        spatial: get_route_spatial_cache(state),
        settlement_cells: state.settlements.iter().map(|s| s.cell_id as usize).collect(),
        small_loop_km: SMALL_LOOP_EDGES * median_dry_edge_km(state),
        heap: std::cell::RefCell::new(crate::gen::min_heap::MinHeap::new()),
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
            break;
        }
    }
}
