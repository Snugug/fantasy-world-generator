//! Port of packages/generator/src/settlement-ontology/synthesize-settlement-ontologies.ts.
//!
//! (`synthesize-settlement-ontologies-args.ts` and `settlement-ontologies-add-ward-args.ts` only
//! bundle the arguments; the Rust parts take them as parameters.)

use super::add_ward::settlement_ontologies_add_ward;
use super::register_endpoint::settlement_ontologies_register_endpoint;
use super::settlement_map::settlement_ontologies_settlement_map;
use crate::core::WorldState;

pub fn synthesize_settlement_ontologies(state: &mut WorldState) {
    let register_endpoint_part = settlement_ontologies_register_endpoint(state);
    // The per-settlement parts read the rest of the state but never `state.settlements`.
    let mut settlements = std::mem::take(&mut state.settlements);
    for s in settlements.iter_mut() {
        settlement_ontologies_add_ward(state, &register_endpoint_part, s);
    }
    state.settlements = settlements;
    settlement_ontologies_settlement_map(state);
}
