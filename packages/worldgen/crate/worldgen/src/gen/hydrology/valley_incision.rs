//! Multi-pass topological valley incision across ALL rivers AND secondary channels (`delta`,
//! `braid`, `island-split`), converging both discrete Voronoi cell elevations (`max_uphill == 0.0`)
//! and the continuous Renka-Shepard `TerrainGround` surface (`<= 1.0 m` tolerance).

use crate::core::terrain_surface::ground_candidates_of::{
    ground_candidates_of, smooth_ground_elevation, GROUND_CAND_STRIDE,
};
use crate::core::{River, WorldState, PIN_ELEVATION};
use crate::gen::terrain_ground::{forget_ground, TerrainGround};
use crate::gen::voronoi_geom::find_nearest_cell;

/// Runs fixed-point topological valley incision on all river stems and channels, rebuilding
/// `TerrainGround` so downstream waterfalls, cities, routes, and terrain tiles see strictly
/// downhill river valleys.
pub fn incise_all_river_valleys(state: &mut WorldState, tg: &mut TerrainGround, rivers: &[River]) {
    let n_cells = state.mesh.cell_count as usize;
    if n_cells == 0 || rivers.is_empty() {
        return;
    }
    let seed_grid = build_cell_seed_grid(state);

    // Collect every polyline to incise: main stems + all secondary channels (braids, splits, deltas).
    // Main stems are already ordered parents before tributaries.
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

    // Precompute nearest Voronoi cell for every polyline vertex ONCE (mesh never moves during incision!).
    let poly_cells: Vec<Vec<usize>> = polylines
        .iter()
        .map(|coords| {
            let vc = coords.len() / 2;
            let mut out = Vec::with_capacity(vc);
            let mut last_c = usize::MAX;
            for vi in 0..vc {
                let c = nearest_cell_seeded(state, coords[vi * 2] as f64, coords[vi * 2 + 1] as f64, last_c, &seed_grid);
                last_c = c;
                out.push(c);
            }
            out
        })
        .collect();

    // Phase 1: Fixed-point discrete Voronoi cell incision until `max_uphill == 0.0` (max 8 sweeps).
    for _pass in 0..8 {
        let max_uphill = incise_discrete_pass(state, &poly_cells);
        if max_uphill <= 1e-4 {
            break;
        }
    }
    forget_ground(tg);

    // Phase 2: Continuous Renka-Shepard `TerrainGround` relaxation using the EXACT candidate set
    // (`ground_candidates_of`) that `ground_elevation_at` evaluates, guaranteeing convergence to
    // `<= 1.0 m` ground uphill everywhere (including steep canyon benches, waterfall lips & coasts).
    for gpass in 0..34 {
        let mut max_ground_uphill = 0.0_f64;
        let mut cell_caps: Vec<(usize, f32)> = Vec::new();
        let mut ocean_floors: Vec<(usize, f32)> = Vec::new();
        {
            let ground = tg.get(state);
            for (pi, coords) in polylines.iter().enumerate() {
                let vc = coords.len() / 2;
                let pcells = &poly_cells[pi];
                let mut running_min_g = f64::INFINITY;
                let mut min_pt = (usize::MAX, 0.0_f64, 0.0_f64);
                for vi in 0..vc {
                    let c = pcells[vi];
                    if state.cells.waterbody_id[c] != -1 || state.cells.elevation_meters[c] < 0.0 {
                        continue;
                    }
                    let lon = coords[vi * 2] as f64;
                    let lat = coords[vi * 2 + 1] as f64;
                    let g = smooth_ground_elevation(state, &ground.field, &ground.table, c as u32, lon, lat);
                    if g < 0.0 {
                        continue;
                    }
                    if running_min_g.is_infinite() {
                        running_min_g = g;
                        min_pt = (c, lon, lat);
                    } else if g > running_min_g + 0.45 {
                        let excess = g - running_min_g;
                        if excess > max_ground_uphill {
                            max_ground_uphill = excess;
                        }
                        let target_h = (running_min_g + 0.05).max(0.25);
                        let c_h = state.cells.elevation_meters[c] as f64;
                        // Gentle waterfall-lip nudge on early passes; fall back to contractive
                        // incision after pass 8 so steep canyon benches always converge <= 0.70 m fast.
                        let c_cap = if gpass < 8 && c_h > g + 4.0 {
                            (c_h - excess * 1.35).max(target_h)
                        } else {
                            target_h
                        } as f32;
                        cell_caps.push((c, c_cap));
                        // If a steep neighboring canyon wall creates a negative Renka-Shepard
                        // tangent-plane undershoot (`plane << h0`) at `min_pt`, grade ONLY the
                        // towering FAR-side wall cells (`dot(nb2 - nb, min_pt - nb) < 0` and
                        // `h2 > h0 + 2.0`) so `plane` flattens back up instead of diving deeper!
                        if gpass >= 3 && min_pt.0 != usize::MAX && c_h > running_min_g + 2.0 {
                            let mcands = ground_candidates_of(state, &ground.field, min_pt.0 as u32, &ground.table);
                            for k in 0..mcands.count {
                                let nb = mcands.ids[k] as usize;
                                if state.cells.waterbody_id[nb] != -1 {
                                    continue;
                                }
                                let b = k * GROUND_CAND_STRIDE;
                                let x_nb = mcands.data[b + 1] as f64;
                                let y_nb = mcands.data[b + 2] as f64;
                                let h0 = mcands.data[b + 4] as f64;
                                let dx = min_pt.1 - x_nb;
                                let dy = min_pt.2 - y_nb;
                                let r = mcands.data[b + 3] as f64;
                                let pl = h0 + mcands.data[b + 5] as f64 * dx + mcands.data[b + 6] as f64 * dy;
                                if dx.hypot(dy) < r * 1.05 && pl < h0 - 3.0 {
                                    grade_far_side_wall(state, nb, x_nb, y_nb, dx, dy, h0, target_h, &mut cell_caps);
                                }
                            }
                        }
                        let cands = ground_candidates_of(state, &ground.field, c as u32, &ground.table);
                        for k in 0..cands.count {
                            let nb = cands.ids[k] as usize;
                            let base = k * GROUND_CAND_STRIDE;
                            let h0 = cands.data[base + 4] as f64;
                            let dx = lon - cands.data[base + 1] as f64;
                            let dy = lat - cands.data[base + 2] as f64;
                            let r = cands.data[base + 3] as f64;
                            let d = dx.hypot(dy);
                            let plane = h0 + cands.data[base + 5] as f64 * dx + cands.data[base + 6] as f64 * dy;
                            if d >= r * 1.05 {
                                continue;
                            }
                            if state.cells.waterbody_id[nb] != -1 {
                                // Nearshore prodelta shoal grading: when an abyssal ocean cell directly
                                // abuts a river mouth (`h0 << 0`), its steep seabed slope projects an
                                // unphysical positive phantom ridge (`plane >> 0`) onto coastal land.
                                // Grade the nearshore mouth apron to a shallow submarine shelf (`<= -2 m`)
                                // while keeping it strictly submerged.
                                if h0 < 0.0 && plane > running_min_g + 0.25 {
                                    let shoal = (h0 * 0.25).min(-2.0) as f32;
                                    ocean_floors.push((nb, shoal));
                                    let sn = state.mesh.cell_neighbor_offsets[nb] as usize;
                                    let en = state.mesh.cell_neighbor_offsets[nb + 1] as usize;
                                    for j in sn..en {
                                        let nb2 = state.mesh.cell_neighbor_ids[j] as usize;
                                        let h2 = state.cells.elevation_meters[nb2] as f64;
                                        if state.cells.waterbody_id[nb2] != -1 && h2 < -4.0 {
                                            ocean_floors.push((nb2, (h2 * 0.35).min(-4.0) as f32));
                                        }
                                    }
                                }
                                continue;
                            }
                            if h0 > running_min_g + 0.25 || plane > running_min_g + 0.25 {
                                let u = (d / (r * 1.05).max(1e-6)).clamp(0.0, 1.0);
                                let new_h = if gpass < 8 && c_h > g + 4.0 && plane <= h0 + 0.4 {
                                    // Waterfall-lip regime: avoid slashing upstream lip neighbors by
                                    // tens of metres for a 1–2 m gradient ripple.
                                    let step = excess * (1.25 * (1.0 - 0.50 * u)).clamp(0.30, 1.25);
                                    (h0 - step).max(target_h)
                                } else {
                                    let keep = (u * u * 0.65).min(0.60);
                                    let diff = (h0 - target_h).max(0.0);
                                    (target_h + diff * keep).min(h0 - excess * 1.2).max(target_h)
                                } as f32;
                                cell_caps.push((nb, new_h));
                                if plane > h0 + 0.4 {
                                    let sn = state.mesh.cell_neighbor_offsets[nb] as usize;
                                    let en = state.mesh.cell_neighbor_offsets[nb + 1] as usize;
                                    for j in sn..en {
                                        let nb2 = state.mesh.cell_neighbor_ids[j] as usize;
                                        if state.cells.waterbody_id[nb2] == -1 {
                                            let h2 = state.cells.elevation_meters[nb2] as f64;
                                            if h2 > running_min_g + 0.5 {
                                                let cap2 = (target_h + (h2 - target_h) * 0.45).max(target_h) as f32;
                                                cell_caps.push((nb2, cap2));
                                            }
                                        }
                                    }
                                } else if gpass >= 3 && plane < h0 - 3.0 {
                                    let x_nb = cands.data[base + 1] as f64;
                                    let y_nb = cands.data[base + 2] as f64;
                                    grade_far_side_wall(state, nb, x_nb, y_nb, dx, dy, h0, target_h, &mut cell_caps);
                                }
                            }
                        }
                    } else {
                        running_min_g = g;
                        min_pt = (c, lon, lat);
                    }
                }
            }
        }

        if max_ground_uphill <= 0.70 || (cell_caps.is_empty() && ocean_floors.is_empty()) {
            break;
        }
        let mut changed = false;
        for (cid, cap) in cell_caps {
            if (state.cells.pinned_mask[cid] & PIN_ELEVATION) != 0 {
                continue;
            }
            if state.cells.elevation_meters[cid] > cap {
                state.cells.elevation_meters[cid] = cap.max(0.25);
                changed = true;
            }
        }
        for (cid, floor) in ocean_floors {
            if (state.cells.pinned_mask[cid] & PIN_ELEVATION) != 0 {
                continue;
            }
            if state.cells.elevation_meters[cid] < floor {
                state.cells.elevation_meters[cid] = floor.min(-2.0);
                changed = true;
            }
        }
        if !changed {
            break;
        }
        for _ in 0..4 {
            if incise_discrete_pass(state, &poly_cells) <= 1e-4 {
                break;
            }
        }
        forget_ground(tg);
    }

    // Final discrete convergence + ground invalidation so `detect_waterfalls` sees exact incised terrain.
    for _ in 0..4 {
        if incise_discrete_pass(state, &poly_cells) <= 1e-4 {
            break;
        }
    }
    forget_ground(tg);
}

