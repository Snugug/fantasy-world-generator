//! Fix round 2 (see the TS). Returns the number of runs given up.

use crate::gen::road_economy::EdgeSurfacesExt;
use super::surface_rank;
use super::bend_lines::bend_lines_through_towns_tracked;
use super::consolidate_redundant_roads::{
    consolidate_redundant_roads_tracked, median_dry_edge_km, SMALL_LOOP_EDGES,
};
use super::find_upgrade_line::{build_edge_users, edge_keys_of, EdgeUsers};
pub use super::post_roads::{build_post_roads, clamp, PostRoadPair};
use super::reroute_link_line::LinkLine;
use super::run_paved_step::links_by_id;
use super::settlement_cells_cache::{settlement_cells_for, SettlementCellsCache};
use super::upgrade_valid_box::{bbox_of_cells, boxes_overlap, union_box, EMPTY_BOX};
use crate::core::WorldState;
use crate::gen::land_network::{LandNetwork, RoadSurface};
use crate::gen::road_graph::{get_route_spatial_cache, half_edge_index, road_edge_key, RoadEdgeKey, RouteSpatialCache};
use rustc_hash::FxHashSet;
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;

/// Reusable stamped A* scratch and lazy road connected components for `Reroute`.
#[derive(Default)]
pub(super) struct RerouteScratch {
    pub(super) heap: crate::gen::min_heap::MinHeap,
    pub(super) best: Vec<f64>,
    pub(super) prev: Vec<u32>,
    pub(super) stamp: Vec<u32>,
    pub(super) gen: u32,
    pub(super) run_set: FxHashSet<RoadEdgeKey>,
    pub(super) comp_unpaved: Vec<u32>,
    pub(super) comp_paved: Vec<u32>,
    pub(super) comp_dirty: [bool; 2],
    pub(super) bfs: Vec<usize>,
}

thread_local! {
    static REROUTE_SCRATCH_TLS: RefCell<RerouteScratch> = RefCell::new(RerouteScratch::default());
}

pub(crate) fn clear_reroute_scratch_tls() {
    REROUTE_SCRATCH_TLS.with(|s| *s.borrow_mut() = RerouteScratch::default());
}

pub(super) fn with_reroute_scratch<R>(f: impl FnOnce(&mut RerouteScratch) -> R) -> R {
    REROUTE_SCRATCH_TLS.with(|s| f(&mut s.borrow_mut()))
}

impl RerouteScratch {
    fn prepare(&mut self, cell_count: usize) {
        if self.best.len() != cell_count {
            self.best.resize(cell_count, 0.0);
            self.prev.resize(cell_count, 0);
            self.stamp.resize(cell_count, 0);
            self.gen = 0;
            self.comp_unpaved.resize(cell_count, 0);
            self.comp_paved.resize(cell_count, 0);
        }
        self.comp_dirty = [true, true];
    }

    #[inline]
    pub(super) fn next_gen(&mut self) -> u32 {
        self.gen = self.gen.wrapping_add(1);
        if self.gen == 0 {
            self.stamp.fill(0);
            self.gen = 1;
        }
        self.gen
    }

    pub(super) fn invalidate_comps(&mut self) {
        self.comp_dirty = [true, true];
    }

    /// Returns true if `from` and `to` share a connected component of road edges with `code >= min_code`.
    pub(super) fn same_road_component(&mut self, state: &WorldState, net: &LandNetwork, min_code: u8, from: usize, to: usize) -> bool {
        let slot = usize::from(min_code >= 3);
        if self.comp_dirty[slot] {
            let comps = if slot == 0 { &mut self.comp_unpaved } else { &mut self.comp_paved };
            comps.fill(0);
            let mesh = &state.mesh;
            let edge_he = &net.road_graph.edge_by_half_edge;
            let mut next_id = 0u32;
            for &node in net.road_graph.node_neighbors.keys() {
                if comps[node] != 0 {
                    continue;
                }
                let (s, e) = (mesh.cell_neighbor_offsets[node] as usize, mesh.cell_neighbor_offsets[node + 1] as usize);
                if !(s..e).any(|he| edge_he[he] && net.surface_of_edge.code_of_he(he) >= min_code) {
                    continue;
                }
                next_id += 1;
                comps[node] = next_id;
                self.bfs.clear();
                self.bfs.push(node);
                let mut head = 0usize;
                while head < self.bfs.len() {
                    let c = self.bfs[head];
                    head += 1;
                    let (cs, ce) = (mesh.cell_neighbor_offsets[c] as usize, mesh.cell_neighbor_offsets[c + 1] as usize);
                    for he in cs..ce {
                        if !edge_he[he] || net.surface_of_edge.code_of_he(he) < min_code {
                            continue;
                        }
                        let nb = mesh.cell_neighbor_ids[he] as usize;
                        if comps[nb] == 0 {
                            comps[nb] = next_id;
                            self.bfs.push(nb);
                        }
                    }
                }
            }
            self.comp_dirty[slot] = false;
        }
        let comps = if slot == 0 { &self.comp_unpaved } else { &self.comp_paved };
        let cf = comps[from];
        cf != 0 && cf == comps[to]
    }
}

/// What the pass reads from the world for every link.
pub(super) struct Reroute<'a> {
    pub(super) state: &'a WorldState,
    pub(super) spatial: Arc<RouteSpatialCache>,
    pub(super) sett: Rc<SettlementCellsCache>,
    pub(super) small_loop_km: f64,
}

