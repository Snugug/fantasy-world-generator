//! Port of packages/generator/src/cultures/score-style-ecological-fit.ts.

use super::is_style_biomically_plausible::{inspect_cell_neighborhood, is_forest_biome, style_to_namebase_ids, CellNeighborhood};
use crate::core::{ArchitecturalStyle as S, Biome, CultureType, Namebase, Prng, WorldState, BIOMES, CULTURE_TYPES};
use crate::gen::namebases::{get_built_in_namebase, get_namebases_for_style};

/// `scoreStyleEcologicalFit`.
pub fn score_style_ecological_fit(
    style: S,
    elev: f64,
    biome: Biome,
    temp: f64,
    precip: f64,
    flux: f64,
    hood: &CellNeighborhood,
) -> f64 {
    let ocean_neighbors = hood.ocean_neighbors;
    let lake_neighbors = hood.lake_neighbors;
    let land_neighbors = hood.land_neighbors;
    let max_relief = hood.max_relief;
    let is_island = ocean_neighbors > 0 && land_neighbors <= 2;
    let is_mountain = elev > 900.0 || max_relief > 260.0 || biome == Biome::Alpine;
    let is_forest = is_forest_biome(biome);
    let is_coast_or_wetland = ocean_neighbors > 0 || biome == Biome::Wetland;
    let is_arid_or_savanna = biome == Biome::Desert || biome == Biome::Savanna || biome == Biome::MediterraneanScrub;
    let is_grassland = biome == Biome::TemperateGrassland;
    let is_lush_valley = elev < 450.0 && temp >= 5.0 && temp <= 25.0 && precip >= 450.0 && !is_arid_or_savanna;
    let b = |c: bool, x: f64| if c { x } else { 0.0 };

    match style {
        S::SubterraneanHold => {
            (if is_mountain { 2.4 } else if elev > 600.0 { 1.1 } else { 0.1 }) + b(max_relief > 260.0, 0.6)
        }
        S::XianxiaCelestial => {
            (if is_mountain { 2.3 } else if elev > 600.0 { 1.0 } else { 0.1 }) + b(precip > 500.0, 0.5) + b(max_relief > 200.0, 0.3)
        }
        S::Andean => (if is_mountain { 2.3 } else if elev > 650.0 { 1.1 } else { 0.1 }) + b(elev > 1200.0, 0.6),
        S::CyclopeanPrimordial => {
            (if is_mountain { 2.1 } else { 0.2 })
                + b(biome == Biome::Tundra || biome == Biome::Alpine, 0.7)
                + b(ocean_neighbors > 0 && max_relief > 200.0, 0.5)
        }
        S::EastSouthernAfrican => {
            b(is_mountain, 1.8)
                + b(is_coast_or_wetland && temp > 14.0, 1.7)
                + b(biome == Biome::Savanna, 1.5)
                + (if elev > 500.0 { 0.5 } else { 0.1 })
        }
        S::SylvanCanopy => {
            (if is_forest { 2.4 } else { 0.15 })
                + b(biome == Biome::TemperateRainforest || biome == Biome::TemperateDeciduousForest, 0.5)
        }
        S::LivingFlora => {
            (if is_forest { 2.2 } else { 0.1 })
                + b(biome == Biome::TropicalRainforest || biome == Biome::TemperateRainforest || biome == Biome::Wetland, 0.7)
                + b(precip > 900.0, 0.4)
        }
        S::Maya => {
            (if is_forest { 2.0 } else { 0.15 })
                + b((biome == Biome::TropicalRainforest || biome == Biome::TropicalSeasonalForest) && temp > 16.0, 0.9)
        }
        S::EasternSlavic => {
            (if is_forest { 2.0 } else { 0.25 })
                + b((biome == Biome::BorealForest || biome == Biome::TemperateDeciduousForest) && temp < 14.0, 0.7)
                + b(flux > 5.0, 0.3)
        }
        S::Mississippian => {
            (if is_forest { 1.9 } else { 0.25 }) + b(flux > 5.0 && elev < 450.0, 0.7) + b(biome == Biome::Wetland, 0.6)
        }
        S::NagaAmphibious => {
            (if is_coast_or_wetland { 2.1 } else { 0.1 }) + b(biome == Biome::Wetland, 1.1) + b(elev < 180.0 && flux > 6.0, 0.5)
        }
        S::Polynesian => (if ocean_neighbors > 0 { 2.0 } else { 0.05 }) + b(is_island, 1.0) + b(temp > 12.0, 0.4),
        S::NorseScandinavian => {
            (if ocean_neighbors > 0 { 1.9 } else { 0.15 })
                + b(temp < 10.0, 0.9)
                + b(biome == Biome::BorealForest || biome == Biome::Tundra, 0.4)
        }
        S::GrecoRoman => {
            (if ocean_neighbors > 0 { 1.9 } else { 0.25 })
                + b(biome == Biome::MediterraneanScrub, 0.8)
                + b(temp >= 10.0 && temp <= 23.0, 0.4)
        }
        S::SoutheastAsian => {
            (if is_coast_or_wetland { 1.8 } else { 0.2 })
                + b(temp > 18.0 && precip > 800.0, 0.9)
                + b(biome == Biome::TropicalRainforest || biome == Biome::TropicalSeasonalForest, 0.4)
        }
        S::IslamicPersianate => {
            (if is_arid_or_savanna { 2.3 } else { 0.2 }) + b(biome == Biome::Desert || biome == Biome::MediterraneanScrub, 0.5)
        }
        S::EgyptianMesopotamian => {
            (if is_arid_or_savanna { 2.1 } else { 0.15 }) + b(flux > 4.0, 0.7) + b(elev < 400.0, 0.4)
        }
        S::WestAfrican => {
            (if is_arid_or_savanna { 2.1 } else { 0.15 })
                + b(biome == Biome::Savanna || biome == Biome::TropicalSeasonalForest, 0.7)
                + b(temp > 18.0, 0.3)
        }
        S::Puebloan => (if is_arid_or_savanna { 2.1 } else { 0.15 }) + b(elev > 400.0 && precip < 500.0, 0.8),
        S::InsectoidHive => {
            (if is_arid_or_savanna {
                2.0
            } else if is_grassland {
                1.9
            } else {
                0.2
            }) + b(precip < 650.0, 0.4)
        }
        S::Nomadic => {
            (if is_grassland {
                2.5
            } else if biome == Biome::Savanna || biome == Biome::Tundra {
                1.5
            } else {
                0.15
            }) + b(ocean_neighbors == 0, 0.4)
        }
        S::MedievalEuropean => {
            (if is_lush_valley {
                2.1
            } else if is_grassland {
                1.9
            } else {
                0.3
            }) + b(temp >= 5.0 && temp <= 18.0, 0.5)
        }
        S::HillsideBurrow => {
            (if is_lush_valley { 2.3 } else { 0.2 }) + b(elev >= 80.0 && elev < 450.0 && max_relief < 220.0, 0.6)
        }
        S::SouthAsian => (if is_lush_valley { 2.1 } else { 0.2 }) + b(temp > 17.0 && (flux > 4.0 || precip > 750.0), 0.7),
        S::EastAsian => (if is_lush_valley { 2.2 } else { 0.25 }) + b(temp >= 8.0 && temp <= 21.0 && flux > 4.0, 0.6),
        S::CentralMexican => {
            (if is_lush_valley { 1.9 } else { 0.25 }) + b(elev >= 200.0 && elev <= 1100.0, 0.6) + b(lake_neighbors > 0, 0.4)
        }
        S::ClockworkAutomaton => {
            let is_flat_plateau = elev >= 350.0 && elev <= 1150.0 && hood.max_relief <= 160.0;
            let is_mineral_interior = (is_arid_or_savanna || is_grassland) && hood.ocean_neighbors == 0;
            let is_geometric_nexus = hood.land_neighbors >= 6 && hood.ocean_neighbors == 0;
            (if is_flat_plateau {
                2.1
            } else if elev >= 250.0 && hood.max_relief <= 200.0 {
                1.1
            } else {
                0.15
            }) + b(is_mineral_interior, 0.65)
                + b(is_geometric_nexus, 0.35)
        }
    }
}

