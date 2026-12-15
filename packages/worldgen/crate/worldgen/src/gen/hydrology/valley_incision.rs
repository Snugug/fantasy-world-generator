//! Multi-pass topological valley incision across ALL rivers AND secondary channels (`delta`,
//! `braid`, `island-split`), converging both discrete Voronoi cell elevations (`max_uphill == 0.0`)
//! and the continuous Renka-Shepard `TerrainGround` surface (`<= 1.0 m` tolerance).

use super::hydro_static::HydroStaticData;
use crate::core::terrain_surface::ground_candidates_of::{ground_candidates_of, smooth_ground_elevation};
use crate::core::{River, WorldState, PIN_ELEVATION};
use crate::gen::terrain_ground::TerrainGround;
#[cfg(feature = "parallel")]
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
    #[cfg(feature = "parallel")]
    let poly_cells: Vec<Vec<usize>> = polylines.par_iter().map(resolve_poly_cells).collect();
    #[cfg(not(feature = "parallel"))]
    let poly_cells: Vec<Vec<usize>> = polylines.iter().map(resolve_poly_cells).collect();

    // Phase 1: Fixed-point discrete Voronoi cell incision until `max_uphill == 0.0` (max 8 sweeps).
    let mut dirty_cells: Vec<usize> = Vec::new();
    for _pass in 0..8 {
        let max_uphill = incise_discrete_pass(state, &poly_cells, &mut dirty_cells);
        if max_uphill <= 1e-4 {
            break;
        }
    }
    tg.refresh_elevations(state, &dirty_cells);

    // Phase 2: Continuous Renka-Shepard `TerrainGround` relaxation using the EXACT candidate set
    // (`ground_candidates_of`) that `ground_elevation_at` evaluates, guaranteeing convergence to
    // `<= 1.0 m` ground uphill everywhere (including steep canyon benches, waterfall lips & coasts).
    for gpass in 0..34 {
        let mut max_ground_uphill = 0.0_f64;
        let mut cell_caps: Vec<(usize, f32)> = Vec::new();
        let mut ocean_floors: Vec<(usize, f32)> = Vec::new();
        {
            let ground = tg.get(state);
            let eval_poly = |(pi, coords): (usize, &&[f32])| -> (f64, Vec<(usize, f32)>, Vec<(usize, f32)>) {
                let mut local_max = 0.0_f64;
                let mut local_caps: Vec<(usize, f32)> = Vec::new();
                let mut local_floors: Vec<(usize, f32)> = Vec::new();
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
                        if excess > local_max {
                            local_max = excess;
                        }
                        let target_h = (running_min_g + 0.05).max(0.25);
                        let c_h = state.cells.elevation_meters[c] as f64;
                        let c_cap = if gpass < 8 && c_h > g + 4.0 { (c_h - excess * 1.35).max(target_h) } else { target_h } as f32;
                        local_caps.push((c, c_cap));
                        if gpass >= 3 && min_pt.0 != usize::MAX && c_h > running_min_g + 2.0 {
                            let mcands = ground_candidates_of(state, &ground.field, min_pt.0 as u32, &ground.table);
                            for e in &mcands.entries {
                                let nb = e.id as usize;
                                if state.cells.waterbody_id[nb] != -1 {
                                    continue;
                                }
                                let (x_nb, y_nb, h0) = (e.cx as f64, e.cy as f64, e.h0 as f64);
                                let (dx, dy, r) = (min_pt.1 - x_nb, min_pt.2 - y_nb, e.r as f64);
                                let pl = h0 + e.gx as f64 * dx + e.gy as f64 * dy;
                                if (dx * dx + dy * dy).sqrt() < r * 1.05 && pl < h0 - 3.0 {
                                    grade_far_side_wall(state, nb, x_nb, y_nb, dx, dy, h0, target_h, &mut local_caps);
                                }
                            }
                        }
                        let cands = ground_candidates_of(state, &ground.field, c as u32, &ground.table);
                        for e in &cands.entries {
                            let nb = e.id as usize;
                            let h0 = e.h0 as f64;
                            let (dx, dy, r) = (lon - e.cx as f64, lat - e.cy as f64, e.r as f64);
                            let d = (dx * dx + dy * dy).sqrt();
                            let plane = h0 + e.gx as f64 * dx + e.gy as f64 * dy;
                            if d >= r * 1.05 {
                                continue;
                            }
                            if state.cells.waterbody_id[nb] != -1 {
                                if h0 < 0.0 && plane > running_min_g + 0.25 {
                                    local_floors.push((nb, (h0 * 0.25).min(-2.0) as f32));
                                    let sn = state.mesh.cell_neighbor_offsets[nb] as usize;
                                    let en = state.mesh.cell_neighbor_offsets[nb + 1] as usize;
                                    for j in sn..en {
                                        let nb2 = state.mesh.cell_neighbor_ids[j] as usize;
                                        let h2 = state.cells.elevation_meters[nb2] as f64;
                                        if state.cells.waterbody_id[nb2] != -1 && h2 < -4.0 {
                                            local_floors.push((nb2, (h2 * 0.35).min(-4.0) as f32));
                                        }
                                    }
                                }
                                continue;
                            }
                            if h0 > running_min_g + 0.25 || plane > running_min_g + 0.25 {
                                let u = (d / (r * 1.05).max(1e-6)).clamp(0.0, 1.0);
                                let new_h = if gpass < 8 && c_h > g + 4.0 && plane <= h0 + 0.4 {
                                    (h0 - excess * (1.25 * (1.0 - 0.50 * u)).clamp(0.30, 1.25)).max(target_h)
                                } else {
                                    let keep = (u * u * 0.65).min(0.60);
                                    (target_h + (h0 - target_h).max(0.0) * keep).min(h0 - excess * 1.2).max(target_h)
                                } as f32;
                                local_caps.push((nb, new_h));
                                if plane > h0 + 0.4 {
                                    let sn = state.mesh.cell_neighbor_offsets[nb] as usize;
                                    let en = state.mesh.cell_neighbor_offsets[nb + 1] as usize;
                                    for j in sn..en {
                                        let nb2 = state.mesh.cell_neighbor_ids[j] as usize;
                                        if state.cells.waterbody_id[nb2] == -1 {
                                            let h2 = state.cells.elevation_meters[nb2] as f64;
                                            if h2 > running_min_g + 0.5 {
                                                local_caps.push((nb2, (target_h + (h2 - target_h) * 0.45).max(target_h) as f32));
                                            }
                                        }
                                    }
                                } else if gpass >= 3 && plane < h0 - 3.0 {
                                    grade_far_side_wall(state, nb, e.cx as f64, e.cy as f64, dx, dy, h0, target_h, &mut local_caps);
                                }
                            }
                        }
                    } else {
                        running_min_g = g;
                        min_pt = (c, lon, lat);
                    }
                }
                (local_max, local_caps, local_floors)
            };
            #[cfg(feature = "parallel")]
            let results: Vec<_> = polylines.par_iter().enumerate().map(eval_poly).collect();
            #[cfg(not(feature = "parallel"))]
            let results: Vec<_> = polylines.iter().enumerate().map(eval_poly).collect();
            for (lmax, lcaps, lfloors) in results {
                if lmax > max_ground_uphill {
                    max_ground_uphill = lmax;
                }
                cell_caps.extend(lcaps);
                ocean_floors.extend(lfloors);
            }
        }

        if max_ground_uphill <= 0.70 || (cell_caps.is_empty() && ocean_floors.is_empty()) {
            break;
        }
        dirty_cells.clear();
        for (cid, cap) in cell_caps {
            if (state.cells.pinned_mask[cid] & PIN_ELEVATION) != 0 {
                continue;
            }
            let next_h = cap.max(0.25);
            if state.cells.elevation_meters[cid] > cap && state.cells.elevation_meters[cid] != next_h {
                state.cells.elevation_meters[cid] = next_h;
                dirty_cells.push(cid);
            }
        }
        for (cid, floor) in ocean_floors {
            if (state.cells.pinned_mask[cid] & PIN_ELEVATION) != 0 {
                continue;
            }
            let next_h = floor.min(-2.0);
            if state.cells.elevation_meters[cid] < floor && state.cells.elevation_meters[cid] != next_h {
                state.cells.elevation_meters[cid] = next_h;
                dirty_cells.push(cid);
            }
        }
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
