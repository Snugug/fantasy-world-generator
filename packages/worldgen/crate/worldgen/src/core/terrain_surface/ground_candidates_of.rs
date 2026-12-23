//! Each cell's candidates are 32-byte `GroundCand` entries sorted by `slack`, so an evaluation
//! stops at the first candidate whose reach disk cannot hold the point, plus a `land_mode`
//! classification (`0 = all_ocean`, `1 = all_positive_inland`, `2 = coastal_mixed`) that skips
//! coastal-shelf blending for ~85% of cells with mathematically identical output.

use super::compute_cell_elevation_gradients::{smoothstep01, GroundField};
pub use super::ground_candidate_build::{build_ground_candidates_into, GroundInputs, RING_CELLS_CAPACITY};
pub use super::ground_refresh::{compute_ground_field, compute_ground_field_with_elev, refresh_ground_for_dirty_cells};
use crate::core::WorldState;
use std::borrow::Cow;
use std::sync::OnceLock;

/// 32-byte packed Renka–Shepard candidate entry (bit-exact `f32` fields + cell id).
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GroundCand {
    pub slack: f32,
    pub cx: f32,
    pub cy: f32,
    pub r: f32,
    pub h0: f32,
    pub gx: f32,
    pub gy: f32,
    pub id: u32,
}

/// For a nearest cell, the cells searched around it, by ascending `slack`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct GroundCandidates {
    pub entries: Vec<GroundCand>,
    /// `0` = every candidate has `h0 < 0` (all ocean), `1` = every candidate plane is strictly > 0
    /// across its reach disk (all high inland), `2` = coastal/mixed (evaluate coastal shelf).
    pub land_mode: u8,
    /// Conservative upper bound on `smooth_ground_elevation_with_candidates` anywhere in this cell.
    pub max_elev: f32,
}

/// One memoized `GroundCandidates` slot per cell (thread-safe via `OnceLock`).
pub type GroundCandidatesTable = Vec<OnceLock<GroundCandidates>>;

pub fn get_ground_candidates_table(state: &WorldState) -> GroundCandidatesTable {
    (0..state.mesh.cell_count as usize).map(|_| OnceLock::new()).collect()
}

/// Folds candidates, in any order, into their land mode (see `GroundCandidates::land_mode`).
#[derive(Clone, Copy)]
pub(super) struct LandModeFold {
    all_ocean: bool,
    all_pos_land: bool,
}

impl LandModeFold {
    pub(super) const fn new() -> Self {
        Self { all_ocean: true, all_pos_land: true }
    }

    /// Takes in `c`; true once the mode is settled as mixed (`2`), whatever follows.
    #[inline]
    pub(super) fn add(&mut self, c: &GroundCand) -> bool {
        if c.h0 >= 0.0 {
            self.all_ocean = false;
            let r = c.r as f64;
            let gx = c.gx as f64;
            let gy = c.gy as f64;
            let max_drop = (gx * gx + gy * gy).sqrt() * r;
            if (c.h0 as f64) - max_drop <= 0.0 {
                self.all_pos_land = false;
            }
        } else {
            self.all_pos_land = false;
        }
        !self.all_ocean && !self.all_pos_land
    }

    pub(super) fn mode(self) -> u8 {
        if self.all_ocean { 0 } else if self.all_pos_land { 1 } else { 2 }
    }
}

#[inline]
pub(super) fn classify_land_mode(entries: &[GroundCand]) -> u8 {
    let mut fold = LandModeFold::new();
    for c in entries {
        if fold.add(c) {
            return 2;
        }
    }
    fold.mode()
}

/// Conservative upper bound on `smooth_ground_elevation_with_candidates` across all points in cell
/// `near_elev`, derived from each candidate plane's maximum value on its reach disk.
#[inline]
pub(super) fn upper_bound_elev(entries: &[GroundCand], near_elev: f32, land_mode: u8) -> f32 {
    let mut hi = near_elev as f64;
    if land_mode == 2 && hi < 0.0 {
        hi = 0.0;
    }
    for c in entries {
        let gx = c.gx as f64;
        let gy = c.gy as f64;
        let plane_max = c.h0 as f64 + (gx * gx + gy * gy).sqrt() * c.r as f64;
        if plane_max > hi {
            hi = plane_max;
        }
    }
    (hi + 1e-2) as f32
}

fn build_ground_candidates(state: &WorldState, field: &GroundField, nearest_cell: u32, elev: &[f32]) -> GroundCandidates {
    let mut ring_cells = Vec::with_capacity(RING_CELLS_CAPACITY);
    let mut out = GroundCandidates { entries: Vec::new(), land_mode: 0, max_elev: f32::INFINITY };
    build_ground_candidates_into(GroundInputs { state, field, elev }, nearest_cell, &mut ring_cells, &mut out);
    out
}

pub fn ground_candidates_of<'t>(
    state: &WorldState,
    field: &GroundField,
    nearest_cell: u32,
    table: &'t GroundCandidatesTable,
) -> &'t GroundCandidates {
    ground_candidates_of_with_elev(state, field, nearest_cell, table, state.cells.elevation_meters.as_slice())
}

