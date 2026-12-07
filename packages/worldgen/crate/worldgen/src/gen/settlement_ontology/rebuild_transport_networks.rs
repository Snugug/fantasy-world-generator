//! Port of packages/generator/src/settlement-ontology/rebuild-transport-networks.ts
//! (`generateRoutesAndEconomies` only so far; `completeTransportNetworks` and
//! `rebuildTransportNetworks` wait for the transport-networks port).

use crate::core::WorldState;
use crate::gen::cultures::generate_cultures_spread;
use crate::gen::languages::generate_languages_spread;
use crate::gen::religions::generate_religions;
use crate::gen::routes::{generate_routes, GenerateRoutesOpts};
use crate::gen::rural_economy::generate_rural_economy;
use crate::gen::settlement_ontology::synthesize_settlement_ontologies;

/// `generateRoutesAndEconomies(state, opts = {})`. With `transport` not `false` the routes stage
/// goes on to `generateTransportNetworks`, which is not ported yet (it panics there).
pub fn generate_routes_and_economies(state: &mut WorldState, opts: GenerateRoutesOpts) {
    generate_routes(state, opts);
    generate_cultures_spread(state);
    generate_religions(state);
    generate_languages_spread(state);
    synthesize_settlement_ontologies(state);
    generate_rural_economy(state);
}
