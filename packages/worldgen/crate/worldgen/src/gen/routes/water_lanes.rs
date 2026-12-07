//! Port of packages/generator/src/routes/water-lanes.ts.

use super::emit_sea_route::set_route_length;
use super::find_sea_path::polyline_length_meters;
use super::generate_routes_args::GenerateRoutesOpts;
use crate::core::{Route, RouteMedium, WorldState};
use crate::gen::land_network::LandNetwork;

/// The parts of `RoutesEmitSeaRoute` this step reads, owned (they outlive the read borrow).
pub struct WaterLanesInput {
    pub land_network: LandNetwork,
    pub next_route_id: u32,
    pub river_threshold: f64,
    pub routes: Vec<Route>,
}

pub fn routes_water_lanes(state: &mut WorldState, opts: GenerateRoutesOpts, input: WaterLanesInput) {
    let WaterLanesInput { land_network, next_route_id, river_threshold, mut routes } = input;
    let radius = state.meta.planet_radius_meters;
    let _ = (land_network, next_route_id, river_threshold, opts);
    for r in routes.iter() {
        if r.medium != RouteMedium::Sea && r.medium != RouteMedium::River {
            continue;
        }
    }
    for r in routes.iter_mut() {
        if r.length_meters.is_none() {
            let len = polyline_length_meters(&r.coordinates, radius);
            set_route_length(r, len);
        }
    }
    state.routes = routes;
}
