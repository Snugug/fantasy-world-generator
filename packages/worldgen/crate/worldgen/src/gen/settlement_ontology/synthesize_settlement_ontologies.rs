//! Port of packages/generator/src/settlement-ontology/synthesize-settlement-ontologies.ts.
//!
//! (`synthesize-settlement-ontologies-args.ts` and `settlement-ontologies-add-ward-args.ts` only
//! bundle the arguments; the Rust parts take them as parameters.)

use super::route_traffic::set_route_pilgrimage_and_military_traffic;
use super::settlement_lookups::build_settlement_lookups;
use super::synthesize_settlement::synthesize_settlement;
use crate::core::WorldState;

pub fn synthesize_settlement_ontologies(state: &mut WorldState) {
    let lookups = build_settlement_lookups(state);
    // The per-settlement parts read the rest of the state but never `state.settlements`.
    let mut settlements = std::mem::take(&mut state.settlements);
    for s in settlements.iter_mut() {
        synthesize_settlement(state, &lookups, s);
    }
    state.settlements = settlements;
    set_route_pilgrimage_and_military_traffic(state);
}
