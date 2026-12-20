//! Entry point for city ward partitioning and initial ground-area generation.

use super::choose_ward_seed::WardPartitionResult;
use super::rail_greenway::push_rail_and_station_ground;
use super::ward_seeds::partition_wards_from_seeds;
use crate::core::Prng;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::style_profiles::CityStyleProfile;

/// Partitions the dry site envelope into Voronoi ward cells, places ward ground features,
/// central plaza, railway greenways, and station platform ground areas.
pub fn partition_city_wards(ctx: &CitySiteContext, _profile: &CityStyleProfile, rng: &mut Prng) -> WardPartitionResult {
    let mut seed_partition = partition_wards_from_seeds(ctx, rng);
    push_rail_and_station_ground(ctx, rng, &mut seed_partition);
    WardPartitionResult {
        wards: seed_partition.wards,
        ward_rings: seed_partition.ward_rings,
        ground_areas: seed_partition.ground_areas,
        plaza_center: ctx.center,
        plaza_radius_m: seed_partition.plaza.radius_m,
        plaza_ring: seed_partition.plaza.ring,
    }
}
