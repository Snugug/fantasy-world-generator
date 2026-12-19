//! Port of packages/generator/src/rural-economy/generate-rural-economy.ts.

use super::rural_cell_state::prepare_rural_cell_state;
use super::generate_rural_economy_args::GenerateRuralEconomyArgs;
use super::is_too_close::rural_economy_is_too_close;
use super::push_rural_route::rural_economy_push_rural_route;
use super::routes::rural_economy_routes;
use super::spur_priority::rural_economy_spur_priority;
use crate::core::WorldState;

/// Classifies countryside rural land use across every dry-land cell (`cells.ruralLandUse`) and
/// places historically & environmentally grounded `RuralSite` complexes (`state.ruralSites`).
pub fn generate_rural_economy(state: &mut WorldState) {
    let mut args = GenerateRuralEconomyArgs { state };
    let routes_part = rural_economy_routes(&mut args);
    if routes_part.n == 0 || args.state.settlements.is_empty() {
        args.state.rural_sites = Some(routes_part.pinned_sites);
        args.state.set_rural_routes(routes_part.rural_routes);
        return;
    }
    let mut b_part = prepare_rural_cell_state(&mut args, &routes_part);
    let mut is_too_close_part = rural_economy_is_too_close(&mut args, &routes_part, &mut b_part);
    let spur_priority_part = rural_economy_spur_priority(&mut args, &routes_part, &mut b_part, &mut is_too_close_part);
    rural_economy_push_rural_route(&mut args, routes_part, is_too_close_part, spur_priority_part);
}
