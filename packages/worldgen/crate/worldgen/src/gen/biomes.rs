//! Port of packages/generator/src/biomes.ts.

mod classify;

use self::classify::{classify, idx, Idx};
use crate::core::{MeshGraph, WorldCells, WorldState, BIOMES, PIN_BIOME};

#[inline]
fn is_dry_land(cells: &WorldCells, c: usize) -> bool {
    !((cells.elevation_meters[c] as f64) < 0.0 || cells.waterbody_id[c] != -1)
}

fn classify_initial_biomes(cells: &mut WorldCells, x: &Idx, n: usize) {
    for c in 0..n {
        if (cells.pinned_mask[c] & PIN_BIOME) != 0 {
            continue;
        }
        let is_lake = cells.waterbody_id[c] >= 1;
        cells.biome_id[c] = classify(
            x,
            cells.temp_mean_c[c] as f64,
            cells.precip_mm[c] as f64,
            cells.elevation_meters[c] as f64,
            cells.runoff_flux[c] as f64,
            is_lake,
        );
    }
}

fn smooth_isolated_biomes(mesh: &MeshGraph, cells: &mut WorldCells, x: &Idx, counts: &mut [u16], next_biomes: &mut [u8]) {
    let n = mesh.cell_count as usize;
    for c in 0..n {
        if (cells.pinned_mask[c] & PIN_BIOME) != 0 || !is_dry_land(cells, c) {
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
            if !is_dry_land(cells, nb) {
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
    cells.biome_id.copy_from_slice(next_biomes);
}

fn collect_biome_component(
    mesh: &MeshGraph,
    cells: &WorldCells,
    start: usize,
    comp_biome: u8,
    comp_visited: &mut [u8],
    bfs_queue: &mut [usize],
) -> (usize, f64, bool) {
    let mut head = 0;
    let mut tail = 0;
    bfs_queue[tail] = start;
    tail += 1;
    comp_visited[start] = 1;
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
            if comp_visited[nb] == 0 && is_dry_land(cells, nb) && cells.biome_id[nb] == comp_biome {
                comp_visited[nb] = 1;
                bfs_queue[tail] = nb;
                tail += 1;
            }
        }
    }
    (tail, min_comp_elev, has_unpinned)
}

fn find_dominant_neighbor_biome(
    mesh: &MeshGraph,
    cells: &WorldCells,
    x: &Idx,
    comp_cells: &[usize],
    comp_biome: u8,
    counts: &mut [u16],
) -> i32 {
    counts.fill(0);
    let mut best_neighbor_biome: i32 = -1;
    let mut best_neighbor_count = 0u16;

    for &cur in comp_cells {
        let s = mesh.cell_neighbor_offsets[cur] as usize;
        let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if !is_dry_land(cells, nb) {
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
    best_neighbor_biome
}

fn absorb_small_biome_components(
    mesh: &MeshGraph,
    cells: &mut WorldCells,
    x: &Idx,
    counts: &mut [u16],
    next_biomes: &mut [u8],
) {
    let n = mesh.cell_count as usize;
    let mut comp_visited = vec![0u8; n];
    let mut bfs_queue = vec![0usize; n];

    for pass in 0..3 {
        comp_visited.fill(0);
        next_biomes.copy_from_slice(&cells.biome_id);
        let mut absorbed_any = false;

        for c in 0..n {
            if comp_visited[c] != 0 || !is_dry_land(cells, c) {
                continue;
            }
            let comp_biome = cells.biome_id[c];
            let (tail, min_comp_elev, has_unpinned) =
                collect_biome_component(mesh, cells, c, comp_biome, &mut comp_visited, &mut bfs_queue);
            if tail >= 4 || !has_unpinned {
                continue;
            }
            if (comp_biome == x.ice || comp_biome == x.alpine) && min_comp_elev > 2500.0 {
                continue;
            }
            let best_nb = find_dominant_neighbor_biome(mesh, cells, x, &bfs_queue[..tail], comp_biome, counts);
            if best_nb >= 0 {
                for &cur in &bfs_queue[..tail] {
                    if (cells.pinned_mask[cur] & PIN_BIOME) == 0 {
                        next_biomes[cur] = best_nb as u8;
                        absorbed_any = true;
                    }
                }
            }
        }

        cells.biome_id.copy_from_slice(next_biomes);
        if !absorbed_any && pass >= 1 {
            break;
        }
    }
}

pub fn generate_biomes(state: &mut WorldState) {
    let WorldState { mesh, cells, .. } = state;
    let x = idx();
    let n = mesh.cell_count as usize;

    classify_initial_biomes(cells, &x, n);

    let mut counts = vec![0u16; BIOMES.len()];
    let mut next_biomes: Vec<u8> = cells.biome_id.to_vec();
    smooth_isolated_biomes(mesh, cells, &x, &mut counts, &mut next_biomes);
    absorb_small_biome_components(mesh, cells, &x, &mut counts, &mut next_biomes);
}
