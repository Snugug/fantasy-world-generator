//! Fast Rust/WASM screen-space 8×8 px `u64` bitmask label collision (`LabelCullGrid`),
//! per-layer world symbol bucketing, and compact visible-symbol picking snapshots (`DrawnSymbolBox`).

use fmg_worldgen::bakeoff_world_gpu::{GpuLabelRecord, StudioLayerId};
use web_sys::{WebGl2RenderingContext as GL, WebGlBuffer};

use crate::bakeoff_runtime::{lon_lat_to_mercator, mercator_to_lon_lat, CameraState};

use super::gl_helpers::u32_slice_as_bytes;

pub const LABEL_CELL_PX: f64 = 4.0;
/// Number of `f32` values packed per surviving symbol in `visible_symbols_snapshot()`.
pub const DRAWN_SYMBOL_STRIDE: usize = 12;
/// Number of world-level symbol layers sharing `WorldGpuLabels`.
pub const WORLD_SYMBOL_LAYER_COUNT: usize = 9;

/// Surviving drawn symbol record packed into `visible_symbols_snapshot()` (12 `f32` per entry).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DrawnSymbolBox {
    pub left_css: f32,
    pub top_css: f32,
    pub right_css: f32,
    pub bottom_css: f32,
    pub anchor_x_css: f32,
    pub anchor_y_css: f32,
    pub lon: f32,
    pub lat: f32,
    pub category: u32,
    pub layer_id: u32,
    pub entity_id: u32,
    pub symbol_kind: u32,
}

/// Maps one of the 9 world symbol `StudioLayerId`s to its bucket index (`0..9`).
#[inline]
pub const fn world_symbol_bucket(layer_id: u32) -> Option<usize> {
    match layer_id {
        x if x == StudioLayerId::MunicipalityLabels as u32 => Some(0),
        x if x == StudioLayerId::ProvinceLabels as u32 => Some(1),
        x if x == StudioLayerId::NaturalLandmarks as u32 => Some(2),
        x if x == StudioLayerId::Volcanoes as u32 => Some(3),
        x if x == StudioLayerId::WaterfallLabels as u32 => Some(4),
        x if x == StudioLayerId::CountryLabels as u32 => Some(5),
        x if x == StudioLayerId::CityLabels as u32 => Some(6),
        x if x == StudioLayerId::MinesQuarries as u32 => Some(7),
        x if x == StudioLayerId::RuralSites as u32 => Some(8),
        _ => None,
    }
}

#[inline]
fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Exact zoom scale factor matching `SYMBOL_VS` (`symbol-default-fragment-glsl.ts`).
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

#[inline]
const fn layer_min_zoom(layer_id: u32) -> f32 {
    match layer_id {
        x if x == StudioLayerId::MunicipalityLabels as u32 => 6.0,
        x if x == StudioLayerId::ProvinceLabels as u32 => 4.0,
        x if x == StudioLayerId::WaterfallLabels as u32 => 5.5,
        x if x == StudioLayerId::CityMicroLabels as u32 => 14.0,
        _ => 0.0,
    }
}

/// Exact category + layer zoom visibility matching `SYMBOL_FS` across all 10 symbol layers.
#[inline]
pub fn label_zoom_visible(rec: &GpuLabelRecord, zoom: f32) -> bool {
    if zoom < rec.min_zoom || zoom > rec.max_zoom || zoom < layer_min_zoom(rec.layer_id) {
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
        30..=39 => true,
        40..=45 => (6.5..14.0).contains(&zoom),
        50..=59 => zoom < 14.0,
        60..=63 => zoom >= 4.0,
        70..=73 => true,
        _ => true,
    }
}

/// Computes the CSS-pixel bounding box `[x0, y0, x1, y1]` of a `GpuLabelRecord` around `(sx, sy)`.
/// Point-feature text runs (`city`, `volcano`, `rural/mine`, `natural/waterfall`) sit cleanly above
/// their SDF marker (`baseline_y = -(half_icon + 3.6)`), preventing self-collision with their icon.
#[inline]
pub fn label_screen_box(rec: &GpuLabelRecord, sx: f64, sy: f64, zoom: f32) -> [f64; 4] {
    let sc = f64::from(label_zoom_scale(rec.category, zoom));
    let hw = f64::from(rec.half_w_px) * sc;
    let hh = f64::from(rec.half_h_px) * sc;
    let half_icon: Option<f64> = match rec.category {
        4 => Some(7.0),
        3 => Some(6.6),
        2 => Some(6.25),
        1 => Some(6.0),
        30..=31 | 60..=63 => Some(6.4),
        40..=45 => Some(6.5),
        _ => None,
    };
    if let Some(hi) = half_icon {
        let top = sy - (hi + 3.6 + f64::from(rec.half_h_px) * 1.45) * sc;
        let bot = sy - (hi + 1.8) * sc;
        [sx - hw, top, sx + hw, bot]
    } else {
        [sx - hw, sy - hh, sx + hw, sy + hh]
    }
}

/// Fast reusable 8×8 px `u64` occupancy bitmask grid + surviving drawn symbol snapshot buffer.
#[derive(Default)]
pub struct LabelCullGrid {
    cols: usize,
    rows: usize,
    bits: Vec<u64>,
    drawn_symbols: Vec<DrawnSymbolBox>,
}

