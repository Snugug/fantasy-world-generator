//! What a step over the land network costs a tonne of goods (`StepCosts`, `link_current_cost`).

use super::{mode_of_surface, surface_change, surface_of};
use crate::core::WorldState;
use crate::gen::economy_trade::{mode_cost_per_tonne_km, TransportMode};
use crate::gen::land_network::{
    road_effective_km_with, trail_cost_per_meter_with, LandLink, LandNetwork, RoadSurface, TrailCostCaches,
    TrailCostContext, TRAIL_REUSE_FACTOR,
};
use crate::gen::road_graph::{half_edge_index, RouteSpatialCache};

/// The per-tonne cost of steps over one network, holding the world's cached measures so that a
/// search fetches them once instead of on every step. The costs are those of the plain functions
/// (`road_effective_km`, `trail_cost_per_meter`), which fetch the same caches on each call.
pub struct StepCosts<'a> {
    pub state: &'a WorldState,
    pub net: &'a LandNetwork,
    caches: TrailCostCaches,
    river_threshold: f64,
}

impl<'a> StepCosts<'a> {
    pub fn new(state: &'a WorldState, net: &'a LandNetwork, river_threshold: f64) -> Self {
        Self { state, net, caches: TrailCostCaches::of(state), river_threshold }
    }

    /// The world's route spatial cache.
    pub fn spatial(&self) -> &RouteSpatialCache {
        &self.caches.spatial
    }

    /// Trail travel cost per metre over half-edge `i` (from `u` to `v`) relative to flat open
    /// ground (≥ 1), for traffic bound for `goal_cell`.
    pub fn trail_terrain_factor(&self, [u, v]: [usize; 2], i: usize, goal_cell: usize) -> f64 {
        let graph = &self.net.road_graph;
        debug_assert_eq!(self.state.mesh.cell_neighbor_ids[i] as usize, v);
        // `edge_by_half_edge` mirrors `edges` for mesh neighbours (see `add_path`, `prune_unused_edges`).
        let flat = if graph.edge_by_half_edge[i] { TRAIL_REUSE_FACTOR } else { 1.0 };
        let context = TrailCostContext { road_graph: Some(graph), goal_cell: Some(goal_cell), forbid_ice_and_summits: false };
        trail_cost_per_meter_with(self.state, &self.caches, u, v, i, self.river_threshold, &context) / flat
    }

    /// Per-tonne cost of half-edge `i` (from `u` to `v`) at `surface`, for traffic bound for `goal_cell`.
    pub fn per_tonne(&self, [u, v]: [usize; 2], i: usize, surface: RoadSurface, goal_cell: usize) -> f64 {
        if surface == RoadSurface::Trail {
            return (self.spatial().half_edge_dist_meters[i] as f64 / 1000.0)
                * mode_cost_per_tonne_km(TransportMode::Trail)
                * self.trail_terrain_factor([u, v], i, goal_cell);
        }
        road_effective_km_with(self.state, self.spatial(), u, v, i, surface) * mode_cost_per_tonne_km(mode_of_surface(surface))
    }
}

/// `{ lengthKm, perTonne }` of a link along its current cells and surfaces.
pub fn link_current_cost(costs: &StepCosts<'_>, link: &LandLink) -> (f64, f64) {
    let dist = &costs.spatial().half_edge_dist_meters;
    let goal = link.cells[link.cells.len() - 1];
    let mut length_km = 0.0;
    let mut per_tonne = 0.0;
    let mut prev_surface: Option<RoadSurface> = None;
    for k in 0..link.cells.len() - 1 {
        let u = link.cells[k];
        let v = link.cells[k + 1];
        let i = half_edge_index(costs.state, u, v);
        let km = dist[i] as f64 / 1000.0;
        let surface = surface_of(costs.net, u, v);
        if let Some(prev) = prev_surface {
            per_tonne += surface_change(prev, surface);
        }
        prev_surface = Some(surface);
        length_km += km;
        per_tonne += costs.per_tonne([u, v], i, surface, goal);
    }
    (length_km, per_tonne)
}
