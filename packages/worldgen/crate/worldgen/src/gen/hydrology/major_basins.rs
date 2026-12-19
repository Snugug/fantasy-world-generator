//! Major basins (`BasinComponent`, `LakeRecord`, `hydrology_major_basins`) for hydrology.

use super::coastal_breach::breach_shallow_coastal_rims;
use super::ocean_flood_fill::flood_fill_ocean;
use super::extract_lake_contours::select_geomorphic_lakes;
use super::major_basins_relief::compute_micro_relief_fields;
use super::priority_flood::{EndorheicSink, PriorityFlood};
use crate::core::{create_prng, derive_seed, MeshGraph, Prng, Waterbody, WaterbodyKind, WorldCells, WorldState, PIN_ELEVATION};
use crate::gen::noise::create_noise_2d;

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
    let waterbodies: Vec<Waterbody> = vec![Waterbody {
        id: 0,
        kind: WaterbodyKind::Ocean,
        name: None,
        surface_elevation_meters: 0.0,
        polygon_rings: Vec::new(),
    }];
    // 2. Barnes (2014) Two-Queue Priority-Flood with 0..0.35m 2D FBM micro-relief
    let mut relief = compute_micro_relief_fields(meta, mesh, cells, &relief_noise);
    breach_shallow_coastal_rims(mesh, cells, &mut relief.work_elev);
    let mut flood = PriorityFlood::new(mesh, &relief, &relief_noise, n);
    let boundary_open = crate::gen::topology::is_boundary_open(meta.params.template);
    let ocean_seed_count = flood.seed_ocean_and_open_frame(cells, boundary_open);
    let sink = if ocean_seed_count == 0 {
        flood.seed_oceanless_world()
    } else {
        EndorheicSink { cells: Vec::new(), surface: 0.0 }
    };
    flood.run();
    let PriorityFlood { filled, flood_parent, .. } = flood;
    // 3. FMG Depression Resolution
    let basins = depression_basins(mesh, cells, &filled, &relief.work_elev);
    let max_lakes = if !sink.cells.is_empty() { 9 } else { 10 };
    let major = select_geomorphic_lakes(meta, mesh, cells, &filled, &flood_parent, &basins, max_lakes);
    fill_minor_basins(cells, &filled, &basins, &major);
    let lake_records = assign_lake_records(cells, sink, &basins, &major);
    HydrologyMajorBasins { filled, flood_parent, hydro_seed, lake_records, n, rng, waterbodies }
}

/// Connected components of cells the Priority-Flood raised by more than half a metre.
fn depression_basins(mesh: &MeshGraph, cells: &WorldCells, filled: &[f64], work_elev: &[f64]) -> Vec<BasinComponent> {
    let n = filled.len();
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
    basins
}

/// Raises the ground of every basin that is not kept as a lake to its filled level.
fn fill_minor_basins(cells: &mut WorldCells, filled: &[f64], basins: &[BasinComponent], major: &[usize]) {
    let mut kept = vec![false; basins.len()];
    for &i in major {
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
}

/// Numbers the lakes (endorheic sink first, then the kept basins) and stamps their cells.
fn assign_lake_records(
    cells: &mut WorldCells,
    sink: EndorheicSink,
    basins: &[BasinComponent],
    major: &[usize],
) -> Vec<LakeRecord> {
    let mut lake_records: Vec<LakeRecord> = Vec::new();
    if !sink.cells.is_empty() {
        let wid = 1;
        for &cid in &sink.cells {
            cells.waterbody_id[cid] = wid;
        }
        lake_records.push(LakeRecord {
            wid,
            cell_ids: sink.cells,
            surface_elev: sink.surface,
            min_filled: sink.surface,
            pour_lake_cell: -1,
            pour_exterior_cell: -1,
            kind: WaterbodyKind::SaltwaterLake,
        });
    }
    for &bi in major {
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
    lake_records
}
