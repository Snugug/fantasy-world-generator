//! Port of packages/generator/src/settlement-ontology.ts (barrel) and the settlement-ontology/
//! directory. (`rebuild-transport-networks.ts` ports `completeTransportNetworks` and
//! `rebuildTransportNetworks`; `generateRoutesAndEconomies` is not ported.)

pub mod add_ward;
pub mod add_ward_2;
pub mod detect_terrain_features;
pub mod is_scholarly_hub;
pub mod raw_sectors;
pub mod register_endpoint;
pub mod settlement_map;
pub mod rebuild_transport_networks;
pub mod synthesize_settlement_ontologies;
pub mod wall_topology;

pub use rebuild_transport_networks::{complete_transport_networks, rebuild_transport_networks};
pub use synthesize_settlement_ontologies::synthesize_settlement_ontologies;
