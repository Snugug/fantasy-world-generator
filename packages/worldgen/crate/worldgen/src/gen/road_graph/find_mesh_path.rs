//! Find mesh path (`FindMeshPathOpts`, `find_mesh_path`, `collect_settlement_hinterland`) for road graph.

use super::compute_delaunay_and_urquhart_edges::PlanarRoadGraphState;
use super::get_route_spatial_cache::{create_route_search_scratch, get_route_spatial_cache, is_dry_land_cell, RouteSearchScratch, RouteSpatialCache, DEG_TO_RAD};
use super::smooth_single_road_chain_coords::{has_dry_cell_crossing, MeshPathResult, SettlementByCell};
use crate::core::WorldState;
use crate::core::geo::haversine_meters;
use crate::indexed_heap::OpenSet;
use crate::gen::voronoi_geom::get_shared_voronoi_edge;
use std::collections::BTreeSet;

/// `findMeshPath`'s `opts`.
pub struct FindMeshPathOpts<'s> {
    pub min_cost_per_meter: f64,
    pub max_raw_meters: Option<f64>,
    pub max_cost: Option<f64>,
    pub scratch: Option<&'s mut RouteSearchScratch>,
}

/// One A* search over dry cells toward `goal_cell`: the scratch arrays it writes (entries stamped
/// with its `gen`), its budgets, and what a step costs.
struct MeshSearch<'a, F: FnMut(usize, usize, usize) -> f64> {
    state: &'a WorldState,
    spatial: &'a RouteSpatialCache,
    road_graph: &'a PlanarRoadGraphState,
    edge_cost: F,
    no_settlements: SettlementByCell<'a>,
    goal_cell: usize,
    goal_lon: f64,
    goal_lat: f64,
    heuristic_factor: f64,
    max_raw_meters: f64,
    max_cost: f64,
    gen: u32,
    g_score: &'a mut [f64],
    raw_meters: &'a mut [f64],
    came_from: &'a mut [i32],
    closed: &'a mut [u8],
    stamp: &'a mut [u32],
    /// The straight way on from each cell to the goal, where `to_goal_stamp` is `gen`.
    to_goal: &'a mut [f64],
    to_goal_stamp: &'a mut [u32],
}

