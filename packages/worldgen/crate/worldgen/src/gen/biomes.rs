//! Port of packages/generator/src/biomes.ts.

use crate::core::{Biome, WorldState, BIOMES, PIN_BIOME};
use fmg_js::min;

/// `BIOME_INDEX[b]`.
fn biome_index(b: Biome) -> u8 {
    BIOMES.iter().position(|&x| x == b).expect("biome in BIOMES") as u8
}

struct Idx {
    ocean: u8,
    lake: u8,
    ice: u8,
    tundra: u8,
    alpine: u8,
    wetland: u8,
    temperate_rainforest: u8,
    boreal_forest: u8,
    temperate_grassland: u8,
    desert: u8,
    mediterranean_scrub: u8,
    temperate_deciduous_forest: u8,
    savanna: u8,
    tropical_seasonal_forest: u8,
    tropical_rainforest: u8,
}

fn idx() -> Idx {
    Idx {
        ocean: biome_index(Biome::Ocean),
        lake: biome_index(Biome::Lake),
        ice: biome_index(Biome::Ice),
        tundra: biome_index(Biome::Tundra),
        alpine: biome_index(Biome::Alpine),
        wetland: biome_index(Biome::Wetland),
        temperate_rainforest: biome_index(Biome::TemperateRainforest),
        boreal_forest: biome_index(Biome::BorealForest),
        temperate_grassland: biome_index(Biome::TemperateGrassland),
        desert: biome_index(Biome::Desert),
        mediterranean_scrub: biome_index(Biome::MediterraneanScrub),
        temperate_deciduous_forest: biome_index(Biome::TemperateDeciduousForest),
        savanna: biome_index(Biome::Savanna),
        tropical_seasonal_forest: biome_index(Biome::TropicalSeasonalForest),
        tropical_rainforest: biome_index(Biome::TropicalRainforest),
    }
}

pub fn classify_whittaker_biome(temp_mean_c: f64, precip_mm: f64, elevation_meters: f64, runoff_flux: f64, is_lake: bool) -> u8 {
    classify(&idx(), temp_mean_c, precip_mm, elevation_meters, runoff_flux, is_lake)
}

fn classify(x: &Idx, temp_mean_c: f64, precip_mm: f64, elevation_meters: f64, runoff_flux: f64, is_lake: bool) -> u8 {
    if elevation_meters < 0.0 {
        return x.ocean;
    }
    if is_lake {
        return x.lake;
    }

    if temp_mean_c < -4.5 || (elevation_meters > 3100.0 && temp_mean_c < -1.0) {
        return x.ice;
    }

    if elevation_meters > 2450.0 && temp_mean_c < 5.5 {
        return x.alpine;
    }
    if temp_mean_c < 3.5 {
        return if elevation_meters > 2350.0 { x.alpine } else { x.tundra };
    }
    if elevation_meters >= 1750.0 && temp_mean_c < 7.5 {
        return if elevation_meters > 2450.0 { x.alpine } else { x.tundra };
    }
    if elevation_meters >= 1650.0 && temp_mean_c < 7.0 {
        return x.tundra;
    }
    if elevation_meters > 2700.0 {
        return if precip_mm < 350.0 { x.tundra } else { x.alpine };
    }
    if elevation_meters >= 2000.0 {
        if temp_mean_c >= 9.5 && precip_mm > 1400.0 {
            return x.temperate_rainforest;
        }
        return if precip_mm > 1100.0 { x.boreal_forest } else { x.tundra };
    }

    if elevation_meters < 180.0 && runoff_flux > 28.0 && precip_mm > 500.0 && temp_mean_c >= 3.5 {
        return x.wetland;
    }

    if temp_mean_c < 8.0 {
        return if precip_mm < 280.0 {
            if elevation_meters >= 1100.0 {
                x.tundra
            } else {
                x.temperate_grassland
            }
        } else {
            x.boreal_forest
        };
    }
    if elevation_meters >= 1250.0 && temp_mean_c < 11.5 {
        return if precip_mm < 260.0 { x.tundra } else { x.boreal_forest };
    }

    let riparian_bonus = if runoff_flux > 6.0 { min(165.0, (runoff_flux.sqrt() - 6f64.sqrt()) * 28.0) } else { 0.0 };
    let eff_precip = precip_mm + riparian_bonus;

    let desert_threshold_mm = min(210.0, 82.0 + 5.2 * fmg_js::max(0.0, temp_mean_c));

    if temp_mean_c < 19.5 {
        if eff_precip < desert_threshold_mm {
            return x.desert;
        }
        if eff_precip < 500.0 {
            return x.temperate_grassland;
        }
        if eff_precip < 820.0 && temp_mean_c > 12.0 {
            return x.mediterranean_scrub;
        }
        if eff_precip > 1800.0 {
            return x.temperate_rainforest;
        }
        return x.temperate_deciduous_forest;
    }

    if eff_precip < desert_threshold_mm {
        return x.desert;
    }
    if eff_precip < 860.0 {
        return x.savanna;
    }
    if eff_precip < 1780.0 {
        return x.tropical_seasonal_forest;
    }
    x.tropical_rainforest
}

