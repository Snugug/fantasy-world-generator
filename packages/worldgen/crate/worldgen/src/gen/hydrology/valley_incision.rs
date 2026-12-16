//! Multi-pass topological valley incision across ALL rivers AND secondary channels (`delta`,
//! `braid`, `island-split`), converging both discrete Voronoi cell elevations (`max_uphill == 0.0`)
//! and the continuous Renka-Shepard `TerrainGround` surface (`<= 1.0 m` tolerance).

use super::hydro_static::HydroStaticData;
use super::valley_ground_relax::{ground_fixes, GroundFixes};
use crate::core::{River, WorldState, PIN_ELEVATION};
use crate::gen::terrain_ground::TerrainGround;
use rayon::prelude::*;

/// Runs fixed-point topological valley incision on all river stems and channels, incrementally
/// refreshing `TerrainGround` so downstream waterfalls, cities, routes, and terrain tiles see
/// strictly downhill river valleys.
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

    // Phase 1: Fixed-point discrete Voronoi cell incision until `max_uphill == 0.0` (max 8 sweeps).
    let mut dirty_cells: Vec<usize> = Vec::new();
    for _pass in 0..8 {
        let max_uphill = incise_discrete_pass(state, &poly_cells, &mut dirty_cells);
        if max_uphill <= 1e-4 {
            break;
        }
    }
    tg.refresh_elevations(state, &dirty_cells);

    // Phase 2: Continuous Renka-Shepard `TerrainGround` relaxation (`valley_ground_relax.rs`).
    for gpass in 0..34 {
        let fixes = ground_fixes(state, tg.get(state), &polylines, &poly_cells, gpass);
        if fixes.max_uphill <= 0.70 || (fixes.caps.is_empty() && fixes.floors.is_empty()) {
            break;
        }
        dirty_cells.clear();
        apply_ground_fixes(state, fixes, &mut dirty_cells);
        if dirty_cells.is_empty() {
            break;
        }
        for _ in 0..4 {
            if incise_discrete_pass(state, &poly_cells, &mut dirty_cells) <= 1e-4 {
                break;
            }
        }
        tg.refresh_elevations(state, &dirty_cells);
    }

    // Final discrete convergence + incremental ground refresh so `detect_waterfalls` sees exact incised terrain.
    dirty_cells.clear();
    for _ in 0..4 {
        if incise_discrete_pass(state, &poly_cells, &mut dirty_cells) <= 1e-4 {
            break;
        }
    }
    tg.refresh_elevations(state, &dirty_cells);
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

#[inline]
#[allow(clippy::too_many_arguments)]
pub(super) fn grade_far_side_wall(
    state: &WorldState,
    nb: usize,
    x_nb: f64,
    y_nb: f64,
    dx: f64,
    dy: f64,
    h0: f64,
    target_h: f64,
    cell_caps: &mut Vec<(usize, f32)>,
) {
    let sn = state.mesh.cell_neighbor_offsets[nb] as usize;
    let en = state.mesh.cell_neighbor_offsets[nb + 1] as usize;
    for j in sn..en {
        let nb2 = state.mesh.cell_neighbor_ids[j] as usize;
        if state.cells.waterbody_id[nb2] != -1 {
            continue;
        }
        let vx = state.mesh.cell_lon[nb2] as f64 - x_nb;
        let vy = state.mesh.cell_lat[nb2] as f64 - y_nb;
        if vx * dx + vy * dy >= 0.0 {
            continue;
        }
        let h2 = state.cells.elevation_meters[nb2] as f64;
        if h2 > h0 + 2.0 {
            let cap2 = (h0 + (h2 - h0) * 0.40).max(target_h) as f32;
            cell_caps.push((nb2, cap2));
        }
    }
}

fn incise_discrete_pass(state: &mut WorldState, poly_cells: &[Vec<usize>], dirty_cells: &mut Vec<usize>) -> f32 {
    let mut max_uphill = 0.0_f32;
    for pcells in poly_cells {
        if pcells.len() < 3 {
            continue;
        }
        let mut running_min = f32::INFINITY;
        for &c in pcells {
            if state.cells.waterbody_id[c] != -1 {
                continue;
            }
            let e = state.cells.elevation_meters[c];
            if e < 0.0 {
                continue;
            }
            if running_min.is_infinite() {
                running_min = e;
            } else if e > running_min {
                let delta = e - running_min;
                if delta > max_uphill {
                    max_uphill = delta;
                }
                if (state.cells.pinned_mask[c] & PIN_ELEVATION) == 0 {
                    let next_h = running_min.max(0.25);
                    if state.cells.elevation_meters[c] != next_h {
                        state.cells.elevation_meters[c] = next_h;
                        dirty_cells.push(c);
                    }
                }
            } else {
                running_min = e;
            }
        }
    }
    max_uphill
}
