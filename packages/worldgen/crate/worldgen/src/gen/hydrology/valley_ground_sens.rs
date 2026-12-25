//! Pre-weighted incremental sensitivity evaluator for `valley_ground_relax.rs`.
//!
//! For a fixed `(at, low)` rise, Renka-Shepard weights `w_k`, offsets `(dx_k, dy_k)`, and each
//! covering candidate cell's 1-ring least-squares covariance (`GradBase`) are invariant across all
//! ~35 cell perturbations `elev[c] - 1.0`. Precomputing them once per rise and applying sparse
//! incremental updates only to the ~2–4 candidates touching `c` reproduces the exact finite-
//! difference sensitivity 15–30× faster with zero per-rise heap allocations.

use super::valley_ground_grad::{GradBase, NbGeom};
use crate::core::terrain_surface::compute_cell_elevation_gradients::smoothstep01;
use crate::core::terrain_surface::ground_candidates_of::GroundCand;
use crate::core::WorldState;
use rustc_hash::FxHashMap;

#[derive(Clone, Copy)]
struct WeightedCand {
    id: u32,
    grad_idx: u16,
    dx: f64,
    dy: f64,
    w: f64,
    h0: f64,
    plane: f64,
}

#[derive(Default)]
struct EvalPoint {
    cell: usize,
    land_mode: u8,
    at_site_id: Option<usize>,
    w_sum: f64,
    h_sum: f64,
    land_w: f64,
    land_h: f64,
    cands: Vec<WeightedCand>,
}

/// Reusable thread-local buffers for pre-weighted sensitivity evaluation.
#[derive(Default)]
pub(super) struct SensScratch {
    at_pt: EvalPoint,
    low_pt: EvalPoint,
    grads: Vec<GradBase>,
    grad_of_cell: FxHashMap<u32, u16>,
    nbs: Vec<NbGeom>,
    hits: Vec<(u8, u16, u16)>,
    hit_ranges: Vec<(u16, u16, bool)>,
    raw_hits: Vec<(u16, u8, u16, u16)>,
}

#[inline]
fn finish_eval(land_mode: u8, w_sum: f64, h_sum: f64, land_w: f64, land_h: f64, near_elev: f64) -> f64 {
    if w_sum <= 0.0 {
        return near_elev;
    }
    let raw = h_sum / w_sum;
    if land_mode < 2 {
        return raw;
    }
    let land_share = land_w / w_sum;
    if land_share <= 0.12 {
        return raw;
    }
    let land_avg = if land_w > 0.0 { land_h / land_w } else { 0.0 };
    let coastal_floor = if land_share > 0.36 { land_avg * ((land_share - 0.36) / 0.64) } else { 0.0 };
    let shelf_blend = smoothstep01((land_share - 0.12) / 0.08);
    raw + (coastal_floor.max(raw) - raw) * shelf_blend
}

/// A point on the ground and the cell it lies in.
#[derive(Clone, Copy)]
struct GroundSpot {
    cell: usize,
    lon: f64,
    lat: f64,
}

/// A cell and the height it is moved to.
#[derive(Clone, Copy)]
struct CellMove {
    moved_id: u32,
    moved_h: f64,
}

impl CellMove {
    /// No cell moved.
    const NONE: CellMove = CellMove { moved_id: u32::MAX, moved_h: 0.0 };
}

impl SensScratch {
    /// Clears cached cell gradient bases at the start of each polyline (elevations are read-only
    /// across all vertices of a polyline within a pass, so each cell's `GradBase` is built once).
    pub(super) fn begin_polyline(&mut self) {
        self.grads.clear();
        self.grad_of_cell.clear();
        self.nbs.clear();
    }

    fn intern_grad(&mut self, state: &WorldState, elev: &[f32], id: u32) -> u16 {
        if let Some(&idx) = self.grad_of_cell.get(&id) {
            return idx;
        }
        let idx = self.grads.len() as u16;
        let g = GradBase::build(state, elev, id, &mut self.nbs);
        self.grads.push(g);
        self.grad_of_cell.insert(id, idx);
        idx
    }

    fn prepare_point(
        &mut self,
        state: &WorldState,
        elev: &[f32],
        is_low: bool,
        spot: GroundSpot,
        land_mode: u8,
        cover: &[GroundCand],
    ) {
        let GroundSpot { cell, lon, lat } = spot;
        let mut cands = if is_low { std::mem::take(&mut self.low_pt.cands) } else { std::mem::take(&mut self.at_pt.cands) };
        cands.clear();
        let (mut w_sum, mut h_sum, mut land_w, mut land_h) = (0.0, 0.0, 0.0, 0.0);
        let mut at_site_id = None;
        for e in cover {
            let (dx, dy, r) = (lon - e.cx as f64, lat - e.cy as f64, e.r as f64);
            let d2 = dx * dx + dy * dy;
            if d2 >= r * r {
                continue;
            }
            let d = d2.sqrt();
            if d < 1e-9 {
                at_site_id = Some(e.id as usize);
                break;
            }
            if d >= r {
                continue;
            }
            let t = (r - d) / (r * d);
            let w = t * t;
            let h0 = e.h0 as f64;
            let plane = h0 + e.gx as f64 * dx + e.gy as f64 * dy;
            w_sum += w;
            h_sum += w * plane;
            if h0 >= 0.0 {
                land_w += w;
                land_h += w * plane.max(0.0);
            }
            let grad_idx = self.intern_grad(state, elev, e.id);
            cands.push(WeightedCand { id: e.id, grad_idx, dx, dy, w, h0, plane });
        }
        let dst = if is_low { &mut self.low_pt } else { &mut self.at_pt };
        *dst = EvalPoint { cell, land_mode, at_site_id, w_sum, h_sum, land_w, land_h, cands };
    }

