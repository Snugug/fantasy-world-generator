//! Port of packages/generator/src/city/peri-urban/build-peri-urban-belt.ts.

use crate::core::{CityBuildingFootprint, CityLandmarkFeature, CityPeriUrbanBelt, Prng};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::walls_and_water::WallsAndWaterResult;

pub fn build_peri_urban_belt(
    _ctx: &CitySiteContext,
    _streets: &StreetNetworkResult,
    _walls_water: &WallsAndWaterResult,
    _landmarks: &[CityLandmarkFeature],
    _buildings: &[CityBuildingFootprint],
    _rng: &mut Prng,
) -> Option<CityPeriUrbanBelt> {
    todo!("peri-urban port")
}