pub fn ground_candidates_of_with_elev<'t>(
    state: &WorldState,
    field: &GroundField,
    nearest_cell: u32,
    table: &'t GroundCandidatesTable,
    elev: &[f32],
) -> &'t GroundCandidates {
    table[nearest_cell as usize].get_or_init(|| build_ground_candidates(state, field, nearest_cell, elev))
}

/// Exact subset of `candidates` whose reach disks intersect the box, keeping their `slack` order.
pub fn filter_ground_candidates_for_box(
    cands: &GroundCandidates,
    min_lon: f64,
    max_lon: f64,
    min_lat: f64,
    max_lat: f64,
) -> Cow<'_, GroundCandidates> {
    let len = cands.entries.len();
    let mut entries = Vec::with_capacity(len);
    for &e in &cands.entries {
        let cx = e.cx as f64;
        let cy = e.cy as f64;
        let bx = cx.clamp(min_lon, max_lon);
        let by = cy.clamp(min_lat, max_lat);
        let dx = cx - bx;
        let dy = cy - by;
        let r = e.r as f64;
        if dx * dx + dy * dy <= r * r * 1.000001 {
            entries.push(e);
        }
    }
    if entries.len() == len {
        return Cow::Borrowed(cands);
    }
    let land_mode = if cands.land_mode < 2 { cands.land_mode } else { classify_land_mode(&entries) };
    Cow::Owned(GroundCandidates { entries, land_mode, max_elev: cands.max_elev })
}

/// What one candidate gives a point.
enum Pull {
    /// The point lies outside its reach disk.
    None,
    /// The point is at its site: the height there.
    At(f64),
    /// Weight `w` for its tangent plane's height `plane`, from site height `h0`.
    Weighted { w: f64, plane: f64, h0: f64 },
}

#[inline]
fn pull(c: &GroundCand, lon: f64, lat: f64) -> Pull {
    let dx = lon - c.cx as f64;
    let dy = lat - c.cy as f64;
    let r = c.r as f64;
    let d2 = dx * dx + dy * dy;
    if d2 >= r * r {
        return Pull::None;
    }
    let d = d2.sqrt();
    let h0 = c.h0 as f64;
    if d < 1e-9 {
        return Pull::At(h0);
    }
    if d >= r {
        return Pull::None;
    }
    let t = (r - d) / (r * d);
    Pull::Weighted { w: t * t, plane: h0 + c.gx as f64 * dx + c.gy as f64 * dy, h0 }
}

/// Evaluates smooth ground elevation from pre-packed candidates (allocation-free).
#[inline]
pub fn smooth_ground_elevation_with_candidates(
    candidates: &GroundCandidates,
    near_lon: f64,
    near_lat: f64,
    near_elev: f64,
    lon: f64,
    lat: f64,
) -> f64 {
    let near = NearSite { lon: near_lon, lat: near_lat, elev: near_elev };
    smooth_ground_elevation_over(candidates.entries.iter().copied(), candidates.land_mode, near, lon, lat)
}

/// Smooth ground elevation from the candidate ids of `near_cell` (ascending slack), each
/// candidate made only when the evaluation reaches it (allocation-free).
#[inline]
pub fn smooth_ground_elevation_from_ids(
    inputs: GroundInputs<'_>,
    ids: &[u32],
    land_mode: u8,
    near_cell: usize,
    lon: f64,
    lat: f64,
) -> f64 {
    let mesh = &inputs.state.mesh;
    let near = NearSite { lon: mesh.cell_lon[near_cell] as f64, lat: mesh.cell_lat[near_cell] as f64, elev: inputs.elev[near_cell] as f64 };
    let cands = ids.iter().map(|&id| inputs.candidate(near.lon, near.lat, id));
    smooth_ground_elevation_over(cands, land_mode, near, lon, lat)
}

/// The site and height of the cell nearest the evaluated point.
#[derive(Clone, Copy)]
struct NearSite {
    lon: f64,
    lat: f64,
    elev: f64,
}

/// Smooth ground elevation at (`lon`, `lat`) from `candidates` by ascending slack.
#[inline]
fn smooth_ground_elevation_over(
    candidates: impl Iterator<Item = GroundCand>,
    land_mode: u8,
    near: NearSite,
    lon: f64,
    lat: f64,
) -> f64 {
    let near_dx = lon - near.lon;
    let near_dy = lat - near.lat;
    let near_d = (near_dx * near_dx + near_dy * near_dy).sqrt() * 1.000001 + 1e-9;
    let near_elev = near.elev;
    // Sorted by slack: the first candidate whose reach disk can not hold the point ends the list.
    let reachable = candidates.take_while(|c| c.slack as f64 <= near_d);
    let (mut w_sum, mut h_sum, mut land_w, mut land_h) = (0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64);
    for c in reachable {
        match pull(&c, lon, lat) {
            Pull::None => {}
            Pull::At(h) => return h,
            Pull::Weighted { w, plane, h0 } => {
                w_sum += w;
                h_sum += w * plane;
                if h0 >= 0.0 {
                    land_w += w;
                    land_h += w * plane.max(0.0);
                }
            }
        }
    }
    if land_mode < 2 {
        return if w_sum > 0.0 { h_sum / w_sum } else { near_elev };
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
    raw + (coastal_floor.max(raw) - raw) * shelf_blend
}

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
