//! Entry point for city wall circuits, fortifications, and waterworks generation.

use super::build_wall_circuit_ring::WallsAndWaterResult;
use super::city_waterworks::emit_city_waterworks;
use super::fortification_state::build_fortifications;
use super::water_gardens_and_aqueduct::emit_water_gardens_and_aqueduct;
use crate::core::Prng;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::style_profiles::CityStyleProfile;

/// Shared inputs for wall-circuit and waterworks generation passes.
pub(super) struct WallsAndWaterArgs<'a, 'c> {
    pub ctx: &'a CitySiteContext<'c>,
    pub profile: &'a CityStyleProfile,
    pub streets: &'a StreetNetworkResult,
    pub rng: &'a mut Prng,
}

/// Generates city fortification circuits, bastions, gatehouses, moats, quays, canals,
/// basins, water gardens, and aqueducts.
pub fn generate_walls_and_water(
    ctx: &CitySiteContext,
    profile: &CityStyleProfile,
    streets: &StreetNetworkResult,
    rng: &mut Prng,
) -> WallsAndWaterResult {
    let mut args = WallsAndWaterArgs { ctx, profile, streets, rng };
    let mut state = build_fortifications(&mut args);
    emit_city_waterworks(&mut args, &mut state);
    emit_water_gardens_and_aqueduct(&mut args, &mut state);
    WallsAndWaterResult {
        walls: state.walls,
        fort_nodes: state.fort_nodes,
        water_areas: state.water_areas,
        water_lines: state.water_lines,
        wall_radii: state.wall_radii,
        water_area_rings: state.water_area_rings,
    }
}
