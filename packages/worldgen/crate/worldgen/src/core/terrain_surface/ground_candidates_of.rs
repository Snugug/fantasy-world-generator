//! Port of packages/core/src/terrain-surface/ground-candidates-of.ts.
//!
//! Each cell's candidates are 32-byte `GroundCand` entries sorted by `slack`, so an evaluation
//! stops at the first candidate whose reach disk cannot hold the point, plus a `land_mode`
//! classification (`0 = all_ocean`, `1 = all_positive_inland`, `2 = coastal_mixed`) that skips
//! coastal-shelf blending for ~85% of cells with mathematically identical output.

use super::compute_cell_elevation_gradients::{smoothstep01, GroundField, GROUND_CANDIDATE_RINGS};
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
#[derive(Clone, Debug, PartialEq)]
pub struct GroundCandidates {
    pub entries: Vec<GroundCand>,
    /// `0` = every candidate has `h0 < 0` (all ocean), `1` = every candidate plane is strictly > 0
    /// across its reach disk (all high inland), `2` = coastal/mixed (evaluate coastal shelf).
    pub land_mode: u8,
}

/// One memoized `GroundCandidates` slot per cell (thread-safe via `OnceLock`).
pub type GroundCandidatesTable = Vec<OnceLock<GroundCandidates>>;

pub fn get_ground_candidates_table(state: &WorldState) -> GroundCandidatesTable {
    (0..state.mesh.cell_count as usize).map(|_| OnceLock::new()).collect()
}

#[inline]
pub(super) fn classify_land_mode(entries: &[GroundCand]) -> u8 {
    let mut all_ocean = true;
    let mut all_pos_land = true;
    for c in entries {
        if c.h0 >= 0.0 {
            all_ocean = false;
            let r = c.r as f64;
            let gx = c.gx as f64;
            let gy = c.gy as f64;
            let max_drop = (gx * gx + gy * gy).sqrt() * r;
            if (c.h0 as f64) - max_drop <= 0.0 {
                all_pos_land = false;
            }
        } else {
            all_pos_land = false;
        }
        if !all_ocean && !all_pos_land {
            return 2;
        }
    }
    if all_ocean { 0 } else if all_pos_land { 1 } else { 2 }
}

fn build_ground_candidates(state: &WorldState, field: &GroundField, nearest_cell: u32, elev: &[f32]) -> GroundCandidates {
    let mesh = &state.mesh;
    let mut stack_seen = [0u32; 96];
    let mut stack_len = 1usize;
    stack_seen[0] = nearest_cell;
    let mut spill: Vec<u32> = Vec::new();
    let mut ring_start = 0usize;
    let mut ring_end = 1usize;
    for _r in 0..GROUND_CANDIDATE_RINGS {
        for idx in ring_start..ring_end {
            let c = if spill.is_empty() { stack_seen[idx] } else { spill[idx] } as usize;
            let s = mesh.cell_neighbor_offsets[c] as usize;
            let e = mesh.cell_neighbor_offsets[c + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i];
                if spill.is_empty() {
                    if !stack_seen[..stack_len].contains(&nb) {
                        if stack_len < stack_seen.len() {
                            stack_seen[stack_len] = nb;
                            stack_len += 1;
                        } else {
                            spill.reserve(128);
                            spill.extend_from_slice(&stack_seen);
                            spill.push(nb);
                        }
                    }
                } else if !spill.contains(&nb) {
                    spill.push(nb);
                }
            }
        }
        ring_start = ring_end;
        ring_end = if spill.is_empty() { stack_len } else { spill.len() };
    }
    let seen_slice: &[u32] = if spill.is_empty() { &stack_seen[..stack_len] } else { &spill };
    let near_lon = mesh.cell_lon[nearest_cell as usize] as f64;
    let near_lat = mesh.cell_lat[nearest_cell as usize] as f64;
    let mut entries = Vec::with_capacity(seen_slice.len());
    for &c_u32 in seen_slice {
        let c = c_u32 as usize;
        let cx = mesh.cell_lon[c] as f64;
        let cy = mesh.cell_lat[c] as f64;
        let r = field.reach[c] as f64;
        let dx_n = cx - near_lon;
        let dy_n = cy - near_lat;
        let apart = (dx_n * dx_n + dy_n * dy_n).sqrt();
        let x = apart - r * 1.000001;
        let slack = (x - x.abs() * 1e-6 - 1e-9) as f32;
        entries.push(GroundCand {
            slack,
            cx: cx as f32,
            cy: cy as f32,
            r: r as f32,
            h0: elev[c],
            gx: field.grad_lon[c],
            gy: field.grad_lat[c],
            id: c_u32,
        });
    }
    // A point at distance `d` from the nearest site lies outside the reach disk of every
    // candidate with `slack > d`: sorted by slack, an evaluation stops at the first such one.
    entries.sort_unstable_by(|a, b| a.slack.total_cmp(&b.slack).then(a.id.cmp(&b.id)));
    let land_mode = classify_land_mode(&entries);
    GroundCandidates { entries, land_mode }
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
    Cow::Owned(GroundCandidates { entries, land_mode })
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
    let near_dx = lon - near_lon;
    let near_dy = lat - near_lat;
    let near_d = (near_dx * near_dx + near_dy * near_dy).sqrt() * 1.000001 + 1e-9;
    let entries = &candidates.entries;

    if candidates.land_mode < 2 {
        let mut w_sum = 0.0_f64;
        let mut h_sum = 0.0_f64;
        for c in entries {
            if c.slack as f64 > near_d {
                break;
            }
            let dx = lon - c.cx as f64;
            let dy = lat - c.cy as f64;
            let r = c.r as f64;
            let d2 = dx * dx + dy * dy;
            if d2 >= r * r {
                continue;
            }
            let d = d2.sqrt();
            if d < 1e-9 {
                return c.h0 as f64;
            }
            if d >= r {
                continue;
            }
            let t = (r - d) / (r * d);
            let w = t * t;
            w_sum += w;
            h_sum += w * (c.h0 as f64 + c.gx as f64 * dx + c.gy as f64 * dy);
        }
        return if w_sum > 0.0 { h_sum / w_sum } else { near_elev };
    }

    let mut w_sum = 0.0_f64;
    let mut h_sum = 0.0_f64;
    let mut land_w = 0.0_f64;
    let mut land_h = 0.0_f64;
    for c in entries {
        if c.slack as f64 > near_d {
            break;
        }
        let dx = lon - c.cx as f64;
        let dy = lat - c.cy as f64;
        let r = c.r as f64;
        let d2 = dx * dx + dy * dy;
        if d2 >= r * r {
            continue;
        }
        let d = d2.sqrt();
        let h0 = c.h0 as f64;
        if d < 1e-9 {
            return h0;
        }
        if d >= r {
            continue;
        }
        let t = (r - d) / (r * d);
        let w = t * t;
        let plane = h0 + c.gx as f64 * dx + c.gy as f64 * dy;
        w_sum += w;
        h_sum += w * plane;
        if h0 >= 0.0 {
            land_w += w;
            land_h += w * (if plane > 0.0 { plane } else { 0.0 });
        }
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
