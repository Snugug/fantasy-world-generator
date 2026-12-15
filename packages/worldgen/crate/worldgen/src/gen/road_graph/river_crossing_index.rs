//! Spatial hydrographic index over all finalized rivers (main stems, secondary channels,
//! `water_polygons`, and `waterfalls`) used by land-route pathfinding, smoothing, and bridging.
//! Uses a flat CSR `512×512` grid for zero per-cell heap allocations and tiny bucket sizes.

use crate::core::WorldState;
use crate::gen::det_math::det_cos;
use crate::gen::hydrology::ring_spatial::{collect_covered_grid_cells_f32, YStripRing};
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
    stamp: [usize; 8],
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

fn stamp_of(state: &WorldState) -> [usize; 8] {
    let r_len = state.rivers.len();
    let r_ptr = state.rivers.as_ptr() as usize;
    let first_v = state.rivers.first().map_or(0, |r| r.coordinates.len());
    let last_v = state.rivers.last().map_or(0, |r| r.coordinates.len());
    let wf_len = state.waterfalls.as_ref().map_or(0, |w| w.len());
    let wf_ptr = state.waterfalls.as_ref().map_or(0, |w| w.as_ptr() as usize);
    let nb_ptr = state.mesh.cell_neighbor_ids.as_ptr() as usize;
    let nb_len = state.mesh.cell_neighbor_ids.len();
    [r_ptr, r_len, first_v, last_v, wf_ptr, wf_len, nb_ptr, nb_len]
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

fn build_index(state: &WorldState, stamp: [usize; 8]) -> RiverCrossingIndex {
    let b = &state.meta.bounds;
    let min_lon = b.min_lon;
    let min_lat = b.min_lat;
    let span_lon = (b.max_lon - b.min_lon).max(1e-4);
    let span_lat = (b.max_lat - b.min_lat).max(1e-4);
    let inv_dx = GRID_RES as f64 / span_lon;
    let inv_dy = GRID_RES as f64 / span_lat;
    let m_per_deg_lat = std::f64::consts::PI * state.meta.planet_radius_meters / 180.0;
    let n_cells = GRID_RES * GRID_RES;

    let mut segs: Vec<IndexedSeg> = Vec::with_capacity(32_768);
    let mut seg_counts: Vec<u32> = vec![0; n_cells];
    let mut seg_ranges: Vec<(u16, u16, u16, u16)> = Vec::with_capacity(32_768);

    let mut push_polyline = |river_id: u32, coords: &[f32], widths: Option<&[f32]>, disch: &[f32]| {
        let vc = coords.len() / 2;
        for i in 0..vc.saturating_sub(1) {
            let a: Point2D = [coords[i * 2] as f64, coords[i * 2 + 1] as f64];
            let b_pt: Point2D = [coords[(i + 1) * 2] as f64, coords[(i + 1) * 2 + 1] as f64];
            let w = widths
                .and_then(|ws| ws.get(i).copied())
                .map(|w| w as f64)
                .unwrap_or_else(|| {
                    let q = disch.get(i).copied().unwrap_or(0.0) as f64;
                    (12.0 * q.max(0.0).sqrt()).clamp(6.0, 220.0)
                });
            let cos_lat = det_cos((a[1] + b_pt[1]) * 0.5 * DEG_TO_RAD).max(0.15);
            let dx = (b_pt[0] - a[0]) * m_per_deg_lat * cos_lat;
            let dy = (b_pt[1] - a[1]) * m_per_deg_lat;
            let len = (dx * dx + dy * dy).sqrt();
            let tangent = if len > 1e-3 { [dx / len, dy / len] } else { [1.0, 0.0] };
            let pad_lat = (w * 0.65 + 40.0) / m_per_deg_lat;
            let pad_lon = pad_lat / cos_lat;
            let padded_bb = [
                a[0].min(b_pt[0]) - pad_lon,
                a[1].min(b_pt[1]) - pad_lat,
                a[0].max(b_pt[0]) + pad_lon,
                a[1].max(b_pt[1]) + pad_lat,
            ];
            let x0 = ((padded_bb[0] - min_lon) * inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
            let x1 = ((padded_bb[2] - min_lon) * inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
            let y0 = ((padded_bb[1] - min_lat) * inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
            let y1 = ((padded_bb[3] - min_lat) * inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
            for gy in y0..=y1 {
                let row = gy * GRID_RES;
                for gx in x0..=x1 {
                    seg_counts[row + gx] += 1;
                }
            }
            segs.push(IndexedSeg { river_id, a, b: b_pt, bb: padded_bb, width_m: w, tangent });
            seg_ranges.push((x0 as u16, x1 as u16, y0 as u16, y1 as u16));
        }
    };

    let mut polys: Vec<IndexedPoly> = Vec::new();
    let mut poly_pairs: Vec<(u32, u32)> = Vec::with_capacity(4096);
    let mut poly_counts: Vec<u32> = vec![0; n_cells];
    let mut covered_scratch = Vec::with_capacity(256);

    for rv in &state.rivers {
        push_polyline(
            rv.id,
            &rv.coordinates[..],
            rv.width_meters_at_vertex.as_ref().map(|w| &w[..]),
            &rv.discharge_at_vertex[..],
        );
        if let Some(ref chs) = rv.channels {
            for ch in chs {
                push_polyline(
                    rv.id,
                    &ch.coordinates[..],
                    Some(&ch.width_meters_at_vertex[..]),
                    &ch.discharge_at_vertex[..],
                );
            }
        }
        if let Some(ref wps) = rv.water_polygons {
            for wp in wps {
                if wp.outer_ring.len() < 6 {
                    continue;
                }
                let outer = YStripRing::from_f32_flat(&wp.outer_ring[..]);
                if outer.is_empty() {
                    continue;
                }
                let islands = wp
                    .islands
                    .iter()
                    .filter(|r| r.len() >= 6)
                    .map(|r| YStripRing::from_f32_flat(&r[..]))
                    .filter(|ys| !ys.is_empty())
                    .collect();
                let pidx = polys.len() as u32;
                collect_covered_grid_cells_f32(
                    &wp.outer_ring[..],
                    &outer,
                    min_lon,
                    min_lat,
                    inv_dx,
                    inv_dy,
                    GRID_RES,
                    GRID_RES,
                    &mut covered_scratch,
                );
                for &ci in &covered_scratch {
                    poly_counts[ci] += 1;
                    poly_pairs.push((ci as u32, pidx));
                }
                polys.push(IndexedPoly { river_id: rv.id, outer, islands });
            }
        }
    }

    let mut seg_offsets = vec![0u32; n_cells + 1];
    let mut poly_offsets = vec![0u32; n_cells + 1];
    let mut has_hydro_cell = vec![0u8; n_cells];
    for ci in 0..n_cells {
        let sc = seg_counts[ci];
        let pc = poly_counts[ci];
        seg_offsets[ci + 1] = seg_offsets[ci] + sc;
        poly_offsets[ci + 1] = poly_offsets[ci] + pc;
        if sc != 0 || pc != 0 {
            has_hydro_cell[ci] = 1;
        }
    }

    let mut seg_cursor = seg_offsets[..n_cells].to_vec();
    let mut seg_indices = vec![0u32; seg_offsets[n_cells] as usize];
    for (si, &(x0, x1, y0, y1)) in seg_ranges.iter().enumerate() {
        let idx = si as u32;
        for gy in y0 as usize..=y1 as usize {
            let row = gy * GRID_RES;
            for gx in x0 as usize..=x1 as usize {
                let ci = row + gx;
                let pos = seg_cursor[ci] as usize;
                seg_indices[pos] = idx;
                seg_cursor[ci] = (pos + 1) as u32;
            }
        }
    }

    let mut poly_cursor = poly_offsets[..n_cells].to_vec();
    let mut poly_indices = vec![0u32; poly_offsets[n_cells] as usize];
    for (ci, pidx) in poly_pairs {
        let c = ci as usize;
        let pos = poly_cursor[c] as usize;
        poly_indices[pos] = pidx;
        poly_cursor[c] = (pos + 1) as u32;
    }

    let mut waterfalls = Vec::new();
    if let Some(ref wfs) = state.waterfalls {
        for wf in wfs {
            waterfalls.push(IndexedWaterfall {
                lon: wf.lon,
                lat: wf.lat,
                excl_m: (wf.width_meters * 2.5).max(350.0),
            });
        }
    }

    RiverCrossingIndex {
        stamp,
        min_lon,
        min_lat,
        inv_dx,
        inv_dy,
        m_per_deg_lat,
        segs,
        seg_offsets,
        seg_indices,
        polys,
        poly_offsets,
        poly_indices,
        has_hydro_cell,
        waterfalls,
        half_edge_hydro: OnceLock::new(),
    }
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
        let cos_lat = det_cos(mid_lat * DEG_TO_RAD).max(0.15);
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
