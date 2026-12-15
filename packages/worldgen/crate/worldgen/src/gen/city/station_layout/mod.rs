//! Port of packages/generator/src/city/station-layout.ts (barrel) and the city/station-layout/ directory.
//!
//! See the TS barrel's doc comment for the layout rules.

pub mod add_id;
pub mod add_seg;
pub mod assign;
pub mod assign_station_services;
pub mod assign_station_services_args;
pub mod cut_path;
pub mod fan_at;
pub mod lay_platform_tracks;
pub mod lay_yard;
pub mod layout_station_once;
pub mod layout_station_once_args;
pub mod plan_depot;
pub mod route_train;
pub mod segment_near_station;
pub mod service_paths;
pub mod station_calls;
pub mod station_layout;
pub mod turnout_curve;
pub mod yard_choice;

pub use segment_near_station::{
    footprint_outline_samples, on_station_footprint, on_station_platform, on_station_street_block, segment_near_station,
};
pub use assign_station_services::assign_station_services;
pub use station_calls::{
    layout_station, station_calls, station_goods_tonnes_per_day, DepotTargets, StationApproach, StationLayoutInput,
};
pub use station_layout::{
    diverge_length, diverge_offset, FootprintSeg, StationBuilding, StationDir, StationEnd, StationLayout,
    StationPlatformArea, StationPlatformKind, StationRect, StationServicePath, StationTrack, StationTrackRole,
    StationTrackService, AB, STATION_BANK_CLEARANCE_M, STATION_TRACK_DRAW_WIDTH_M, TRACK_HALF_WIDTH_M,
};
