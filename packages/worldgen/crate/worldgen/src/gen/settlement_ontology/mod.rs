//! Settlement ontology module (civic_institutions, commercial_institutions, craft_institutions, detect_terrain_features, generate_routes_and_economies, and related modules).

mod civic_institutions;
mod commercial_institutions;
mod craft_institutions;
pub mod detect_terrain_features;
pub mod generate_routes_and_economies;
mod religious_institutions;
mod route_traffic;
mod sector_weights;
mod settlement_lookups;
mod settlement_site;
mod synthesize_settlement;
pub mod synthesize_settlement_ontologies;
mod ward_layout;
mod ward_list;
pub mod water_features;

pub use generate_routes_and_economies::generate_routes_and_economies;
