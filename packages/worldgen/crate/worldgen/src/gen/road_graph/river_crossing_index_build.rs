//! Construction of the `RiverCrossingIndex` grid from the finalized rivers.

use super::river_crossing_index::{IndexedPoly, IndexedSeg, IndexedWaterfall, RiverCrossingIndex, GRID_RES};
use super::get_route_spatial_cache::DEG_TO_RAD;
use crate::core::{RiverWaterPolygon, WorldState};
use crate::gen::hydrology::ring_spatial::{collect_covered_grid_cells_f32, YStripRing};
use crate::gen::spline::Point2D;
use std::sync::OnceLock;

/// The river segments and water polygons gathered so far, with the grid cells each covers.
struct HydroGridBuilder {
    min_lon: f64,
    min_lat: f64,
    inv_dx: f64,
    inv_dy: f64,
    m_per_deg_lat: f64,
    segs: Vec<IndexedSeg>,
    /// Segments per grid cell.
    seg_counts: Vec<u32>,
    /// The grid cells `(x0, x1, y0, y1)` each segment covers.
    seg_ranges: Vec<(u16, u16, u16, u16)>,
    polys: Vec<IndexedPoly>,
    /// `(grid cell, polygon)` for every cell a polygon covers.
    poly_pairs: Vec<(u32, u32)>,
    /// Polygons per grid cell.
    poly_counts: Vec<u32>,
    covered_scratch: Vec<usize>,
}

impl HydroGridBuilder {
    fn new(state: &WorldState) -> Self {
        let b = &state.meta.bounds;
        let span_lon = (b.max_lon - b.min_lon).max(1e-4);
        let span_lat = (b.max_lat - b.min_lat).max(1e-4);
        let n_cells = GRID_RES * GRID_RES;
        Self {
            min_lon: b.min_lon,
            min_lat: b.min_lat,
            inv_dx: GRID_RES as f64 / span_lon,
            inv_dy: GRID_RES as f64 / span_lat,
            m_per_deg_lat: std::f64::consts::PI * state.meta.planet_radius_meters / 180.0,
            segs: Vec::with_capacity(32_768),
            seg_counts: vec![0; n_cells],
            seg_ranges: Vec::with_capacity(32_768),
            polys: Vec::new(),
            poly_pairs: Vec::with_capacity(4096),
            poly_counts: vec![0; n_cells],
            covered_scratch: Vec::with_capacity(256),
        }
    }

