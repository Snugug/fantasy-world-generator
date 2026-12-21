//! GPU ward / selection highlight ring (`HighlightRingGpu`, `build_highlight_ring_geometry`).
//!
//! Triangulates the fill ring ONCE via `fmg_worldgen::polygon_fill::fill_polygons` and packs a
//! closed-loop `64 B/seg` mitered outline in RTC coordinates (`WORLD_CHUNK_SCALE`), rendering
//! fill (`[0.831, 0.706, 0.459, 0.12]`), dark casing (`5 px`, `[0.071, 0.086, 0.114, 0.85]`), and
//! brass outline (`3 px`, `[0.88, 0.75, 0.48, 0.98]`) via existing `Polygon` + `LinePull` shaders
//! immediately before the first symbol layer (above buildings/details, below all labels).

use fmg_worldgen::bakeoff_world_gpu::WORLD_CHUNK_SCALE;
use fmg_worldgen::polygon_fill::fill_polygons;
use web_sys::WebGl2RenderingContext as GL;

use crate::bakeoff_runtime::lon_lat_to_mercator;

use super::world_gpu::{GpuLineBuf, GpuPolyMesh};

pub const HIGHLIGHT_FILL_COLOR: [f32; 4] = [0.831, 0.706, 0.459, 0.12];
pub const HIGHLIGHT_CASING_COLOR: [f32; 4] = [0.071, 0.086, 0.114, 0.85];
pub const HIGHLIGHT_LINE_COLOR: [f32; 4] = [0.88, 0.75, 0.48, 0.98];
pub const HIGHLIGHT_CASING_WIDTH_PX: f32 = 5.0;
pub const HIGHLIGHT_LINE_WIDTH_PX: f32 = 3.0;
const HIGHLIGHT_MAX_MITER: f32 = 2.4;

/// CPU-side RTC geometry for a highlight ring (unit-testable without a WebGL context).
#[derive(Clone, Debug)]
pub struct HighlightRingGeometry {
    pub origin_nx: f64,
    pub origin_ny: f64,
    pub fill_vertices: Vec<f32>,
    pub fill_indices: Vec<u32>,
    pub stroke_segments: Vec<f32>,
}

/// Converts a flat `[lon0, lat0, lon1, lat1, ...]` polygon ring into RTC fill + closed mitered
/// `64 B/seg` stroke buffers. Returns `None` if fewer than 3 distinct finite vertices are provided.
pub fn build_highlight_ring_geometry(lon_lat_flat: &[f64]) -> Option<HighlightRingGeometry> {
    if lon_lat_flat.len() < 6 {
        return None;
    }
    let mut merc_pts: Vec<[f64; 2]> = Vec::with_capacity(lon_lat_flat.len() / 2);
    for pair in lon_lat_flat.as_chunks::<2>().0 {
        if !pair[0].is_finite() || !pair[1].is_finite() {
            return None;
        }
        merc_pts.push(lon_lat_to_mercator(pair[0], pair[1]));
    }
    if merc_pts.len() >= 2 {
        let first = merc_pts[0];
        let last = *merc_pts.last().unwrap();
        if (last[0] - first[0]).hypot(last[1] - first[1]) < 1e-11 {
            merc_pts.pop();
        }
    }
    let n = merc_pts.len();
    if n < 3 {
        return None;
    }

    let inv_n = 1.0 / n as f64;
    let origin_nx = merc_pts.iter().map(|p| p[0]).sum::<f64>() * inv_n;
    let origin_ny = merc_pts.iter().map(|p| p[1]).sum::<f64>() * inv_n;

    let mut flat_rtc = Vec::with_capacity(n * 2);
    let mut fill_vertices = Vec::with_capacity(n * 6);
    let mut rtc_f32: Vec<[f32; 2]> = Vec::with_capacity(n);
    for &[nx, ny] in &merc_pts {
        let rx = (nx - origin_nx) * WORLD_CHUNK_SCALE;
        let ry = (ny - origin_ny) * WORLD_CHUNK_SCALE;
        flat_rtc.push(rx);
        flat_rtc.push(ry);
        fill_vertices.extend_from_slice(&[rx as f32, ry as f32, 0.0, 0.0, 0.0, 0.0]);
        rtc_f32.push([rx as f32, ry as f32]);
    }

    let fill_indices = fill_polygons(&flat_rtc, &[n as u32], &[1]);
    let stroke_segments = pack_closed_ring_segments(&rtc_f32);

    Some(HighlightRingGeometry {
        origin_nx,
        origin_ny,
        fill_vertices,
        fill_indices,
        stroke_segments,
    })
}

fn pack_closed_ring_segments(pts: &[[f32; 2]]) -> Vec<f32> {
    let n = pts.len();
    let mut out = Vec::with_capacity(n * 16);
    let mut dist = 0.0_f32;
    for i in 0..n {
        let p0 = pts[i];
        let p1 = pts[(i + 1) % n];
        let prev = pts[(i + n - 1) % n];
        let next = pts[(i + 2) % n];
        let seg_len = (p1[0] - p0[0]).hypot(p1[1] - p0[1]);
        if seg_len <= 1e-6 {
            continue;
        }
        let d0 = dist;
        dist += seg_len;
        // Flags = 3.0 (both prev and next miters enabled for seamless closed ring).
        out.extend_from_slice(&[
            p0[0], p0[1], p1[0], p1[1],
            d0, dist, 0.0, 0.0,
            0.0, 0.0, prev[0], prev[1],
            next[0], next[1], 3.0, HIGHLIGHT_MAX_MITER,
        ]);
    }
    out
}

/// Dynamic GPU highlight ring state owned by `BakeoffWebGl2GpuEngine`.
#[derive(Default)]
pub struct HighlightRingGpu {
    pub origin_nx: f64,
    pub origin_ny: f64,
    pub fill: Option<GpuPolyMesh>,
    pub stroke: Option<GpuLineBuf>,
    pub gpu_bytes: u64,
}

impl HighlightRingGpu {
    #[inline]
    pub fn is_active(&self) -> bool {
        self.fill.is_some() || self.stroke.is_some()
    }

    /// Replaces the current highlight ring; an empty slice (or `< 3` points) clears it.
    pub fn set(&mut self, gl: &GL, lon_lat_flat: &[f64]) {
        self.clear(gl);
        let Some(geom) = build_highlight_ring_geometry(lon_lat_flat) else { return };
        self.origin_nx = geom.origin_nx;
        self.origin_ny = geom.origin_ny;
        if !geom.fill_indices.is_empty() {
            if let Ok(mesh) = GpuPolyMesh::upload_slices(gl, &geom.fill_vertices, &geom.fill_indices) {
                self.gpu_bytes += mesh.gpu_bytes;
                self.fill = Some(mesh);
            }
        }
        if let Ok(Some(buf)) = GpuLineBuf::upload(gl, &geom.stroke_segments) {
            self.gpu_bytes += buf.gpu_bytes;
            self.stroke = Some(buf);
        }
    }

    pub fn clear(&mut self, gl: &GL) {
        if let Some(m) = self.fill.take() {
            m.dispose(gl);
        }
        if let Some(s) = self.stroke.take() {
            s.dispose(gl);
        }
        self.gpu_bytes = 0;
        self.origin_nx = 0.0;
        self.origin_ny = 0.0;
    }
}
