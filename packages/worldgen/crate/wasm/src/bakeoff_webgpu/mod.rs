//! Candidate B — Everything in Rust/WASM, rendering through WebGPU (`web-sys` + `GPURenderBundle`
//! + non-blocking `rayon::spawn` `TileScheduler`).

#![allow(unexpected_cfgs)]

pub mod bundles;
pub mod device;
#[cfg(web_sys_unstable_apis)]
pub mod gpu_tile;
#[cfg(web_sys_unstable_apis)]
pub mod layouts;
pub mod pipelines;
#[cfg(web_sys_unstable_apis)]
pub mod render;
#[cfg(web_sys_unstable_apis)]
pub mod render_pass;
#[cfg(web_sys_unstable_apis)]
pub mod targets;
#[cfg(web_sys_unstable_apis)]
pub mod ubo_ring;

#[cfg(test)]
mod tests;

#[cfg(web_sys_unstable_apis)]
mod engine {
    use std::collections::HashMap;
    use std::fmt::Write as _;

    use wasm_bindgen::prelude::*;

    use crate::bakeoff_runtime::{
        clamp_lat, init_bakeoff_scheduler_from_params, resolve_slots, CameraState, ThemeId,
        TileKey, TileScheduler,
    };

    use super::device::{aligned_rgba_bytes_per_row, now_ms, wasm_memory_bytes};
    use super::render::WebGpuRenderer;

    struct TileTimingRecord {
        z: u32,
        x: u32,
        y: u32,
        total_ms: f64,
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
        requested_at: HashMap<TileKey, f64>,
        tile_samples: Vec<TileTimingRecord>,
        last_capture_dims: [u32; 3],
        last_pending: u32,
        disposed: bool,
    }

    #[wasm_bindgen]
    impl BakeoffWebGpuEngine {
        #[wasm_bindgen(constructor)]
        #[allow(clippy::too_many_arguments)]
        pub fn new(
            canvas: web_sys::OffscreenCanvas,
            device: web_sys::GpuDevice,
            preferred_format: &str,
            float32_filterable: bool,
            width_px: f64,
            height_px: f64,
            dpr: f64,
            params_jsb: &[u8],
            packed_glyph_metrics: &[f32],
            glyph_atlas_r8: &[u8],
            atlas_w: u32,
            atlas_h: u32,
            style_id: &str,
        ) -> Result<BakeoffWebGpuEngine, JsError> {
            let scheduler = init_bakeoff_scheduler_from_params(params_jsb, packed_glyph_metrics)
                .map_err(|e| JsError::new(&e))?;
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
            let renderer = WebGpuRenderer::new(
                &canvas, device, preferred_format, float32_filterable, fb_w, fb_h,
                glyph_atlas_r8, atlas_w, atlas_h,
            )?;
            let last_capture_dims = [fb_w, fb_h, aligned_rgba_bytes_per_row(fb_w)];
            Ok(Self {
                _canvas: canvas,
                scheduler,
                renderer,
                camera,
                theme: ThemeId::from_style_str(style_id),
                requested_at: HashMap::new(),
                tile_samples: Vec::new(),
                last_capture_dims,
                last_pending: 0,
                disposed: false,
            })
        }

        pub fn set_style(&mut self, style_id: &str) {
            let next = ThemeId::from_style_str(style_id);
            if next != self.theme {
                self.theme = next;
                self.renderer.invalidate_bundles();
            }
        }

        pub fn set_camera(&mut self, center_lon: f64, center_lat: f64, zoom: f64) {
            self.camera.center_lon = center_lon;
            self.camera.center_lat = clamp_lat(center_lat);
            self.camera.zoom = zoom;
        }

        /// Drains ready Rayon tiles within `upload_budget_ms`, schedules missing visible tiles
        /// via `rayon::spawn`, updates uniforms, replays `GpuRenderBundle`s + post-process, and
        /// returns remaining pending visible tiles (`0` = fully settled).
        pub fn pump_and_render(&mut self, frame_now_ms: f64, upload_budget_ms: f64) -> u32 {
            if self.disposed {
                return 0;
            }
            self.drain_and_upload_ready(upload_budget_ms);
            let (slots, missing) = resolve_slots(&self.camera, &|k| self.renderer.has_tile(k), 4);
            self.schedule_missing(&missing);
            let _ = self.renderer.render_frame(&self.camera, self.theme, &slots, frame_now_ms);
            self.last_pending = missing.len().max(self.scheduler.pending_count()) as u32;
            self.last_pending
        }

        pub fn pending_tiles(&self) -> u32 {
            self.last_pending.max(self.scheduler.pending_count() as u32)
        }

        pub fn stats_json(&self) -> String {
            let mut out = String::with_capacity(256 + self.tile_samples.len() * 64);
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
                    "{{\"z\":{},\"x\":{},\"y\":{},\"totalMs\":{:.3},\"uploadMs\":{:.3}}}",
                    s.z, s.x, s.y, s.total_ms, s.upload_ms,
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
            self.drain_and_upload_ready(1000.0);
            let (slots, _) = resolve_slots(&self.camera, &|k| self.renderer.has_tile(k), 4);
            let (buf, dims) =
                self.renderer.render_and_capture(&self.camera, self.theme, &slots, 0.0)?;
            self.last_capture_dims = dims;
            Ok(buf)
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
        fn drain_and_upload_ready(&mut self, upload_budget_ms: f64) {
            let t_start = now_ms();
            let mut uploaded = 0usize;
            loop {
                if uploaded > 0 && upload_budget_ms > 0.0 && (now_ms() - t_start) >= upload_budget_ms {
                    break;
                }
                let mut batch = self.scheduler.drain_ready(1);
                let Some(ready) = batch.pop() else {
                    break;
                };
                let t_up0 = now_ms();
                let pinned = ready.key.z <= 4;
                if self.renderer.upload_ready_tile(ready.key, &ready.tile, pinned).is_ok() {
                    let t_up1 = now_ms();
                    let upload_ms = (t_up1 - t_up0).max(0.0);
                    let total_ms = self
                        .requested_at
                        .remove(&ready.key)
                        .map(|t0| (t_up1 - t0).max(ready.compile_ms + upload_ms))
                        .unwrap_or(ready.compile_ms + upload_ms);
                    self.tile_samples.push(TileTimingRecord {
                        z: ready.key.z,
                        x: ready.key.x,
                        y: ready.key.y,
                        total_ms,
                        upload_ms,
                    });
                    uploaded += 1;
                }
            }
        }

        fn schedule_missing(&mut self, missing: &[TileKey]) {
            self.scheduler.cancel_stale(missing);
            self.requested_at.retain(|k, _| missing.contains(k));
            let t_req = now_ms();
            for &key in missing {
                if self.scheduler.request_tile(key) {
                    self.requested_at.insert(key, t_req);
                }
            }
        }
    }
}

#[cfg(web_sys_unstable_apis)]
pub use engine::BakeoffWebGpuEngine;
