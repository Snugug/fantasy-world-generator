//! Port of packages/generator/src/hydrology/major-basins.ts.

use super::extract_contour_polygons::flood_fill_ocean;
use super::fractal_displace_chain::clamp;
use crate::core::{create_prng, derive_seed, Prng, Waterbody, WaterbodyKind, WorldState, PIN_ELEVATION};
use crate::gen::min_heap::MinHeap;
use crate::gen::noise::create_noise_2d;
use fmg_js::sort::v8_sort_copy;
use fmg_js::{max, round};

#[derive(Clone, Debug)]
pub struct BasinComponent {
    pub cell_ids: Vec<usize>,
    pub max_depth: f64,
    pub surface_elev: f64,
    pub min_filled: f64,
}

#[derive(Clone, Debug)]
pub struct LakeRecord {
    pub wid: i32,
    pub cell_ids: Vec<usize>,
    pub surface_elev: f64,
    pub min_filled: f64,
    pub pour_lake_cell: i64,
    pub pour_exterior_cell: i64,
    pub kind: WaterbodyKind,
}

pub struct HydrologyMajorBasins {
    pub filled: Vec<f64>,
    pub flood_parent: Vec<i32>,
    pub hydro_seed: u32,
    pub lake_records: Vec<LakeRecord>,
    pub n: usize,
    pub rng: Prng,
    pub waterbodies: Vec<Waterbody>,
}

