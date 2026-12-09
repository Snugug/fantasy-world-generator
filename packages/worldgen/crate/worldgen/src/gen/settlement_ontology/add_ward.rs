//! Port of packages/generator/src/settlement-ontology/add-ward.ts.
//!
//! Part of `synthesizeSettlementOntologies`: one settlement's synthesis. `cells.ts` (a pass-through
//! of the register-endpoint part) needs no Rust counterpart: the parts read `rep` directly.

use super::add_ward_2::settlement_ontologies_add_ward_add_ward;
use super::is_scholarly_hub::settlement_ontologies_add_ward_is_scholarly_hub;
use super::raw_sectors::settlement_ontologies_add_ward_raw_sectors;
use super::register_endpoint::SettlementOntologiesRegisterEndpoint;
use super::wall_topology::settlement_ontologies_add_ward_wall_topology;
use crate::core::{Settlement, WorldState};

/// `state.settlements` is taken out of `state` while this runs (no part reads it).
pub fn settlement_ontologies_add_ward(state: &WorldState, rep: &SettlementOntologiesRegisterEndpoint, s: &mut Settlement) {
    if s.pinned {
        return;
    }
    let mut wall_topology_part = settlement_ontologies_add_ward_wall_topology(state, rep, s);
    let is_scholarly_hub_part = settlement_ontologies_add_ward_is_scholarly_hub(state, rep, s, &mut wall_topology_part);
    let add_ward_part = settlement_ontologies_add_ward_add_ward(s, &mut wall_topology_part, &is_scholarly_hub_part);
    settlement_ontologies_add_ward_raw_sectors(state, rep, s, wall_topology_part, is_scholarly_hub_part, add_ward_part);
}
