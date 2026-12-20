//! Entry point for city building footprint generation.

use super::buildings_init::init_building_placer;
use super::placement_passes::run_placement_passes;
use crate::core::{CityBuildingFootprint, CityLandmarkFeature, Prng};
use crate::gen::city::geom_helpers::CircleOccupancyGrid;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::style_profiles::CityStyleProfile;
use crate::gen::city::walls_and_water::WallsAndWaterResult;
use crate::gen::city::wards_and_blocks::WardPartitionResult;

/// Shared inputs for city building placement passes.
pub(super) struct BuildingGenArgs<'a, 'c> {
    pub ctx: &'a CitySiteContext<'c>,
    pub profile: &'a CityStyleProfile,
    pub ward_part: &'a WardPartitionResult,
    pub streets: &'a StreetNetworkResult,
    pub walls_water: &'a WallsAndWaterResult,
    pub occupancy: &'a mut CircleOccupancyGrid,
    pub rng: &'a mut Prng,
    pub landmarks: &'a [CityLandmarkFeature],
}

/// Generates building footprints across street frontages, interior blocks, and station yards.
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
    let mut args = BuildingGenArgs { ctx, profile, ward_part, streets, walls_water, occupancy, rng, landmarks };
    let mut placer = init_building_placer(&args);
    run_placement_passes(&mut args, &mut placer);
    placer.buildings
}
