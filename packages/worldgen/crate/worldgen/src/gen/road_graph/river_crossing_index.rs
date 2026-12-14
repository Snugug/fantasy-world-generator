//! Spatial hydrographic index over all finalized rivers (main stems, secondary channels,
//! `water_polygons`, and `waterfalls`) used by land-route pathfinding, smoothing, and bridging.

use crate::core::WorldState;
use crate::gen::det_math::det_cos;
use crate::gen::hydrology::ring_spatial::{collect_covered_grid_cells_f32, YStripRing};
use crate::gen::spline::Point2D;
use std::cell::RefCell;
use std::rc::Rc;

const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;
pub(crate) const GRID_RES: usize = 128;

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
    pub(crate) seg_cells: Vec<Vec<u32>>,
    pub(crate) polys: Vec<IndexedPoly>,
    pub(crate) poly_cells: Vec<Vec<u32>>,
    pub(crate) has_hydro_cell: Vec<u8>,
    pub(crate) waterfalls: Vec<IndexedWaterfall>,
    pub(crate) half_edge_hydro: RefCell<Vec<Option<EdgeHydroCost>>>,
}

thread_local! {
    static LAST_HYDRO_IDX: RefCell<Option<Rc<RiverCrossingIndex>>> = const { RefCell::new(None) };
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

pub fn get_river_crossing_index(state: &WorldState) -> Rc<RiverCrossingIndex> {
    let st = stamp_of(state);
    if let Some(hit) = LAST_HYDRO_IDX.with(|c| c.borrow().as_ref().filter(|x| x.stamp == st).cloned()) {
        return hit;
    }
    let built = Rc::new(build_index(state, st));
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

    let mut segs: Vec<IndexedSeg> = Vec::new();
    let mut seg_cells: Vec<Vec<u32>> = vec![Vec::new(); GRID_RES * GRID_RES];
    let mut polys: Vec<IndexedPoly> = Vec::new();
    let mut poly_cells: Vec<Vec<u32>> = vec![Vec::new(); GRID_RES * GRID_RES];

    let insert_bb = |bb: [f64; 4], idx: u32, grid: &mut [Vec<u32>]| {
        let x0 = ((bb[0] - min_lon) * inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let x1 = ((bb[2] - min_lon) * inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let y0 = ((bb[1] - min_lat) * inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let y1 = ((bb[3] - min_lat) * inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        for gy in y0..=y1 {
            let row = gy * GRID_RES;
            for gx in x0..=x1 {
                grid[row + gx].push(idx);
            }
        }
    };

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
            let raw_bb = [
                a[0].min(b_pt[0]),
                a[1].min(b_pt[1]),
                a[0].max(b_pt[0]),
                a[1].max(b_pt[1]),
            ];
            let pad_lat = (w * 0.65 + 40.0) / m_per_deg_lat;
            let pad_lon = pad_lat / cos_lat;
            let padded_bb = [
                raw_bb[0] - pad_lon,
                raw_bb[1] - pad_lat,
                raw_bb[2] + pad_lon,
                raw_bb[3] + pad_lat,
            ];
            let idx = segs.len() as u32;
            segs.push(IndexedSeg { river_id, a, b: b_pt, bb: padded_bb, width_m: w, tangent });
            insert_bb(padded_bb, idx, &mut seg_cells);
        }
    };

    let mut covered_scratch = Vec::with_capacity(64);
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
                let idx = polys.len() as u32;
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
                    poly_cells[ci].push(idx);
                }
                polys.push(IndexedPoly { river_id: rv.id, outer, islands });
            }
        }
    }

    let mut has_hydro_cell = vec![0u8; GRID_RES * GRID_RES];
    for ci in 0..(GRID_RES * GRID_RES) {
        if !seg_cells[ci].is_empty() || !poly_cells[ci].is_empty() {
            has_hydro_cell[ci] = 1;
        }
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
        seg_cells,
        polys,
        poly_cells,
        has_hydro_cell,
        waterfalls,
        half_edge_hydro: RefCell::new(Vec::new()),
    }
}

impl RiverCrossingIndex {
    /// Exact AABB pre-filter against river segments (`width >= min_width_m`) and water polygons
    /// in the grid cells overlapping `(p0, p1)` padded by `pad_m`. Avoids running 256-probe loops
    /// on long segments that merely share a coarse grid cell with a distant river.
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
                for &si in &self.seg_cells[ci] {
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
                for &pi in &self.poly_cells[ci] {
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
