//! Port of packages/generator/src/rural-economy/routes.ts.
//!
//! The TS part also returns aliases of `state.mesh`, `state.cells`, `state.settlements`,
//! `state.cultures`, `state.namebases`, `state.routes` and `cells.ruralLandUse` (`landUse`); the Rust
//! parts read those through `args.state`.

use super::generate_rural_economy_args::GenerateRuralEconomyArgs;
use crate::core::{Route, RuralSite};
use fmg_js::jsb::Uint8Array;

/// Part of `generateRuralEconomy`: the values `ruralEconomyRoutes` creates.
pub struct RuralEconomyRoutes {
    pub n: usize,
    pub pinned_sites: Vec<RuralSite>,
    pub rural_routes: Vec<Route>,
}

/// Part of `generateRuralEconomy`: `mesh`, `cells`, `settlements`, `cultures`, `namebases`, `routes`
/// and what goes with them.
pub fn rural_economy_routes(args: &mut GenerateRuralEconomyArgs) -> RuralEconomyRoutes {
    let state = &mut *args.state;
    // Clear previously generated unpinned rural-site spur routes before regenerating
    let rural_routes: Vec<Route> =
        state.rural_routes.as_deref().unwrap_or(&[]).iter().filter(|r| r.pinned).cloned().collect();
    let n = state.mesh.cell_count as usize;
    if state.cells.rural_land_use.as_ref().is_none_or(|l| l.len() != n) {
        state.cells.rural_land_use = Some(Uint8Array::zeros(n));
    }
    let pinned_sites: Vec<RuralSite> =
        state.rural_sites.as_deref().unwrap_or(&[]).iter().filter(|s| s.pinned).cloned().collect();
    RuralEconomyRoutes { n, pinned_sites, rural_routes }
}
