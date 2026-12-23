//! Build transport (`EdgeSurfacesExt`, `WaterLane`, `trail_terrain_factor`, `per_tonne_cost`) for road economy.

use crate::core::{Settlement, WorldState};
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
pub(crate) fn clear_transport_scratch_tls() { SCRATCH.with(|c| *c.borrow_mut() = None); }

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
    pub lane_edge_ids: Vec<Option<usize>>,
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
    settlement_cells: FxHashSet<usize>,
}

impl Neighbours<'_> {
    /// Returns the 2 neighbours of a degree-2 cell without allocating, or `None` if degree != 2.
    #[inline]
    fn pair_of(&self, c: usize) -> Option<(usize, usize)> {
        let s = self.net.road_graph.node_neighbors.get(&c)?;
        if s.len() != 2 {
            return None;
        }
        let mut it = s.iter();
        Some((*it.next().unwrap(), *it.next().unwrap()))
    }

    #[inline]
    fn is_node_cell(&self, c: usize) -> bool {
        if self.settlement_cells.contains(&c) {
            return true;
        }
        let Some((a, b)) = self.pair_of(c) else { return true };
        surface_of(self.net, c, a) != surface_of(self.net, c, b)
    }

    fn sorted_into(&self, c: usize, out: &mut Vec<usize>) {
        out.clear();
        if let Some(s) = self.net.road_graph.node_neighbors.get(&c) {
            out.extend(s.iter().copied());
            out.sort_unstable();
        }
    }
}

/// What the length of a chain of road is measured with.
struct ChainMeasure<'a> {
    net: &'a LandNetwork,
    state: &'a WorldState,
    /// Length (m) of each mesh half-edge.
    dist: &'a [f32],
    river_threshold: f64,
}

impl ChainMeasure<'_> {
    /// Symmetric trail factor for an undirected chain: the mean of both directions.
    fn edge_km(&self, u: usize, v: usize, surface: RoadSurface, start: usize, end: usize) -> f64 {
        let (net, state, river_threshold) = (self.net, self.state, self.river_threshold);
        let i = half_edge_index(state, u, v);
        if surface != RoadSurface::Trail {
            return road_effective_km(state, u, v, i, surface);
        }
        let km = self.dist[i] as f64 / 1000.0;
        let j = half_edge_index(state, v, u);
        let fwd = trail_terrain_factor(state, net, u, v, i, river_threshold, end, false);
        let back = trail_terrain_factor(state, net, v, u, j, river_threshold, start, false);
        km * 0.5 * (fwd + back)
    }
}

/// The transport graph's nodes so far: one per settlement cell and per cell where roads meet,
/// end or change surface.
struct TransportNodes {
    node_of_cell: FxHashMap<usize, usize>,
    node_count: usize,
}

/// One transport edge per chain of road between node cells, and the edge each mesh edge is on.
fn road_chain_edges(
    measure: &ChainMeasure<'_>,
    nbs: &Neighbours<'_>,
    nodes: &mut TransportNodes,
) -> (Vec<TransportEdge>, FxHashMap<RoadEdgeKey, usize>) {
    let net = measure.net;
    let mut edges: Vec<TransportEdge> = Vec::new();
    let mut edge_of_mesh_edge: FxHashMap<RoadEdgeKey, usize> =
        FxHashMap::with_capacity_and_hasher(net.road_graph.edges.len(), Default::default());
    let mut firsts: Vec<usize> = Vec::with_capacity(8);
    let mut chain: Vec<usize> = Vec::with_capacity(32);
    for &c in &net.road_graph.nodes {
        if !nbs.is_node_cell(c) {
            continue;
        }
        nbs.sorted_into(c, &mut firsts);
        for &first in &firsts {
            if edge_of_mesh_edge.contains_key(&road_edge_key(c, first)) {
                continue;
            }
            chain.clear();
            chain.push(c);
            chain.push(first);
            let mut prev = c;
            let mut cur = first;
            while !nbs.is_node_cell(cur) {
                let (a, b) = nbs.pair_of(cur).expect("degree-2 non-node cell");
                let next = if a == prev { b } else { a };
                chain.push(next);
                prev = cur;
                cur = next;
            }
            let surface = surface_of(net, c, first);
            let id = edges.len();
            let mut length_km = 0.0;
            for k in 0..chain.len() - 1 {
                length_km += measure.edge_km(chain[k], chain[k + 1], surface, c, cur);
                edge_of_mesh_edge.insert(road_edge_key(chain[k], chain[k + 1]), id);
            }
            let a = node_at(&mut nodes.node_of_cell, &mut nodes.node_count, c);
            let b = node_at(&mut nodes.node_of_cell, &mut nodes.node_count, cur);
            edges.push(TransportEdge { id, a, b, length_km, mode: mode_of_surface(surface) });
        }
    }
    (edges, edge_of_mesh_edge)
}

/// The transport edges each link runs over, in order along the link.
fn transport_edges_of_links(net: &LandNetwork, edge_of_mesh_edge: &FxHashMap<RoadEdgeKey, usize>) -> FxHashMap<u32, Vec<usize>> {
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
    edges_of_link
}

pub fn build_transport(net: &LandNetwork, state: &WorldState, lanes: &[WaterLane], river_threshold: f64) -> TransportBuild {
    let spatial = get_route_spatial_cache(state);
    let mut nodes = TransportNodes { node_of_cell: FxHashMap::default(), node_count: 0 };

    let mut node_of_settlement: FxHashMap<u32, usize> = FxHashMap::default();
    let mut settlement_cells: FxHashSet<usize> = FxHashSet::default();
    let mut sorted: Vec<&Settlement> = state.settlements.iter().collect();
    sorted.sort_by_key(|a| a.id);
    for s in sorted {
        let n = node_at(&mut nodes.node_of_cell, &mut nodes.node_count, s.cell_id as usize);
        node_of_settlement.insert(s.id, n);
        settlement_cells.insert(s.cell_id as usize);
    }
    let nbs = Neighbours { net, settlement_cells };

    let measure = ChainMeasure { net, state, dist: &spatial.half_edge_dist_meters, river_threshold };
    let (mut edges, edge_of_mesh_edge) = road_chain_edges(&measure, &nbs, &mut nodes);

    let lane_edge_ids: Vec<Option<usize>> = lanes
        .iter()
        .map(|lane| {
            let a = u32::try_from(lane.from_settlement_id).ok().and_then(|id| node_of_settlement.get(&id).copied())?;
            let b = u32::try_from(lane.to_settlement_id).ok().and_then(|id| node_of_settlement.get(&id).copied())?;
            let id = edges.len();
            edges.push(TransportEdge { id, a, b, length_km: lane.length_km, mode: lane.mode });
            Some(id)
        })
        .collect();

    let edges_of_link = transport_edges_of_links(net, &edge_of_mesh_edge);

    TransportBuild {
        graph: TransportGraph { node_count: nodes.node_count, edges, node_of_settlement },
        edges_of_link,
        edge_of_mesh_edge,
        lane_edge_ids,
    }
}
