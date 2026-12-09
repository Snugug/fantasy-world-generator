//! Port of packages/generator/src/routes.ts (barrel) and packages/generator/src/routes/.

pub mod build_safe_sea_coordinates;
pub mod diag_meters;
pub mod emit_sea_route;
pub mod find_nearest_drawn_coast_point;
pub mod find_sea_path;
pub mod generate_routes;
pub mod generate_routes_args;
pub mod land_clearance_at;
pub mod landmass_index_of;
pub mod resolve_river_mouth_exit;
pub mod resolve_river_mouth_exit_2;
pub mod resolve_settlement_harbor;
pub mod river_graph;
pub mod routes_resolve_river_mouth_exit_args;
pub mod segment_stays_ocean;
pub mod step2;
pub mod water_lanes;

pub use find_sea_path::polyline_length_meters;
pub use generate_routes::generate_routes;
pub use generate_routes_args::GenerateRoutesOpts;
