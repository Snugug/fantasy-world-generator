//! Incremental elevation/gradient refresh for memoized `GroundCandidatesTable` entries.

use super::compute_cell_elevation_gradients::{
    compute_cell_elevation_gradients_with_elev, compute_single_cell_gradient, GroundField, GROUND_CANDIDATE_RINGS, GROUND_REACH_FACTOR,
};
use super::ground_candidates_of::{classify_land_mode, upper_bound_elev, GroundCandidates, GroundCandidatesTable};
use crate::core::WorldState;
use crate::jsb::Float32Array;
use rayon::prelude::*;

pub fn compute_ground_field(state: &WorldState) -> GroundField {
    compute_ground_field_with_elev(state, state.cells.elevation_meters.as_slice())
}

pub fn compute_ground_field_with_elev(state: &WorldState, elev: &[f32]) -> GroundField {
    let mesh = &state.mesh;
    let g = compute_cell_elevation_gradients_with_elev(state, elev);
    let n = mesh.cell_count as usize;
    let mut reach_vec = vec![0.0f32; n];
    for (c, out) in reach_vec.iter_mut().enumerate() {
        let mut far = 0.0_f64;
        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;
        let cx = mesh.cell_lon[c] as f64;
        let cy = mesh.cell_lat[c] as f64;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            let dx = mesh.cell_lon[nb] as f64 - cx;
            let dy = mesh.cell_lat[nb] as f64 - cy;
            far = far.max((dx * dx + dy * dy).sqrt());
        }
        *out = f64::max(1e-6, far * GROUND_REACH_FACTOR) as f32;
    }
    GroundField { grad_lon: g.grad_lon, grad_lat: g.grad_lat, reach: Float32Array::from(reach_vec) }
}

fn collect_dirty_gradient_cells(
    mesh: &crate::core::MeshGraph,
    dirty_elev_cells: &[usize],
    seen: &mut [u8],
) -> Vec<usize> {
    let n = mesh.cell_count as usize;
    let mut grad_dirty: Vec<usize> = Vec::with_capacity(dirty_elev_cells.len() * 6);
    for &c in dirty_elev_cells {
        if c < n && seen[c] == 0 {
            seen[c] = 1;
            grad_dirty.push(c);
        }
        if c < n {
            let s = mesh.cell_neighbor_offsets[c] as usize;
            let e = mesh.cell_neighbor_offsets[c + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if seen[nb] == 0 {
                    seen[nb] = 1;
                    grad_dirty.push(nb);
                }
            }
        }
    }
    grad_dirty
}

fn expand_affected_candidate_cells(
    mesh: &crate::core::MeshGraph,
    mut frontier: Vec<usize>,
    seen: &mut [u8],
) -> Vec<usize> {
    let mut affected: Vec<usize> = frontier.clone();
    for _r in 0..GROUND_CANDIDATE_RINGS {
        let mut next: Vec<usize> = Vec::new();
        for &c in &frontier {
            let s = mesh.cell_neighbor_offsets[c] as usize;
            let e = mesh.cell_neighbor_offsets[c + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if seen[nb] == 0 {
                    seen[nb] = 2;
                    next.push(nb);
                    affected.push(nb);
                }
            }
        }
        frontier = next;
    }
    affected
}

/// Incrementally updates `field` gradients and already-memoized `table` entries affected by
/// elevation changes in `dirty_elev_cells`, producing bit-identical results to a full rebuild.
pub fn refresh_ground_for_dirty_cells(
    state: &WorldState,
    field: &mut GroundField,
    table: &mut GroundCandidatesTable,
    dirty_elev_cells: &[usize],
) {
    if dirty_elev_cells.is_empty() {
        return;
    }
    let mesh = &state.mesh;
    let cells = &state.cells;
    let mut seen = vec![0u8; mesh.cell_count as usize];
    let grad_dirty = collect_dirty_gradient_cells(mesh, dirty_elev_cells, &mut seen);
    if grad_dirty.len() >= 128 {
        let updated: Vec<(usize, f32, f32)> = grad_dirty
            .par_iter()
            .map(|&c| {
                let (gx, gy) = compute_single_cell_gradient(state, c);
                (c, gx, gy)
            })
            .collect();
        for (c, gx, gy) in updated {
            field.grad_lon[c] = gx;
            field.grad_lat[c] = gy;
        }
    } else {
        for &c in &grad_dirty {
            let (gx, gy) = compute_single_cell_gradient(state, c);
            field.grad_lon[c] = gx;
            field.grad_lat[c] = gy;
        }
    }
    let affected = expand_affected_candidate_cells(mesh, grad_dirty, &mut seen);
    let field = &*field;
    let seen = &seen[..];
    let elevation_meters = cells.elevation_meters.as_slice();
    if affected.len() >= 256 {
        // The affected cells are exactly those marked in `seen`, and each is refreshed from the
        // field and heights alone, so they can be refreshed together.
        table.par_iter_mut().zip(seen).enumerate().with_min_len(1024).for_each(|(c, (slot, &mark))| {
            if mark != 0 {
                refresh_cell_candidates(slot.get_mut(), field, elevation_meters, seen, c);
            }
        });
    } else {
        for &c in &affected {
            refresh_cell_candidates(table[c].get_mut(), field, elevation_meters, seen, c);
        }
    }
}

/// Brings cell `c`'s memoized candidates (if built) up to date with the heights and gradients of
/// the cells marked `1` in `seen`.
fn refresh_cell_candidates(
    cands: Option<&mut GroundCandidates>,
    field: &GroundField,
    elevation_meters: &[f32],
    seen: &[u8],
    c: usize,
) {
    let Some(cands) = cands else { return };
    let mut touched = false;
    for e in &mut cands.entries {
        let nb = e.id as usize;
        if seen[nb] == 1 {
            e.h0 = elevation_meters[nb];
            e.gx = field.grad_lon[nb];
            e.gy = field.grad_lat[nb];
            touched = true;
        }
    }
    if touched {
        cands.land_mode = classify_land_mode(&cands.entries);
        cands.max_elev = upper_bound_elev(&cands.entries, elevation_meters[c], cands.land_mode);
    }
}
