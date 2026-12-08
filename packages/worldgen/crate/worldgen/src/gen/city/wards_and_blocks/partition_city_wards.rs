//! Port of packages/generator/src/city/wards-and-blocks/partition-city-wards.ts.

use super::choose_ward_seed::WardPartitionResult;
use super::partition_city_wards_args::PartitionCityWardsArgs;
use super::seeds::partition_city_wards_seeds;
use super::step2::partition_city_wards_step2;
use crate::core::Prng;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::style_profiles::CityStyleProfile;

pub fn partition_city_wards(ctx: &CitySiteContext, profile: &CityStyleProfile, rng: &mut Prng) -> WardPartitionResult {
    let mut args = PartitionCityWardsArgs { ctx, profile, rng };
    let mut seeds_part = partition_city_wards_seeds(&mut args);
    partition_city_wards_step2(&mut args, &mut seeds_part);
    WardPartitionResult {
        wards: seeds_part.wards,
        ward_rings_by_id: seeds_part.ward_rings_by_id,
        ground_areas: seeds_part.ground_areas,
        plaza_center: ctx.center,
        plaza_radius_m: seeds_part.plaza.radius_m,
        plaza_ring: seeds_part.plaza.ring,
    }
}
