//! Whether a rail step or a drawn segment keeps to dry land.

use super::step_ground::segment_keeps_to_ground;
use crate::core::WorldState;
use crate::core::geo::mercator_normalized_to_lon_lat;
use crate::gen::terrain_ground::TerrainGround;
use crate::gen::voronoi_geom::find_nearest_cell;

/// Whether cell `c` is dry land (at or above sea level and under no waterbody).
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

/// (dx, dy) scaled to unit length (by `hypot`), or [1, 0] when it is all but zero.
#[inline]
pub fn unit_vec(dx: f64, dy: f64) -> [f64; 2] {
    let len = crate::math::len2(dx, dy);
    if len > 1e-12 {
        [dx / len, dy / len]
    } else {
        [1.0, 0.0]
    }
}

/// The dry land cell at Mercator point (mx, my) (searched from `hint_cell`), if it is dry land.
fn merc_point_dry_cell(state: &WorldState, mx: f64, my: f64, hint_cell: u32) -> Option<u32> {
    let [lon, lat] = mercator_normalized_to_lon_lat(mx, my);
    let c = find_nearest_cell(&state.mesh, lon as f32 as f64, lat as f32 as f64, hint_cell as f64) as u32;
    is_dry_land_cell(state, c).then_some(c)
}

/// 1 for each cell that is `centre` with every neighbour `around`.
fn ringed_cells(state: &WorldState, centre: impl Fn(u32) -> bool, around: impl Fn(u32) -> bool) -> Vec<u8> {
    let mesh = &state.mesh;
    (0..mesh.cell_count).map(|c| u8::from(centre(c) && mesh.neighbors(c).iter().all(|&nb| around(nb)))).collect()
}

/// Cells whose two rings round them are all dry inland cells. A pure function of the state, kept
/// by the caller (see `graph::RingCache::deep_dry`).
pub fn rail_deep_dry(state: &WorldState) -> Vec<u8> {
    let mesh = &state.mesh;
    let dry1_ring = ringed_cells(state, |c| mesh.cell_boundary_flags[c as usize] == 0 && is_dry_land_cell(state, c), |c| is_dry_land_cell(state, c));
    let in_dry1 = |c: u32| dry1_ring[c as usize] == 1;
    ringed_cells(state, in_dry1, in_dry1)
}

/// Whether the Mercator segment (ax, ay)-(bx, by) keeps to dry land and to the ground between its
/// ends (`samples` points read where it is not plainly inland); `deep_dry` is `rail_deep_dry(state)`.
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
    let deep = |c: u32| deep_dry[c as usize] == 1;
    let plainly_inland = deep(hint_cell)
        && merc_point_dry_cell(state, ax, ay, hint_cell).filter(|&c| deep(c)).is_some_and(|c_start| {
            merc_point_dry_cell(state, bx, by, c_start).is_some_and(|c_end| c_start == c_end || state.mesh.neighbors(c_start).contains(&c_end))
        });
    if !plainly_inland {
        let mut hint = hint_cell as usize;
        let samples_f = samples as f64;
        for s in 0..=samples {
            let t = s as f64 / samples_f;
            let [lon, lat] = mercator_normalized_to_lon_lat(ax + (bx - ax) * t, ay + (by - ay) * t);
            hint = find_nearest_cell(&state.mesh, lon as f32 as f64, lat as f32 as f64, hint as f64);
            if !is_dry_land_cell(state, hint as u32) {
                return false;
            }
        }
    }
    segment_keeps_to_ground(tg, ax, ay, bx, by, state)
}