impl Reroute<'_> {
    pub(super) fn km(&self, u: usize, v: usize) -> f64 {
        self.spatial.half_edge_dist_meters[half_edge_index(self.state, u, v)] as f64 / 1000.0
    }

    /// Moves link `li` off runs of road only it uses, one run at a time, until none can go.
    /// Returns `(runs_moved, dirty_box_or_visited_box)`.
    fn reroute_link(&self, net: &mut LandNetwork, users: &mut EdgeUsers, li: usize) -> (u32, [f64; 4]) {
        let mut moved = 0u32;
        let mut tracked_box = bbox_of_cells(self.state, &net.links[li].cells);
        let mut again = true;
        let mut guard = 0usize;
        while again && guard < 64 {
            guard += 1;
            again = self.give_up_one_run(net, users, li, &mut tracked_box);
            if again {
                moved += 1;
            }
        }
        (moved, tracked_box)
    }

    /// Gives up the first run of road only link `li` uses (or a trail run paralleling a road)
    /// that other road can stand in for. True when a run was given up.
    fn give_up_one_run(&self, net: &mut LandNetwork, users: &mut EdgeUsers, li: usize, tracked_box: &mut [f64; 4]) -> bool {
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
            if self.try_runs_matching(net, users, &line, true, tracked_box, |n, u, key| {
                u.users_of[key].len() == 1 && n.surface_of_edge.surface(key).unwrap_or(RoadSurface::Trail) != RoadSurface::Trail
            }) {
                return true;
            }
            return self.try_runs_matching(net, users, &line, true, tracked_box, |n, _, key| {
                n.surface_of_edge.surface(key).unwrap_or(RoadSurface::Trail) == RoadSurface::Trail
            });
        }
        self.try_runs_matching(net, users, &line, false, tracked_box, |_, u, key| u.users_of[key].len() == 1)
    }

    /// Scans maximal contiguous runs satisfying `pred` and attempts to reroute each onto existing road.
    fn try_runs_matching(
        &self,
        net: &mut LandNetwork,
        users: &mut EdgeUsers,
        line: &LinkLine<'_>,
        junctions_only: bool,
        tracked_box: &mut [f64; 4],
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
                if line.try_stretch(net, users, i, j - 1, tracked_box) {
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
    let mut users = build_edge_users(net);
    reroute_onto_existing_road_tracked(state, net, &mut users, None, None).0
}

/// `users` must hold the links using each edge of `net` (see `build_edge_users`); it is kept in step.
fn reroute_onto_existing_road_tracked(
    state: &WorldState,
    net: &mut LandNetwork,
    users: &mut EdgeUsers,
    mut prev_boxes: Option<&mut [([f64; 4], bool)]>,
    dirty: Option<[f64; 4]>,
) -> (u32, [f64; 4]) {
    with_reroute_scratch(|sc| sc.prepare(state.mesh.cell_count as usize));
    let pass = Reroute {
        state,
        spatial: get_route_spatial_cache(state),
        sett: settlement_cells_for(state),
        small_loop_km: SMALL_LOOP_EDGES * median_dry_edge_km(state),
    };
    let mut moved = 0u32;
    let mut round_dirty = EMPTY_BOX;
    for li in links_by_id(net) {
        if let (Some(pb), Some(d)) = (prev_boxes.as_deref(), dirty) {
            if pb[li].1 && !boxes_overlap(pb[li].0, d) && !boxes_overlap(pb[li].0, round_dirty) {
                continue;
            }
        }
        let (m, tbox) = pass.reroute_link(net, users, li);
        moved += m;
        if m > 0 {
            round_dirty = union_box(round_dirty, tbox);
        }
        if let Some(pb) = prev_boxes.as_deref_mut() {
            pb[li] = (tbox, m == 0);
        }
    }
    (moved, round_dirty)
}

/// Bends lines through towns, gives up redundant stretches and moves links onto existing road, in
/// turn, until none of them changes anything (at most 8 rounds).
///
/// `users` must hold the links using each edge of `net` (see `build_edge_users`). Every pass moves
/// links through `move_link` only, which keeps it equal to a fresh `build_edge_users(net)` as a
/// map from edge to set of link ids, and the passes read it only as such sets (sizes, membership,
/// lowest id), so one index serves all the rounds.
pub fn tidy_roads(state: &WorldState, net: &mut LandNetwork, users: &mut EdgeUsers, river_threshold: f64) {
    let n_links = net.links.len();
    let mut bend_cache: Vec<([f64; 4], bool)> = vec![(EMPTY_BOX, false); n_links];
    let mut consol_cache: Vec<([f64; 4], bool)> = vec![(EMPTY_BOX, false); n_links];
    let mut reroute_cache: Vec<([f64; 4], bool)> = vec![(EMPTY_BOX, false); n_links];
    let mut since_bend: Option<[f64; 4]> = None;
    let mut since_consol: Option<[f64; 4]> = None;
    let mut since_reroute: Option<[f64; 4]> = None;
    for _round in 0..8 {
        let (bent, bend_dirty) =
            bend_lines_through_towns_tracked(state, net, river_threshold, users, Some(&mut bend_cache), since_bend);
        let consol_in = since_consol.map(|d| union_box(d, bend_dirty));
        let (removed, consol_dirty) =
            consolidate_redundant_roads_tracked(state, net, river_threshold, users, Some(&mut consol_cache), consol_in);
        let reroute_in = since_reroute.map(|d| union_box(d, union_box(bend_dirty, consol_dirty)));
        let (rerouted, round_dirty) = reroute_onto_existing_road_tracked(state, net, users, Some(&mut reroute_cache), reroute_in);
        since_bend = Some(union_box(consol_dirty, round_dirty));
        since_consol = Some(round_dirty);
        since_reroute = Some(round_dirty);
        if bent + removed + rerouted == 0 {
            break;
        }
    }
}
