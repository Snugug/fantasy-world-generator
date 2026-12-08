//! Port of packages/generator/src/city/buildings/generate-city-buildings.ts.

use super::generate_city_buildings_args::GenerateCityBuildingsArgs;
use super::shed::city_buildings_shed;
use super::try_place_building::city_buildings_try_place_building;
use crate::core::{CityBuildingFootprint, CityLandmarkFeature, Prng};
use crate::gen::city::geom_helpers::CircleOccupancyGrid;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::style_profiles::CityStyleProfile;
use crate::gen::city::walls_and_water::WallsAndWaterResult;
use crate::gen::city::wards_and_blocks::WardPartitionResult;

#[allow(clippy::too_many_arguments)]
pub fn generate_city_buildings(
    ctx: &CitySiteContext,
    profile: &CityStyleProfile,
    ward_part: &WardPartitionResult,
    streets: &StreetNetworkResult,
    walls_water: &WallsAndWaterResult,
    occupancy: &mut CircleOccupancyGrid,
    rng: &mut Prng,
    landmarks: &[CityLandmarkFeature],
) -> Vec<CityBuildingFootprint> {
    let mut args = GenerateCityBuildingsArgs { ctx, profile, ward_part, streets, walls_water, occupancy, rng, landmarks };
    let mut part = city_buildings_try_place_building(&mut args);
    city_buildings_shed(&mut args, &mut part);
    part.buildings
}
