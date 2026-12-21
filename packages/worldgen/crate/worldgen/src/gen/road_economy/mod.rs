//! Road economy module (bend_lines, build_transport, economy_params, edge_users, consolidate_redundant_roads, and related modules).

pub mod bend_lines;
pub mod build_transport;
pub mod economy_params;
pub mod edge_users;
pub mod consolidate_redundant_roads;
pub mod find_upgrade_line;
pub mod post_roads;
mod reroute_link_line;
pub mod reroute_onto_existing_road;
pub mod run_paved_step;
pub mod run_road_economy;
pub mod settlement_cells_cache;
pub mod stretch_swap;
pub mod through_towns_on_the_way;

pub use build_transport::*;
pub use economy_params::*;
pub use run_paved_step::*;
pub use run_road_economy::*;
pub use settlement_cells_cache::RoadEconomyResult;
