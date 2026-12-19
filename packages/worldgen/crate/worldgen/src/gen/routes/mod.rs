//! Routes module (build_safe_sea_coordinates, diag_meters, emit_sea_route, find_nearest_drawn_coast_point, find_sea_path, and related modules).

pub mod build_safe_sea_coordinates;
pub mod diag_meters;
pub mod emit_sea_route;
pub mod find_nearest_drawn_coast_point;
pub mod find_sea_path;
pub mod generate_routes;
pub mod generate_routes_args;
pub mod land_clearance_at;
pub mod landmass_index_build;
pub mod landmass_index_of;
pub mod ocean_clearance_grid;
pub mod resolve_river_mouth_exit;
pub mod resolve_settlement_harbor;
pub mod river_graph;
pub mod river_graph_snap;
pub mod river_inland_legs;
pub mod river_mouth_exit;
pub mod river_mouth_link;
pub mod river_mouth_routes;
pub mod river_mouth_sea_link;
pub mod river_mouth_seam;
pub mod river_mouth_site;
pub mod river_thalweg;
pub mod routes_resolve_river_mouth_exit_args;
pub mod sea_hairpins;
pub mod sea_lane_refine;
pub mod sea_loop_prune;
pub mod sea_network_builder;
pub mod sea_smooth;
pub mod segment_stays_ocean;
pub mod water_lanes;

pub use find_sea_path::polyline_length_meters;
pub use generate_routes::generate_routes;
