//! Phase 2 of valley incision (`valley_incision.rs`): finds where the continuous Renka-Shepard ground
//! (`TerrainGround`) rises along a river or channel, using the EXACT candidate set
//! (`ground_candidates_of`) that `ground_elevation_at` evaluates, and the cell elevations that would
//! cut it down to `<= 1.0 m` uphill everywhere (steep canyon benches, waterfall lips and coasts too).

use super::valley_incision::grade_far_side_wall;
use crate::core::terrain_surface::ground_candidates_of::{ground_candidates_of, smooth_ground_elevation, GroundCand};
use crate::core::WorldState;
use crate::gen::terrain_ground::Ground;
use rayon::prelude::*;

/// What one pass over the polylines found: the largest ground rise, the land cells to lower (to at
/// most their cap) and the water cells to deepen (to at least their floor).
#[derive(Default)]
pub(super) struct GroundFixes {
    pub(super) max_uphill: f64,
    pub(super) caps: Vec<(usize, f32)>,
    pub(super) floors: Vec<(usize, f32)>,
}

/// One pass (`gpass`) over every polyline (`poly_cells`: the cell under each of its vertices).
pub(super) fn ground_fixes(
    state: &WorldState,
    ground: &Ground,
    polylines: &[&[f32]],
    poly_cells: &[Vec<usize>],
    gpass: usize,
) -> GroundFixes {
    let results: Vec<GroundFixes> = polylines
        .par_iter()
        .enumerate()
        .map(|(pi, coords)| polyline_fixes(state, ground, coords, &poly_cells[pi], gpass))
        .collect();
    let mut all = GroundFixes::default();
    for r in results {
        if r.max_uphill > all.max_uphill {
            all.max_uphill = r.max_uphill;
        }
        all.caps.extend(r.caps);
        all.floors.extend(r.floors);
    }
    all
}

/// A polyline vertex whose ground lies more than 0.45 m above the lowest ground upstream of it.
struct Uphill {
    lon: f64,
    lat: f64,
    g: f64,
    /// The cell's elevation.
    c_h: f64,
    running_min_g: f64,
    excess: f64,
    /// What the ground there is cut toward.
    target_h: f64,
    gpass: usize,
}

/// The fixes along one polyline, walking it downstream.
fn polyline_fixes(state: &WorldState, ground: &Ground, coords: &[f32], pcells: &[usize], gpass: usize) -> GroundFixes {
    let mut out = GroundFixes::default();
    let mut running_min_g = f64::INFINITY;
    let mut min_pt = (usize::MAX, 0.0_f64, 0.0_f64);
    for vi in 0..coords.len() / 2 {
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
        let uphill = !running_min_g.is_infinite() && g > running_min_g + 0.45;
        if !uphill {
            running_min_g = g;
            min_pt = (c, lon, lat);
            continue;
        }
        let excess = g - running_min_g;
        if excess > out.max_uphill {
            out.max_uphill = excess;
        }
        let target_h = (running_min_g + 0.05).max(0.25);
        let c_h = state.cells.elevation_meters[c] as f64;
        let c_cap = if gpass < 8 && c_h > g + 4.0 { (c_h - excess * 1.35).max(target_h) } else { target_h } as f32;
        out.caps.push((c, c_cap));
        if gpass >= 3 && min_pt.0 != usize::MAX && c_h > running_min_g + 2.0 {
            grade_beyond_lowest(state, ground, min_pt, target_h, &mut out.caps);
        }
        let up = Uphill { lon, lat, g, c_h, running_min_g, excess, target_h, gpass };
        for e in &ground_candidates_of(state, &ground.field, c as u32, &ground.table).entries {
            cut_candidate(state, &up, e, &mut out);
        }
    }
    out
}

