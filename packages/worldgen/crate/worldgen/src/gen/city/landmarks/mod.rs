//! City landmark placement and multi-part architectural geometry:
//! institution ordering, street/water/rail clearance, street-anchor and shoreline berthing,
//! architectural part builders, rail station buildings/canopies, and precursor ruins.

mod beside_street;
mod build_landmark_parts;
mod fallback_spots;
mod harbor_berth;
mod landmark_kind_shapes;
mod landmark_placement;
mod landmarks_init;
mod place_city_landmarks;
mod precursor_ruins;
mod rail_station_building;
mod spot_clearance;
mod station_canopies;
mod street_segment_index;
mod workshop_shapes;

pub use place_city_landmarks::place_city_landmarks;
pub use rail_station_building::rail_station_building;
pub use street_segment_index::{
    landmark_part_ring, transit_precinct_radius_m, LANDMARK_STREET_MARGIN_M,
};
