//! TEMPORARY (fork R2): stand-ins for R1's road-graph / land-network API until port/rr-routes-graph
//! lands it. Deleted on merge; never part of the port.
#![allow(unused_variables, dead_code)]

use crate::core::{Settlement, WorldState};
use crate::gen::spline::Point2D;
use fmg_js::{JsMap, JsSet};
use std::rc::Rc;

pub type EdgeKey = (usize, usize);

pub fn road_edge_key(u: usize, v: usize) -> EdgeKey {
    if u < v {
        (u, v)
    } else {
        (v, u)
    }
}

pub fn compute_dry_land_components(state: &WorldState) -> Vec<i32> {
    todo!()
}

pub fn collect_settlement_hinterland(state: &WorldState, land_comp: &[i32], c0: usize) -> (JsSet<usize>, u32) {
    todo!()
}

pub fn half_edge_index(state: &WorldState, u: usize, v: usize) -> usize {
    todo!()
}

pub fn is_dry_land_cell(state: &WorldState, c: usize) -> bool {
    todo!()
}

pub type SettlementByCell<'a> = JsMap<usize, &'a Settlement>;

pub fn has_dry_cell_crossing(state: &WorldState, u: usize, v: usize, settlement_by_cell: &SettlementByCell) -> bool {
    todo!()
}

pub fn smooth_single_road_chain_coords(state: &WorldState, chain_cells: &[usize], settlement_by_cell: &SettlementByCell) -> Vec<Point2D> {
    todo!()
}

pub fn segment_stays_dry_land(state: &WorldState, p0: Point2D, p1: Point2D, hint_cell: usize) -> bool {
    todo!()
}

pub fn river_threshold_for(state: &WorldState) -> f64 {
    todo!()
}

pub struct RouteSpatialCache {
    pub peak_class: Vec<u8>,
    pub half_edge_dist_meters: Vec<f32>,
}

pub fn get_route_spatial_cache(state: &WorldState) -> Rc<RouteSpatialCache> {
    todo!()
}

pub struct RouteSearchScratch {}

pub fn create_route_search_scratch(cell_count: usize) -> RouteSearchScratch {
    todo!()
}

pub struct MeshPathResult {
    pub path: Vec<usize>,
    pub cost: f64,
    pub raw_meters: f64,
}

pub struct FindMeshPathOpts<'a> {
    pub min_cost_per_meter: f64,
    pub max_raw_meters: Option<f64>,
    pub max_cost: Option<f64>,
    pub scratch: Option<&'a mut RouteSearchScratch>,
}

pub fn find_mesh_path(
    state: &WorldState,
    start_cell: usize,
    goal_cell: usize,
    road_graph: &mut PlanarRoadGraphState,
    edge_cost: &mut dyn FnMut(usize, usize, usize) -> f64,
    opts: FindMeshPathOpts<'_>,
) -> Option<MeshPathResult> {
    todo!()
}

#[derive(Clone, Copy, Debug)]
pub struct NeighborDist {
    pub to: usize,
    pub dist: f64,
}

pub struct PlanarRoadGraphState {
    pub nodes: JsSet<usize>,
    pub edges: JsSet<EdgeKey>,
    pub node_neighbors: JsMap<usize, JsSet<usize>>,
    pub node_neighbor_dists: JsMap<usize, Vec<NeighborDist>>,
}

impl PlanarRoadGraphState {
    pub fn add_path(&mut self, state: &WorldState, cell_path: &[usize]) {
        todo!()
    }

    pub fn would_cross_existing(&mut self, state: &WorldState, u: usize, v: usize) -> bool {
        todo!()
    }
}

// ---- land-network ----

pub mod land_network {
    use super::*;

    pub type RoadSurface = crate::core::LandRouteSurface;

    pub const TRAIL_REUSE_FACTOR: f64 = 0.5;

    pub fn build_cost_per_km(tier: RoadSurface) -> f64 {
        todo!()
    }

    pub fn road_effective_km(state: &WorldState, u: usize, v: usize, i: usize, tier: RoadSurface) -> f64 {
        todo!()
    }

    pub struct TrailCostContext<'a> {
        pub road_graph: Option<&'a PlanarRoadGraphState>,
        pub goal_cell: Option<usize>,
        pub forbid_ice_and_summits: bool,
    }

    pub fn trail_cost_per_meter(
        state: &WorldState,
        u: usize,
        v: usize,
        i: usize,
        river_threshold: f64,
        context: &TrailCostContext<'_>,
    ) -> f64 {
        todo!()
    }

    pub fn build_cost(state: &WorldState, u: usize, v: usize, i: usize, tier: RoadSurface, river_threshold: f64) -> f64 {
        todo!()
    }

    #[derive(Clone, Debug)]
    pub struct LandLink {
        pub id: u32,
        pub from_settlement_id: u32,
        pub to_settlement_id: u32,
        pub cells: Vec<usize>,
    }

    pub struct EdgeSurfaces {}

    impl EdgeSurfaces {
        pub fn get(&self, key: &EdgeKey) -> Option<RoadSurface> {
            todo!()
        }
        pub fn set(&mut self, key: EdgeKey, s: RoadSurface) {
            todo!()
        }
        pub fn of_step(&self, u: usize, v: usize, i: usize) -> Option<RoadSurface> {
            todo!()
        }
        pub fn values(&self) -> impl Iterator<Item = RoadSurface> + '_ {
            std::iter::empty()
        }
    }

    pub struct LandNetwork {
        pub road_graph: PlanarRoadGraphState,
        pub links: Vec<LandLink>,
        pub surface_of_edge: EdgeSurfaces,
        pub pinned_edges: JsSet<EdgeKey>,
        pub ice_phase2_link_ids: Vec<u32>,
    }
}

