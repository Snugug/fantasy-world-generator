//! `BakeoffWebGpuEngine` wasm-bindgen entry point for Candidate B (`bakeoff_webgpu`).

#![cfg(web_sys_unstable_apis)]

use std::fmt::Write as _;

use rustc_hash::FxHashMap;
use wasm_bindgen::prelude::*;

use crate::bakeoff_runtime::{
    clamp_lat, lon_lat_to_mercator, now_ms, resolve_slots_into, BakeoffPreparedWorld, CameraState,
    RenderSlot, ThemeId, TileKey, TileScheduler,
};

use super::device::{aligned_rgba_bytes_per_row, wasm_memory_bytes};
use super::pipelines::BakeoffWebGpuPrecompile;
use super::render::WebGpuRenderer;

struct TileTimingRecord {
    z: u32,
    x: u32,
    y: u32,
    total_ms: f64,
    queue_wait_ms: f64,
    compile_ms: f64,
    cpu_prep_ms: f64,
    upload_ms: f64,
}

/// Rust/WASM WebGPU rendering engine owned by Candidate B's single `OffscreenCanvas` worker.
#[wasm_bindgen]
pub struct BakeoffWebGpuEngine {
    _canvas: web_sys::OffscreenCanvas,
    scheduler: TileScheduler,
    renderer: WebGpuRenderer,
    camera: CameraState,
    theme: ThemeId,
    requested_at: FxHashMap<TileKey, f64>,
    tile_samples: Vec<TileTimingRecord>,
    scratch_slots: Vec<RenderSlot>,
    scratch_missing: Vec<TileKey>,
    last_capture_dims: [u32; 3],
    last_pending: u32,
    disposed: bool,
}

#[wasm_bindgen]
impl BakeoffWebGpuEngine {
    /// Attaches a `BakeoffPreparedWorld`, resolved async `BakeoffWebGpuPrecompile` pipelines,
    /// and full-world glyph atlas into the live WebGPU engine.
    #[allow(clippy::too_many_arguments)]
    pub fn from_prepared(
        canvas: web_sys::OffscreenCanvas,
        device: web_sys::GpuDevice,
        preferred_format: &str,
        timestamp_query: bool,
        width_px: f64,
        height_px: f64,
        dpr: f64,
        prepared: &mut BakeoffPreparedWorld,
        precompile: &mut BakeoffWebGpuPrecompile,
        resolved_pipelines: &js_sys::Array,
        packed_glyph_metrics: &[f32],
        glyph_atlas_r8: &[u8],
        atlas_w: u32,
        atlas_h: u32,
        style_id: &str,
    ) -> Result<BakeoffWebGpuEngine, JsError> {
        let scheduler = prepared
            .into_scheduler(packed_glyph_metrics)
            .map_err(|e| JsError::new(&e))?;
        let pipelines = precompile.finish(resolved_pipelines)?;
        let [min_lon, min_lat, max_lon, max_lat] = scheduler.world_bounds();
        let camera = CameraState {
            center_lon: (min_lon + max_lon) * 0.5,
            center_lat: clamp_lat((min_lat + max_lat) * 0.5),
            zoom: 5.0,
            width_px: width_px.max(1.0),
            height_px: height_px.max(1.0),
            dpr: dpr.max(1.0),
            planet_radius_m: scheduler.planet_radius_m(),
        };
        let (fb_w, fb_h) = (camera.fb_width(), camera.fb_height());
        if canvas.width() != fb_w {
            canvas.set_width(fb_w);
        }
        if canvas.height() != fb_h {
            canvas.set_height(fb_h);
        }
        let renderer = WebGpuRenderer::from_precompiled(
            &canvas, device, preferred_format, timestamp_query, fb_w, fb_h,
            pipelines, glyph_atlas_r8, atlas_w, atlas_h,
        )?;
        let last_capture_dims = [fb_w, fb_h, aligned_rgba_bytes_per_row(fb_w)];
        Ok(Self {
            _canvas: canvas,
            scheduler,
            renderer,
            camera,
            theme: ThemeId::from_style_str(style_id),
            requested_at: FxHashMap::default(),
            tile_samples: Vec::new(),
            scratch_slots: Vec::with_capacity(24),
            scratch_missing: Vec::with_capacity(24),
            last_capture_dims,
            last_pending: 0,
            disposed: false,
        })
    }

