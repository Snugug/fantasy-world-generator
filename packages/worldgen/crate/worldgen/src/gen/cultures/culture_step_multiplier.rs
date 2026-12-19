//! Culture step multiplier (`LandmassAnchor`, `culture_step_multiplier`, `find_major_landmass_anchors`) for cultures.

use super::is_style_biomically_plausible::{is_forest_biome, is_hard_biome_style, is_style_biomically_plausible, CellNeighborhood};
use crate::core::{ArchitecturalStyle, Biome, CultureType, WorldState, BIOMES};


/// `cultureStepMultiplier`.
pub fn culture_step_multiplier(
    state: &WorldState,
    culture_type: CultureType,
    from_cell: usize,
    to_cell: usize,
    major_river_flux: f64,
    hood_to: &CellNeighborhood,
    architectural_style: Option<ArchitecturalStyle>,
) -> f64 {
    let cells = &state.cells;
    let wid_from = cells.waterbody_id[from_cell];
    let wid_to = cells.waterbody_id[to_cell];
    let elev_to = cells.elevation_meters[to_cell] as f64;

    if let Some(mult) = water_step_multiplier(culture_type, wid_from, wid_to, elev_to) {
        return mult;
    }

    let elev_from = f64::max(0.0, cells.elevation_meters[from_cell] as f64);
    let elev_factor = elevation_step_factor(culture_type, elev_from, elev_to);

    let biome = BIOMES[cells.biome_id[to_cell] as usize];
    let mut biome_factor = biome_step_factor(culture_type, biome, hood_to);

    if let Some(style) = architectural_style {
        if is_hard_biome_style(style)
            && !is_style_biomically_plausible(
                style,
                elev_to,
                biome,
                cells.temp_mean_c[to_cell] as f64,
                cells.precip_mm[to_cell] as f64,
                cells.runoff_flux[to_cell] as f64,
                hood_to,
            )
        {
            biome_factor *= 3.8;
        }
    }


    let flux_to = cells.runoff_flux[to_cell] as f64;
    let river_factor = river_step_factor(culture_type, flux_to, major_river_flux, hood_to);

    elev_factor * biome_factor * river_factor
}

/// The cost of stepping onto open sea (`wid_to == 0`, dearer in deep water and when embarking
/// from land) or a lake (`wid_to >= 1`); `None` for a step onto land.
fn water_step_multiplier(culture_type: CultureType, wid_from: i32, wid_to: i32, elev_to: f64) -> Option<f64> {
    if wid_to == 0 {
        let embark_penalty = if wid_from == -1 {
            if culture_type == CultureType::Naval || culture_type == CultureType::Lake {
                1.4
            } else {
                4.2
            }
        } else {
            0.0
        };
        if culture_type == CultureType::Naval {
            return Some((if elev_to > -650.0 { 1.35 } else { 4.8 }) + embark_penalty);
        }
        if culture_type == CultureType::River || culture_type == CultureType::Lake || culture_type == CultureType::Generic {
            return Some((if elev_to > -650.0 { 4.8 } else { 13.5 }) + embark_penalty);
        }
        return Some((if elev_to > -650.0 { 6.5 } else { 16.0 }) + embark_penalty);
    }
    if wid_to >= 1 {
        if culture_type == CultureType::Lake || culture_type == CultureType::Naval {
            return Some(1.15);
        }
        if culture_type == CultureType::River {
            return Some(2.1);
        }
        return Some(4.0);
    }
    None
}

/// How height and climb slow the step (a highland culture is at home above 500 m).
fn elevation_step_factor(culture_type: CultureType, elev_from: f64, elev_to: f64) -> f64 {
    let climb = (elev_to - elev_from).abs();

    if culture_type == CultureType::Highland {
        if elev_to >= 500.0 {
            0.82
        } else {
            1.05
        }
    } else if elev_to <= 550.0 {
        0.9 + climb / 1000.0
    } else if elev_to <= 1300.0 {
        1.2 + (elev_to - 550.0) / 700.0 + climb / 800.0
    } else {
        f64::min(6.5, 2.8 + (elev_to - 1300.0) / 400.0 + climb / 600.0)
    }
}

fn nomadic_biome_factor(biome: Biome) -> f64 {
    if biome == Biome::TemperateGrassland {
        0.65
    } else if biome == Biome::Savanna {
        0.72
    } else if biome == Biome::MediterraneanScrub {
        0.85
    } else if biome == Biome::Desert || biome == Biome::Tundra {
        0.95
    } else if is_forest_biome(biome) {
        2.2
    } else if biome == Biome::Wetland {
        2.4
    } else {
        1.0
    }
}

