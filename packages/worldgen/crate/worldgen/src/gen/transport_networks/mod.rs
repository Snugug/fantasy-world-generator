//! Transport networks module (compute_city_metrics, pave_for_rail, upgrade_station_feeders, generate_airship_network, generate_teleportation_network).

pub mod compute_city_metrics;
pub mod pave_for_rail;
mod paved_network;
pub mod upgrade_station_feeders;
pub mod generate_airship_network;
pub mod generate_teleportation_network;

pub use generate_airship_network::generate_transport_networks;
