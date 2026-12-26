//! The free-hill BFS of the.
//!
//! The part's constants and its mutable locals (`oceanBase`, `prevLandDist`, `perContLandDists`) are
//! the fields of [`TectonicTopologySculptFreeHillSculptFreeHill`]; the `sculptFreeHill` closure is
//! [`sculpt_free_hill`], given the part's constants and the context.

use super::build_warp_grid::smoothstep;
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use crate::core::TectonicCrustKind;


/// The constants `sculptFreeHill` closes over.
pub struct FreeHillConsts {
    /// Indexes into `plates` of the continental plates (`contPlates`).
    pub cont_plates: Vec<usize>,
    pub is_three: bool,
    pub core_blob_power: f64,
    pub lobe_blob_power: f64,
    pub cape_blob_power: f64,
    pub drag_base: f64,
    pub max_shield_free: f64,
}

pub struct TectonicTopologySculptFreeHillSculptFreeHill {
    pub consts: FreeHillConsts,
    pub ocean_base: Vec<f32>,
    /// `prevLandDist.now`.
    pub prev_land_dist: Option<Vec<f32>>,
    pub per_cont_land_dists: Vec<Vec<f32>>,
}

/// Initializes BFS sculptor constants, ocean baseline, and shelf distance buffers for free continents.
pub fn tectonic_topology_sculpt_free_hill_sculpt_free_hill(
    ctx: &TectonicTopologyFindNearestCell<'_, '_>,
) -> TectonicTopologySculptFreeHillSculptFreeHill {
    let cont_plates: Vec<usize> = ctx
        .plates
        .iter()
        .enumerate()
        .filter(|(_, p)| p.crust_kind == TectonicCrustKind::Continental)
        .map(|(i, _)| i)
        .collect();
    let is_three = cont_plates.len() >= 3;
    let hop_scale = ctx.hop_scale;
    let core_blob_power = f64::powf(if is_three { 0.935 } else { 0.950 }, hop_scale);
    let lobe_blob_power = f64::powf(if is_three { 0.923 } else { 0.938 }, hop_scale);
    let cape_blob_power = f64::powf(if is_three { 0.910 } else { 0.924 }, hop_scale);
    let drag_base = if is_three { 0.885 } else { 0.908 };
    let max_shield_free = 50.0;
    let ocean_base = ctx.args.gen.h.clone();
    TectonicTopologySculptFreeHillSculptFreeHill {
        consts: FreeHillConsts {
            cont_plates,
            is_three,
            core_blob_power,
            lobe_blob_power,
            cape_blob_power,
            drag_base,
            max_shield_free,
        },
        ocean_base,
        prev_land_dist: None,
        per_cont_land_dists: Vec::new(),
    }
}

/// Whether a hill may not start at `start_cell`: too close to earlier land, or to the centre of
/// another continent than `cont_idx`.
fn free_hill_start_blocked(k: &FreeHillConsts, ctx: &TectonicTopologyFindNearestCell<'_, '_>, start_cell: usize, prev_land_dist: Option<&[f32]>, cont_idx: i64) -> bool {
    if let Some(pld) = prev_land_dist {
        if (pld[start_cell] as f64) < 0.125 {
            return true;
        }
    }
    let sx = ctx.cell_x[start_cell] as f64;
    let sy = ctx.cell_y[start_cell] as f64;
    if cont_idx >= 0 {
        for (oi, &pi) in k.cont_plates.iter().enumerate() {
            if oi as i64 == cont_idx {
                continue;
            }
            let op = &ctx.plates[pi];
            if crate::math::len2(sx - op.cx, sy - op.cy) < (if k.is_three { 0.28 } else { 0.34 }) {
                return true;
            }
        }
    }
    false
}

/// Fades `val` towards the centres of the other continents than `cont_idx`, behind a noisy
/// basin guard; false when the cell at `(x, y)` is too close to one to take any of the hill.
fn fade_near_other_continents(k: &FreeHillConsts, ctx: &TectonicTopologyFindNearestCell<'_, '_>, cont_idx: i64, x: f64, y: f64, val: &mut f64) -> bool {
    let ci = cont_idx as f64;
    let mut min_other_center = f64::INFINITY;
    for (oi, &pi) in k.cont_plates.iter().enumerate() {
        if oi as i64 == cont_idx {
            continue;
        }
        let op = &ctx.plates[pi];
        let dc = crate::math::len2(x - op.cx, y - op.cy);
        if dc < min_other_center {
            min_other_center = dc;
        }
    }
    let basin_guard =
        (if k.is_three { 0.34 } else { 0.42 }) + 0.065 * ctx.noise.fbm(x * 2.1 - ci * 4.3, y * 2.1 + ci * 5.7, 2);
    if min_other_center < basin_guard {
        if min_other_center < (if k.is_three { 0.24 } else { 0.30 }) {
            return false;
        }
        *val *= smoothstep(if k.is_three { 0.24 } else { 0.30 }, basin_guard, min_other_center);
    }
    true
}

