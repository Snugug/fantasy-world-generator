//! Port of packages/generator/src/road-economy/build-transport.ts.

use crate::core::{Settlement, ValueToWeight, WorldState};
use crate::gen::economy_trade::{
    mode_cost_per_tonne_km, TransportEdge, TransportGraph, TransportMode, SURFACE_CHANGE_COST_CART_PAVED,
    SURFACE_CHANGE_COST_TRAIL_ROAD,
};
use crate::gen::land_network::{
    road_effective_km, trail_cost_per_meter, LandLink, LandNetwork, RoadSurface, TrailCostContext, TRAIL_REUSE_FACTOR,
};
use crate::gen::road_graph::{
    create_route_search_scratch, get_route_spatial_cache, half_edge_index, road_edge_key, RoadEdgeKey, RouteSearchScratch,
};
use fmg_js::collections::js_map;
use fmg_js::JsMap;
use rustc_hash::{FxHashMap, FxHashSet};
use std::cell::RefCell;
use std::rc::Rc;

/// `net.surfaceOfEdge.get(key)` by value (the map holds `RoadSurface`).
pub trait EdgeSurfacesExt {
    fn surface(&self, key: &RoadEdgeKey) -> Option<RoadSurface>;
}

impl EdgeSurfacesExt for crate::gen::land_network::EdgeSurfaces {
    fn surface(&self, key: &RoadEdgeKey) -> Option<RoadSurface> {
        self.surface_of_key(key)
    }
}

pub const ECONOMY_PASSES: usize = 3;

pub const FIRST_PAVING_PASS: usize = 1;

pub const UPGRADE_SEARCH_BOUND_RATIO: f64 = 2.5;

pub const REDUNDANT_DETOUR_RATIO: f64 = 1.75;

pub const REUSE_TRAVEL_SHARE: f64 = 0.8;

pub const SETTLEMENT_PULL_SHARE: f64 = 0.8;

pub const TRADE_GROWTH_CAP: f64 = 0.9;

pub const TRADE_GROWTH_THROUGHPUT_PER_BASE: f64 = 2.0;

pub const PROSPERITY_MIN: f64 = 0.18;

pub const PROSPERITY_MAX: f64 = 0.98;

pub const PROSPERITY_BASE: f64 = 0.3;

pub const PROSPERITY_RANGE: f64 = 0.5;

pub const PROSPERITY_HALF_INCOME_PER_HEAD: f64 = 1.5;

/// `GOOD_VALUE[valueToWeight]`.
pub fn good_value(v: ValueToWeight) -> f64 {
    match v {
        ValueToWeight::Bulk => 1.0,
        ValueToWeight::Medium => 4.0,
        ValueToWeight::High => 25.0,
    }
}

pub const TRADE_MARGIN: f64 = 0.25;

/// `SURFACE_RANK[s]`: order of land surfaces, lowest first.
pub fn surface_rank(s: RoadSurface) -> u8 {
    match s {
        RoadSurface::Trail => 0,
        RoadSurface::UnpavedRoad => 1,
        RoadSurface::PavedRoad => 2,
    }
}

/// `RAW_GOODS` of build-transport.ts (the same list as economy-trade's).
pub use crate::gen::economy_trade::raw_goods;