/// `scoreRegionalEcologicalFit`.
pub fn score_regional_ecological_fit(
    state: &WorldState,
    style: S,
    center_cell: usize,
    dry_land_mask: &[u8],
    neighborhoods: &[Option<CellNeighborhood>],
) -> f64 {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let mut sample_cells: Vec<usize> = vec![center_cell];
    let s = mesh.cell_neighbor_offsets[center_cell] as usize;
    let e = mesh.cell_neighbor_offsets[center_cell + 1] as usize;
    for i in s..e {
        let nb = mesh.cell_neighbor_ids[i] as usize;
        if dry_land_mask[nb] == 1 {
            sample_cells.push(nb);
        }
    }
    let mut sum = 0.0;
    for &c in &sample_cells {
        let hood = match neighborhoods[c] {
            Some(h) => h,
            None => inspect_cell_neighborhood(state, c),
        };
        sum += score_style_ecological_fit(
            style,
            cells.elevation_meters[c] as f64,
            BIOMES[cells.biome_id[c] as usize],
            cells.temp_mean_c[c] as f64,
            cells.precip_mm[c] as f64,
            cells.runoff_flux[c] as f64,
            &hood,
        );
    }
    sum / sample_cells.len() as f64
}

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
            && (style == S::Polynesian || style == S::NorseScandinavian || style == S::NagaAmphibious || rng.next() < 0.65))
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
