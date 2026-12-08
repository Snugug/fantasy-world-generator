//! Port of packages/generator/src/city/wards-and-blocks/partition-city-wards.ts.

use super::choose_ward_seed::WardPartitionResult;
use crate::core::Prng;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::style_profiles::CityStyleProfile;

pub fn partition_city_wards(_ctx: &CitySiteContext, _profile: &CityStyleProfile, _rng: &mut Prng) -> WardPartitionResult {
    todo!("wards-and-blocks port")
}