    pub fn set_style(&mut self, style_id: &str) {
        self.theme = ThemeId::from_style_str(style_id);
    }

    pub fn set_camera(&mut self, center_lon: f64, center_lat: f64, zoom: f64) {
        self.camera.center_lon = center_lon;
        self.camera.center_lat = clamp_lat(center_lat);
        self.camera.zoom = zoom;
    }

    /// Number of compiled tiles currently ready for GPU upload.
    pub fn ready_tiles(&self) -> u32 {
        self.scheduler.ready_count() as u32
    }

    /// Number of tiles currently queued or compiling on Rayon threads.
    pub fn in_flight_tiles(&self) -> u32 {
        self.scheduler.in_flight_count() as u32
    }

    /// Cancels stale work, uploads ready tiles within `upload_budget_ms`, and schedules missing
    /// visible tiles center-first WITHOUT touching the swapchain or submitting a render pass.
    pub fn pump_tiles(&mut self, upload_budget_ms: f64) -> u32 {
        if self.disposed {
            return 0;
        }
        self.resolve_visible();
        self.scheduler.cancel_stale(&self.scratch_missing);
        self.requested_at.retain(|k, _| self.scratch_missing.contains(k));

        let uploaded = self.drain_and_upload_ready(upload_budget_ms);
        if uploaded > 0 {
            self.resolve_visible();
            self.scheduler.cancel_stale(&self.scratch_missing);
        }
        self.schedule_missing();
        self.last_pending =
            self.scratch_missing.len().max(self.scheduler.pending_count()) as u32;
        self.last_pending
    }

    /// Renders one frame for the current camera using cached visible tiles.
    pub fn render_current_frame(&mut self, frame_now_ms: f64) -> Result<(), JsError> {
        if self.disposed {
            return Ok(());
        }
        self.resolve_visible();
        self.renderer
            .render_frame(&self.camera, self.theme, &self.scratch_slots, frame_now_ms)
    }

    /// Pumps tile uploads/scheduling within `upload_budget_ms` and renders one frame.
    pub fn pump_and_render(&mut self, frame_now_ms: f64, upload_budget_ms: f64) -> u32 {
        if self.disposed {
            return 0;
        }
        let pending = self.pump_tiles(upload_budget_ms);
        let _ = self.renderer.render_frame(
            &self.camera,
            self.theme,
            &self.scratch_slots,
            frame_now_ms,
        );
        pending
    }

    pub fn pending_tiles(&self) -> u32 {
        self.last_pending.max(self.scheduler.pending_count() as u32)
    }

    pub fn take_submitted_timestamp_slot(&mut self) -> i32 {
        self.renderer.take_submitted_timestamp_slot()
    }

    pub fn timestamp_readback_buffer(&self, slot: u32) -> Option<web_sys::GpuBuffer> {
        self.renderer.timestamp_readback_buffer(slot as usize)
    }

    pub fn release_timestamp_slot(&mut self, slot: u32) {
        self.renderer.release_timestamp_slot(slot as usize);
    }

