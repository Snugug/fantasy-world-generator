//! Port of packages/generator/src/cultures/culture-step-multiplier.ts.

use super::is_style_biomically_plausible::{is_forest_biome, is_hard_biome_style, is_style_biomically_plausible, CellNeighborhood};
use crate::core::{ArchitecturalStyle, Biome, CultureType, WorldState, BIOMES};
use fmg_js::{max, min};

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
            return (if elev_to > -650.0 { 1.35 } else { 4.8 }) + embark_penalty;
        }
        if culture_type == CultureType::River || culture_type == CultureType::Lake || culture_type == CultureType::Generic {
            return (if elev_to > -650.0 { 4.8 } else { 13.5 }) + embark_penalty;
        }
        return (if elev_to > -650.0 { 6.5 } else { 16.0 }) + embark_penalty;
    }
    if wid_to >= 1 {
        if culture_type == CultureType::Lake || culture_type == CultureType::Naval {
            return 1.15;
        }
        if culture_type == CultureType::River {
            return 2.1;
        }
        return 4.0;
    }

    let elev_from = max(0.0, cells.elevation_meters[from_cell] as f64);
    let climb = (elev_to - elev_from).abs();

    let elev_factor = if culture_type == CultureType::Highland {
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
        min(6.5, 2.8 + (elev_to - 1300.0) / 400.0 + climb / 600.0)
    };

    let biome = BIOMES[cells.biome_id[to_cell] as usize];
    let mut biome_factor = 1.0;
    match culture_type {
        CultureType::Naval => {
            biome_factor = if hood_to.ocean_neighbors > 0 { 0.72 } else { 1.22 };
        }
        CultureType::Nomadic => {
            if biome == Biome::TemperateGrassland {
                biome_factor = 0.65;
            } else if biome == Biome::Savanna {
                biome_factor = 0.72;
            } else if biome == Biome::MediterraneanScrub {
                biome_factor = 0.85;
            } else if biome == Biome::Desert || biome == Biome::Tundra {
                biome_factor = 0.95;
            } else if is_forest_biome(biome) {
                biome_factor = 2.2;
            } else if biome == Biome::Wetland {
                biome_factor = 2.4;
            }
        }
        CultureType::Hunting => {
            if is_forest_biome(biome) {
                biome_factor = 0.7;
            } else if biome == Biome::Wetland {
                biome_factor = 0.85;
            } else if biome == Biome::Tundra {
                biome_factor = 0.95;
            } else if biome == Biome::Desert {
                biome_factor = 1.9;
            }
        }
        CultureType::River => {
            if biome == Biome::Wetland {
                biome_factor = 0.8;
            } else if biome == Biome::Desert {
                biome_factor = 1.5;
            }
        }
        CultureType::Lake => {
            if biome == Biome::Wetland {
                biome_factor = 0.8;
            } else if hood_to.lake_neighbors > 0 {
                biome_factor = 0.76;
            }
        }
        CultureType::Highland => {
            if biome == Biome::Alpine {
                biome_factor = 0.85;
            }
        }
        CultureType::Generic => {
            if biome == Biome::TemperateGrassland
                || biome == Biome::TemperateDeciduousForest
                || biome == Biome::MediterraneanScrub
                || biome == Biome::Savanna
            {
                biome_factor = 0.9;
            } else if biome == Biome::Desert || biome == Biome::Tundra || biome == Biome::Wetland {
                biome_factor = 1.45;
            } else if biome == Biome::Ice || biome == Biome::Alpine {
                biome_factor = 2.3;
            }
        }
    }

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
    let mut river_factor = 1.0;
    if culture_type == CultureType::River {
        river_factor = if flux_to >= 4.0 { 0.72 } else { 1.1 };
    } else if culture_type == CultureType::Lake {
        river_factor = if flux_to >= 4.0 || hood_to.lake_neighbors > 0 { 0.78 } else { 1.05 };
    } else if flux_to > major_river_flux {
        river_factor = min(3.5, 1.85 + (flux_to - major_river_flux) / (major_river_flux * 2.5));
    }

    elev_factor * biome_factor * river_factor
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

    fmg_js::sort::sort_by(&mut landmasses, |a, b| {
        let d = b.size as f64 - a.size as f64;
        if d != 0.0 {
            d
        } else {
            a.best_cell as f64 - b.best_cell as f64
        }
    });
    landmasses
}
