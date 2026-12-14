//! Port of packages/generator/src/city/landmarks.ts (barrel) and the city/landmarks/ directory.

pub mod base_radius_m;
pub mod beside_street;
pub mod block1;
pub mod build_landmark_parts_args;
pub mod build_landmark_parts;
pub mod core_kinds;
pub mod is_blocked_spot;
pub mod landmark_parts_part2;
pub mod landmarks_init;
pub mod parts_2;
pub mod parts;
pub mod place_city_landmarks_args;
pub mod place_city_landmarks_part3;
pub mod place_city_landmarks_parts_args;
pub mod place_city_landmarks;
pub mod push_part;
pub mod rail_station_building;
pub mod street_segment_index;

pub use place_city_landmarks::place_city_landmarks;
pub use rail_station_building::rail_station_building;
pub use street_segment_index::{
    landmark_part_ring, polygon_segment_distance, transit_precinct_radius_m, LANDMARK_STREET_MARGIN_M,
};
