//! Rural economy generation pipeline: land-use classification, site placement, and spur routing.

use super::rural_cell_state::prepare_rural_cell_state;
use super::site_candidates::prepare_site_candidates;
use super::spur_network::prepare_spur_network;
use super::spur_router::route_rural_spurs;
use crate::core::{Route, RuralSite, WorldState};
use crate::jsb::Uint8Array;

/// Preserved pinned rural sites and spur routes collected before regeneration.
pub(super) struct PinnedRuralState {
    pub(super) n: usize,
    pub(super) pinned_sites: Vec<RuralSite>,
    pub(super) rural_routes: Vec<Route>,
}

/// Initializes `cells.rural_land_use` and retains any user-pinned rural sites and spur routes.
fn collect_pinned_rural_state(state: &mut WorldState) -> PinnedRuralState {
    let rural_routes: Vec<Route> =
        state.rural_routes.as_deref().unwrap_or(&[]).iter().filter(|r| r.pinned).cloned().collect();
    let n = state.mesh.cell_count as usize;
    if state.cells.rural_land_use.as_ref().is_none_or(|l| l.len() != n) {
        state.cells.rural_land_use = Some(Uint8Array::zeros(n));
    }
    let pinned_sites: Vec<RuralSite> =
        state.rural_sites.as_deref().unwrap_or(&[]).iter().filter(|s| s.pinned).cloned().collect();
    PinnedRuralState { n, pinned_sites, rural_routes }
}

/// Classifies countryside rural land use across every dry-land cell (`cells.ruralLandUse`) and
/// places historically & environmentally grounded `RuralSite` complexes (`state.ruralSites`).
pub fn generate_rural_economy(state: &mut WorldState) {
    let pinned = collect_pinned_rural_state(state);
    if pinned.n == 0 || state.settlements.is_empty() {
        state.rural_sites = Some(pinned.pinned_sites);
        state.rural_routes = Some(pinned.rural_routes);
        return;
    }
    let mut cell_state = prepare_rural_cell_state(state, &pinned);
    let mut candidates = prepare_site_candidates(state, &pinned, &mut cell_state);
    let spur_network = prepare_spur_network(state, &pinned, &mut cell_state, &mut candidates);
    route_rural_spurs(state, pinned, candidates, spur_network);
}
