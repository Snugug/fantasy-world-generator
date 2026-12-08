//! Port of packages/generator/src/city/landmarks/place-city-landmarks.ts.

use crate::core::{CityLandmarkFeature, Prng};
use crate::gen::city::geom_helpers::CircleOccupancyGrid;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::style_profiles::CityStyleProfile;
use crate::gen::city::walls_and_water::WallsAndWaterResult;
use crate::gen::city::wards_and_blocks::WardPartitionResult;

pub fn place_city_landmarks(
    _ctx: &CitySiteContext,
    _profile: &CityStyleProfile,
    _ward_part: &WardPartitionResult,
    _streets: &StreetNetworkResult,
    _walls_water: &WallsAndWaterResult,
    _occupancy: &mut CircleOccupancyGrid,
    _rng: &mut Prng,
) -> Vec<CityLandmarkFeature> {
    todo!("landmarks port")
}
