//! Port of packages/generator/src/city/walls-and-water/generate-walls-and-water.ts.

use super::build_wall_circuit_ring::WallsAndWaterResult;
use crate::core::Prng;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::style_profiles::CityStyleProfile;

pub fn generate_walls_and_water(
    _ctx: &CitySiteContext,
    _profile: &CityStyleProfile,
    _streets: &StreetNetworkResult,
    _rng: &mut Prng,
) -> WallsAndWaterResult {
    todo!("walls-and-water port")
}
