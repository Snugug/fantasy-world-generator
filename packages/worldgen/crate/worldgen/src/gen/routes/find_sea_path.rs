//! Find sea path (`SeaPathResult`, `find_sea_path`, `polyline_length_meters`) for routes.

use super::land_clearance_at::DEG_TO_RAD;
use super::resolve_settlement_harbor::{resolve_settlement_harbor, HarborCache};
use super::segment_stays_ocean::find_safe_ocean_crossing_in;
use crate::core::{Settlement, WorldState};
use crate::core::geo::haversine_meters;
use crate::gen::min_heap::MinHeap;
use crate::indexed_heap::{IndexedHeap, OpenSet};
use crate::gen::road_graph::{create_route_search_scratch, get_route_spatial_cache, is_ocean_cell, RouteSearchScratch, RouteSpatialCache};
use rustc_hash::{FxHashMap, FxHashSet};

/// `Set<string>` of `"low:high"` ocean cell pairs (lookups only).
pub type SeaEdgeSet = FxHashSet<(usize, usize)>;

/// `Map<number, Array<{ to, dist }>>` adjacency by settlement id (lookups only).
pub type NetworkAdj = FxHashMap<i64, Vec<(i64, f64)>>;

#[derive(Clone, Debug, PartialEq)]
pub struct SeaPathResult {
    pub ocean_path: Vec<usize>,
    pub length_meters: f64,
}

/// One A* search over ocean cells toward a settlement: the scratch arrays it writes (entries
/// stamped with its `gen`) and what a step costs.
struct SeaSearch<'a> {
    state: &'a WorldState,
    spatial: &'a RouteSpatialCache,
    to_settlement: &'a Settlement,
    existing_sea_edges: &'a SeaEdgeSet,
    max_meters: f64,
    cos_min_lat: f64,
    heuristic_factor: f64,
    raw_lb_factor: f64,
    gen: u32,
    g_score: &'a mut [f64],
    raw_meters: &'a mut [f64],
    came_from: &'a mut [i32],
    closed: &'a mut [u8],
    stamp: &'a mut [u32],
}