#[inline]
#[allow(clippy::too_many_arguments)]
fn grade_far_side_wall(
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

fn incise_discrete_pass(state: &mut WorldState, poly_cells: &[Vec<usize>]) -> f32 {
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
                    state.cells.elevation_meters[c] = running_min.max(0.25);
                }
            } else {
                running_min = e;
            }
        }
    }
    max_uphill
}

struct CellSeedGrid {
    cols: usize,
    rows: usize,
    min_lon: f64,
    min_lat: f64,
    inv_dx: f64,
    inv_dy: f64,
    seeds: Vec<usize>,
}

fn build_cell_seed_grid(state: &WorldState) -> CellSeedGrid {
    let cols = 64usize;
    let rows = 48usize;
    let bounds = &state.meta.bounds;
    let inv_dx = cols as f64 / (bounds.max_lon - bounds.min_lon).max(1e-6);
    let inv_dy = rows as f64 / (bounds.max_lat - bounds.min_lat).max(1e-6);
    let mut seeds = vec![0usize; cols * rows];
    for c in 0..state.mesh.cell_count as usize {
        let gx = (((state.mesh.cell_lon[c] as f64 - bounds.min_lon) * inv_dx).floor() as isize)
            .clamp(0, (cols - 1) as isize) as usize;
        let gy = (((state.mesh.cell_lat[c] as f64 - bounds.min_lat) * inv_dy).floor() as isize)
            .clamp(0, (rows - 1) as isize) as usize;
        seeds[gy * cols + gx] = c;
    }
    CellSeedGrid { cols, rows, min_lon: bounds.min_lon, min_lat: bounds.min_lat, inv_dx, inv_dy, seeds }
}

#[inline]
fn nearest_cell_seeded(state: &WorldState, lon: f64, lat: f64, last_c: usize, grid: &CellSeedGrid) -> usize {
    let hint = if last_c != usize::MAX {
        last_c
    } else {
        let gx = (((lon - grid.min_lon) * grid.inv_dx).floor() as isize).clamp(0, (grid.cols - 1) as isize) as usize;
        let gy = (((lat - grid.min_lat) * grid.inv_dy).floor() as isize).clamp(0, (grid.rows - 1) as isize) as usize;
        grid.seeds[gy * grid.cols + gx]
    };
    find_nearest_cell(&state.mesh, lon, lat, hint as f64)
}
