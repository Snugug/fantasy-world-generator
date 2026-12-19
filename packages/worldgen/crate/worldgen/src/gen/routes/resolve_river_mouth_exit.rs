//! Port of packages/generator/src/routes/resolve-river-mouth-exit.ts.

use super::emit_sea_route::RoutesEmitSeaRoute;
use super::generate_routes_args::GenerateRoutesArgs;
use super::river_graph::route_river_network;
use super::river_mouth_exit::routes_resolve_river_mouth_exit_resolve_river_mouth_exit;
use super::routes_resolve_river_mouth_exit_args::RoutesResolveRiverMouthExitArgs;

/// Part of `generateRoutes`: the river-mouth block.
pub fn routes_resolve_river_mouth_exit<'s>(args: &GenerateRoutesArgs<'s>, emit_sea_route_part: &mut RoutesEmitSeaRoute<'s>, diag_meters: f64) {
    let given = RoutesResolveRiverMouthExitArgs { state: args.state, diag_meters };
    let resolve_river_mouth_exit_part = routes_resolve_river_mouth_exit_resolve_river_mouth_exit(&given);
    route_river_network(args.state, emit_sea_route_part, &resolve_river_mouth_exit_part);
}
