//! Fast Rust/WASM screen-space 8×8 px `u64` bitmask label collision (`LabelCullGrid`).
//!
//! Filters upload-once `WorldGpuLabels` and visible cities' `micro_labels` in descending priority
//! order, producing compact `Vec<u32>` visible glyph index lists uploaded into a single streaming
//! `ELEMENT_ARRAY_BUFFER` (`STREAM_DRAW`) per frame.

use fmg_worldgen::bakeoff_world_gpu::GpuLabelRecord;
use web_sys::{WebGl2RenderingContext as GL, WebGlBuffer};

use crate::bakeoff_runtime::{lon_lat_to_mercator, CameraState};
use crate::bakeoff_webgl2::gpu_tile::u32_slice_as_bytes;

pub const LABEL_CELL_PX: f64 = 8.0;

#[inline]
fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Exact zoom scale factor matching `symbol.wgsl` and `SYMBOL_VS`.
#[inline]
pub fn label_zoom_scale(cat: u32, zoom: f32) -> f32 {
    let mix = |a: f32, b: f32, t: f32| a + (b - a) * t;
    match cat {
        5 => mix(1.0, 1.38, smoothstep(3.5, 8.0, zoom)),
        6 => mix(1.0, 1.34, smoothstep(4.0, 10.0, zoom)),
        7 => mix(1.0, 1.34, smoothstep(5.5, 12.0, zoom)),
        20..=29 => mix(1.0, 1.38, smoothstep(13.5, 18.0, zoom)),
        _ => mix(1.0, 1.48, smoothstep(4.0, 12.0, zoom)),
    }
}

/// Exact category zoom visibility matching `symbol.wgsl` / `compute_cull_labels.wgsl`.
#[inline]
pub fn label_zoom_visible(rec: &GpuLabelRecord, zoom: f32) -> bool {
    if zoom < rec.min_zoom || zoom > rec.max_zoom {
        return false;
    }
    match rec.category {
        1..=4 => zoom < 14.5,
        5 => true,
        6 => (4.8..12.5).contains(&zoom),
        7 => (5.8..13.5).contains(&zoom),
        11..=14 => zoom < 11.0,
        20 => zoom >= 14.0,
        21..=29 => zoom >= 15.0,
        _ => true,
    }
}

/// Computes the CSS-pixel bounding box `[x0, y0, x1, y1]` of a `GpuLabelRecord` around `(sx, sy)`.
/// City names (`cat 1..=4`) are shifted cleanly above their rank icon (`baseline_y = -(half_icon + 3.6)`),
/// preventing self-collision with their own city marker while still colliding against neighbors.
#[inline]
pub fn label_screen_box(rec: &GpuLabelRecord, sx: f64, sy: f64, zoom: f32) -> [f64; 4] {
    let sc = f64::from(label_zoom_scale(rec.category, zoom));
    let hw = f64::from(rec.half_w_px) * sc;
    let hh = f64::from(rec.half_h_px) * sc;
    if (1..=4).contains(&rec.category) {
        let half_icon = match rec.category {
            4 => 7.0,
            3 => 6.6,
            2 => 6.25,
            _ => 6.0,
        };
        let top = sy - (half_icon + 3.6 + f64::from(rec.half_h_px) * 1.45) * sc;
        let bot = sy - (half_icon + 1.8) * sc;
        [sx - hw, top, sx + hw, bot]
    } else {
        [sx - hw, sy - hh, sx + hw, sy + hh]
    }
}

/// Fast reusable 8×8 px `u64` occupancy bitmask grid (zero per-frame heap allocations).
#[derive(Default)]
pub struct LabelCullGrid {
    cols: usize,
    rows: usize,
    bits: Vec<u64>,
}

