//! Valley incision across ALL rivers AND secondary channels (`delta`, `braid`, `island-split`): the
//! drawn ground (the continuous Renka-Shepard `TerrainGround`) is lowered wherever it rises along
//! one, to within a metre. A river runs over that ground, not from cell centre to cell centre, so
//! the height of the cell a point of it lies in says nothing about the height the river is at.

use super::hydro_static::HydroStaticData;
use super::valley_ground_relax::{ground_fixes, GroundFixes};
use crate::core::{River, WorldState, PIN_ELEVATION};
use crate::gen::terrain_ground::TerrainGround;
use rayon::prelude::*;

/// Lowers the ground along all river stems and channels until none climbs, incrementally
/// refreshing `TerrainGround` so waterfalls, cities, routes and terrain tiles see rivers that run
/// downhill.
pub fn incise_all_river_valleys(
    state: &mut WorldState,
    tg: &mut TerrainGround,
    hydro_static: &HydroStaticData,
    rivers: &[River],
) {
    let n_cells = state.mesh.cell_count as usize;
    if n_cells == 0 || rivers.is_empty() {
        return;
    }

    let polylines = river_polylines(rivers);
    let poly_cells = polyline_cells(state, hydro_static, &polylines);
    let mut dirty_cells: Vec<usize> = Vec::new();
    let mut active = vec![true; polylines.len()];
    let mut uphill = vec![0.0_f64; polylines.len()];
    let mut near_dirty = vec![false; n_cells];
    for _ in 0..34 {
        let fixes = ground_fixes(state, tg.get(state), (&polylines, &poly_cells), &active, &mut uphill);
        if fixes.max_uphill <= 0.70 || (fixes.caps.is_empty() && fixes.floors.is_empty()) {
            break;
        }
        dirty_cells.clear();
        apply_ground_fixes(state, fixes, &mut dirty_cells);
        if dirty_cells.is_empty() {
            break;
        }
        tg.refresh_elevations(state, &dirty_cells);
        mark_near(state, &dirty_cells, &mut near_dirty);
        for (on, cells) in active.iter_mut().zip(&poly_cells) {
            *on = cells.iter().any(|&c| near_dirty[c]);
        }
    }
}

/// How many cells away a change of one cell's height can move the drawn ground: the ground in a
/// cell blends the planes of the cells around it, and a plane's tilt comes from its neighbours.
const GROUND_REACH_RINGS: usize = 4;

/// `near` becomes true for exactly the cells within `GROUND_REACH_RINGS` of a cell of `changed`.
fn mark_near(state: &WorldState, changed: &[usize], near: &mut [bool]) {
    near.fill(false);
    let mesh = &state.mesh;
    let mut ring: Vec<usize> = changed.to_vec();
    for &c in changed {
        near[c] = true;
    }
    for _ in 0..GROUND_REACH_RINGS {
        let mut next = Vec::new();
        for &c in &ring {
            let nbs = &mesh.cell_neighbor_ids[mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize];
            for &nb in nbs {
                if !std::mem::replace(&mut near[nb as usize], true) {
                    next.push(nb as usize);
                }
            }
        }
        ring = next;
    }
}

/// Every polyline to incise: main stems + all secondary channels (braids, splits, deltas). Main stems
/// are already ordered parents before tributaries.
fn river_polylines(rivers: &[River]) -> Vec<&[f32]> {
    let mut polylines: Vec<&[f32]> = Vec::with_capacity(rivers.len() * 2);
    for rv in rivers {
        if rv.coordinates.len() >= 6 {
            polylines.push(&rv.coordinates);
        }
        if let Some(ref chs) = rv.channels {
            for ch in chs {
                if ch.coordinates.len() >= 6 {
                    polylines.push(&ch.coordinates);
                }
            }
        }
    }
    polylines
}

/// The nearest Voronoi cell of every polyline vertex, found ONCE (the mesh never moves during incision).
fn polyline_cells(state: &WorldState, hydro_static: &HydroStaticData, polylines: &[&[f32]]) -> Vec<Vec<usize>> {
    let resolve_poly_cells = |coords: &&[f32]| -> Vec<usize> {
        let vc = coords.len() / 2;
        let mut out = Vec::with_capacity(vc);
        let mut last_c = usize::MAX;
        for vi in 0..vc {
            let c = hydro_static.nearest_cell_seeded(state, coords[vi * 2] as f64, coords[vi * 2 + 1] as f64, last_c);
            last_c = c;
            out.push(c);
        }
        out
    };
    polylines.par_iter().map(resolve_poly_cells).collect()
}

/// Lowers the land cells to their caps and deepens the water cells to their floors (pinned cells
/// excepted), noting each cell changed in `dirty_cells`.
fn apply_ground_fixes(state: &mut WorldState, fixes: GroundFixes, dirty_cells: &mut Vec<usize>) {
    for (cid, cap) in fixes.caps {
        if (state.cells.pinned_mask[cid] & PIN_ELEVATION) != 0 {
            continue;
        }
        let next_h = cap.max(0.25);
        if state.cells.elevation_meters[cid] > cap && state.cells.elevation_meters[cid] != next_h {
            state.cells.elevation_meters[cid] = next_h;
            dirty_cells.push(cid);
        }
    }
    for (cid, floor) in fixes.floors {
        if (state.cells.pinned_mask[cid] & PIN_ELEVATION) != 0 {
            continue;
        }
        let next_h = floor.min(-2.0);
        if state.cells.elevation_meters[cid] < floor && state.cells.elevation_meters[cid] != next_h {
            state.cells.elevation_meters[cid] = next_h;
            dirty_cells.push(cid);
        }
    }
}
