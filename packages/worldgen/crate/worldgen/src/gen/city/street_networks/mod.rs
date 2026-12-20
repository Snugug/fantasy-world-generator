//! Urban street-network generation for settlements.
//!
//! Layout pipeline (`generate_street_network`):
//! 1. **Setup & primitives** (`network_setup`, `street_primitives`, `street_line_emitter`,
//!    `street_line_walk`, `finalize_street_run`) — dry-land clipping, railway right-of-way mask,
//!    spokes, rings, and bank-to-bank bridge proposals.
//! 2. **Pattern emitters** (`street_network_patterns`, `orthogonal_grid_pattern`,
//!    `radial_burgage_pattern`, `canal_ring_streets`, `exotic_street_patterns`) — style-driven
//!    grids, radials, canal rings, and non-human layouts.
//! 3. **Gates, hubs & connectivity** (`hub_avenues_and_crossings`, `gate_avenues`,
//!    `ensure_main_road_connectivity`, `compute_main_road_components`, `link_road_components`,
//!    `connect_point_to_main_road_network`) — regional gate avenues, transit hubs, and main-road
//!    component linking.
//! 4. **Bridges & embankments** (`river_crossing_plan`, `bridge_connectivity`, `bridgehead_links`) —
//!    embankment streets, fallback crossings, deck clearance, and bridgehead attachment.
//! 5. **Station footprint cutting** (`station_street_cut`, `cut_street_at_station`, `cut_main_line`,
//!    `route_main_bypass`, `validate_main_bypass`, `tail_to_junction`, `station_cut_rejoin`,
//!    `station_yard_access`) — cutting, bypassing, rejoining, and goods-yard access around stations.
//! 6. **Post-processing & encoding** (`street_encoding`, `running_line_crossings`,
//!    `precinct_street_cuts`, `sanitize_rail_spurs`, `connect_key_landmarks`, `landmark_outlines`,
//!    `highway_handoff`, `highway_handoff_probes`) — rail crossings, transit precincts, pond/water
//!    clipping, landmark spurs, and regional highway handoffs.

// Core types & entry point
pub(crate) mod generate_street_network;
pub(crate) mod raw_street_line;
mod network_setup;

// Line emission & geometry primitives
mod finalize_street_run;
mod street_line_emitter;
mod street_line_walk;
mod street_primitives;

// Street-network pattern emitters
mod canal_ring_streets;
mod exotic_street_patterns;
mod orthogonal_grid_pattern;
mod radial_burgage_pattern;
mod street_network_patterns;

// Gates, transit hubs & road-graph connectivity
mod compute_main_road_components;
mod connect_point_to_main_road_network;
mod ensure_main_road_connectivity;
mod gate_avenues;
mod hub_avenues_and_crossings;
mod link_road_components;

// River crossings, bridges & embankments
mod bridge_connectivity;
mod bridgehead_links;
pub mod river_crossing_plan;

// Rail-station street cutting, bypasses & yard access
mod cut_main_line;
mod cut_street_at_station;
mod route_main_bypass;
mod station_cut_rejoin;
mod station_street_cut;
mod station_yard_access;
mod tail_to_junction;
mod validate_main_bypass;

// Running-line crossings, precinct cuts, encoding, landmarks & highway handoff
pub(crate) mod connect_key_landmarks;
pub(crate) mod highway_handoff;
mod highway_handoff_probes;
mod landmark_outlines;
mod precinct_street_cuts;
mod running_line_crossings;
pub(crate) mod sanitize_rail_spurs;
mod street_encoding;

pub use generate_street_network::generate_street_network;
pub use raw_street_line::{RailAnchorMode, RawStreetLine, StreetNetworkResult};