/// `WaterLane`.
#[derive(Clone, Debug, PartialEq)]
pub struct WaterLane {
    pub from_settlement_id: i32,
    pub to_settlement_id: i32,
    pub length_km: f64,
    pub mode: TransportMode,
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/// Trail travel cost per metre stepping u → v relative to flat open ground (≥ 1).
#[allow(clippy::too_many_arguments)]
pub fn trail_terrain_factor(
    state: &WorldState,
    net: &LandNetwork,
    u: usize,
    v: usize,
    i: usize,
    river_threshold: f64,
    goal_cell: usize,
    forbid_ice_and_summits: bool,
) -> f64 {
    let flat = if net.road_graph.edges.contains(&road_edge_key(u, v)) { TRAIL_REUSE_FACTOR } else { 1.0 };
    let context = TrailCostContext {
        road_graph: Some(&net.road_graph),
        goal_cell: Some(goal_cell),
        forbid_ice_and_summits,
    };
    trail_cost_per_meter(state, u, v, i, river_threshold, &context) / flat
}

/// Per-tonne cost of one mesh edge at a surface.
pub fn per_tonne_cost(
    state: &WorldState,
    u: usize,
    v: usize,
    i: usize,
    surface: RoadSurface,
    trail_factor: impl FnOnce() -> f64,
) -> f64 {
    if surface == RoadSurface::Trail {
        return (get_route_spatial_cache(state).half_edge_dist_meters[i] as f64 / 1000.0)
            * mode_cost_per_tonne_km(TransportMode::Trail)
            * trail_factor();
    }
    road_effective_km(state, u, v, i, surface) * mode_cost_per_tonne_km(mode_of_surface(surface))
}

/// A land surface as a transport mode (the same string).
pub fn mode_of_surface(s: RoadSurface) -> TransportMode {
    match s {
        RoadSurface::Trail => TransportMode::Trail,
        RoadSurface::UnpavedRoad => TransportMode::UnpavedRoad,
        RoadSurface::PavedRoad => TransportMode::PavedRoad,
    }
}

/// `surfaceOf(net, u, v)`: `net.surfaceOfEdge.get(roadEdgeKey(u, v)) ?? 'trail'`.
pub fn surface_of(net: &LandNetwork, u: usize, v: usize) -> RoadSurface {
    net.surface_of_edge.surface(&road_edge_key(u, v)).unwrap_or(RoadSurface::Trail)
}

thread_local! {
    static SCRATCH: RefCell<Option<(usize, Rc<RefCell<RouteSearchScratch>>)>> = const { RefCell::new(None) };
}

/// `scratchFor(state)`: one search scratch per world (reusing it never changes a search's answer).
pub fn scratch_for(state: &WorldState) -> Rc<RefCell<RouteSearchScratch>> {
    let n = state.mesh.cell_count as usize;
    SCRATCH.with(|c| {
        let mut slot = c.borrow_mut();
        if let Some((m, s)) = slot.as_ref() {
            if *m == n {
                return s.clone();
            }
        }
        let s = Rc::new(RefCell::new(create_route_search_scratch(n)));
        *slot = Some((n, s.clone()));
        s
    })
}

/// Per-tonne break-of-load cost between two consecutive land surfaces (0 when equal).
pub fn surface_change(a: RoadSurface, b: RoadSurface) -> f64 {
    if a == b {
        return 0.0;
    }
    if a == RoadSurface::Trail || b == RoadSurface::Trail {
        SURFACE_CHANGE_COST_TRAIL_ROAD
    } else {
        SURFACE_CHANGE_COST_CART_PAVED
    }
}

/// Per-tonne break-of-load cost of every surface change along a run of edge surfaces.
pub fn surface_changes_per_tonne(surfaces: &[RoadSurface]) -> f64 {
    let mut sum = 0.0;
    for k in 1..surfaces.len() {
        sum += surface_change(surfaces[k - 1], surfaces[k]);
    }
    sum
}

/// `{ lengthKm, perTonne }` of a link along its current cells and surfaces.
pub fn link_current_cost(state: &WorldState, net: &LandNetwork, link: &LandLink, river_threshold: f64) -> (f64, f64) {
    let spatial = get_route_spatial_cache(state);
    let dist = &spatial.half_edge_dist_meters;
    let goal = link.cells[link.cells.len() - 1];
    let mut length_km = 0.0;
    let mut per_tonne = 0.0;
    let mut surfaces: Vec<RoadSurface> = Vec::with_capacity(link.cells.len());
    for k in 0..link.cells.len() - 1 {
        let u = link.cells[k];
        let v = link.cells[k + 1];
        let i = half_edge_index(state, u, v);
        let km = dist[i] as f64 / 1000.0;
        let surface = surface_of(net, u, v);
        surfaces.push(surface);
        length_km += km;
        per_tonne += per_tonne_cost(state, u, v, i, surface, || {
            trail_terrain_factor(state, net, u, v, i, river_threshold, goal, false)
        });
    }
    (length_km, per_tonne + surface_changes_per_tonne(&surfaces))
}

// ---------------------------------------------------------------------------
// Transport graph
// ---------------------------------------------------------------------------

pub struct TransportBuild {
    pub graph: TransportGraph,
    pub edges_of_link: FxHashMap<u32, Vec<usize>>,
    /// roadEdgeKey → transport edge id (lookups only).
    pub edge_of_mesh_edge: FxHashMap<RoadEdgeKey, usize>,
    /// Transport edge id of each lane (by lane index), or -1 when a settlement is missing.
    pub lane_edge_ids: Vec<i64>,
}

fn node_at(node_of_cell: &mut FxHashMap<usize, usize>, node_count: &mut usize, c: usize) -> usize {
    *node_of_cell.entry(c).or_insert_with(|| {
        let n = *node_count;
        *node_count += 1;
        n
    })
}

struct Neighbours<'a> {
    net: &'a LandNetwork,
    cache: FxHashMap<usize, Rc<Vec<usize>>>,
    settlement_cells: FxHashSet<usize>,
}

impl Neighbours<'_> {
    fn of(&mut self, c: usize) -> Rc<Vec<usize>> {
        let road_graph = &self.net.road_graph;
        self.cache
            .entry(c)
            .or_insert_with(|| {
                let mut list: Vec<usize> =
                    road_graph.node_neighbors.get(&c).map(|s| s.iter().copied().collect()).unwrap_or_default();
                fmg_js::sort::v8_sort_copy(&mut list, |a, b| a as f64 - b as f64);
                Rc::new(list)
            })
            .clone()
    }

    fn is_node_cell(&mut self, c: usize) -> bool {
        if self.settlement_cells.contains(&c) {
            return true;
        }
        let nb = self.of(c);
        nb.len() != 2 || surface_of(self.net, c, nb[0]) != surface_of(self.net, c, nb[1])
    }
}

