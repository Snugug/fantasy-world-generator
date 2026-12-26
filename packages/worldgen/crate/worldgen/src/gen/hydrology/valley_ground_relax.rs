//! Phase 2 of valley incision (`valley_incision.rs`): finds where the continuous Renka-Shepard ground
//! (`TerrainGround`) rises along a river or channel, and the smallest lowering of the cells around
//! each rise that takes it out.
//!
//! The ground at a point is a blend of the tangent planes of the cells whose reach covers it, and
//! each plane's tilt comes from that cell's neighbours, so a rise of a few metres can be the work
//! of a dozen cells. Each one's part is measured (how far the rise falls when that cell alone is
//! lowered a metre) and the cells are lowered in proportion to their parts: the least total change
//! of cell heights that removes the rise.

use super::valley_ground_sens::SensScratch;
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
    pub(super) caps: CellHeights,
    pub(super) floors: CellHeights,
}

/// Cells with a height each is to be held to.
type CellHeights = Vec<(usize, f32)>;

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
    let active_count = active.iter().filter(|&&a| a).count();
    let allow_nested_par = active_count <= 3;
    let results: Vec<Option<GroundFixes>> = polylines
        .par_iter()
        .enumerate()
        .map(|(pi, coords)| active[pi].then(|| polyline_fixes(state, ground, coords, &poly_cells[pi], allow_nested_par)))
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

pub(crate) fn clear_valley_scratch_tls() {
    SCRATCH.with(|s| *s.borrow_mut() = Scratch::default());
}

/// Working storage of `polyline_fixes`.
#[derive(Default)]
struct Scratch {
    /// The candidates covering a rise and the lowest point upstream of it.
    at: Vec<GroundCand>,
    low: Vec<GroundCand>,
    /// The cells around a rise, and each one's part in it.
    cells: Vec<usize>,
    parts: Vec<f64>,
    sens: SensScratch,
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

/// Evaluates one rise `(at, low, low_g, over)` into `(caps, floors)` using thread-local scratch `sc`.
fn eval_rise(
    state: &WorldState,
    ground: &Ground,
    elev: &[f32],
    (at, low, low_g, over): (Spot, Spot, f64, f64),
    sc: &mut Scratch,
    caps: &mut Vec<(usize, f32)>,
    floors: &mut Vec<(usize, f32)>,
) {
    let cands = ground_candidates_of(state, &ground.field, at.cell as u32, &ground.table);
    let low_cands = if low.cell == at.cell {
        cands
    } else {
        ground_candidates_of(state, &ground.field, low.cell as u32, &ground.table)
    };
    deepen_water_above(state, cands, at, low_g, floors);
    covering(cands, at, &mut sc.at);
    covering(low_cands, low, &mut sc.low);
    let rise = Rise { at, low, over, modes: [cands.land_mode, low_cands.land_mode] };
    lower_for_rise(state, elev, &rise, sc, caps);
}

/// Walks `coords` downstream, invoking `on_rise(at, low, low_g, over)` for every uphill vertex.
fn visit_polyline_rises(
    state: &WorldState,
    ground: &Ground,
    coords: &[f32],
    pcells: &[usize],
    max_uphill: &mut f64,
    mut on_rise: impl FnMut((Spot, Spot, f64, f64)),
) {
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
        *max_uphill = (*max_uphill).max(g - low_g);
        on_rise((at, low, low_g, g - (low_g + 0.05)));
    }
}

/// The fixes along one polyline, walking it downstream. When only a few straggler polylines
/// remain active (`allow_nested_par`), parallelizes across chunks of rises to saturate all Rayon
/// cores while preserving exact vertex order; otherwise evaluates rises inline with zero extra allocs.
fn polyline_fixes(state: &WorldState, ground: &Ground, coords: &[f32], pcells: &[usize], allow_nested_par: bool) -> GroundFixes {
    let mut out = GroundFixes::default();
    let elev = state.cells.elevation_meters.as_slice();
    if !allow_nested_par {
        let mut began = false;
        SCRATCH.with_borrow_mut(|sc| {
            visit_polyline_rises(state, ground, coords, pcells, &mut out.max_uphill, |r| {
                if !began {
                    sc.sens.begin_polyline();
                    began = true;
                }
                eval_rise(state, ground, elev, r, sc, &mut out.caps, &mut out.floors);
            });
        });
        return out;
    }
    let mut rises: Vec<(Spot, Spot, f64, f64)> = Vec::new();
    visit_polyline_rises(state, ground, coords, pcells, &mut out.max_uphill, |r| rises.push(r));
    if rises.len() >= 64 {
        let chunks: Vec<(CellHeights, CellHeights)> = rises
            .par_chunks(48)
            .map(|chunk| {
                SCRATCH.with_borrow_mut(|local_sc| {
                    local_sc.sens.begin_polyline();
                    let (mut caps, mut floors) = (Vec::new(), Vec::new());
                    for &r in chunk {
                        eval_rise(state, ground, elev, r, local_sc, &mut caps, &mut floors);
                    }
                    (caps, floors)
                })
            })
            .collect();
        for (caps, floors) in chunks {
            out.caps.extend(caps);
            out.floors.extend(floors);
        }
    } else if !rises.is_empty() {
        SCRATCH.with_borrow_mut(|sc| {
            sc.sens.begin_polyline();
            for r in rises {
                eval_rise(state, ground, elev, r, sc, &mut out.caps, &mut out.floors);
            }
        });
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
    let mut parts = std::mem::take(&mut sc.parts);
    sc.sens.compute_parts(
        state,
        elev,
        (rise.at.cell, rise.at.lon, rise.at.lat, rise.modes[0], &sc.at),
        (rise.low.cell, rise.low.lon, rise.low.lat, rise.modes[1], &sc.low),
        &cells,
        &mut parts,
    );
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
