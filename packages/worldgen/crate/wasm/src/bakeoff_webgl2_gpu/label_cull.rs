//! Exact floating-point quantized-zoom (`z_q = floor(zoom)`) world-pixel label layout cache
//! (`LabelCullGrid`), per-layer world symbol bucketing, and compact visible-symbol picking
//! snapshots (`DrawnSymbolBox`).

use fmg_worldgen::bakeoff_world_gpu::{
    point_layer_rank, settlement_zoom_scale, solve_world_label_layout, BoxHashGrid, GpuLabelRecord,
    SolvedWorldLayout, TILE_CSS_PX,
};
use web_sys::{WebGl2RenderingContext as GL, WebGlBuffer};

use crate::bakeoff_runtime::{lon_lat_to_mercator, mercator_to_lon_lat, CameraState};

use super::gl_helpers::u32_slice_as_bytes;
use super::label_layout::{cache_key_for, drawn_symbol_box_off, LayoutCacheKey};

pub use super::label_layout::{
    label_screen_box, label_zoom_scale, label_zoom_visible, world_symbol_bucket, DrawnSymbolBox,
    DRAWN_SYMBOL_STRIDE, WORLD_SYMBOL_LAYER_COUNT,
};

/// Quantized-zoom world-pixel label collision cache, exact `f64` micro-label collision grid,
/// and surviving drawn symbol snapshot buffer.
#[derive(Default)]
pub struct LabelCullGrid {
    world_cache_key: Option<LayoutCacheKey>,
    world_layout: SolvedWorldLayout,
    world_point_boxes_q: Vec<[f64; 4]>,
    world_ran_this_frame: bool,
    pending_seed_world: bool,
    micro_grid: BoxHashGrid,
    drawn_symbols: Vec<DrawnSymbolBox>,
}

impl LabelCullGrid {
    /// Resets the per-frame micro-label collision grid while preserving the quantized-zoom world
    /// layout cache across pan & fractional-zoom frames.
    pub fn reset(&mut self, _viewport_w: f64, _viewport_h: f64) {
        self.micro_grid.clear();
        self.pending_seed_world = self.world_ran_this_frame;
    }

    /// Clears the surviving visible-symbol picking snapshot at the start of a frame.
    #[inline]
    pub fn clear_drawn(&mut self) {
        self.drawn_symbols.clear();
        self.world_point_boxes_q.clear();
        self.world_ran_this_frame = false;
        self.pending_seed_world = false;
    }

