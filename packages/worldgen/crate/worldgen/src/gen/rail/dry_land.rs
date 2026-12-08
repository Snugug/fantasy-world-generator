//! Port of packages/generator/src/rail/dry-land.ts.
//!
//! Whether a rail step or a drawn segment keeps to dry land.

use super::step_ground::segment_keeps_to_ground;
use crate::core::WorldState;
use crate::gen::det_geo::mercator_normalized_to_lon_lat;
use crate::gen::terrain_ground::TerrainGround;
use crate::gen::voronoi_geom::find_nearest_cell;
use fmg_js::fround;

/// `isDryLandCell`.
#[inline]
pub fn is_dry_land_cell(state: &WorldState, c: u32) -> bool {
    state.cells.elevation_meters[c as usize] as f64 >= 0.0 && state.cells.waterbody_id[c as usize] == -1
}

/// The edge between two cells as one number, whichever way round they are given (cell ids are far below 2^26).
#[inline]
pub fn edge_key(u: u32, v: u32) -> u64 {
    if u < v {
        u as u64 * 0x4000000 + v as u64
    } else {
        v as u64 * 0x4000000 + u as u64
    }
}

/// `unitVec`.
#[inline]
pub fn unit_vec(dx: f64, dy: f64) -> [f64; 2] {
    let len = fmg_js::math::hypot2(dx, dy);
    if len > 1e-12 {
        [dx / len, dy / len]
    } else {
        [1.0, 0.0]
    }
}

fn merc_point_dry_cell(state: &WorldState, mx: f64, my: f64, hint_cell: u32) -> i32 {
    let [lon, lat] = mercator_normalized_to_lon_lat(mx, my);
    let c = find_nearest_cell(&state.mesh, fround(lon), fround(lat), hint_cell as f64) as u32;
    if is_dry_land_cell(state, c) {
        c as i32
    } else {
        -1
    }
}

/// `getRailDeepDry`: cells whose two rings round them are all dry inland cells. The TS keeps it in a
/// WeakMap by state (`railDryCacheMap`, stamp-checked); here the caller keeps it (see
/// `graph::RingCache::deep_dry`). A pure function of the state.
pub fn rail_deep_dry(state: &WorldState) -> Vec<u8> {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let mut dry1_ring = vec![0u8; n];
    for c in 0..n {
        if mesh.cell_boundary_flags[c] != 0 || !is_dry_land_cell(state, c as u32) {
            continue;
        }
        let mut ok = true;
        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;
        for i in s..e {
            if !is_dry_land_cell(state, mesh.cell_neighbor_ids[i]) {
                ok = false;
                break;
            }
        }
        if ok {
            dry1_ring[c] = 1;
        }
    }
    let mut deep_dry = vec![0u8; n];
    for c in 0..n {
        if dry1_ring[c] != 1 {
            continue;
        }
        let mut ok = true;
        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;
        for i in s..e {
            if dry1_ring[mesh.cell_neighbor_ids[i] as usize] != 1 {
                ok = false;
                break;
            }
        }
        if ok {
            deep_dry[c] = 1;
        }
    }
    deep_dry
}

fn are_cells_equal_or_neighbors(state: &WorldState, a: u32, b: u32) -> bool {
    if a == b {
        return true;
    }
    let mesh = &state.mesh;
    let s = mesh.cell_neighbor_offsets[a as usize] as usize;
    let e = mesh.cell_neighbor_offsets[a as usize + 1] as usize;
    mesh.cell_neighbor_ids[s..e].contains(&b)
}

/// `mercSegmentStaysDryLand(state, ax, ay, bx, by, hintCell, samples = 14)`; `deep_dry` is
/// `rail_deep_dry(state)` (kept by the caller), `tg` the world's ground.
#[allow(clippy::too_many_arguments)]
pub fn merc_segment_stays_dry_land(
    tg: &TerrainGround,
    state: &WorldState,
    deep_dry: &[u8],
    ax: f64,
    ay: f64,
    bx: f64,
    by: f64,
    hint_cell: u32,
    samples: u32,
) -> bool {
    let mut dry = false;
    if deep_dry[hint_cell as usize] == 1 {
        let c_start = merc_point_dry_cell(state, ax, ay, hint_cell);
        if c_start >= 0 && deep_dry[c_start as usize] == 1 {
            let c_end = merc_point_dry_cell(state, bx, by, c_start as u32);
            if c_end >= 0 && are_cells_equal_or_neighbors(state, c_start as u32, c_end as u32) {
                dry = true;
            }
        }
    }
    if !dry {
        let mut hint = hint_cell as usize;
        let samples_f = samples as f64;
        for s in 0..=samples {
            let t = s as f64 / samples_f;
            let [lon, lat] = mercator_normalized_to_lon_lat(ax + (bx - ax) * t, ay + (by - ay) * t);
            hint = find_nearest_cell(&state.mesh, fround(lon), fround(lat), hint as f64);
            if !is_dry_land_cell(state, hint as u32) {
                return false;
            }
        }
    }
    segment_keeps_to_ground(tg, ax, ay, bx, by, state)
}