impl SeaSearch<'_> {
    /// Opens every start ocean cell within `max_meters` of the origin settlement.
    fn open_starts(&mut self, open: &mut OpenSet, start_oceans: &[usize], from_settlement: &Settlement) {
        let (mesh, meta) = (&self.state.mesh, &self.state.meta);
        for &sc in start_oceans {
            let entry_dist =
                haversine_meters(from_settlement.lon, from_settlement.lat, mesh.cell_lon[sc] as f64, mesh.cell_lat[sc] as f64, meta.planet_radius_meters);
            if entry_dist > self.max_meters {
                continue;
            }
            self.stamp[sc] = self.gen;
            self.closed[sc] = 0;
            self.came_from[sc] = -1;
            self.g_score[sc] = entry_dist * 0.5;
            self.raw_meters[sc] = entry_dist;
            open.push(sc as u32, self.g_score[sc]);
        }
    }

    /// The path of ocean cells that reached goal cell `cur`, and its length on to the settlement.
    fn path_to_goal(&self, cur: usize) -> SeaPathResult {
        let (mesh, meta, to_settlement) = (&self.state.mesh, &self.state.meta, self.to_settlement);
        let mut ocean_path = vec![cur];
        let mut step = cur;
        while self.came_from[step] != -1 {
            step = self.came_from[step] as usize;
            ocean_path.push(step);
        }
        ocean_path.reverse();
        let exit_dist =
            haversine_meters(mesh.cell_lon[cur] as f64, mesh.cell_lat[cur] as f64, to_settlement.lon, to_settlement.lat, meta.planet_radius_meters);
        SeaPathResult { ocean_path, length_meters: self.raw_meters[cur] + exit_dist }
    }

    /// Whether the half-edge `i` from `cur` to ocean cell `nb` can be sailed (remembered per
    /// half-edge in the spatial cache).
    fn can_sail(&self, i: usize, cur: usize, nb: usize) -> bool {
        let (state, spatial) = (self.state, self.spatial);
        let mut step = spatial.sea_step[i].load(std::sync::atomic::Ordering::Relaxed);
        if step == 0 {
            step = if is_ocean_cell(state, nb) && find_safe_ocean_crossing_in(spatial, state, cur, nb).is_some() { 1 } else { -1 };
            spatial.sea_step[i].store(step, std::sync::atomic::Ordering::Relaxed);
        }
        step >= 0
    }

    /// Offers every open neighbour of `cur` the way through `cur`, queueing those it improves.
    fn relax_neighbors(&mut self, open: &mut OpenSet, cur: usize) {
        let (mesh, cells, gen) = (&self.state.mesh, &self.state.cells, self.gen);
        let cur_g = self.g_score[cur];
        let cur_m = self.raw_meters[cur];
        let s = mesh.cell_neighbor_offsets[cur] as usize;
        let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if self.stamp[nb] == gen && self.closed[nb] != 0 {
                continue;
            }
            if !self.can_sail(i, cur, nb) {
                continue;
            }
            let dist = self.spatial.half_edge_dist_meters[i] as f64;
            let next_m = cur_m + dist;
            if next_m > self.max_meters {
                continue;
            }
            let dx_h = (mesh.cell_lon[nb] as f64 - self.to_settlement.lon) * self.cos_min_lat;
            let dy_h = mesh.cell_lat[nb] as f64 - self.to_settlement.lat;
            let deg_h = (dx_h * dx_h + dy_h * dy_h).sqrt();
            if self.max_meters.is_finite() && next_m + deg_h * self.raw_lb_factor > self.max_meters {
                continue;
            }
            let shelf_discount = if (cells.elevation_meters[nb] as f64) > -600.0 { 0.85 } else { 1.0 };
            let edge_key = if cur < nb { (cur, nb) } else { (nb, cur) };
            let lane_discount = if self.existing_sea_edges.contains(&edge_key) { 0.12 } else { 1.0 };
            let tentative_g = cur_g + dist * shelf_discount * lane_discount;
            let best_nb_g = if self.stamp[nb] == gen { self.g_score[nb] } else { f64::INFINITY };
            if tentative_g < best_nb_g {
                self.stamp[nb] = gen;
                self.closed[nb] = 0;
                self.came_from[nb] = cur as i32;
                self.g_score[nb] = tentative_g;
                self.raw_meters[nb] = next_m;
                let h = deg_h * self.heuristic_factor;
                open.push(nb as u32, tentative_g + h);
            }
        }
    }

    /// Runs the search from the opened cells until a cell of `goal_set` is reached.
    fn run(&mut self, open: &mut OpenSet, goal_set: &FxHashSet<usize>) -> Option<SeaPathResult> {
        while let Some((cur, _)) = open.pop() {
            let cur = cur as usize;

            if goal_set.contains(&cur) {
                return Some(self.path_to_goal(cur));
            }

            if self.stamp[cur] == self.gen && self.closed[cur] != 0 {
                continue;
            }
            self.stamp[cur] = self.gen;
            self.closed[cur] = 1;
            self.relax_neighbors(open, cur);
        }
        None
    }
}

/// The open set for a search from `start_oceans` over `n` cells.
///
/// A start ocean listed twice would queue two keys for one id (the lazy heap keeps both):
/// only then is the lazy heap needed. Every later push lowers the id's key (h is fixed per
/// cell and g only drops), so otherwise the decrease-key heap pops in the same order.
fn open_set_for_starts<'h>(heap: &'h mut IndexedHeap, start_oceans: &[usize], n: usize) -> OpenSet<'h> {
    let mut seen_start: FxHashSet<usize> = FxHashSet::default();
    let distinct_starts = start_oceans.iter().all(|&sc| seen_start.insert(sc));
    if distinct_starts {
        heap.reset(n);
        OpenSet::Indexed(heap)
    } else {
        OpenSet::Lazy(MinHeap::new())
    }
}

/// The two settlements a sea route joins.
#[derive(Clone, Copy)]
pub struct SeaEnds<'p> {
    pub from_settlement: &'p Settlement,
    pub to_settlement: &'p Settlement,
}

/// Ocean cells to start from and to make for in place of the settlements' own, where given.
#[derive(Clone, Copy)]
pub struct OceanCellOverrides<'p> {
    pub start_oceans_override: Option<&'p [usize]>,
    pub goal_oceans_override: Option<&'p [usize]>,
}