fn hunting_biome_factor(biome: Biome) -> f64 {
    if is_forest_biome(biome) {
        0.7
    } else if biome == Biome::Wetland {
        0.85
    } else if biome == Biome::Tundra {
        0.95
    } else if biome == Biome::Desert {
        1.9
    } else {
        1.0
    }
}

fn generic_biome_factor(biome: Biome) -> f64 {
    if matches!(
        biome,
        Biome::TemperateGrassland | Biome::TemperateDeciduousForest | Biome::MediterraneanScrub | Biome::Savanna
    ) {
        0.9
    } else if matches!(biome, Biome::Desert | Biome::Tundra | Biome::Wetland) {
        1.45
    } else if biome == Biome::Ice || biome == Biome::Alpine {
        2.3
    } else {
        1.0
    }
}

/// How the biome of the cell stepped onto suits the culture's way of life.
fn biome_step_factor(culture_type: CultureType, biome: Biome, hood_to: &CellNeighborhood) -> f64 {
    match culture_type {
        CultureType::Naval => if hood_to.ocean_neighbors > 0 { 0.72 } else { 1.22 },
        CultureType::Nomadic => nomadic_biome_factor(biome),
        CultureType::Hunting => hunting_biome_factor(biome),
        CultureType::River => {
            if biome == Biome::Wetland {
                0.8
            } else if biome == Biome::Desert {
                1.5
            } else {
                1.0
            }
        }
        CultureType::Lake => {
            if biome == Biome::Wetland {
                0.8
            } else if hood_to.lake_neighbors > 0 {
                0.76
            } else {
                1.0
            }
        }
        CultureType::Highland => if biome == Biome::Alpine { 0.85 } else { 1.0 },
        CultureType::Generic => generic_biome_factor(biome),
    }
}

/// How rivers help river and lake cultures along, and how a major river bars the others.
fn river_step_factor(culture_type: CultureType, flux_to: f64, major_river_flux: f64, hood_to: &CellNeighborhood) -> f64 {
    let mut river_factor = 1.0;
    if culture_type == CultureType::River {
        river_factor = if flux_to >= 4.0 { 0.72 } else { 1.1 };
    } else if culture_type == CultureType::Lake {
        river_factor = if flux_to >= 4.0 || hood_to.lake_neighbors > 0 { 0.78 } else { 1.05 };
    } else if flux_to > major_river_flux {
        river_factor = f64::min(3.5, 1.85 + (flux_to - major_river_flux) / (major_river_flux * 2.5));
    }
    river_factor
}

/// A major landmass: `{ size, bestCell }`.
#[derive(Clone, Copy, Debug)]
pub struct LandmassAnchor {
    pub size: usize,
    pub best_cell: usize,
}

/// `findMajorLandmassAnchors`.
pub fn find_major_landmass_anchors(state: &WorldState, dry_land_mask: &[u8], habitability: &[f32]) -> Vec<LandmassAnchor> {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let mut visited = vec![0u8; n];
    let mut queue = vec![0usize; n];
    let mut landmasses: Vec<LandmassAnchor> = Vec::new();

    for start in 0..n {
        if dry_land_mask[start] == 0 || visited[start] == 1 {
            continue;
        }
        let mut head = 0;
        let mut tail = 0;
        queue[tail] = start;
        tail += 1;
        visited[start] = 1;
        let mut best_cell = start;
        let mut best_hab = habitability[start] as f64;
        while head < tail {
            let c = queue[head];
            head += 1;
            let hab = habitability[c] as f64;
            if hab > best_hab || (hab == best_hab && c < best_cell) {
                best_hab = hab;
                best_cell = c;
            }
            let s = mesh.cell_neighbor_offsets[c] as usize;
            let e = mesh.cell_neighbor_offsets[c + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if dry_land_mask[nb] == 1 && visited[nb] == 0 {
                    visited[nb] = 1;
                    queue[tail] = nb;
                    tail += 1;
                }
            }
        }
        if tail >= 4 {
            landmasses.push(LandmassAnchor { size: tail, best_cell });
        }
    }

    landmasses.sort_by(|a, b| b.size.cmp(&a.size).then(a.best_cell.cmp(&b.best_cell)));
    landmasses
}
