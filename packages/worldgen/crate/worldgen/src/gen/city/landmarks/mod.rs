//! Port of packages/generator/src/city/landmarks.ts (barrel) and the city/landmarks/ directory.

pub mod base_radius_m;
pub mod beside_street;
pub mod build_landmark_parts_args;
pub mod build_landmark_parts;
pub mod core_kinds;
mod fallback_spots;
mod harbor_berth;
pub mod is_blocked_spot;
mod landmark_kind_shapes;
pub mod landmarks_init;
pub mod parts;
pub mod place_city_landmarks_args;
pub mod place_city_landmarks_parts_args;
pub mod place_city_landmarks;
mod precursor_ruins;
mod push_landmark_feature;
pub mod push_part;
pub mod rail_station_building;
mod station_canopies;
pub mod street_segment_index;
mod workshop_shapes;

pub use place_city_landmarks::place_city_landmarks;
pub use rail_station_building::rail_station_building;
pub use street_segment_index::{
    landmark_part_ring, transit_precinct_radius_m, LANDMARK_STREET_MARGIN_M,
};
