//! Port of packages/generator/src/city/walls-and-water/generate-walls-and-water.ts.

use super::build_wall_circuit_ring::WallsAndWaterResult;
use super::generate_walls_and_water_args::GenerateWallsAndWaterArgs;
use super::is_near_road_or_rail_corridor::walls_and_water_is_near_road_or_rail_corridor;
use super::push_water_area::walls_and_water_push_water_area;
use super::step3::walls_and_water_step3;
use crate::core::Prng;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::style_profiles::CityStyleProfile;

pub fn generate_walls_and_water(
    ctx: &CitySiteContext,
    profile: &CityStyleProfile,
    streets: &StreetNetworkResult,
    rng: &mut Prng,
) -> WallsAndWaterResult {
    let mut args = GenerateWallsAndWaterArgs { ctx, profile, streets, rng };
    let mut part = walls_and_water_is_near_road_or_rail_corridor(&mut args);
    walls_and_water_push_water_area(&mut args, &mut part);
    walls_and_water_step3(&mut args, &mut part);
    WallsAndWaterResult {
        walls: part.walls,
        fort_nodes: part.fort_nodes,
        water_areas: part.water_areas,
        water_lines: part.water_lines,
        wall_radii: part.wall_radii,
        water_area_rings: part.water_area_rings,
    }
}
