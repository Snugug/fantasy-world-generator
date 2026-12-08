//! Port of packages/core/src/terrain-surface/ground-candidates-of.ts.
//!
//! The TS module-level `WeakMap<GroundField, Array<GroundCandidates | undefined>>` becomes a
//! `GroundCandidatesTable` the caller owns beside its `GroundField` (see
//! `gen::terrain_ground::Ground`). It only memoises: every entry is a pure function of the state
//! and field. `OnceCell` lets callers fill it through a shared reference.

use super::compute_cell_elevation_gradients::{
    compute_cell_elevation_gradients, smoothstep01, GroundField, GROUND_CANDIDATE_RINGS, GROUND_REACH_FACTOR,
};
use crate::core::WorldState;
use fmg_js::jsb::Float32Array;
use std::borrow::Cow;
use std::cell::OnceCell;

pub fn compute_ground_field(state: &WorldState) -> GroundField {
    let mesh = &state.mesh;
    let g = compute_cell_elevation_gradients(state);
    let n = mesh.cell_count as usize;
    let mut reach = Float32Array::zeros(n);
    for c in 0..n {
        let mut far = 0.0;
        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            far = fmg_js::max(
                far,
                fmg_js::math::hypot2(
                    mesh.cell_lon[nb] as f64 - mesh.cell_lon[c] as f64,
                    mesh.cell_lat[nb] as f64 - mesh.cell_lat[c] as f64,
                ),
            );
        }
        reach[c] = fmg_js::max(1e-6, far * GROUND_REACH_FACTOR) as f32;
    }
    GroundField { grad_lon: g.grad_lon, grad_lat: g.grad_lat, reach }
}

/// Stride of `GroundCandidates.data`: `[slack, lon, lat, reach, elev, gradLon, gradLat]`.
pub const GROUND_CAND_STRIDE: usize = 7;

/// For a nearest cell, the cells searched around it, in summation order, packed stride 7 (`Float32Array`).
#[derive(Clone, Debug, PartialEq)]
pub struct GroundCandidates {
    pub ids: Vec<i32>,
    pub count: usize,
    /// Interleaved stride-7: [slack, lon, lat, reach, elev, gradLon, gradLat] (Float32Array values).
    pub data: Vec<f32>,
}

/// `Array<GroundCandidates | undefined>` (one slot per cell), the WeakMap entry of a field.
pub type GroundCandidatesTable = Vec<OnceCell<GroundCandidates>>;

/// A fresh (empty) table for `state`'s cells.
pub fn get_ground_candidates_table(state: &WorldState) -> GroundCandidatesTable {
    (0..state.mesh.cell_count as usize).map(|_| OnceCell::new()).collect()
}

fn build_ground_candidates(state: &WorldState, field: &GroundField, nearest_cell: u32) -> GroundCandidates {
    let mesh = &state.mesh;
    let cells = &state.cells;
    // `seen`: a JS Set iterated in insertion order (small: a few dozen cells).
    let mut seen: Vec<u32> = vec![nearest_cell];
    let mut ring: Vec<u32> = vec![nearest_cell];
    // Every cell whose reach can cover the point, whichever cell it lies nearest.
    for _r in 0..GROUND_CANDIDATE_RINGS {
        let mut next: Vec<u32> = Vec::new();
        for &c in &ring {
            let s = mesh.cell_neighbor_offsets[c as usize] as usize;
            let e = mesh.cell_neighbor_offsets[c as usize + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i];
                if !seen.contains(&nb) {
                    seen.push(nb);
                    next.push(nb);
                }
            }
        }
        ring = next;
    }
    let ids: Vec<i32> = seen.iter().map(|&c| fmg_js::to_int32(c as f64)).collect();
    let len = ids.len();
    let mut data = vec![0f32; len * GROUND_CAND_STRIDE];
    let near_lon = mesh.cell_lon[nearest_cell as usize] as f64;
    let near_lat = mesh.cell_lat[nearest_cell as usize] as f64;
    for (k, &c) in ids.iter().enumerate() {
        let c = c as usize;
        let cx = mesh.cell_lon[c] as f64;
        let cy = mesh.cell_lat[c] as f64;
        let r = field.reach[c] as f64;
        let apart = fmg_js::math::hypot2(cx - near_lon, cy - near_lat);
        let x = apart - r * 1.000001;
        let base = k * GROUND_CAND_STRIDE;
        data[base] = (x - x.abs() * 1e-6 - 1e-9) as f32;
        data[base + 1] = cx as f32;
        data[base + 2] = cy as f32;
        data[base + 3] = r as f32;
        data[base + 4] = cells.elevation_meters[c];
        data[base + 5] = field.grad_lon[c];
        data[base + 6] = field.grad_lat[c];
    }
    GroundCandidates { ids, count: len, data }
}

/// `groundCandidatesOf(state, field, nearestCell, table)`: the memoised candidates of `nearest_cell`.
pub fn ground_candidates_of<'t>(
    state: &WorldState,
    field: &GroundField,
    nearest_cell: u32,
    table: &'t GroundCandidatesTable,
) -> &'t GroundCandidates {
    table[nearest_cell as usize].get_or_init(|| build_ground_candidates(state, field, nearest_cell))
}

