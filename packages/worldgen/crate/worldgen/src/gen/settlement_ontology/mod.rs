//! Port of packages/generator/src/settlement-ontology.ts (barrel) and the settlement-ontology/
//! directory.

pub mod add_ward;
pub mod add_ward_2;
pub mod detect_terrain_features;
pub mod is_scholarly_hub;
pub mod raw_sectors;
pub mod rebuild_transport_networks;
pub mod register_endpoint;
pub mod settlement_map;
pub mod synthesize_settlement_ontologies;
pub mod wall_topology;
pub mod water_features;

pub use rebuild_transport_networks::{complete_transport_networks, generate_routes_and_economies, rebuild_transport_networks};
pub use synthesize_settlement_ontologies::synthesize_settlement_ontologies;
