//! Spatial hydrographic index over all finalized rivers (main stems, secondary channels,
//! `water_polygons`, and `waterfalls`) used by land-route pathfinding, smoothing, and bridging.
//! Uses a flat CSR `512×512` grid for zero per-cell heap allocations and tiny bucket sizes.

use crate::core::WorldState;
use super::river_crossing_index_build::build_index;
use crate::gen::hydrology::ring_spatial::YStripRing;
use crate::gen::spline::Point2D;
use std::cell::RefCell;
use std::sync::{Arc, Mutex};
use std::sync::OnceLock;

const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;
pub(crate) const GRID_RES: usize = 512;

#[derive(Clone, Copy, Debug)]
pub struct RiverWaterHit {
    pub river_id: u32,
    pub width_m: f64,
    /// Unit tangent `(east, north)` in meter space along the river/channel.
    pub tangent: [f64; 2],
    /// Nearest centerline or polygon-axis point `(lon, lat)`.
    pub axis_pt: Point2D,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct EdgeHydroCost {
    pub near_waterfall: bool,
    pub channel_count: u32,
    pub max_width_m: f64,
    pub total_width_m: f64,
}

pub(crate) struct IndexedSeg {
    pub river_id: u32,
    pub a: Point2D,
    pub b: Point2D,
    pub bb: [f64; 4],
    pub width_m: f64,
    pub tangent: [f64; 2],
}

pub(crate) struct IndexedPoly {
    pub river_id: u32,
    pub outer: YStripRing,
    pub islands: Vec<YStripRing>,
}

pub(crate) struct IndexedWaterfall {
    pub lon: f64,
    pub lat: f64,
    pub excl_m: f64,
}

pub struct RiverCrossingIndex {
    pub(super) stamp: [usize; 10],
    pub(crate) min_lon: f64,
    pub(crate) min_lat: f64,
    pub(crate) inv_dx: f64,
    pub(crate) inv_dy: f64,
    pub(crate) m_per_deg_lat: f64,
    pub(crate) segs: Vec<IndexedSeg>,
    pub(crate) seg_offsets: Vec<u32>,
    pub(crate) seg_indices: Vec<u32>,
    pub(crate) polys: Vec<IndexedPoly>,
    pub(crate) poly_offsets: Vec<u32>,
    pub(crate) poly_indices: Vec<u32>,
    pub(crate) has_hydro_cell: Vec<u8>,
    pub(crate) waterfalls: Vec<IndexedWaterfall>,
    pub(crate) half_edge_hydro: OnceLock<Vec<OnceLock<EdgeHydroCost>>>,
}

static SHARED_HYDRO_IDX: Mutex<Option<Arc<RiverCrossingIndex>>> = Mutex::new(None);

thread_local! {
    static LAST_HYDRO_IDX: RefCell<Option<Arc<RiverCrossingIndex>>> = const { RefCell::new(None) };
}

pub(crate) fn clear_river_crossing_index_tls() {
    LAST_HYDRO_IDX.with(|c| *c.borrow_mut() = None);
}

pub(crate) fn clear_river_crossing_index_global() {
    *SHARED_HYDRO_IDX.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

fn stamp_of(state: &WorldState) -> [usize; 10] {
    let r_len = state.rivers.len();
    let r_ptr = state.rivers.as_ptr() as usize;
    let first_v = state.rivers.first().map_or(0, |r| r.coordinates.len());
    let last_v = state.rivers.last().map_or(0, |r| r.coordinates.len());
    let first_c = state.rivers.first().and_then(|r| r.coordinates.first()).map_or(0, |&v| v.to_bits() as usize);
    let seed = state.meta.world_seed as usize;
    let wf_len = state.waterfalls.as_ref().map_or(0, |w| w.len());
    let wf_ptr = state.waterfalls.as_ref().map_or(0, |w| w.as_ptr() as usize);
    let nb_ptr = state.mesh.cell_neighbor_ids.as_ptr() as usize;
    let nb_len = state.mesh.cell_neighbor_ids.len();
    [r_ptr, r_len, first_v, last_v, first_c, seed, wf_ptr, wf_len, nb_ptr, nb_len]
}

pub fn get_river_crossing_index(state: &WorldState) -> Arc<RiverCrossingIndex> {
    let st = stamp_of(state);
    if let Some(hit) = LAST_HYDRO_IDX.with(|c| c.borrow().as_ref().filter(|x| x.stamp == st).cloned()) {
        return hit;
    }
    if let Some(hit) = SHARED_HYDRO_IDX.lock().unwrap().as_ref().filter(|x| x.stamp == st).cloned() {
        LAST_HYDRO_IDX.with(|c| *c.borrow_mut() = Some(hit.clone()));
        return hit;
    }
    let built = Arc::new(build_index(state, st));
    *SHARED_HYDRO_IDX.lock().unwrap() = Some(built.clone());
    LAST_HYDRO_IDX.with(|c| *c.borrow_mut() = Some(built.clone()));
    built
}

impl RiverCrossingIndex {
    #[inline]
    pub(crate) fn seg_bucket(&self, ci: usize) -> &[u32] {
        let s = self.seg_offsets[ci] as usize;
        let e = self.seg_offsets[ci + 1] as usize;
        &self.seg_indices[s..e]
    }

    #[inline]
    pub(crate) fn poly_bucket(&self, ci: usize) -> &[u32] {
        let s = self.poly_offsets[ci] as usize;
        let e = self.poly_offsets[ci + 1] as usize;
        &self.poly_indices[s..e]
    }

    /// Exact AABB pre-filter against river segments (`width >= min_width_m`) and water polygons
    /// in the grid cells overlapping `(p0, p1)` padded by `pad_m`.
    pub fn seg_bbox_hits_hydro(&self, p0: Point2D, p1: Point2D, pad_m: f64, min_width_m: f64) -> bool {
        let mid_lat = (p0[1] + p1[1]) * 0.5;
        let cos_lat = f64::cos(mid_lat * DEG_TO_RAD).max(0.15);
        let d_lat = (pad_m.max(0.0) + 12.0) / self.m_per_deg_lat;
        let d_lon = d_lat / cos_lat;
        let q0 = p0[0].min(p1[0]) - d_lon;
        let q1 = p0[1].min(p1[1]) - d_lat;
        let q2 = p0[0].max(p1[0]) + d_lon;
        let q3 = p0[1].max(p1[1]) + d_lat;
        let gx0 = ((q0 - self.min_lon) * self.inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gx1 = ((q2 - self.min_lon) * self.inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gy0 = ((q1 - self.min_lat) * self.inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gy1 = ((q3 - self.min_lat) * self.inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        for gy in gy0..=gy1 {
            let row = gy * GRID_RES;
            for gx in gx0..=gx1 {
                let ci = row + gx;
                if self.has_hydro_cell[ci] == 0 {
                    continue;
                }
                for &si in self.seg_bucket(ci) {
                    let s = &self.segs[si as usize];
                    if s.width_m >= min_width_m
                        && s.bb[2] >= q0
                        && s.bb[0] <= q2
                        && s.bb[3] >= q1
                        && s.bb[1] <= q3
                    {
                        return true;
                    }
                }
                for &pi in self.poly_bucket(ci) {
                    let bb = self.polys[pi as usize].outer.bb;
                    if bb[2] >= q0 && bb[0] <= q2 && bb[3] >= q1 && bb[1] <= q3 {
                        return true;
                    }
                }
            }
        }
        false
    }
}