    /// Adds every segment of a river or channel centerline, each with its width (given per
    /// vertex, else from its discharge), tangent and padded box.
    fn push_polyline(&mut self, river_id: u32, coords: &[f32], widths: Option<&[f32]>, disch: &[f32]) {
        let (min_lon, min_lat, inv_dx, inv_dy, m_per_deg_lat) = (self.min_lon, self.min_lat, self.inv_dx, self.inv_dy, self.m_per_deg_lat);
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
            let cos_lat = f64::cos((a[1] + b_pt[1]) * 0.5 * DEG_TO_RAD).max(0.15);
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
                    self.seg_counts[row + gx] += 1;
                }
            }
            self.segs.push(IndexedSeg { river_id, a, b: b_pt, bb: padded_bb, width_m: w, tangent });
            self.seg_ranges.push((x0 as u16, x1 as u16, y0 as u16, y1 as u16));
        }
    }

    /// Adds a river's water polygon (with its dry islands) to the grid cells it covers.
    fn push_water_polygon(&mut self, river_id: u32, wp: &RiverWaterPolygon) {
        if wp.outer_ring.len() < 6 {
            return;
        }
        let outer = YStripRing::from_f32_flat(&wp.outer_ring[..]);
        if outer.is_empty() {
            return;
        }
        let islands = wp
            .islands
            .iter()
            .filter(|r| r.len() >= 6)
            .map(|r| YStripRing::from_f32_flat(&r[..]))
            .filter(|ys| !ys.is_empty())
            .collect();
        let pidx = self.polys.len() as u32;
        collect_covered_grid_cells_f32(
            &wp.outer_ring[..],
            &outer,
            self.min_lon,
            self.min_lat,
            self.inv_dx,
            self.inv_dy,
            GRID_RES,
            GRID_RES,
            &mut self.covered_scratch,
        );
        for &ci in &self.covered_scratch {
            self.poly_counts[ci] += 1;
            self.poly_pairs.push((ci as u32, pidx));
        }
        self.polys.push(IndexedPoly { river_id, outer, islands });
    }

    /// Adds every river's centerline, channels and water polygons.
    fn push_rivers(&mut self, state: &WorldState) {
        for rv in &state.rivers {
            self.push_polyline(
                rv.id,
                &rv.coordinates[..],
                rv.width_meters_at_vertex.as_ref().map(|w| &w[..]),
                &rv.discharge_at_vertex[..],
            );
            if let Some(ref chs) = rv.channels {
                for ch in chs {
                    self.push_polyline(
                        rv.id,
                        &ch.coordinates[..],
                        Some(&ch.width_meters_at_vertex[..]),
                        &ch.discharge_at_vertex[..],
                    );
                }
            }
            if let Some(ref wps) = rv.water_polygons {
                for wp in wps {
                    self.push_water_polygon(rv.id, wp);
                }
            }
        }
    }

    /// The segments of each grid cell, in segment order, at the cell's run in `seg_offsets`.
    fn seg_indices(&self, seg_offsets: &[u32]) -> Vec<u32> {
        let n_cells = GRID_RES * GRID_RES;
        let mut seg_cursor = seg_offsets[..n_cells].to_vec();
        let mut seg_indices = vec![0u32; seg_offsets[n_cells] as usize];
        for (si, &(x0, x1, y0, y1)) in self.seg_ranges.iter().enumerate() {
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
        seg_indices
    }

    /// The polygons of each grid cell, in the order added, at the cell's run in `poly_offsets`.
    fn poly_indices(&self, poly_offsets: &[u32]) -> Vec<u32> {
        let n_cells = GRID_RES * GRID_RES;
        let mut poly_cursor = poly_offsets[..n_cells].to_vec();
        let mut poly_indices = vec![0u32; poly_offsets[n_cells] as usize];
        for &(ci, pidx) in &self.poly_pairs {
            let c = ci as usize;
            let pos = poly_cursor[c] as usize;
            poly_indices[pos] = pidx;
            poly_cursor[c] = (pos + 1) as u32;
        }
        poly_indices
    }
}

/// Each waterfall with the radius roads keep clear of it.
fn indexed_waterfalls(state: &WorldState) -> Vec<IndexedWaterfall> {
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
    waterfalls
}

/// Builds the index of the state's rivers, stamped with `stamp`.
pub(super) fn build_index(state: &WorldState, stamp: [usize; 10]) -> RiverCrossingIndex {
    let n_cells = GRID_RES * GRID_RES;
    let mut grid = HydroGridBuilder::new(state);
    grid.push_rivers(state);

    let mut seg_offsets = vec![0u32; n_cells + 1];
    let mut poly_offsets = vec![0u32; n_cells + 1];
    let mut has_hydro_cell = vec![0u8; n_cells];
    for ci in 0..n_cells {
        let sc = grid.seg_counts[ci];
        let pc = grid.poly_counts[ci];
        seg_offsets[ci + 1] = seg_offsets[ci] + sc;
        poly_offsets[ci + 1] = poly_offsets[ci] + pc;
        if sc != 0 || pc != 0 {
            has_hydro_cell[ci] = 1;
        }
    }
    let seg_indices = grid.seg_indices(&seg_offsets);
    let poly_indices = grid.poly_indices(&poly_offsets);

    RiverCrossingIndex {
        stamp,
        min_lon: grid.min_lon,
        min_lat: grid.min_lat,
        inv_dx: grid.inv_dx,
        inv_dy: grid.inv_dy,
        m_per_deg_lat: grid.m_per_deg_lat,
        segs: grid.segs,
        seg_offsets,
        seg_indices,
        polys: grid.polys,
        poly_offsets,
        poly_indices,
        has_hydro_cell,
        waterfalls: indexed_waterfalls(state),
        half_edge_hydro: OnceLock::new(),
    }
}
