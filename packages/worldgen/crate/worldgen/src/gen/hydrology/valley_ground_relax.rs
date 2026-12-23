//! Phase 2 of valley incision (`valley_incision.rs`): finds where the continuous Renka-Shepard ground
//! (`TerrainGround`) rises along a river or channel, and the smallest lowering of the cells around
//! each rise that takes it out.
//!
//! The ground at a point is a blend of the tangent planes of the cells whose reach covers it, and
//! each plane's tilt comes from that cell's neighbours, so a rise of a few metres can be the work
//! of a dozen cells. Each one's part is measured (how far the rise falls when that cell alone is
//! lowered a metre) and the cells are lowered in proportion to their parts: the least total change
//! of cell heights that removes the rise.

use crate::core::terrain_surface::compute_cell_elevation_gradients::compute_single_cell_gradient_with_override;
use crate::core::terrain_surface::ground_candidates_of::{
    ground_candidates_of, smooth_ground_elevation_with_candidates, GroundCand, GroundCandidates,
};
use crate::core::{WorldState, PIN_ELEVATION};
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

/// One pass over the polylines marked in `active` (`poly_cells`: the cell under each vertex of
/// each polyline). `uphill` holds every polyline's largest ground rise as last measured, and is
/// brought up to date for the active ones: a polyline over ground that has not changed since it
/// was last measured would be measured the same again, and its fixes are already made.
pub(super) fn ground_fixes(
    state: &WorldState,
    ground: &Ground,
    (polylines, poly_cells): (&[&[f32]], &[Vec<usize>]),
    active: &[bool],
    uphill: &mut [f64],
) -> GroundFixes {
    let results: Vec<Option<GroundFixes>> = polylines
        .par_iter()
        .enumerate()
        .map(|(pi, coords)| {
            active[pi].then(|| SCRATCH.with_borrow_mut(|sc| polyline_fixes(state, ground, coords, &poly_cells[pi], sc)))
        })
        .collect();
    let mut all = GroundFixes::default();
    for (pi, r) in results.into_iter().enumerate() {
        if let Some(r) = r {
            uphill[pi] = r.max_uphill;
            all.caps.extend(r.caps);
            all.floors.extend(r.floors);
        }
    }
    all.max_uphill = uphill.iter().copied().fold(0.0, f64::max);
    all
}

thread_local! {
    /// This thread's working storage, reused from one polyline to the next.
    static SCRATCH: std::cell::RefCell<Scratch> = std::cell::RefCell::default();
}

/// Working storage of `polyline_fixes`.
#[derive(Default)]
struct Scratch {
    /// The candidates covering a rise and the lowest point upstream of it.
    at: Vec<GroundCand>,
    low: Vec<GroundCand>,
    /// One of those lists with some planes re-tilted.
    tilted: GroundCandidates,
    /// The cells around a rise, and each one's part in it.
    cells: Vec<usize>,
    parts: Vec<f64>,
}

/// A point of a polyline: the cell it lies in and where it is.
#[derive(Clone, Copy)]
struct Spot {
    cell: usize,
    lon: f64,
    lat: f64,
}

/// Ground standing `over` metres too high at `at`, against the lowest ground upstream at `low`.
struct Rise {
    at: Spot,
    low: Spot,
    over: f64,
    /// The land modes of the candidates of the cells of `at` and `low`.
    modes: [u8; 2],
}

/// The fixes along one polyline, walking it downstream.
fn polyline_fixes(state: &WorldState, ground: &Ground, coords: &[f32], pcells: &[usize], sc: &mut Scratch) -> GroundFixes {
    let mut out = GroundFixes::default();
    let mut lowest: Option<(Spot, f64)> = None;
    let mesh = &state.mesh;
    let elev = state.cells.elevation_meters.as_slice();
    let mut last_cell = usize::MAX;
    let mut last_cands: Option<&GroundCandidates> = None;
    for vi in 0..coords.len() / 2 {
        let at = Spot { cell: pcells[vi], lon: coords[vi * 2] as f64, lat: coords[vi * 2 + 1] as f64 };
        if state.cells.waterbody_id[at.cell] != -1 || elev[at.cell] < 0.0 {
            continue;
        }
        let cands = if at.cell == last_cell {
            last_cands.unwrap()
        } else {
            last_cell = at.cell;
            let c = ground_candidates_of(state, &ground.field, at.cell as u32, &ground.table);
            last_cands = Some(c);
            c
        };
        let g = smooth_ground_elevation_with_candidates(
            cands,
            mesh.cell_lon[at.cell] as f64,
            mesh.cell_lat[at.cell] as f64,
            elev[at.cell] as f64,
            at.lon,
            at.lat,
        );
        if g < 0.0 {
            continue;
        }
        let Some((low, low_g)) = lowest.filter(|&(_, low_g)| g > low_g + 0.45) else {
            lowest = Some((at, g));
            continue;
        };
        out.max_uphill = out.max_uphill.max(g - low_g);
        let low_cands = if low.cell == at.cell {
            cands
        } else {
            ground_candidates_of(state, &ground.field, low.cell as u32, &ground.table)
        };
        deepen_water_above(state, cands, at, low_g, &mut out.floors);
        covering(cands, at, &mut sc.at);
        covering(low_cands, low, &mut sc.low);
        let rise = Rise { at, low, over: g - (low_g + 0.05), modes: [cands.land_mode, low_cands.land_mode] };
        lower_for_rise(state, elev, &rise, sc, &mut out.caps);
    }
    out
}

