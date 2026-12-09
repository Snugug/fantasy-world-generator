//! Port of packages/generator/src/city/landmarks/place-city-landmarks.ts.

use super::is_blocked_spot::place_city_landmarks_is_blocked_spot;
use crate::core::{CityLandmarkFeature, Prng};
use crate::gen::city::geom_helpers::CircleOccupancyGrid;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::style_profiles::CityStyleProfile;
use crate::gen::city::walls_and_water::WallsAndWaterResult;
use crate::gen::city::wards_and_blocks::WardPartitionResult;

pub fn place_city_landmarks(
    ctx: &CitySiteContext,
    _profile: &CityStyleProfile,
    ward_part: &WardPartitionResult,
    streets: &StreetNetworkResult,
    walls_water: &WallsAndWaterResult,
    occupancy: &mut CircleOccupancyGrid,
    rng: &mut Prng,
) -> Vec<CityLandmarkFeature> {
    let mut st = place_city_landmarks_is_blocked_spot(ctx, ward_part, streets, walls_water, occupancy, rng);
    // `placeCityLandmarksCOREKINDS` (CORE_KINDS, OUTER_KINDS, wardById) is core_kinds.rs.
    let mut i = 0;
    while i < st.pending.len() {
        st.place_city_landmarks_parts(i);
        i += 1;
    }
    st.place_city_landmarks_place_city_landmarks_part3();
    st.landmarks
}
