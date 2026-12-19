//! Site context module (bank_mask_builder, bank_topology, build_city_site_context_args, build_city_site_context, city_site_context_road_conflict_at_args, and related modules).

pub mod bank_mask_builder;
pub mod bank_topology;
pub mod build_city_site_context_args;
pub mod build_city_site_context;
pub mod city_site_context_road_conflict_at_args;
pub mod station_site_layout;
pub mod clip_world_ring_to_local_box;
pub mod deflect_local_rail_polyline;
pub mod dry_center;
pub mod dry_grid_route;
pub mod get_world_water_index;
pub mod harbor_waterfront;
pub mod inland_center;
pub mod is_in_river;
pub mod layout_at;
pub mod local_river_extract;
pub mod push_gate_entry;
pub mod rail_approach_curve;
pub mod rail_approach_direct;
pub mod rail_approach_grid;
pub mod rail_approach_helpers;
pub mod rail_approach_junctions;
pub mod rail_approach_reach;
pub mod rail_approach_solver;
pub mod rail_approach_sweep;
pub mod rail_bank_guard;
pub mod rail_span_repair;
pub mod ring_box_helpers;
pub mod river_crossing;
pub mod river_harbor_fallback;
pub mod river_line_clip;
pub mod river_polygons;
pub mod route_corridors;
pub mod station_siting;
pub mod road_gates;
pub mod road_conflict_at;
pub mod road_conflict_helpers;
pub mod road_conflict_search;
pub mod scan_shore_rings;
pub mod site_frame;
pub mod site_hub;
pub mod site_hub_corridor;
pub mod site_queries;
pub mod spring_sanctuary;
pub mod station_outline;
pub mod station_throat;
pub mod transit_hubs;
pub mod water_bearing_rad;

pub use build_city_site_context::build_city_site_context;
pub use get_world_water_index::{
    CityCaches, CitySiteContext,
    RailStationMode,
};
