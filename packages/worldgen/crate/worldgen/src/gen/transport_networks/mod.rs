//! Port of packages/generator/src/transport-networks.ts (barrel) and the transport-networks/ directory.

pub mod compute_city_metrics;
pub mod pave_for_rail;
pub mod upgrade_station_feeders;
pub mod generate_airship_network;
pub mod generate_teleportation_network;

pub use generate_airship_network::generate_transport_networks;
