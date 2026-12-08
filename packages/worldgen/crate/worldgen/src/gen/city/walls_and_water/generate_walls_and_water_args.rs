//! Port of packages/generator/src/city/walls-and-water/generate-walls-and-water-args.ts.

use crate::core::Prng;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::style_profiles::CityStyleProfile;

/// The arguments of `generateWallsAndWater`, as its parts take them.
pub struct GenerateWallsAndWaterArgs<'a, 'c> {
    pub ctx: &'a CitySiteContext<'c>,
    pub profile: &'a CityStyleProfile,
    pub streets: &'a StreetNetworkResult,
    pub rng: &'a mut Prng,
}