    fn eval_point_delta(
        pt: &EvalPoint,
        grads: &[GradBase],
        nbs: &[NbGeom],
        elev: &[f32],
        moved: CellMove,
        affected: &[(u8, u16, u16)],
        want_low: u8,
    ) -> f64 {
        let CellMove { moved_id, moved_h } = moved;
        if let Some(site_id) = pt.at_site_id {
            return if site_id == moved_id as usize { moved_h } else { elev[site_id] as f64 };
        }
        let (mut h_sum, mut land_w, mut land_h) = (pt.h_sum, pt.land_w, pt.land_h);
        for &(is_low, cand_idx, grad_idx) in affected {
            if is_low != want_low {
                continue;
            }
            let c = &pt.cands[cand_idx as usize];
            let (gx, gy) = grads[grad_idx as usize].gradient_with_override(nbs, moved_id, moved_h);
            let new_h0 = if c.id == moved_id { moved_h } else { c.h0 };
            let new_plane = new_h0 + gx as f64 * c.dx + gy as f64 * c.dy;
            h_sum += c.w * (new_plane - c.plane);
            if c.h0 >= 0.0 {
                land_w -= c.w;
                land_h -= c.w * c.plane.max(0.0);
            }
            if new_h0 >= 0.0 {
                land_w += c.w;
                land_h += c.w * new_plane.max(0.0);
            }
        }
        let near_elev = if pt.cell == moved_id as usize { moved_h } else { elev[pt.cell] as f64 };
        finish_eval(pt.land_mode, pt.w_sum, h_sum, land_w, land_h, near_elev)
    }

    /// Computes exact `(before - rise_height(c -> elev[c] - 1.0)).max(0.0)` for every `c` in `cells`.
    pub(super) fn compute_parts(
        &mut self,
        state: &WorldState,
        elev: &[f32],
        at_info: (usize, f64, f64, u8, &[GroundCand]),
        low_info: (usize, f64, f64, u8, &[GroundCand]),
        cells: &[usize],
        parts: &mut Vec<f64>,
    ) {
        let at = GroundSpot { cell: at_info.0, lon: at_info.1, lat: at_info.2 };
        let low = GroundSpot { cell: low_info.0, lon: low_info.1, lat: low_info.2 };
        self.prepare_point(state, elev, false, at, at_info.3, at_info.4);
        self.prepare_point(state, elev, true, low, low_info.3, low_info.4);
        let base_at = Self::eval_point_delta(&self.at_pt, &self.grads, &self.nbs, elev, CellMove::NONE, &[], 0);
        let base_low = Self::eval_point_delta(&self.low_pt, &self.grads, &self.nbs, elev, CellMove::NONE, &[], 1);
        let before = base_at - base_low;
        self.build_hit_index(state, cells);
        parts.clear();
        for (ci, &c) in cells.iter().enumerate() {
            let (s, len, has_low) = self.hit_ranges[ci];
            let affected = &self.hits[s as usize..(s + len) as usize];
            let moved = CellMove { moved_id: c as u32, moved_h: (elev[c] - 1.0) as f64 };
            let at_h = Self::eval_point_delta(&self.at_pt, &self.grads, &self.nbs, elev, moved, affected, 0);
            let low_h = if has_low || self.low_pt.cell == c || self.low_pt.at_site_id == Some(c) {
                Self::eval_point_delta(&self.low_pt, &self.grads, &self.nbs, elev, moved, affected, 1)
            } else {
                base_low
            };
            parts.push((before - (at_h - low_h)).max(0.0));
        }
    }

    fn build_hit_index(&mut self, state: &WorldState, cells: &[usize]) {
        let mesh = &state.mesh;
        self.raw_hits.clear();
        for (is_low, cands) in [(0u8, &self.at_pt.cands), (1u8, &self.low_pt.cands)] {
            for (ci, cand) in cands.iter().enumerate() {
                let id = cand.id as usize;
                if let Ok(pos) = cells.binary_search(&id) {
                    self.raw_hits.push((pos as u16, is_low, ci as u16, cand.grad_idx));
                }
                for i in mesh.cell_neighbor_offsets[id] as usize..mesh.cell_neighbor_offsets[id + 1] as usize {
                    let nb = mesh.cell_neighbor_ids[i] as usize;
                    if let Ok(pos) = cells.binary_search(&nb) {
                        self.raw_hits.push((pos as u16, is_low, ci as u16, cand.grad_idx));
                    }
                }
            }
        }
        self.raw_hits.sort_unstable_by_key(|x| x.0);
        self.hits.clear();
        self.hit_ranges.clear();
        self.hit_ranges.resize(cells.len(), (0, 0, false));
        let mut cursor = 0usize;
        while cursor < self.raw_hits.len() {
            let cell_pos = self.raw_hits[cursor].0 as usize;
            let start = self.hits.len() as u16;
            let mut has_low = false;
            while cursor < self.raw_hits.len() && self.raw_hits[cursor].0 as usize == cell_pos {
                let (_, is_low, cand_idx, grad_idx) = self.raw_hits[cursor];
                if is_low == 1 {
                    has_low = true;
                }
                self.hits.push((is_low, cand_idx, grad_idx));
                cursor += 1;
            }
            self.hit_ranges[cell_pos] = (start, (self.hits.len() as u16) - start, has_low);
        }
    }
}
