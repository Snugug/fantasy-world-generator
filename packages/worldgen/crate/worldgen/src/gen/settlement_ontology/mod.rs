//! Port of packages/generator/src/settlement-ontology.ts (barrel) and the settlement-ontology/
//! directory.

pub mod add_ward;
pub mod add_ward_2;
pub mod detect_terrain_features;
pub mod generate_routes_and_economies;
pub mod is_scholarly_hub;
pub mod raw_sectors;
pub mod register_endpoint;
pub mod settlement_map;
pub mod synthesize_settlement_ontologies;
pub mod wall_topology;
mod ward_layout;
pub mod water_features;

pub use generate_routes_and_economies::generate_routes_and_economies;
