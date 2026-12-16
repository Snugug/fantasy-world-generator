//! Port of `generateRoutesAndEconomies` from
//! packages/generator/src/settlement-ontology/rebuild-transport-networks.ts.

use super::synthesize_settlement_ontologies::synthesize_settlement_ontologies;
use crate::core::WorldState;
use crate::gen::cultures::generate_cultures_spread;
use crate::gen::languages::generate_languages_spread;
use crate::gen::religions::generate_religions;
use crate::gen::routes::generate_routes;
use crate::gen::rural_economy::generate_rural_economy;

/// `generateRoutesAndEconomies(state)`.
pub fn generate_routes_and_economies(state: &mut WorldState) {
    generate_routes(state);
    generate_cultures_spread(state);
    generate_religions(state);
    generate_languages_spread(state);
    synthesize_settlement_ontologies(state);
    generate_rural_economy(state);
}