/// Part of `generateHydrology`: `meta`, `mesh`, `cells`, `hydroSeed`, `rng`, `reliefNoise` and what goes with them.
pub fn hydrology_major_basins(state: &mut WorldState) -> HydrologyMajorBasins {
    let WorldState { meta, mesh, cells, .. } = state;
    let hydro_seed = derive_seed(meta.world_seed as f64, "stage:hydrology");
    let rng = create_prng(hydro_seed);
    let relief_noise = create_noise_2d(derive_seed(hydro_seed as f64, "micro-relief"));
    let n = mesh.cell_count as usize;
    cells.waterbody_id.fill(-1);
    cells.runoff_flux.fill(0.0);
    // 1. Flood-fill boundary-connected ocean (waterbodyId = 0)
    flood_fill_ocean(mesh, cells);
    let waterbodies: Vec<Waterbody> =
        vec![Waterbody { id: 0, kind: WaterbodyKind::Ocean, surface_elevation_meters: 0.0, polygon_rings: Vec::new() }];
    // 2. Barnes (2014) Two-Queue Priority-Flood with 0..0.35m 2D FBM micro-relief
    let b = &meta.bounds;
    let span_lon = max(1e-6, b.max_lon - b.min_lon);
    let span_lat = max(1e-6, b.max_lat - b.min_lat);
    let mut work_elev = vec![0f64; n];
    let mut norm_x = vec![0f32; n];
    let mut norm_y = vec![0f32; n];
    for c in 0..n {
        let nx = (mesh.cell_lon[c] as f64 - b.min_lon) / span_lon;
        let ny = (mesh.cell_lat[c] as f64 - b.min_lat) / span_lat;
        norm_x[c] = nx as f32;
        norm_y[c] = ny as f32;
        if cells.waterbody_id[c] == 0 {
            work_elev[c] = cells.elevation_meters[c] as f64;
        } else {
            let fbm_tie = (relief_noise.fbm(nx * 3.4 + 2.1, ny * 3.4 - 1.7, 3) * 0.5 + 0.5) * 0.35;
            work_elev[c] = cells.elevation_meters[c] as f64 + fbm_tie;
        }
    }
    let tie_of = |c: usize| (relief_noise.fbm(norm_x[c] as f64 * 4.7 - 3.1, norm_y[c] as f64 * 4.7 + 2.9, 2) + 1.0) * 1e-4;
    let mut filled = vec![0f64; n];
    let mut flood_parent = vec![-1i32; n];
    let mut visited = vec![0u8; n];
    let mut open_heap = MinHeap::new();
    let mut pit_queue = vec![0usize; n];
    let mut pit_head = 0;
    let mut pit_tail = 0;
    let mut ocean_seed_count = 0;
    for c in 0..n {
        if cells.waterbody_id[c] == 0 {
            let tie = tie_of(c);
            filled[c] = work_elev[c] + tie;
            visited[c] = 1;
            open_heap.push(c as u32, filled[c]);
            ocean_seed_count += 1;
        }
    }
    let mut endorheic_sink_cells: Vec<usize> = Vec::new();
    let mut endorheic_sink_surface = 0.0;
    if ocean_seed_count == 0 {
        let mut min_boundary_elev = f64::INFINITY;
        let mut min_interior_elev = f64::INFINITY;
        let mut min_interior_cell: i64 = -1;

        for c in 0..n {
            let w = work_elev[c];
            if mesh.cell_boundary_flags[c] == 1 {
                if w < min_boundary_elev {
                    min_boundary_elev = w;
                }
                let tie = tie_of(c);
                filled[c] = w + tie;
                visited[c] = 1;
                open_heap.push(c as u32, filled[c]);
            } else if w < min_interior_elev {
                min_interior_elev = w;
                min_interior_cell = c as i64;
            }
        }

        if min_interior_cell >= 0 && min_interior_elev + 250.0 < min_boundary_elev {
            let target_sink_count = clamp(round(n as f64 * 0.0085), 6.0, 280.0) as usize;
            let mut sink_heap = MinHeap::new();
            let mut sink_seen = vec![0u8; n];
            let mic = min_interior_cell as usize;
            sink_seen[mic] = 1;
            sink_heap.push(mic as u32, work_elev[mic]);

            while endorheic_sink_cells.len() < target_sink_count && sink_heap.size() > 0 {
                let cur = sink_heap.pop().unwrap().0 as usize;
                if mesh.cell_boundary_flags[cur] == 1 {
                    continue;
                }
                endorheic_sink_cells.push(cur);
                if work_elev[cur] > endorheic_sink_surface {
                    endorheic_sink_surface = work_elev[cur];
                }
                let s = mesh.cell_neighbor_offsets[cur] as usize;
                let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
                for i in s..e {
                    let nb = mesh.cell_neighbor_ids[i] as usize;
                    if sink_seen[nb] == 0 && mesh.cell_boundary_flags[nb] == 0 {
                        sink_seen[nb] = 1;
                        sink_heap.push(nb as u32, work_elev[nb]);
                    }
                }
            }

            for &sc in &endorheic_sink_cells {
                let tie = tie_of(sc);
                filled[sc] = endorheic_sink_surface + tie;
                visited[sc] = 1;
                open_heap.push(sc as u32, filled[sc]);
            }
        }
    }
    let mut nb_buf = [0usize; 32];
    while pit_head < pit_tail || open_heap.size() > 0 {
        let c = if pit_head < pit_tail {
            let v = pit_queue[pit_head];
            pit_head += 1;
            v
        } else {
            open_heap.pop().unwrap().0 as usize
        };
        let h_cur = filled[c];
        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;

        let mut nb_count = 0;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if visited[nb] != 0 {
                continue;
            }
            if nb_count < nb_buf.len() {
                nb_buf[nb_count] = nb;
                nb_count += 1;
            } else {
                visited[nb] = 1;
                flood_parent[nb] = c as i32;
                if work_elev[nb] <= h_cur {
                    filled[nb] = h_cur + 1.5e-4;
                    pit_queue[pit_tail] = nb;
                    pit_tail += 1;
                } else {
                    filled[nb] = work_elev[nb];
                    open_heap.push(nb as u32, filled[nb]);
                }
            }
        }

        for i in 1..nb_count {
            let v = nb_buf[i];
            let kv = work_elev[v];
            let mut j = i as i64 - 1;
            while j >= 0 && work_elev[nb_buf[j as usize]] > kv {
                nb_buf[(j + 1) as usize] = nb_buf[j as usize];
                j -= 1;
            }
            nb_buf[(j + 1) as usize] = v;
        }

        for &nb in &nb_buf[..nb_count] {
            if visited[nb] != 0 {
                continue;
            }
            visited[nb] = 1;
            flood_parent[nb] = c as i32;
            let w_nb = work_elev[nb];
            if w_nb <= h_cur {
                let eps_step = 1.2e-4 + 6e-5 * (relief_noise.noise_2d(norm_x[nb] as f64 * 6.3, norm_y[nb] as f64 * 6.3) + 1.0);
                filled[nb] = h_cur + eps_step;
                pit_queue[pit_tail] = nb;
                pit_tail += 1;
            } else {
                filled[nb] = w_nb;
                open_heap.push(nb as u32, w_nb);
            }
        }
    }
    // 3. FMG Depression Resolution
    let mut is_depressed = vec![0u8; n];
    for c in 0..n {
        if cells.waterbody_id[c] != 0 && filled[c] - work_elev[c] > 0.5 {
            is_depressed[c] = 1;
        }
    }
    let mut dep_visited = vec![0u8; n];
    let mut basins: Vec<BasinComponent> = Vec::new();
    for c in 0..n {
        if is_depressed[c] == 0 || dep_visited[c] != 0 {
            continue;
        }
        let mut cell_ids: Vec<usize> = Vec::new();
        let mut bfs = vec![c];
        dep_visited[c] = 1;
        let mut max_depth = 0.0;
        let mut surface_elev = filled[c];
        let mut min_filled = filled[c];
        let mut head = 0;

        while head < bfs.len() {
            let cur = bfs[head];
            head += 1;
            cell_ids.push(cur);
            let depth = filled[cur] - cells.elevation_meters[cur] as f64;
            if depth > max_depth {
                max_depth = depth;
            }
            if filled[cur] > surface_elev {
                surface_elev = filled[cur];
            }
            if filled[cur] < min_filled {
                min_filled = filled[cur];
            }

            let s = mesh.cell_neighbor_offsets[cur] as usize;
            let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if is_depressed[nb] != 0 && dep_visited[nb] == 0 {
                    dep_visited[nb] = 1;
                    bfs.push(nb);
                }
            }
        }
        basins.push(BasinComponent { cell_ids, max_depth, surface_elev, min_filled });
    }
    // Cap individual lakes to realistic continental lake sizes (~4..24 cells on a 32k mesh,
    // never 90-120+ cell inland seas that bisect continents). Larger depressions are filled to
    // their spill elevation so natural continental river valleys drain across those lowlands.
    let max_allowed_lake_cells = clamp(round(n as f64 * 0.00075), 10.0, 24.0) as usize;
    let mut major: Vec<usize> = (0..basins.len())
        .filter(|&i| {
            let b = &basins[i];
            let count = b.cell_ids.len();
            count <= max_allowed_lake_cells
                && ((count >= 4 && b.max_depth >= 16.0) || (count >= 7 && b.max_depth >= 9.0))
        })
        .collect();
    v8_sort_copy(&mut major, |a, b| {
        let (ba, bb) = (&basins[a], &basins[b]);
        // Favor well-formed moderate basins across lowlands and foothills that collect real
        // river catchments rather than tiny summit pits or sprawling shallow puddles.
        let score = |x: &BasinComponent| {
            let elev_pref = if x.surface_elev < 1200.0 { 1.35 } else { 0.85 };
            (x.cell_ids.len().min(20) as f64).powf(0.85) * x.max_depth.sqrt() * elev_pref
        };
        score(bb) - score(ba)
    });
    major.truncate(if !endorheic_sink_cells.is_empty() { 9 } else { 10 });
    let mut kept = vec![false; basins.len()];
    for &i in &major {
        kept[i] = true;
    }
    for (bi, basin) in basins.iter().enumerate() {
        if kept[bi] {
            continue;
        }
        for &cid in &basin.cell_ids {
            if (cells.pinned_mask[cid] & PIN_ELEVATION) == 0 {
                cells.elevation_meters[cid] = filled[cid] as f32;
            }
        }
    }
    let mut lake_records: Vec<LakeRecord> = Vec::new();
    if !endorheic_sink_cells.is_empty() {
        let wid = 1;
        for &cid in &endorheic_sink_cells {
            cells.waterbody_id[cid] = wid;
        }
        lake_records.push(LakeRecord {
            wid,
            cell_ids: endorheic_sink_cells,
            surface_elev: endorheic_sink_surface,
            min_filled: endorheic_sink_surface,
            pour_lake_cell: -1,
            pour_exterior_cell: -1,
            kind: WaterbodyKind::SaltwaterLake,
        });
    }
    for &bi in &major {
        let b = &basins[bi];
        let wid = lake_records.len() as i32 + 1;
        for &cid in &b.cell_ids {
            cells.waterbody_id[cid] = wid;
        }
        lake_records.push(LakeRecord {
            wid,
            cell_ids: b.cell_ids.clone(),
            surface_elev: b.surface_elev,
            min_filled: b.min_filled,
            pour_lake_cell: -1,
            pour_exterior_cell: -1,
            kind: WaterbodyKind::FreshwaterLake,
        });
    }
    HydrologyMajorBasins { filled, flood_parent, hydro_seed, lake_records, n, rng, waterbodies }
}
