//! Port of packages/generator/src/city/wards-and-blocks/build-realized-urban-pad.ts.

use crate::core::{CityBuildingFootprint, CityGroundArea, CityLandmarkFeature, Prng};
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::walls_and_water::WallsAndWaterResult;

pub fn build_realized_urban_pad(
    _ctx: &CitySiteContext,
    _streets: &StreetNetworkResult,
    _walls_water: &WallsAndWaterResult,
    _landmarks: &[CityLandmarkFeature],
    _buildings: &[CityBuildingFootprint],
) -> Option<Vec<Pt>> {
    todo!("wards-and-blocks port")
}

pub fn append_arboreal_canopy_crowns(
    _ctx: &CitySiteContext,
    _ground_areas: &mut Vec<CityGroundArea>,
    _buildings: &[CityBuildingFootprint],
    _landmarks: &[CityLandmarkFeature],
    _rng: &mut Prng,
) {
    todo!("wards-and-blocks port")
}