/// Grades the far side walls of the land cells whose planes dip steeply at the lowest point upstream
/// (`min_pt`: its cell, lon and lat).
fn grade_beyond_lowest(state: &WorldState, ground: &Ground, min_pt: (usize, f64, f64), target_h: f64, caps: &mut Vec<(usize, f32)>) {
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
            grade_far_side_wall(state, nb, x_nb, y_nb, dx, dy, h0, target_h, caps);
        }
    }
}

/// Cuts candidate `e` of an uphill vertex: deepens a water candidate whose plane stands above the
/// lowest ground, or lowers a land candidate (and, past it, its neighbours or far side wall).
fn cut_candidate(state: &WorldState, up: &Uphill, e: &GroundCand, out: &mut GroundFixes) {
    let nb = e.id as usize;
    let h0 = e.h0 as f64;
    let (dx, dy, r) = (up.lon - e.cx as f64, up.lat - e.cy as f64, e.r as f64);
    let d = (dx * dx + dy * dy).sqrt();
    let plane = h0 + e.gx as f64 * dx + e.gy as f64 * dy;
    if d >= r * 1.05 {
        return;
    }
    if state.cells.waterbody_id[nb] != -1 {
        if h0 < 0.0 && plane > up.running_min_g + 0.25 {
            deepen_water(state, nb, h0, &mut out.floors);
        }
        return;
    }
    if !(h0 > up.running_min_g + 0.25 || plane > up.running_min_g + 0.25) {
        return;
    }
    let u = (d / (r * 1.05).max(1e-6)).clamp(0.0, 1.0);
    let new_h = if up.gpass < 8 && up.c_h > up.g + 4.0 && plane <= h0 + 0.4 {
        (h0 - up.excess * (1.25 * (1.0 - 0.50 * u)).clamp(0.30, 1.25)).max(up.target_h)
    } else {
        let keep = (u * u * 0.65).min(0.60);
        (up.target_h + (h0 - up.target_h).max(0.0) * keep).min(h0 - up.excess * 1.2).max(up.target_h)
    } as f32;
    out.caps.push((nb, new_h));
    if plane > h0 + 0.4 {
        lower_land_neighbours(state, nb, up, &mut out.caps);
    } else if up.gpass >= 3 && plane < h0 - 3.0 {
        grade_far_side_wall(state, nb, e.cx as f64, e.cy as f64, dx, dy, h0, up.target_h, &mut out.caps);
    }
}

/// Deepens water cell `nb` (elevation `h0`) and its deep water neighbours.
fn deepen_water(state: &WorldState, nb: usize, h0: f64, floors: &mut Vec<(usize, f32)>) {
    floors.push((nb, (h0 * 0.25).min(-2.0) as f32));
    let sn = state.mesh.cell_neighbor_offsets[nb] as usize;
    let en = state.mesh.cell_neighbor_offsets[nb + 1] as usize;
    for j in sn..en {
        let nb2 = state.mesh.cell_neighbor_ids[j] as usize;
        let h2 = state.cells.elevation_meters[nb2] as f64;
        if state.cells.waterbody_id[nb2] != -1 && h2 < -4.0 {
            floors.push((nb2, (h2 * 0.35).min(-4.0) as f32));
        }
    }
}

/// Lowers the land neighbours of cell `nb` that stand above the lowest ground upstream.
fn lower_land_neighbours(state: &WorldState, nb: usize, up: &Uphill, caps: &mut Vec<(usize, f32)>) {
    let sn = state.mesh.cell_neighbor_offsets[nb] as usize;
    let en = state.mesh.cell_neighbor_offsets[nb + 1] as usize;
    for j in sn..en {
        let nb2 = state.mesh.cell_neighbor_ids[j] as usize;
        if state.cells.waterbody_id[nb2] == -1 {
            let h2 = state.cells.elevation_meters[nb2] as f64;
            if h2 > up.running_min_g + 0.5 {
                caps.push((nb2, (up.target_h + (h2 - up.target_h) * 0.45).max(up.target_h) as f32));
            }
        }
    }
}