pub fn build_transport(net: &LandNetwork, state: &WorldState, lanes: &[WaterLane], river_threshold: f64) -> TransportBuild {
    let spatial = get_route_spatial_cache(state);
    let dist = &spatial.half_edge_dist_meters;
    let road_graph = &net.road_graph;
    let mut node_of_cell: FxHashMap<usize, usize> = FxHashMap::default();
    let mut node_count = 0usize;

    let mut node_of_settlement: JsMap<u32, usize> = js_map();
    let mut settlement_cells: FxHashSet<usize> = FxHashSet::default();
    let mut sorted: Vec<&Settlement> = state.settlements.iter().collect();
    fmg_js::sort::sort_by(&mut sorted, |a, b| a.id as f64 - b.id as f64);
    for s in sorted {
        let n = node_at(&mut node_of_cell, &mut node_count, s.cell_id as usize);
        node_of_settlement.insert(s.id, n);
        settlement_cells.insert(s.cell_id as usize);
    }
    let mut nbs = Neighbours { net, cache: FxHashMap::default(), settlement_cells };

    // Symmetric trail factor for an undirected chain: the mean of both directions.
    let chain_edge_km = |u: usize, v: usize, surface: RoadSurface, start: usize, end: usize| -> f64 {
        let i = half_edge_index(state, u, v);
        if surface != RoadSurface::Trail {
            return road_effective_km(state, u, v, i, surface);
        }
        let km = dist[i] as f64 / 1000.0;
        let j = half_edge_index(state, v, u);
        let fwd = trail_terrain_factor(state, net, u, v, i, river_threshold, end, false);
        let back = trail_terrain_factor(state, net, v, u, j, river_threshold, start, false);
        km * 0.5 * (fwd + back)
    };

    let mut edges: Vec<TransportEdge> = Vec::new();
    let mut edge_of_mesh_edge: FxHashMap<RoadEdgeKey, usize> = FxHashMap::default();
    let mut cells: Vec<usize> = road_graph.nodes.iter().copied().collect();
    fmg_js::sort::v8_sort_copy(&mut cells, |a, b| a as f64 - b as f64);
    for c in cells {
        if !nbs.is_node_cell(c) {
            continue;
        }
        let firsts = nbs.of(c);
        for &first in firsts.iter() {
            if edge_of_mesh_edge.contains_key(&road_edge_key(c, first)) {
                continue;
            }
            let mut chain = vec![c, first];
            let mut prev = c;
            let mut cur = first;
            while !nbs.is_node_cell(cur) {
                let nb = nbs.of(cur);
                let next = if nb[0] == prev { nb[1] } else { nb[0] };
                chain.push(next);
                prev = cur;
                cur = next;
            }
            let surface = surface_of(net, c, first);
            let id = edges.len();
            let mut length_km = 0.0;
            for k in 0..chain.len() - 1 {
                length_km += chain_edge_km(chain[k], chain[k + 1], surface, c, cur);
                edge_of_mesh_edge.insert(road_edge_key(chain[k], chain[k + 1]), id);
            }
            let a = node_at(&mut node_of_cell, &mut node_count, c);
            let b = node_at(&mut node_of_cell, &mut node_count, cur);
            edges.push(TransportEdge { id, a, b, length_km, mode: mode_of_surface(surface) });
        }
    }

    let lane_edge_ids: Vec<i64> = lanes
        .iter()
        .map(|lane| {
            let a = u32::try_from(lane.from_settlement_id).ok().and_then(|id| node_of_settlement.get(&id).copied());
            let b = u32::try_from(lane.to_settlement_id).ok().and_then(|id| node_of_settlement.get(&id).copied());
            let (Some(a), Some(b)) = (a, b) else { return -1 };
            let id = edges.len();
            edges.push(TransportEdge { id, a, b, length_km: lane.length_km, mode: lane.mode });
            id as i64
        })
        .collect();

    let mut edges_of_link: FxHashMap<u32, Vec<usize>> = FxHashMap::default();
    for link in &net.links {
        let mut ids: Vec<usize> = Vec::new();
        for k in 0..link.cells.len().saturating_sub(1) {
            if let Some(&id) = edge_of_mesh_edge.get(&road_edge_key(link.cells[k], link.cells[k + 1])) {
                if ids.last() != Some(&id) {
                    ids.push(id);
                }
            }
        }
        edges_of_link.insert(link.id as u32, ids);
    }

    TransportBuild {
        graph: TransportGraph { node_count, edges, node_of_settlement },
        edges_of_link,
        edge_of_mesh_edge,
        lane_edge_ids,
    }
}
