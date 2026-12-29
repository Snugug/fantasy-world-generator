//! Settlement site context synthesis (`CitySiteContext`) and world water indexing (`CityCaches`).
//!
//! Pipeline orchestrated by [`build_city_site_context`]:
//! 1. Resolve architectural identity, city envelope, elevation plane, and local landmass/lake/river geometry (`site_build`, `site_frame`, `site_queries`, `clip_world_ring_to_local_box`, `river_polygons`, `local_river_extract`).
//! 2. Resolve dry civic center and connected dry-land bank topology (`dry_center`, `inland_center`, `bank_topology`, `bank_mask_builder`).
//! 3. Scan coastal/lake shores and harbor waterfronts (`scan_shore_rings`, `harbor_waterfront`, `river_harbor_fallback`).
//! 4. Extract incoming road/rail/water/airship/teleport corridors, classify rail station mode, and trim the dry envelope (`route_corridors`, `shoreline_and_rail_mode`).
//! 5. Resolve street axes, road gates, and initial transit hub anchors (`axes_and_gates`, `road_gates`).
//! 6. Site the rail station clear of water, plaza, and roads (`site_hub`, `site_hub_corridor`, `station_layout_eval`, `station_siting`, `road_conflict_helpers`, `road_conflict_search`).
//! 7. Solve dry rail approaches / deflection, place skyport and teleport hubs, and detect civic spring sanctuaries (`rail_deflection`, `rail_approach_*`, `rail_bank_guard`, `rail_span_repair`, `station_throat`, `spring_sanctuary`, `transit_hubs`).

mod axes_and_gates;
mod bank_mask_builder;
pub mod bank_topology;
pub mod build_city_site_context;
mod clip_world_ring_to_local_box;
mod dry_center;
mod dry_grid_route;
pub mod get_world_water_index;
mod harbor_waterfront;
mod inland_center;
mod local_river_extract;
mod rail_approach_curve;
mod rail_approach_direct;
mod rail_approach_grid;
mod rail_approach_helpers;
mod rail_approach_junctions;
mod rail_approach_reach;
mod rail_approach_solver;
mod rail_approach_sweep;
mod rail_bank_guard;
mod rail_deflection;
mod rail_span_repair;
mod ring_box_helpers;
mod river_crossing;
mod river_harbor_fallback;
mod river_line_clip;
pub mod river_polygons;
mod road_conflict_helpers;
mod road_conflict_search;
mod road_gates;
mod route_corridors;
mod scan_shore_rings;
mod shoreline_and_rail_mode;
mod site_build;
mod site_frame;
mod site_hub;
mod site_hub_corridor;
mod site_hub_terminus;
mod site_queries;
pub mod spring_sanctuary;
mod station_layout_eval;
mod station_siting;
mod station_throat;
mod transit_hubs;

pub use build_city_site_context::build_city_site_context;
pub use get_world_water_index::{CityCaches, CitySiteContext, RailStationMode};
