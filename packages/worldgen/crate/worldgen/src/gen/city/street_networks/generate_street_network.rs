//! Port of packages/generator/src/city/street-networks/generate-street-network.ts.

use super::raw_street_line::StreetNetworkResult;
use crate::core::Prng;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::style_profiles::CityStyleProfile;

/// The closure state of `generateStreetNetwork` that `connectKeyLandmarks` keeps using (defined by the street-network port).
pub struct StreetNetworkState {}

pub fn generate_street_network(_ctx: &CitySiteContext, _profile: &CityStyleProfile, _rng: &mut Prng) -> StreetNetworkResult {
    todo!("street-networks port")
}
