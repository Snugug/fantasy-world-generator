//! Score cell habitability helpers (`score_cell_habitability`, `is_cell_too_close`) for cultures.

use super::is_style_biomically_plausible::{count_adjacent_ocean_cells, DEG_TO_RAD};
use crate::core::{Biome, MeshGraph, WorldState, BIOMES};
use crate::core::geo::haversine_meters;


/// `scoreCellHabitability`.
pub fn score_cell_habitability(state: &WorldState, c: usize) -> f64 {
    let cells = &state.cells;
    let elev = cells.elevation_meters[c] as f64;
    if elev < 0.0 || cells.waterbody_id[c] >= 0 {
        return 0.0;
    }

    let biome = BIOMES[cells.biome_id[c] as usize];
    if biome == Biome::Ice || biome == Biome::Alpine {
        return 0.02;
    }

    let temp_score = temperature_score(cells.temp_mean_c[c] as f64);
    let precip = cells.precip_mm[c] as f64;
    let flux = f64::max(0.0, cells.runoff_flux[c] as f64);
    let water_score = water_score(precip, flux);
    let elev_score = elevation_score(state, c, elev);
    let (biome_factor, arable_bonus) = biome_suitability(biome, elev, flux);

    add_water_access_bonuses(state, c, flux, temp_score * water_score * elev_score * biome_factor + arable_bonus)
}

/// 1 across the temperate range, falling away towards the frozen and the scorching.
fn temperature_score(temp: f64) -> f64 {
    if temp >= 2.0 && temp <= 28.0 {
        1.0
    } else if temp >= -10.0 && temp < 2.0 {
        0.68 + ((temp + 10.0) / 12.0) * 0.32
    } else if temp > 28.0 && temp <= 30.0 {
        0.9 + ((30.0 - temp) / 2.0) * 0.1
    } else if temp < -10.0 {
        f64::max(0.05, 0.68 * (1.0 - (-10.0 - temp) / 16.0))
    } else {
        f64::max(0.08, 0.9 * (1.0 - (temp - 30.0) / 14.0))
    }
}

/// How well rain and river water together (`alluvial` water grows with the root of the flux)
/// supply the cell: best between 350 and 1800 mm.
fn water_score(precip: f64, flux: f64) -> f64 {
    let alluvial_mm = if flux > 1.0 { f64::min(600.0, flux.sqrt() * 70.0) } else { 0.0 };
    let effective_water_mm = precip + alluvial_mm;
    if effective_water_mm >= 350.0 && effective_water_mm <= 1800.0 {
        0.95 + ((effective_water_mm - 350.0) / 1450.0) * 0.1
    } else if effective_water_mm < 350.0 {
        f64::max(0.08, (effective_water_mm / 350.0) * 0.95)
    } else {
        f64::max(0.75, 1.05 - ((effective_water_mm - 1800.0) / 2600.0) * 0.3)
    }
}

/// 1 below 750 m and falling with height, cut hard for summits, ridges and rough or high
/// surroundings from 500 m up.
fn elevation_score(state: &WorldState, c: usize, elev: f64) -> f64 {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let mut elev_score = if elev < 750.0 { 1.0 } else { f64::max(0.15, 1.0 - (elev - 750.0) / 2300.0) };
    if elev >= 500.0 {
        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;
        let mut higher_count = 0;
        let mut min_nb_elev = f64::INFINITY;
        let mut max_nb_elev = 0.0;
        let mut max_relief = 0.0;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            let nb_elev = cells.elevation_meters[nb] as f64;
            if nb_elev > elev {
                higher_count += 1;
            }
            if nb_elev > max_nb_elev {
                max_nb_elev = nb_elev;
            }
            let nb_dry = if nb_elev >= 0.0 && cells.waterbody_id[nb] == -1 { nb_elev } else { 0.0 };
            if nb_dry < min_nb_elev {
                min_nb_elev = nb_dry;
            }
            max_relief = f64::max(max_relief, (elev - f64::max(0.0, nb_elev)).abs());
        }
        let max_drop = elev - (if min_nb_elev.is_finite() { min_nb_elev } else { 0.0 });
        if higher_count == 0 && max_drop >= 60.0 {
            elev_score *= 0.14;
        } else if higher_count <= 1 && max_drop >= 90.0 {
            elev_score *= 0.28;
        } else if max_relief > 260.0 || max_nb_elev >= 760.0 || elev >= 620.0 {
            elev_score *= 0.34;
        }
    }
    elev_score
}

