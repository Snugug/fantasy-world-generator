//! Port of packages/generator/src/city/street-networks.ts (barrel) and the city/street-networks/ directory.

pub mod add_crossing;
pub mod add_line_body;
pub mod add_line;
pub mod add_spoke;
pub mod bridge_connectivity;
pub mod compute_main_road_components;
pub mod connect_key_landmarks;
pub mod connect_point_to_main_road_network;
pub mod cut_line_2;
pub mod cut_line;
mod cut_main_line;
pub mod encode_new_raw_lines;
pub mod ensure_main_road_connectivity;
pub mod finalize_street_run;
pub mod generate_street_network_args;
pub mod generate_street_network;
pub mod highway_handoff;
pub mod highway_handoff_probes;
pub mod is_in_rail_eminent_domain;
mod join_cut_ends;
pub mod on_street;
pub mod outer_fracs_2;
pub mod outer_fracs;
pub mod raw_street_line;
pub mod river_crossing_plan;
pub mod route_main_bypass;
pub mod sample_adaptive_curve;
pub mod sanitize_rail_spurs;
pub mod step;
pub mod street_network_cut_line_args;
pub mod street_network_patterns;
pub mod tail_to_junction;

pub use generate_street_network::generate_street_network;
pub use raw_street_line::{RailAnchorMode, RawStreetLine, StreetNetworkResult};