impl<F: FnMut(usize, usize, usize) -> f64> MeshSearch<'_, F> {
    /// The path of cells that reached the goal at cost `cur_g`.
    fn path_to_goal(&self, cur_g: f64) -> MeshPathResult {
        let goal_cell = self.goal_cell;
        let mut path = vec![goal_cell];
        let mut step = goal_cell;
        while self.came_from[step] != -1 {
            step = self.came_from[step] as usize;
            path.push(step);
        }
        path.reverse();
        MeshPathResult { path, cost: cur_g, raw_meters: self.raw_meters[goal_cell] }
    }

    /// Whether the step over half-edge `i` from `cur` to `nb` stays on dry land (remembered per
    /// half-edge in the road graph) and crosses no existing road.
    fn can_step(&self, cur: usize, nb: usize, i: usize) -> bool {
        let (state, road_graph) = (self.state, self.road_graph);
        if !is_dry_land_cell(state, nb) {
            return false;
        }
        let mut dc = road_graph.dry_half_edge[i].get();
        if dc == 0 {
            dc = if has_dry_cell_crossing(state, cur, nb, &self.no_settlements) { 1 } else { -1 };
            road_graph.dry_half_edge[i].set(dc);
        }
        if dc < 0 {
            return false;
        }
        !road_graph.would_cross_existing_at(cur, nb, i)
    }

    /// Whether a path of `tentative_raw` meters to `nb` could still reach the goal within
    /// `max_raw_meters`.
    fn within_raw_budget(&mut self, nb: usize, nb_lon: f64, nb_lat: f64, tentative_raw: f64) -> bool {
        if self.max_raw_meters < f64::INFINITY {
            let gen = self.gen;
            let rem_straight = if self.to_goal_stamp[nb] == gen {
                self.to_goal[nb]
            } else {
                let r = haversine_meters(nb_lon, nb_lat, self.goal_lon, self.goal_lat, self.state.meta.planet_radius_meters) * 0.985;
                self.to_goal[nb] = r;
                self.to_goal_stamp[nb] = gen;
                r
            };
            if tentative_raw + rem_straight > self.max_raw_meters {
                return false;
            }
        }
        true
    }

    /// Offers every open neighbour of `cur` (reached at cost `cur_g`) the way through `cur`,
    /// queueing those it improves within the cost budget.
    fn relax_neighbors(&mut self, open: &mut OpenSet, cur: usize, cur_g: f64) {
        let (mesh, gen) = (&self.state.mesh, self.gen);
        let (goal_lon, goal_lat) = (self.goal_lon, self.goal_lat);
        let cur_raw = self.raw_meters[cur];
        let s = mesh.cell_neighbor_offsets[cur] as usize;
        let e = mesh.cell_neighbor_offsets[cur + 1] as usize;

        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if self.stamp[nb] == gen && self.closed[nb] != 0 {
                continue;
            }
            if !self.can_step(cur, nb, i) {
                continue;
            }

            let tentative_raw = cur_raw + self.spatial.half_edge_dist_meters[i] as f64;
            let nb_lat = mesh.cell_lat[nb] as f64;
            let nb_lon = mesh.cell_lon[nb] as f64;
            if !self.within_raw_budget(nb, nb_lon, nb_lat, tentative_raw) {
                continue;
            }

            let step_cost = (self.edge_cost)(cur, nb, i);
            if !step_cost.is_finite() {
                continue;
            }
            let tentative_g = cur_g + step_cost;
            let best_nb_g = if self.stamp[nb] == gen { self.g_score[nb] } else { f64::INFINITY };
            if tentative_g < best_nb_g {
                let cos_upper = f64::cos(f64::min(89.9, f64::max(nb_lat.abs(), goal_lat.abs())) * DEG_TO_RAD);
                let dx_h = (nb_lon - goal_lon) * cos_upper;
                let dy_h = nb_lat - goal_lat;
                let h = (dx_h * dx_h + dy_h * dy_h).sqrt() * self.heuristic_factor;
                if tentative_g + h > self.max_cost {
                    continue;
                }
                self.stamp[nb] = gen;
                self.closed[nb] = 0;
                self.came_from[nb] = cur as i32;
                self.g_score[nb] = tentative_g;
                self.raw_meters[nb] = tentative_raw;
                open.push(nb as u32, tentative_g + h);
            }
        }
    }

    /// Runs the search from the opened start cell until the goal is reached.
    fn run(&mut self, open: &mut OpenSet) -> Option<MeshPathResult> {
        while let Some((cur, _)) = open.pop() {
            let cur = cur as usize;
            let cur_g = self.g_score[cur];

            if cur == self.goal_cell {
                return Some(self.path_to_goal(cur_g));
            }

            if self.stamp[cur] == self.gen && self.closed[cur] != 0 {
                continue;
            }
            self.stamp[cur] = self.gen;
            self.closed[cur] = 1;
            self.relax_neighbors(open, cur, cur_g);
        }
        None
    }
}

