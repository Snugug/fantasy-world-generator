//! Port of packages/generator/src/city/buildings/generate-city-buildings.ts.

use crate::core::{CityBuildingFootprint, CityLandmarkFeature, Prng};
use crate::gen::city::geom_helpers::CircleOccupancyGrid;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::style_profiles::CityStyleProfile;
use crate::gen::city::walls_and_water::WallsAndWaterResult;
use crate::gen::city::wards_and_blocks::WardPartitionResult;

#[allow(clippy::too_many_arguments)]
pub fn generate_city_buildings(
    _ctx: &CitySiteContext,
    _profile: &CityStyleProfile,
    _ward_part: &WardPartitionResult,
    _streets: &StreetNetworkResult,
    _walls_water: &WallsAndWaterResult,
    _occupancy: &mut CircleOccupancyGrid,
    _rng: &mut Prng,
    _landmarks: &[CityLandmarkFeature],
) -> Vec<CityBuildingFootprint> {
    todo!("buildings port")
}