impl LabelCullGrid {
    pub fn reset(&mut self, viewport_w: f64, viewport_h: f64) {
        self.cols = ((viewport_w.max(1.0)) / LABEL_CELL_PX).ceil() as usize;
        self.rows = ((viewport_h.max(1.0)) / LABEL_CELL_PX).ceil() as usize;
        let words = (self.cols * self.rows).div_ceil(64).max(1);
        self.bits.resize(words, 0);
        self.bits.fill(0);
    }

    /// Tests whether `[x0, y0, x1, y1]` overlaps any occupied cell; if free, claims it and returns `true`.
    pub fn try_claim(&mut self, rect: [f64; 4], viewport_w: f64, viewport_h: f64) -> bool {
        let [x0, y0, x1, y1] = rect;
        if x1 < 0.0 || x0 > viewport_w || y1 < 0.0 || y0 > viewport_h || self.cols == 0 || self.rows == 0 {
            return false;
        }
        let max_cx = (self.cols - 1) as isize;
        let max_cy = (self.rows - 1) as isize;
        let cx0 = ((x0 / LABEL_CELL_PX).floor() as isize).clamp(0, max_cx) as usize;
        let cy0 = ((y0 / LABEL_CELL_PX).floor() as isize).clamp(0, max_cy) as usize;
        let cx1 = ((x1 / LABEL_CELL_PX).floor() as isize).clamp(0, max_cx) as usize;
        let cy1 = ((y1 / LABEL_CELL_PX).floor() as isize).clamp(0, max_cy) as usize;

        for cy in cy0..=cy1 {
            let row = cy * self.cols;
            for cx in cx0..=cx1 {
                let bit = row + cx;
                if (self.bits[bit >> 6] & (1u64 << (bit & 63))) != 0 {
                    return false;
                }
            }
        }
        for cy in cy0..=cy1 {
            let row = cy * self.cols;
            for cx in cx0..=cx1 {
                let bit = row + cx;
                self.bits[bit >> 6] |= 1u64 << (bit & 63);
            }
        }
        true
    }

    /// Filters `records` (sorted descending by priority) against `cam` and appends winning
    /// triangle indices from `src_indices` into `out_indices`.
    pub fn cull_into(
        &mut self,
        cam: &CameraState,
        records: &[GpuLabelRecord],
        src_indices: &[u32],
        out_indices: &mut Vec<u32>,
    ) -> usize {
        if records.is_empty() || src_indices.is_empty() {
            return 0;
        }
        let [cx, cy] = lon_lat_to_mercator(cam.center_lon, cam.center_lat);
        let wp = cam.world_pixels();
        let vp_w = cam.width_px.max(1.0);
        let vp_h = cam.height_px.max(1.0);
        let half_w = vp_w * 0.5;
        let half_h = vp_h * 0.5;
        let z = cam.zoom as f32;
        let mut accepted = 0usize;

        for rec in records {
            if rec.index_count == 0 || !label_zoom_visible(rec, z) {
                continue;
            }
            let sx = (f64::from(rec.anchor_nx) - cx) * wp + half_w;
            let sy = (f64::from(rec.anchor_ny) - cy) * wp + half_h;
            let rect = label_screen_box(rec, sx, sy, z);
            if self.try_claim(rect, vp_w, vp_h) {
                let start = rec.first_index as usize;
                let end = (start + rec.index_count as usize).min(src_indices.len());
                if start < end {
                    out_indices.extend_from_slice(&src_indices[start..end]);
                    accepted += 1;
                }
            }
        }
        accepted
    }
}

/// Uploads a compact visible glyph index slice into a streaming `ELEMENT_ARRAY_BUFFER`.
pub fn upload_visible_label_indices(gl: &GL, ebo: &WebGlBuffer, indices: &[u32]) {
    if indices.is_empty() {
        return;
    }
    gl.bind_buffer(GL::ELEMENT_ARRAY_BUFFER, Some(ebo));
    gl.buffer_data_with_u8_array(
        GL::ELEMENT_ARRAY_BUFFER,
        u32_slice_as_bytes(indices),
        GL::STREAM_DRAW,
    );
}
