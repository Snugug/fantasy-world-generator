//! Culture namebase selection, type derivation, and refugium checks split out of `score_style_ecological_fit.rs`.

use super::is_style_biomically_plausible::{is_forest_biome, style_to_namebase_ids, CellNeighborhood};
use crate::core::{ArchitecturalStyle as S, Biome, CultureType, Namebase, Prng, WorldState, BIOMES, CULTURE_TYPES};
use crate::gen::namebases::{get_built_in_namebase, get_namebases_for_style};

/// `selectNamebaseIdForStyle`.
pub fn select_namebase_id_for_style(state: &WorldState, style: S, rng: &mut Prng) -> String {
    let state_matches: Vec<&Namebase> =
        state.namebases.iter().filter(|nb| nb.architectural_style_hint == Some(style)).collect();
    if !state_matches.is_empty() {
        return rng.pick(&state_matches).id.clone();
    }
    let built_in_matches: Vec<&Namebase> =
        get_namebases_for_style(style).into_iter().filter(|nb| nb.architectural_style_hint == Some(style)).collect();
    if !built_in_matches.is_empty() {
        return rng.pick(&built_in_matches).id.clone();
    }
    rng.pick(style_to_namebase_ids(style)).to_string()
}

/// `resolveNamebaseById` (cultures copy). `getBuiltInNamebase` never throws (it falls back to the
/// first entry), so the `catch` is unreachable.
pub fn resolve_namebase_by_id<'a>(state: &'a WorldState, namebase_id: &str) -> &'a Namebase {
    if let Some(m) = state.namebases.iter().find(|nb| nb.id == namebase_id) {
        return m;
    }
    get_built_in_namebase(namebase_id)
}

/// `deriveCultureType`.
pub fn derive_culture_type(
    state: &WorldState,
    cell_id: usize,
    hood: &CellNeighborhood,
    style: S,
    rng: &mut Prng,
) -> CultureType {
    let cells = &state.cells;
    let elev = cells.elevation_meters[cell_id] as f64;
    let biome = BIOMES[cells.biome_id[cell_id] as usize];
    let flux = cells.runoff_flux[cell_id] as f64;
    let is_island = hood.ocean_neighbors > 0 && hood.land_neighbors <= 2;

    let mut candidate = CultureType::Generic;
    if hood.lake_neighbors > 0 && hood.ocean_neighbors == 0 {
        candidate = CultureType::Lake;
    } else if hood.ocean_neighbors >= 2
        || is_island
        || (hood.ocean_neighbors >= 1
            && (style == S::Polynesian || style == S::NorseScandinavian || style == S::NagaAmphibious || rng.next_unit() < 0.65))
    {
        candidate = CultureType::Naval;
    } else if elev > 750.0 || hood.max_relief > 240.0 || biome == Biome::Alpine {
        candidate = CultureType::Highland;
    } else if flux >= 9.0 {
        candidate = CultureType::River;
    } else if biome == Biome::TemperateGrassland || biome == Biome::Savanna || biome == Biome::Desert {
        candidate = CultureType::Nomadic;
    } else if is_forest_biome(biome) || biome == Biome::Tundra || biome == Biome::Wetland {
        candidate = CultureType::Hunting;
    }

    if CULTURE_TYPES.contains(&candidate) {
        candidate
    } else {
        CultureType::Generic
    }
}

/// `isRefugiumCell`.
pub fn is_refugium_cell(state: &WorldState, c: usize, hood: &CellNeighborhood) -> bool {
    let elev = state.cells.elevation_meters[c] as f64;
    let biome = BIOMES[state.cells.biome_id[c] as usize];
    elev > 750.0
        || hood.max_relief > 240.0
        || biome == Biome::Alpine
        || biome == Biome::Wetland
        || is_forest_biome(biome)
        || (hood.ocean_neighbors > 0 && hood.land_neighbors <= 2)
}