/// `out` becomes the candidates of `cands` whose reach covers `at`, in their order.
fn covering(cands: &GroundCandidates, at: Spot, out: &mut Vec<GroundCand>) {
    out.clear();
    out.extend(cands.entries.iter().copied().filter(|e| {
        let (dx, dy, r) = (at.lon - e.cx as f64, at.lat - e.cy as f64, e.r as f64);
        dx * dx + dy * dy < r * r
    }));
}

fn neighbours(state: &WorldState, c: usize) -> &[u32] {
    let mesh = &state.mesh;
    &mesh.cell_neighbor_ids[mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize]
}

/// Ground height at `at` from `cover` (the candidates covering it, land mode `mode`) with cell
/// heights `elev`, optionally overriding `(moved, moved_h)` and re-tilting its neighbours.
fn ground_at(
    state: &WorldState,
    (cover, mode): (&[GroundCand], u8),
    tilted: &mut GroundCandidates,
    elev: &[f32],
    at: Spot,
    moved: Option<(usize, f32)>,
) -> f64 {
    tilted.entries.clear();
    tilted.entries.extend_from_slice(cover);
    tilted.land_mode = mode;
    let at_elev = if let Some((moved_id, moved_h)) = moved {
        let moved_nbs = neighbours(state, moved_id);
        for e in &mut tilted.entries {
            let id = e.id as usize;
            if id == moved_id || moved_nbs.contains(&e.id) {
                e.h0 = if id == moved_id { moved_h } else { elev[id] };
                (e.gx, e.gy) = compute_single_cell_gradient_with_override(state, elev, id, moved_id, moved_h);
            }
        }
        if at.cell == moved_id { moved_h as f64 } else { elev[at.cell] as f64 }
    } else {
        elev[at.cell] as f64
    };
    let mesh = &state.mesh;
    smooth_ground_elevation_with_candidates(tilted, mesh.cell_lon[at.cell] as f64, mesh.cell_lat[at.cell] as f64, at_elev, at.lon, at.lat)
}

/// How far `rise.at` stands above `rise.low` (see `ground_at`).
fn rise_height(state: &WorldState, elev: &[f32], rise: &Rise, sc: &mut Scratch, moved: Option<(usize, f32)>) -> f64 {
    let at = ground_at(state, (&sc.at, rise.modes[0]), &mut sc.tilted, elev, rise.at, moved);
    at - ground_at(state, (&sc.low, rise.modes[1]), &mut sc.tilted, elev, rise.low, moved)
}

/// The share of each rise taken out in one pass. Rises are corrected one by one though they share
/// cells, so a full correction of one can put back its neighbour's; part corrections settle.
const STEP: f64 = 0.6;

/// Caps for the land cells around `rise` that take it out with the least total lowering: each
/// cell's part is how far the rise falls when it alone is lowered a metre.
fn lower_for_rise(state: &WorldState, elev: &[f32], rise: &Rise, sc: &mut Scratch, caps: &mut Vec<(usize, f32)>) {
    let mut cells = std::mem::take(&mut sc.cells);
    cells.clear();
    for e in &sc.at {
        cells.push(e.id as usize);
        cells.extend(neighbours(state, e.id as usize).iter().map(|&n| n as usize));
    }
    cells.sort_unstable();
    cells.dedup();
    cells.retain(|&c| state.cells.waterbody_id[c] == -1 && elev[c] > 0.25 && (state.cells.pinned_mask[c] & PIN_ELEVATION) == 0);
    let before = rise_height(state, elev, rise, sc, None);
    let mut parts = std::mem::take(&mut sc.parts);
    parts.clear();
    for &c in &cells {
        parts.push((before - rise_height(state, elev, rise, sc, Some((c, elev[c] - 1.0)))).max(0.0));
    }
    let total: f64 = parts.iter().map(|p| p * p).sum();
    if total >= 1e-9 {
        for (&c, &part) in cells.iter().zip(&parts) {
            if part > 0.0 {
                caps.push((c, (elev[c] as f64 - STEP * rise.over * part / total) as f32));
            }
        }
    }
    (sc.cells, sc.parts) = (cells, parts);
}

/// Deepens the water cells whose planes stand above the lowest ground upstream (`low_g`) at `at`.
fn deepen_water_above(state: &WorldState, cands: &GroundCandidates, at: Spot, low_g: f64, floors: &mut Vec<(usize, f32)>) {
    for e in &cands.entries {
        let (nb, h0) = (e.id as usize, e.h0 as f64);
        let (dx, dy, r) = (at.lon - e.cx as f64, at.lat - e.cy as f64, e.r as f64);
        let plane = h0 + e.gx as f64 * dx + e.gy as f64 * dy;
        if state.cells.waterbody_id[nb] != -1 && (dx * dx + dy * dy).sqrt() < r * 1.05 && h0 < 0.0 && plane > low_g + 0.25 {
            deepen_water(state, nb, h0, floors);
        }
    }
}

/// Deepens water cell `nb` (elevation `h0`) and its deep water neighbours.
fn deepen_water(state: &WorldState, nb: usize, h0: f64, floors: &mut Vec<(usize, f32)>) {
    floors.push((nb, (h0 * 0.25).min(-2.0) as f32));
    for &nb2 in neighbours(state, nb) {
        let h2 = state.cells.elevation_meters[nb2 as usize] as f64;
        if state.cells.waterbody_id[nb2 as usize] != -1 && h2 < -4.0 {
            floors.push((nb2 as usize, (h2 * 0.35).min(-4.0) as f32));
        }
    }
}