/// Fades `val` near the land of earlier continents (`d_prev` away), behind a noisy clearance;
/// false when the cell at `(x, y)` is too close to it to take any of the hill.
fn fade_near_earlier_land(ctx: &TectonicTopologyFindNearestCell<'_, '_>, d_prev: f64, ci: f64, x: f64, y: f64, val: &mut f64) -> bool {
    if d_prev < 0.105 {
        return false;
    }
    let clear_dist = 0.205
        + 0.090 * ctx.noise.fbm(x * 1.9 + ci * 7.1 + 1.9, y * 1.9 - ci * 5.3 - 2.4, 3)
        + 0.028 * ctx.detail_noise.fbm(x * 5.0 - ci * 4.7, y * 5.0 + ci * 6.1, 2);
    if d_prev < clear_dist {
        *val *= smoothstep(0.105, clear_dist, d_prev);
    }
    true
}

/// Blends the hill the BFS left in `bfs_change` over `touched` into `target`, capped at `max_cap`.
fn blend_free_hill(ctx: &TectonicTopologyFindNearestCell<'_, '_>, target: &mut [f32], touched: &[usize], max_cap: f64) {
    for &c in touched {
        let delta = ctx.bfs_change[c] as f64;
        let cur = target[c] as f64;
        let hi = f64::max(cur, delta);
        let lo = f64::min(cur, delta);
        let blend = if lo > 8.0 { 0.16 } else { 0.03 };
        target[c] = f64::min(max_cap, hi + lo * blend) as f32;
    }
}

/// A free hill to raise: its summit cell and height, the power its flanks fall off by, and the
/// height no cell is raised above.
#[derive(Clone, Copy)]
pub struct HillSeed {
    pub start_cell: usize,
    pub peak_h: f64,
    pub base_pow: f64,
    pub max_cap: f64,
}

/// `sculptFreeHill(target, startCell, peakH, basePow, prevLandDist, contIdx, maxCap = maxShieldFree)`.
pub fn sculpt_free_hill(
    k: &FreeHillConsts,
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    target: &mut [f32],
    hill: HillSeed,
    prev_land_dist: Option<&[f32]>,
    cont_idx: i64,
) {
    let HillSeed { start_cell, peak_h, base_pow, max_cap } = hill;
    if free_hill_start_blocked(k, ctx, start_cell, prev_land_dist, cont_idx) {
        return;
    }
    let id = ctx.next_bfs_id();
    ctx.bfs_stamp[start_cell] = id;
    ctx.bfs_change[start_cell] = peak_h as f32;
    let mut queue: Vec<usize> = vec![start_cell];
    let mut touched: Vec<usize> = vec![start_cell];
    let mut head = 0;
    let mesh = ctx.mesh;
    let hop_scale = ctx.hop_scale;
    let ci = cont_idx as f64;

    while head < queue.len() {
        let q = queue[head];
        head += 1;
        let cur_change = ctx.bfs_change[q] as f64;
        if cur_change <= 0.9 {
            continue;
        }
        // f64::powf(curChange, basePow) is the same for every neighbour: computed once (pure).
        let mut cur_pow: Option<f64> = None;
        let s = mesh.cell_neighbor_offsets[q] as usize;
        let e = mesh.cell_neighbor_offsets[q + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if ctx.bfs_stamp[nb] == id {
                continue;
            }
            ctx.bfs_stamp[nb] = id;
            let step_mul = f64::powf(k.drag_base * (0.87 + ctx.rng.next_unit() * 0.26), hop_scale);
            let mut val = *cur_pow.get_or_insert_with(|| f64::powf(cur_change, base_pow)) * step_mul;
            let x = ctx.cell_x[nb] as f64;
            let y = ctx.cell_y[nb] as f64;
            if cont_idx >= 0 && !fade_near_other_continents(k, ctx, cont_idx, x, y, &mut val) {
                continue;
            }
            if let Some(pld) = prev_land_dist {
                if !fade_near_earlier_land(ctx, pld[nb] as f64, ci, x, y, &mut val) {
                    continue;
                }
            }
            ctx.bfs_change[nb] = val as f32;
            if val > 0.85 {
                touched.push(nb);
                queue.push(nb);
            }
        }
    }

    blend_free_hill(ctx, target, &touched, max_cap);
}
