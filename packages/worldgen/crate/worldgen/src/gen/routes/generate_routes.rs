//! Land, maritime, and navigable river-estuary route network generation.

use super::cross_sea_corridors::build_cross_sea_corridors;
use super::emit_sea_route::{routes_emit_sea_route, RoutesEmitSeaRoute};
use super::river_graph::route_river_network;
use super::river_mouth_exit::RiverMouthExitResolver;
use super::water_lanes::{routes_water_lanes, WaterLanesInput};
use crate::core::WorldState;

/// Generates land trail webs, coastal and cross-sea maritime lanes, navigable river-mouth routes,
/// and water-lane smoothing on `state`.
pub fn generate_routes(state: &mut WorldState) {
    let input = {
        let _memo = crate::memo::MemoScope::enter();
        let state_ref: &WorldState = &*state;
        let (mut emit_sea_route_part, land_network) = routes_emit_sea_route(state_ref);
        let diag_meters = build_cross_sea_corridors(state_ref, &mut emit_sea_route_part);
        if !emit_sea_route_part.harbors.is_empty() && !state_ref.rivers.is_empty() {
            let mouth_resolver = RiverMouthExitResolver::new(state_ref, diag_meters);
            route_river_network(state_ref, &mut emit_sea_route_part, &mouth_resolver);
        }
        emit_sea_route_part.draw_pending_sea_lanes(state_ref);
        let RoutesEmitSeaRoute { next_route_id, river_threshold, routes, .. } = emit_sea_route_part;
        WaterLanesInput { land_network, next_route_id, river_threshold, routes }
    };
    routes_water_lanes(state, input);
}