/// `(biomeFactor, arableBonus)`: how the biome scales the cell's score, and what its farmland adds.
fn biome_suitability(biome: Biome, elev: f64, flux: f64) -> (f64, f64) {
    let mut biome_factor = 0.85;
    let mut arable_bonus = 0.0;
    if biome == Biome::TemperateDeciduousForest
        || biome == Biome::TemperateGrassland
        || biome == Biome::MediterraneanScrub
        || biome == Biome::Savanna
        || biome == Biome::TropicalSeasonalForest
    {
        biome_factor = 1.0;
        arable_bonus = if elev < 750.0 { 0.16 } else { 0.06 };
    } else if biome == Biome::BorealForest || biome == Biome::TropicalRainforest || biome == Biome::TemperateRainforest {
        biome_factor = 0.9;
        arable_bonus = if elev < 750.0 { 0.08 } else { 0.0 };
    } else if biome == Biome::Wetland {
        biome_factor = 0.72;
    } else if biome == Biome::Tundra {
        biome_factor = 0.55;
    } else if biome == Biome::Desert {
        biome_factor = if flux >= 6.0 { 0.95 } else { 0.45 };
        arable_bonus = if flux >= 10.0 && elev < 750.0 { 0.12 } else { 0.0 };
    }
    (biome_factor, arable_bonus)
}

/// `score` plus the river, harbor, estuary and inland-confluence bonuses, added in that order.
fn add_water_access_bonuses(state: &WorldState, c: usize, flux: f64, score: f64) -> f64 {
    let river_bonus = f64::min(0.42, flux / 30.0);
    let ocean_neighbors = count_adjacent_ocean_cells(state, c);
    let harbor_bonus = if ocean_neighbors == 1 || ocean_neighbors == 2 {
        0.36
    } else if ocean_neighbors >= 3 {
        0.22
    } else {
        0.0
    };
    let estuary_bonus = if ocean_neighbors > 0 && flux >= 9.0 { 0.24 } else { 0.0 };
    let inland_confluence_bonus =
        if ocean_neighbors == 0 && flux >= 9.0 { f64::min(0.26, 0.08 + flux.sqrt() * 0.032) } else { 0.0 };

    score + river_bonus + harbor_bonus + estuary_bonus + inland_confluence_bonus
}

/// `isCellTooClose`.
pub fn is_cell_too_close(
    mesh: &MeshGraph,
    cell_id: usize,
    placed_cells: &[usize],
    min_dist_meters: f64,
    planet_radius_meters: f64,
) -> bool {
    if min_dist_meters <= 0.0 || placed_cells.is_empty() {
        return false;
    }
    let c_lon = mesh.cell_lon[cell_id] as f64;
    let c_lat = mesh.cell_lat[cell_id] as f64;
    let meters_per_deg_lat = DEG_TO_RAD * planet_radius_meters;

    for &pc in placed_cells {
        let pc_lat = mesh.cell_lat[pc] as f64;
        if (c_lat - pc_lat).abs() * meters_per_deg_lat * 0.999 >= min_dist_meters {
            continue;
        }
        if haversine_meters(c_lon, c_lat, mesh.cell_lon[pc] as f64, pc_lat, planet_radius_meters) < min_dist_meters {
            return true;
        }
    }
    false
}