pub fn generate_biomes(state: &mut WorldState) {
    let WorldState { mesh, cells, .. } = state;
    let x = idx();
    let n = mesh.cell_count as usize;

    for c in 0..n {
        if (cells.pinned_mask[c] & PIN_BIOME) != 0 {
            continue;
        }
        let is_lake = cells.waterbody_id[c] >= 1;
        cells.biome_id[c] = classify(
            &x,
            cells.temp_mean_c[c] as f64,
            cells.precip_mm[c] as f64,
            cells.elevation_meters[c] as f64,
            cells.runoff_flux[c] as f64,
            is_lake,
        );
    }

    let dry = |cells: &crate::core::WorldCells, c: usize| !((cells.elevation_meters[c] as f64) < 0.0 || cells.waterbody_id[c] != -1);

    let mut counts = vec![0u16; BIOMES.len()];
    let mut next_biomes: Vec<u8> = cells.biome_id.to_vec();

    for c in 0..n {
        if (cells.pinned_mask[c] & PIN_BIOME) != 0 {
            continue;
        }
        if !dry(cells, c) {
            continue;
        }

        let cur_biome = cells.biome_id[c];
        if (cur_biome == x.alpine || cur_biome == x.ice) && cells.elevation_meters[c] as f64 > 2500.0 {
            continue;
        }

        counts.fill(0);
        let mut land_nb_count = 0u32;
        let mut same_count = 0u32;
        let mut best_biome = cur_biome;
        let mut best_count = 0u16;

        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if !dry(cells, nb) {
                continue;
            }
            let nb_biome = cells.biome_id[nb];
            if nb_biome == x.ocean || nb_biome == x.lake {
                continue;
            }
            land_nb_count += 1;
            let updated = counts[nb_biome as usize].wrapping_add(1);
            counts[nb_biome as usize] = updated;
            if nb_biome == cur_biome {
                same_count += 1;
            }
            if updated > best_count || (updated == best_count && nb_biome < best_biome) {
                best_count = updated;
                best_biome = nb_biome;
            }
        }

        if land_nb_count >= 2 && (same_count == 0 || best_count as f64 / land_nb_count as f64 >= 0.65) {
            next_biomes[c] = best_biome;
        }
    }
    cells.biome_id.copy_from_slice(&next_biomes);

    let mut comp_visited = vec![0u8; n];
    let mut bfs_queue = vec![0usize; n];

    for pass in 0..3 {
        comp_visited.fill(0);
        next_biomes.copy_from_slice(&cells.biome_id);
        let mut absorbed_any = false;

        for c in 0..n {
            if comp_visited[c] != 0 {
                continue;
            }
            if !dry(cells, c) {
                continue;
            }

            let comp_biome = cells.biome_id[c];
            let mut head = 0;
            let mut tail = 0;
            bfs_queue[tail] = c;
            tail += 1;
            comp_visited[c] = 1;
            let mut min_comp_elev = f64::INFINITY;
            let mut has_unpinned = false;

            while head < tail {
                let cur = bfs_queue[head];
                head += 1;
                let elev = cells.elevation_meters[cur] as f64;
                if elev < min_comp_elev {
                    min_comp_elev = elev;
                }
                if (cells.pinned_mask[cur] & PIN_BIOME) == 0 {
                    has_unpinned = true;
                }

                let s = mesh.cell_neighbor_offsets[cur] as usize;
                let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
                for i in s..e {
                    let nb = mesh.cell_neighbor_ids[i] as usize;
                    if comp_visited[nb] != 0 {
                        continue;
                    }
                    if !dry(cells, nb) {
                        continue;
                    }
                    if cells.biome_id[nb] == comp_biome {
                        comp_visited[nb] = 1;
                        bfs_queue[tail] = nb;
                        tail += 1;
                    }
                }
            }

            if tail >= 4 || !has_unpinned {
                continue;
            }
            if (comp_biome == x.ice || comp_biome == x.alpine) && min_comp_elev > 2500.0 {
                continue;
            }

            counts.fill(0);
            let mut best_neighbor_biome: i32 = -1;
            let mut best_neighbor_count = 0u16;

            for &cur in &bfs_queue[..tail] {
                let s = mesh.cell_neighbor_offsets[cur] as usize;
                let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
                for i in s..e {
                    let nb = mesh.cell_neighbor_ids[i] as usize;
                    if !dry(cells, nb) {
                        continue;
                    }
                    let nb_biome = cells.biome_id[nb];
                    if nb_biome == comp_biome || nb_biome == x.ocean || nb_biome == x.lake {
                        continue;
                    }
                    let updated = counts[nb_biome as usize].wrapping_add(1);
                    counts[nb_biome as usize] = updated;
                    if updated > best_neighbor_count
                        || (updated == best_neighbor_count && (nb_biome as i32) < best_neighbor_biome)
                    {
                        best_neighbor_count = updated;
                        best_neighbor_biome = nb_biome as i32;
                    }
                }
            }

            if best_neighbor_biome >= 0 {
                for &cur in &bfs_queue[..tail] {
                    if (cells.pinned_mask[cur] & PIN_BIOME) == 0 {
                        next_biomes[cur] = best_neighbor_biome as u8;
                        absorbed_any = true;
                    }
                }
            }
        }

        cells.biome_id.copy_from_slice(&next_biomes);
        if !absorbed_any && pass >= 1 {
            break;
        }
    }
}
