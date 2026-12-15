//! Port of packages/generator/src/transport-networks.ts (barrel) and the transport-networks/ directory.

pub mod compute_city_metrics;
pub mod upgrade_station_feeders;
pub mod generate_airship_network;
pub mod generate_teleportation_network;

pub use compute_city_metrics::{compute_city_metrics, TransportNetwork, SKYPORT_POPULATION_SCALE, TRANSPORT_NETWORK_ORDER};
pub use generate_airship_network::generate_transport_networks;
pub use upgrade_station_feeders::{
    pave_for_rail, restore_station_feeders, shares_road_component_with_another, upgrade_station_feeders, RAIL_SHARE_OF_PAVED,
};