impl LabelCullGrid {
    pub fn reset(&mut self, viewport_w: f64, viewport_h: f64) {
        self.cols = ((viewport_w.max(1.0)) / LABEL_CELL_PX).ceil() as usize;
        self.rows = ((viewport_h.max(1.0)) / LABEL_CELL_PX).ceil() as usize;
        let words = (self.cols * self.rows).div_ceil(64).max(1);
        self.bits.resize(words, 0);
        self.bits.fill(0);
    }

    /// Clears the surviving visible-symbol picking snapshot at the start of a frame.
    #[inline]
    pub fn clear_drawn(&mut self) {
        self.drawn_symbols.clear();
    }

    #[inline]
    pub fn drawn_symbols(&self) -> &[DrawnSymbolBox] {
        &self.drawn_symbols
    }

    /// Packs all surviving drawn symbols as `[left, top, right, bottom, ax, ay, lon, lat, cat, layer_id, entity_id, symbol_kind]` (12 `f32`/entry).
    pub fn pack_drawn_symbols_f32(&self) -> Vec<f32> {
        let mut out = Vec::with_capacity(self.drawn_symbols.len() * DRAWN_SYMBOL_STRIDE);
        for s in &self.drawn_symbols {
            out.extend_from_slice(&[
                s.left_css, s.top_css, s.right_css, s.bottom_css,
                s.anchor_x_css, s.anchor_y_css, s.lon, s.lat,
                s.category as f32, s.layer_id as f32, s.entity_id as f32, s.symbol_kind as f32,
            ]);
        }
        out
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

    fn record_drawn(&mut self, rec: &GpuLabelRecord, rect: [f64; 4], sx: f64, sy: f64) {
        let [lon, lat] = mercator_to_lon_lat(f64::from(rec.anchor_nx), f64::from(rec.anchor_ny));
        self.drawn_symbols.push(DrawnSymbolBox {
            left_css: rect[0] as f32,
            top_css: rect[1] as f32,
            right_css: rect[2] as f32,
            bottom_css: rect[3] as f32,
            anchor_x_css: sx as f32,
            anchor_y_css: sy as f32,
            lon: lon as f32,
            lat: lat as f32,
            category: rec.category,
            layer_id: rec.layer_id,
            entity_id: rec.entity_id,
            symbol_kind: rec.symbol_kind,
        });
    }

    /// Filters `records` against `visibility_mask` & `cam`, appending winning indices into `out_indices`
    /// and recording surviving `DrawnSymbolBox`es for synchronous main-thread picking.
    pub fn cull_into(
        &mut self,
        cam: &CameraState,
        visibility_mask: u64,
        records: &[GpuLabelRecord],
        src_indices: &[u32],
        out_indices: &mut Vec<u32>,
    ) -> usize {
        if records.is_empty() || src_indices.is_empty() {
            return 0;
        }
        let [cx, cy] = lon_lat_to_mercator(cam.center_lon, cam.center_lat);
        let (wp, vp_w, vp_h) = (cam.world_pixels(), cam.width_px.max(1.0), cam.height_px.max(1.0));
        let (half_w, half_h, z) = (vp_w * 0.5, vp_h * 0.5, cam.zoom as f32);
        let mut accepted = 0usize;

        for rec in records {
            if rec.index_count == 0
                || rec.layer_id >= 64
                || (visibility_mask & (1u64 << rec.layer_id)) == 0
                || !label_zoom_visible(rec, z)
            {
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
                    self.record_drawn(rec, rect, sx, sy);
                    accepted += 1;
                }
            }
        }
        accepted
    }

    /// Global descending-priority collision across all 9 world symbol layers, bucketing winning
    /// glyph indices per `StudioLayerId` so each layer draws with its exact theme color/opacity.
    pub fn cull_world_into(
        &mut self,
        cam: &CameraState,
        visibility_mask: u64,
        records: &[GpuLabelRecord],
        src_indices: &[u32],
        out_buckets: &mut [Vec<u32>; WORLD_SYMBOL_LAYER_COUNT],
    ) -> usize {
        if records.is_empty() || src_indices.is_empty() {
            return 0;
        }
        let [cx, cy] = lon_lat_to_mercator(cam.center_lon, cam.center_lat);
        let (wp, vp_w, vp_h) = (cam.world_pixels(), cam.width_px.max(1.0), cam.height_px.max(1.0));
        let (half_w, half_h, z) = (vp_w * 0.5, vp_h * 0.5, cam.zoom as f32);
        let mut accepted = 0usize;

        for rec in records {
            let Some(bucket) = world_symbol_bucket(rec.layer_id) else { continue };
            if rec.index_count == 0
                || (visibility_mask & (1u64 << rec.layer_id)) == 0
                || !label_zoom_visible(rec, z)
            {
                continue;
            }
            let sx = (f64::from(rec.anchor_nx) - cx) * wp + half_w;
            let sy = (f64::from(rec.anchor_ny) - cy) * wp + half_h;
            let rect = label_screen_box(rec, sx, sy, z);
            if self.try_claim(rect, vp_w, vp_h) {
                let start = rec.first_index as usize;
                let end = (start + rec.index_count as usize).min(src_indices.len());
                if start < end {
                    out_buckets[bucket].extend_from_slice(&src_indices[start..end]);
                    self.record_drawn(rec, rect, sx, sy);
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
