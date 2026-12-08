//! Port of packages/generator/src/routes/generate-routes.ts.

use super::diag_meters::routes_diag_meters;
use super::emit_sea_route::{routes_emit_sea_route, RoutesEmitSeaRoute};
use super::generate_routes_args::{GenerateRoutesArgs, GenerateRoutesOpts};
use super::resolve_river_mouth_exit::routes_resolve_river_mouth_exit;
use super::water_lanes::{routes_water_lanes, WaterLanesInput};
use crate::core::WorldState;

pub fn generate_routes(state: &mut WorldState, opts: GenerateRoutesOpts) {
    let input = {
        let _memo = crate::memo::MemoScope::enter();
        let args = GenerateRoutesArgs { state: &*state, opts };
        let mut emit_sea_route_part = routes_emit_sea_route(&args);
        let diag_meters_part = routes_diag_meters(&args, &mut emit_sea_route_part);
        if !emit_sea_route_part.harbors.is_empty() && !args.state.rivers.is_empty() {
            routes_resolve_river_mouth_exit(&args, &mut emit_sea_route_part, diag_meters_part);
        }
        let RoutesEmitSeaRoute { land_network, next_route_id, river_threshold, routes, .. } = emit_sea_route_part;
        WaterLanesInput { land_network, next_route_id, river_threshold, routes }
    };
    routes_water_lanes(state, opts, input);
}