    pub fn stats_json(&self) -> String {
        let mut out = String::with_capacity(256 + self.tile_samples.len() * 128);
        let _ = write!(
            out,
            "{{\"pendingTiles\":{},\"cachedTiles\":{},\"drawCalls\":{},\"wasmMemoryBytes\":{},\"trackedGpuBytes\":{},\"tileSamples\":[",
            self.pending_tiles(),
            self.renderer.cached_tile_count(),
            self.renderer.last_draw_calls(),
            wasm_memory_bytes(),
            self.renderer.tracked_gpu_bytes(),
        );
        for (i, s) in self.tile_samples.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            let _ = write!(
                out,
                "{{\"z\":{},\"x\":{},\"y\":{},\"totalMs\":{:.3},\"queueWaitMs\":{:.3},\"compileMs\":{:.3},\"cpuPrepMs\":{:.3},\"uploadMs\":{:.3}}}",
                s.z, s.x, s.y, s.total_ms, s.queue_wait_ms, s.compile_ms, s.cpu_prep_ms, s.upload_ms,
            );
        }
        out.push_str("]}");
        out
    }

    /// Renders the current frame and returns a `MAP_READ | COPY_DST` staging `GpuBuffer`
    /// holding top-down `RGBA8` pixels with 256-byte-aligned rows (`capture_dims()`).
    pub fn prepare_capture_buffer(&mut self) -> Result<web_sys::GpuBuffer, JsError> {
        if self.disposed {
            return Err(JsError::new("BakeoffWebGpuEngine already disposed"));
        }
        let _ = self.pump_tiles(1000.0);
        self.resolve_visible();
        let (buf, dims) = self.renderer.render_and_capture(
            &self.camera,
            self.theme,
            &self.scratch_slots,
            0.0,
        )?;
        self.last_capture_dims = dims;
        Ok(buf)
    }

    /// Destroys the transient offscreen capture texture immediately after readback finishes.
    pub fn release_capture_target(&mut self) {
        self.renderer.release_capture_target();
    }

    /// Returns `[width, height, bytes_per_row]` for the buffer from `prepare_capture_buffer`.
    pub fn capture_dims(&self) -> Vec<u32> {
        self.last_capture_dims.to_vec()
    }

    pub fn dispose(&mut self) {
        if self.disposed {
            return;
        }
        self.disposed = true;
        self.scheduler.cancel_stale(&[]);
        self.requested_at.clear();
        self.scratch_slots.clear();
        self.scratch_missing.clear();
        self.renderer.dispose();
    }

    pub fn capital_coords(&self) -> Vec<f64> {
        let (lon, lat) = self.scheduler.capital_coord();
        vec![lon, lat]
    }

    pub fn bounds(&self) -> Vec<f64> {
        self.scheduler.world_bounds().to_vec()
    }
}

impl BakeoffWebGpuEngine {
    fn resolve_visible(&mut self) {
        let renderer = &self.renderer;
        resolve_slots_into(
            &self.camera,
            &|k| renderer.has_tile(k),
            4,
            &mut self.scratch_slots,
            &mut self.scratch_missing,
        );
    }

    fn drain_and_upload_ready(&mut self, upload_budget_ms: f64) -> usize {
        let t_start = now_ms();
        let mut uploaded = 0usize;
        loop {
            if uploaded > 0 && upload_budget_ms > 0.0 && (now_ms() - t_start) >= upload_budget_ms {
                break;
            }
            let Some(ready) = self.scheduler.pop_ready() else {
                break;
            };
            if let Ok((cpu_prep_ms, upload_ms)) =
                self.renderer.upload_ready_tile(ready.key, &ready.tile)
            {
                let t_done = now_ms();
                let min_total = ready.queue_wait_ms + ready.compile_ms + cpu_prep_ms + upload_ms;
                let total_ms = self
                    .requested_at
                    .remove(&ready.key)
                    .map(|t0| (t_done - t0).max(min_total))
                    .unwrap_or(min_total);
                self.tile_samples.push(TileTimingRecord {
                    z: ready.key.z,
                    x: ready.key.x,
                    y: ready.key.y,
                    total_ms,
                    queue_wait_ms: ready.queue_wait_ms,
                    compile_ms: ready.compile_ms,
                    cpu_prep_ms,
                    upload_ms,
                });
                uploaded += 1;
            }
        }
        uploaded
    }

    fn schedule_missing(&mut self) {
        if self.scratch_missing.is_empty() {
            return;
        }
        let [cx, cy] = lon_lat_to_mercator(self.camera.center_lon, self.camera.center_lat);
        let t_req = now_ms();
        for &key in &self.scratch_missing {
            self.requested_at.entry(key).or_insert(t_req);
        }
        self.scheduler
            .request_tiles_prioritized(&self.scratch_missing, cx, cy);
    }
}