/// Exact subset of `candidates` whose reach disks intersect the box, in the same summation order.
/// Returns the input itself (borrowed) when every candidate is kept, as the TS does.
pub fn filter_ground_candidates_for_box(
    cands: &GroundCandidates,
    min_lon: f64,
    max_lon: f64,
    min_lat: f64,
    max_lat: f64,
) -> Cow<'_, GroundCandidates> {
    let len = cands.count;
    let src = &cands.data;
    let mut kept = 0usize;
    let mut keep_idx = vec![0usize; len];
    for k in 0..len {
        let base = k * GROUND_CAND_STRIDE;
        let cx = src[base + 1] as f64;
        let cy = src[base + 2] as f64;
        let r = src[base + 3] as f64;
        let bx = if cx < min_lon {
            min_lon
        } else if cx > max_lon {
            max_lon
        } else {
            cx
        };
        let by = if cy < min_lat {
            min_lat
        } else if cy > max_lat {
            max_lat
        } else {
            cy
        };
        let dx = cx - bx;
        let dy = cy - by;
        if dx * dx + dy * dy <= r * r * 1.000001 {
            keep_idx[kept] = k;
            kept += 1;
        }
    }
    if kept == len {
        return Cow::Borrowed(cands);
    }
    let mut ids = vec![0i32; kept];
    let mut data = vec![0f32; kept * GROUND_CAND_STRIDE];
    for i in 0..kept {
        let k = keep_idx[i];
        ids[i] = cands.ids[k];
        let s_base = k * GROUND_CAND_STRIDE;
        let d_base = i * GROUND_CAND_STRIDE;
        data[d_base..d_base + GROUND_CAND_STRIDE].copy_from_slice(&src[s_base..s_base + GROUND_CAND_STRIDE]);
    }
    Cow::Owned(GroundCandidates { ids, count: kept, data })
}

/// Evaluates smooth ground elevation from pre-packed candidates (identical to `smooth_ground_elevation`).
/// Allocation-free.
pub fn smooth_ground_elevation_with_candidates(
    candidates: &GroundCandidates,
    near_lon: f64,
    near_lat: f64,
    near_elev: f64,
    lon: f64,
    lat: f64,
) -> f64 {
    let data = &candidates.data;
    let end = candidates.count * GROUND_CAND_STRIDE;
    let near_dx = lon - near_lon;
    let near_dy = lat - near_lat;
    let near_d = (near_dx * near_dx + near_dy * near_dy).sqrt() * 1.000001 + 1e-9;
    let mut w_sum = 0.0;
    let mut h_sum = 0.0;
    let mut land_w = 0.0;
    let mut land_h = 0.0;
    let mut base = 0;
    while base < end {
        let b = base;
        base += GROUND_CAND_STRIDE;
        if data[b] as f64 > near_d {
            continue;
        }
        let dx = lon - data[b + 1] as f64;
        let dy = lat - data[b + 2] as f64;
        let r = data[b + 3] as f64;
        let d2 = dx * dx + dy * dy;
        if d2 > r * r * 1.000001 {
            continue;
        }
        let d = d2.sqrt();
        let h0 = data[b + 4] as f64;
        if d < 1e-9 {
            return h0;
        }
        if d >= r {
            continue;
        }
        let t = (r - d) / (r * d);
        let w = t * t;
        let plane = h0 + data[b + 5] as f64 * dx + data[b + 6] as f64 * dy;
        w_sum += w;
        h_sum += w * plane;
        if h0 >= 0.0 {
            land_w += w;
            land_h += w * (if plane > 0.0 { plane } else { 0.0 });
        }
    }
    if w_sum <= 0.0 {
        return near_elev;
    }
    let raw = h_sum / w_sum;
    let land_share = land_w / w_sum;
    if land_share <= 0.12 {
        return raw;
    }
    let land_avg = if land_w > 0.0 { land_h / land_w } else { 0.0 };
    let coastal_floor = if land_share > 0.36 { land_avg * ((land_share - 0.36) / 0.64) } else { 0.0 };
    let shelf_blend = smoothstep01((land_share - 0.12) / 0.08);
    raw + (fmg_js::max(coastal_floor, raw) - raw) * shelf_blend
}

/// Elevation of the ground at (lon, lat), metres (Renka's modified Shepard method). `table` is the
/// field's candidate table (the TS WeakMap entry of `field`).
pub fn smooth_ground_elevation(
    state: &WorldState,
    field: &GroundField,
    table: &GroundCandidatesTable,
    nearest_cell: u32,
    lon: f64,
    lat: f64,
) -> f64 {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let candidates = ground_candidates_of(state, field, nearest_cell, table);
    let c = nearest_cell as usize;
    smooth_ground_elevation_with_candidates(
        candidates,
        mesh.cell_lon[c] as f64,
        mesh.cell_lat[c] as f64,
        cells.elevation_meters[c] as f64,
        lon,
        lat,
    )
}