/// A* over dry cells. `edge_cost` returns Infinity to forbid a step. Never crosses an existing road
/// segment except at a shared cell (uses `road_graph.would_cross_existing`).
pub fn find_mesh_path(
    state: &WorldState,
    start_cell: usize,
    goal_cell: usize,
    road_graph: &PlanarRoadGraphState,
    edge_cost: impl FnMut(usize, usize, usize) -> f64,
    opts: FindMeshPathOpts,
) -> Option<MeshPathResult> {
    let meta = &state.meta;
    let mesh = &state.mesh;
    let max_cost = opts.max_cost.unwrap_or(f64::INFINITY);
    if !is_dry_land_cell(state, start_cell) || !is_dry_land_cell(state, goal_cell) {
        return None;
    }
    if start_cell == goal_cell {
        return None;
    }
    let max_raw_meters = opts.max_raw_meters.unwrap_or(f64::INFINITY);
    let spatial = get_route_spatial_cache(state);
    let mut own_scratch;
    let scratch: &mut RouteSearchScratch = match opts.scratch {
        Some(s) => s,
        None => {
            own_scratch = create_route_search_scratch(mesh.cell_count as usize);
            &mut own_scratch
        }
    };
    scratch.gen = scratch.gen.wrapping_add(1);
    let gen = scratch.gen;
    let n = mesh.cell_count as usize;
    if scratch.to_goal.is_none() {
        scratch.to_goal = Some(vec![0.0; n]);
    }
    if scratch.to_goal_stamp.is_none() {
        scratch.to_goal_stamp = Some(vec![0; n]);
    }
    let RouteSearchScratch { g_score, raw_meters, came_from, closed, stamp, to_goal, to_goal_stamp, heap, .. } = scratch;

    stamp[start_cell] = gen;
    g_score[start_cell] = 0.0;
    raw_meters[start_cell] = 0.0;
    came_from[start_cell] = -1;
    closed[start_cell] = 0;

    // One start, and every later push lowers the cell's key (h is fixed per cell and g only
    // drops): the decrease-key heap pops in the lazy heap's order (see `OpenSet`).
    heap.reset(n);
    let mut open = OpenSet::Indexed(heap);
    open.push(start_cell as u32, 0.0);

    let mut search = MeshSearch {
        state,
        spatial: &spatial,
        road_graph,
        edge_cost,
        no_settlements: SettlementByCell::default(),
        goal_cell,
        goal_lon: mesh.cell_lon[goal_cell] as f64,
        goal_lat: mesh.cell_lat[goal_cell] as f64,
        heuristic_factor: DEG_TO_RAD * meta.planet_radius_meters * opts.min_cost_per_meter,
        max_raw_meters,
        max_cost,
        gen,
        g_score,
        raw_meters,
        came_from,
        closed,
        stamp,
        to_goal: to_goal.as_mut().unwrap(),
        to_goal_stamp: to_goal_stamp.as_mut().unwrap(),
    };
    search.run(&mut open)
}

/// Two-ring dry-land Voronoi hinterland of a settlement cell on the same landmass, plus the count of
/// its immediate neighbours that are open ocean.
pub fn collect_settlement_hinterland(state: &WorldState, land_comp: &[i32], c0: usize) -> (BTreeSet<usize>, u32) {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let comp0 = land_comp[c0];
    let mut ring: BTreeSet<usize> = BTreeSet::new();
    ring.insert(c0);
    let s1 = mesh.cell_neighbor_offsets[c0] as usize;
    let e1 = mesh.cell_neighbor_offsets[c0 + 1] as usize;
    let mut coastal_edges = 0;
    for i in s1..e1 {
        let nb = mesh.cell_neighbor_ids[i] as usize;
        if cells.waterbody_id[nb] == 0 {
            coastal_edges += 1;
        }
        if land_comp[nb] == comp0 && comp0 >= 0 {
            ring.insert(nb);
            let s2 = mesh.cell_neighbor_offsets[nb] as usize;
            let e2 = mesh.cell_neighbor_offsets[nb + 1] as usize;
            for j in s2..e2 {
                let nb2 = mesh.cell_neighbor_ids[j] as usize;
                if land_comp[nb2] == comp0 {
                    ring.insert(nb2);
                }
            }
        }
    }
    (ring, coastal_edges)
}

pub fn compute_dry_land_components(state: &WorldState) -> Vec<i32> {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let mut comp = vec![-1i32; n];
    let mut next_comp = 0;
    let mut queue: Vec<usize> = Vec::new();
    for c in 0..n {
        if comp[c] != -1 || !is_dry_land_cell(state, c) {
            continue;
        }
        let id = next_comp;
        next_comp += 1;
        comp[c] = id;
        queue.clear();
        queue.push(c);
        let mut q = 0;
        while q < queue.len() {
            let cur = queue[q];
            q += 1;
            let s = mesh.cell_neighbor_offsets[cur] as usize;
            let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if comp[nb] == -1 && is_dry_land_cell(state, nb) && get_shared_voronoi_edge(mesh, cur, nb).is_some() {
                    comp[nb] = id;
                    queue.push(nb);
                }
            }
        }
    }
    comp
}