pub fn find_sea_path(
    state: &WorldState,
    ends: SeaEnds<'_>,
    existing_sea_edges: &SeaEdgeSet,
    max_meters: f64,
    scratch: Option<&mut RouteSearchScratch>,
    oceans: OceanCellOverrides<'_>,
    mut harbor_cache: Option<&mut HarborCache>,
) -> Option<SeaPathResult> {
    let OceanCellOverrides { start_oceans_override, goal_oceans_override } = oceans;
    let SeaEnds { from_settlement, to_settlement } = ends;
    let meta = &state.meta;
    let mesh = &state.mesh;
    let start_harbor;
    let start_oceans: &[usize] = match start_oceans_override {
        Some(s) => s,
        None => {
            start_harbor = resolve_settlement_harbor(state, from_settlement, harbor_cache.as_deref_mut());
            start_harbor.as_ref().map_or(&[], |h| &h.ocean_cells[..])
        }
    };
    let goal_harbor;
    let goal_oceans: &[usize] = match goal_oceans_override {
        Some(s) => s,
        None => {
            goal_harbor = resolve_settlement_harbor(state, to_settlement, harbor_cache);
            goal_harbor.as_ref().map_or(&[], |h| &h.ocean_cells[..])
        }
    };
    if start_oceans.is_empty() || goal_oceans.is_empty() {
        return None;
    }

    let spatial = get_route_spatial_cache(state);
    let goal_set: FxHashSet<usize> = goal_oceans.iter().copied().collect();
    let n = mesh.cell_count as usize;
    let mut own;
    let active: &mut RouteSearchScratch = match scratch {
        Some(s) => s,
        None => {
            own = create_route_search_scratch(n);
            &mut own
        }
    };
    active.gen = active.gen.wrapping_add(1);
    let gen = active.gen;
    let RouteSearchScratch { g_score, raw_meters, came_from, closed, stamp, heap, .. } = active;

    let cos_min_lat = f64::min(f64::cos(from_settlement.lat * DEG_TO_RAD), f64::cos(to_settlement.lat * DEG_TO_RAD));
    let min_mult = if existing_sea_edges.is_empty() { 0.85 } else { 0.10 };
    let heuristic_factor = DEG_TO_RAD * meta.planet_radius_meters * 0.9 * min_mult;
    let raw_lb_factor = DEG_TO_RAD * meta.planet_radius_meters * 0.98;

    let mut open = open_set_for_starts(heap, start_oceans, n);
    let mut search = SeaSearch {
        state,
        spatial: &spatial,
        to_settlement,
        existing_sea_edges,
        max_meters,
        cos_min_lat,
        heuristic_factor,
        raw_lb_factor,
        gen,
        g_score,
        raw_meters,
        came_from,
        closed,
        stamp,
    };
    search.open_starts(&mut open, start_oceans, from_settlement);
    search.run(&mut open, &goal_set)
}

pub fn polyline_length_meters(coords: &[f32], radius_meters: f64) -> f64 {
    let mut sum = 0.0;
    let mut i = 0;
    while i + 2 < coords.len() {
        sum += haversine_meters(coords[i] as f64, coords[i + 1] as f64, coords[i + 2] as f64, coords[i + 3] as f64, radius_meters);
        i += 2;
    }
    sum
}

pub fn shortest_land_network_distance(adj: &NetworkAdj, from_id: i64, to_id: i64) -> f64 {
    let mut dist_map: FxHashMap<i64, f64> = FxHashMap::default();
    dist_map.insert(from_id, 0.0);
    let mut heap = MinHeap::new();
    heap.push(from_id as u32, 0.0);
    while heap.size() > 0 {
        let (id, key) = heap.pop().unwrap();
        let id = id as i64;
        if id == to_id {
            return key;
        }
        if key > dist_map.get(&id).copied().unwrap_or(f64::INFINITY) + 1e-3 {
            continue;
        }
        let Some(links) = adj.get(&id) else { continue };
        for &(to, d) in links {
            let next = key + d;
            if next < dist_map.get(&to).copied().unwrap_or(f64::INFINITY) {
                dist_map.insert(to, next);
                heap.push(to as u32, next);
            }
        }
    }
    f64::INFINITY
}