    /// Explicitly seeds `micro_grid` with the surviving world point-layer boxes from the current
    /// frame (useful when integrating custom multi-pass culling flows).
    pub fn seed_world_occupancy(&mut self) {
        for &b in &self.world_point_boxes_q {
            self.micro_grid.insert(b);
        }
        self.pending_seed_world = false;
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

    /// Exact floating-point AABB occupancy test on `micro_grid` (rejects off-viewport rects).
    pub fn try_claim(&mut self, rect: [f64; 4], viewport_w: f64, viewport_h: f64) -> bool {
        let [x0, y0, x1, y1] = rect;
        if x1 < 0.0 || x0 > viewport_w || y1 < 0.0 || y0 > viewport_h {
            return false;
        }
        if self.micro_grid.collides(rect) {
            return false;
        }
        self.micro_grid.insert(rect);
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

    /// Exact world-pixel collision at quantized integer zoom `z_q = floor(cam.zoom)` for city
    /// micro-labels (`CityMicroLabels`), automatically respecting visible world point labels at
    /// `z = 14.0..14.5` so micro-labels never collide with world city names or flicker on pan.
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
        if self.pending_seed_world {
            self.seed_world_occupancy();
        }
        let [cx, cy] = lon_lat_to_mercator(cam.center_lon, cam.center_lat);
        let (wp, vp_w, vp_h) = (cam.world_pixels(), cam.width_px.max(1.0), cam.height_px.max(1.0));
        let (half_w, half_h, z) = (vp_w * 0.5, vp_h * 0.5, cam.zoom as f32);
        let z_q = cam.zoom.floor().clamp(0.0, 22.0) as i32;
        let world_px_q = TILE_CSS_PX * 2.0_f64.powi(z_q);
        let mut accepted = 0usize;

        for rec in records {
            if rec.index_count == 0
                || rec.layer_id >= 64
                || (visibility_mask & (1u64 << rec.layer_id)) == 0
                || !label_zoom_visible(rec, z)
            {
                continue;
            }
            let wx = f64::from(rec.anchor_nx) * world_px_q;
            let wy = f64::from(rec.anchor_ny) * world_px_q;
            let (hw, hh) = (f64::from(rec.half_w_px), f64::from(rec.half_h_px));
            let box_w = [wx - hw, wy - hh, wx + hw, wy + hh];
            if self.micro_grid.collides(box_w) {
                continue;
            }
            self.micro_grid.insert(box_w);

            let sx = (f64::from(rec.anchor_nx) - cx) * wp + half_w;
            let sy = (f64::from(rec.anchor_ny) - cy) * wp + half_h;
            let rect = label_screen_box(rec, sx, sy, z);
            if rect[2] < 0.0 || rect[0] > vp_w || rect[3] < 0.0 || rect[1] > vp_h {
                continue;
            }
            let start = rec.first_index as usize;
            let end = (start + rec.index_count as usize).min(src_indices.len());
            if start < end {
                out_indices.extend_from_slice(&src_indices[start..end]);
                self.record_drawn(rec, rect, sx, sy);
                accepted += 1;
            }
        }
        accepted
    }

    /// Cached quantized-zoom (`z_q = floor(cam.zoom)`) global cartographic layout across all 9
    /// world symbol layers, filtering the cached accepted symbols against the viewport frustum
    /// and emitting winning placement glyph indices + picking snapshots.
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
        let z_q = cam.zoom.floor().clamp(0.0, 22.0) as i32;
        let key = cache_key_for(z_q, visibility_mask, records);
        if self.world_cache_key != Some(key) {
            self.world_layout = solve_world_label_layout(records, z_q, visibility_mask);
            self.world_cache_key = Some(key);
        }

        let [cx, cy] = lon_lat_to_mercator(cam.center_lon, cam.center_lat);
        let (wp, vp_w, vp_h) = (cam.world_pixels(), cam.width_px.max(1.0), cam.height_px.max(1.0));
        let (half_w, half_h, z) = (vp_w * 0.5, vp_h * 0.5, cam.zoom as f32);
        let world_px_q = TILE_CSS_PX * 2.0_f64.powi(z_q);
        let zoom_grow_q = settlement_zoom_scale(f64::from(z_q));
        let record_world_occ = z >= 14.0;
        self.world_point_boxes_q.clear();
        self.world_ran_this_frame = true;

        let mut accepted = 0usize;
        let placed_len = self.world_layout.placed.len();
        for pi in 0..placed_len {
            let p = self.world_layout.placed[pi];
            let rec = &records[p.rec_idx as usize];
            let Some(bucket) = world_symbol_bucket(rec.layer_id) else { continue };
            if !label_zoom_visible(rec, z) {
                continue;
            }
            if record_world_occ && point_layer_rank(rec.layer_id).is_some() {
                let wx = f64::from(rec.anchor_nx) * world_px_q;
                let wy = f64::from(rec.anchor_ny) * world_px_q;
                self.world_point_boxes_q.push([
                    wx + f64::from(p.box_off[0]) * zoom_grow_q,
                    wy + f64::from(p.box_off[1]) * zoom_grow_q,
                    wx + f64::from(p.box_off[2]) * zoom_grow_q,
                    wy + f64::from(p.box_off[3]) * zoom_grow_q,
                ]);
            }
            let sx = (f64::from(rec.anchor_nx) - cx) * wp + half_w;
            let sy = (f64::from(rec.anchor_ny) - cy) * wp + half_h;
            let sc = f64::from(label_zoom_scale(rec.category, z));
            let hit_off = drawn_symbol_box_off(rec, p.box_off);
            let rect = [
                sx + hit_off[0] * sc,
                sy + hit_off[1] * sc,
                sx + hit_off[2] * sc,
                sy + hit_off[3] * sc,
            ];
            if rect[2] < 0.0 || rect[0] > vp_w || rect[3] < 0.0 || rect[1] > vp_h {
                continue;
            }
            let slot = u32::from(p.placement);
            let start = (rec.first_index + slot * rec.index_count) as usize;
            let end = (start + rec.index_count as usize).min(src_indices.len());
            if start < end {
                out_buckets[bucket].extend_from_slice(&src_indices[start..end]);
                self.record_drawn(rec, rect, sx, sy);
                accepted += 1;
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
