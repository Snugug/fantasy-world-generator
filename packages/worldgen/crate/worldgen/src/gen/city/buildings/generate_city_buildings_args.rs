//! Port of packages/generator/src/city/buildings/generate-city-buildings-args.ts.

use crate::core::{CityLandmarkFeature, Prng};
use crate::gen::city::geom_helpers::CircleOccupancyGrid;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::style_profiles::CityStyleProfile;
use crate::gen::city::walls_and_water::WallsAndWaterResult;
use crate::gen::city::wards_and_blocks::WardPartitionResult;

/// The arguments of `generateCityBuildings`, as its parts take them.
pub struct GenerateCityBuildingsArgs<'a, 'c> {
    pub ctx: &'a CitySiteContext<'c>,
    pub profile: &'a CityStyleProfile,
    pub ward_part: &'a WardPartitionResult,
    pub streets: &'a StreetNetworkResult,
    pub walls_water: &'a WallsAndWaterResult,
    pub occupancy: &'a mut CircleOccupancyGrid,
    pub rng: &'a mut Prng,
    pub landmarks: &'a [CityLandmarkFeature],
}
