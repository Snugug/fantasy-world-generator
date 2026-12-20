//! Candidate C: Everything in Rust/WASM rendering through WebGL2 (`web-sys` + `std140` UBOs +
//! pre-baked VAOs + 4x MSAA MRT + non-blocking `rayon::spawn` `TileScheduler`).

pub mod glsl_city_line;
pub mod glsl_city_poly;
pub mod glsl_common;
pub mod glsl_line;
pub mod glsl_post;
pub mod glsl_terrain;
pub mod glsl_vector;
pub mod gpu_tile;
pub mod programs;
pub mod render;
pub mod state;
pub mod targets;

#[cfg(test)]
mod tests;

use std::collections::{HashMap, HashSet};

use wasm_bindgen::prelude::*;
use web_sys::{
    OffscreenCanvas, WebGl2RenderingContext as GL, WebGlTexture, WebGlVertexArrayObject,
};

use crate::bakeoff_runtime::{
    clamp_lat, init_bakeoff_scheduler_from_params, resolve_slots, slice_draw_plan, CameraState,
    LayerPassSpec, LruTileCache, RenderSlot, ThemeId, TileKey, TileScheduler,
    DEFAULT_TILE_CACHE_CAPACITY,
};

use gpu_tile::GpuTile;
use programs::ProgramSet;
use render::{render_frame_passes, FrameDrawCtx, UboPair};
use state::{
    format_stats_json, init_gpu_core, initial_camera, now_ms, wasm_memory_bytes, TileTimingSample,
};
use targets::{flip_rgba_rows_top_down, MrtTargets};

#[wasm_bindgen]
pub struct BakeoffWebGl2Engine {
    _canvas: OffscreenCanvas,
    gl: GL,
    scheduler: TileScheduler,
    camera: CameraState,
    theme: ThemeId,
    draw_plan: Vec<LayerPassSpec>,
    programs: ProgramSet,
    ubos: UboPair,
    targets: MrtTargets,
    empty_vao: Option<WebGlVertexArrayObject>,
    glyph_atlas_tex: Option<WebGlTexture>,
    glyph_atlas_bytes: u64,
    float_linear_supported: bool,
    tile_cache: LruTileCache<GpuTile>,
    cached_tile_gpu_bytes: u64,
    in_pipeline: HashSet<TileKey>,
    requested_at: HashMap<TileKey, f64>,
    tile_samples: Vec<TileTimingSample>,
    last_draw_calls: u32,
    disposed: bool,
}

#[wasm_bindgen]
impl BakeoffWebGl2Engine {
    #[allow(clippy::too_many_arguments)]
    #[wasm_bindgen(constructor)]
    pub fn new(
        canvas: OffscreenCanvas,
        width_px: f64,
        height_px: f64,
        dpr: f64,
        params_jsb: &[u8],
        packed_glyph_metrics: &[f32],
        glyph_atlas_r8: &[u8],
        atlas_w: u32,
        atlas_h: u32,
        style_id: &str,
    ) -> Result<BakeoffWebGl2Engine, JsError> {
        let scheduler = init_bakeoff_scheduler_from_params(params_jsb, packed_glyph_metrics)
            .map_err(|e| JsError::new(&e))?;
        let camera = initial_camera(&scheduler, width_px, height_px, dpr);
        let gpu = init_gpu_core(
            &canvas,
            camera.fb_width(),
            camera.fb_height(),
            glyph_atlas_r8,
            atlas_w,
            atlas_h,
        )?;
        let theme = ThemeId::from_style_str(style_id);
        let draw_plan = slice_draw_plan(theme);
        Ok(Self {
            _canvas: canvas,
            gl: gpu.gl,
            scheduler,
            camera,
            theme,
            draw_plan,
            programs: gpu.programs,
            ubos: gpu.ubos,
            targets: gpu.targets,
            empty_vao: Some(gpu.empty_vao),
            glyph_atlas_tex: gpu.glyph_atlas_tex,
            glyph_atlas_bytes: gpu.glyph_atlas_bytes,
            float_linear_supported: gpu.float_linear_supported,
            tile_cache: LruTileCache::new(DEFAULT_TILE_CACHE_CAPACITY),
            cached_tile_gpu_bytes: 0,
            in_pipeline: HashSet::new(),
            requested_at: HashMap::new(),
            tile_samples: Vec::new(),
            last_draw_calls: 0,
            disposed: false,
        })
    }

    pub fn set_style(&mut self, style_id: &str) {
        let next = ThemeId::from_style_str(style_id);
        if next != self.theme {
            self.theme = next;
            self.draw_plan = slice_draw_plan(next);
        }
    }

    pub fn set_camera(&mut self, center_lon: f64, center_lat: f64, zoom: f64) {
        self.camera.center_lon = center_lon;
        self.camera.center_lat = clamp_lat(center_lat);
        self.camera.zoom = zoom;
    }

    pub fn pump_and_render(&mut self, now: f64, upload_budget_ms: f64, wait_gpu_done: bool) -> u32 {
        if self.disposed {
            return 0;
        }
        self.drain_ready_tiles(upload_budget_ms);
        let (slots, missing) = self.resolve_and_request_slots();
        self.render_slots(&slots, now);
        if wait_gpu_done {
            self.gl.finish();
        }
        missing.len().max(self.scheduler.pending_count()) as u32
    }

    pub fn pending_tiles(&self) -> u32 {
        self.scheduler.pending_count() as u32
    }

    pub fn ready_tiles(&self) -> u32 {
        self.scheduler.ready_count() as u32
    }

    pub fn finish_gpu(&self) {
        if !self.disposed {
            self.gl.finish();
        }
    }

    pub fn stats_json(&self) -> String {
        let tracked_gpu = self.cached_tile_gpu_bytes
            + self.glyph_atlas_bytes
            + self.targets.tracked_gpu_bytes()
            + UboPair::gpu_bytes();
        format_stats_json(
            self.scheduler.pending_count(),
            self.tile_cache.len(),
            self.last_draw_calls,
            wasm_memory_bytes(),
            tracked_gpu,
            &self.tile_samples,
        )
    }

    pub fn capture_rgba(&mut self) -> Result<Vec<u8>, JsError> {
        if self.disposed {
            return Err(JsError::new("BakeoffWebGl2Engine already disposed"));
        }
        let (slots, _) = resolve_slots(&self.camera, &|k| self.tile_cache.contains(k), 4);
        self.render_slots(&slots, 0.0);
        self.gl.finish();

        let (w, h) = (self.camera.fb_width() as usize, self.camera.fb_height() as usize);
        let mut rgba = vec![0u8; w * h * 4];
        self.gl.bind_framebuffer(GL::FRAMEBUFFER, None);
        self.gl
            .read_pixels_with_opt_u8_array(
                0,
                0,
                w as i32,
                h as i32,
                GL::RGBA,
                GL::UNSIGNED_BYTE,
                Some(&mut rgba),
            )
            .map_err(|e| JsError::new(&format!("readPixels failed: {e:?}")))?;
        flip_rgba_rows_top_down(&mut rgba, w, h);
        Ok(rgba)
    }

    pub fn capture_dims(&self) -> Vec<u32> {
        vec![self.camera.fb_width(), self.camera.fb_height()]
    }

    pub fn dispose(&mut self) {
        if self.disposed {
            return;
        }
        self.disposed = true;
        self.scheduler.cancel_stale(&[]);
        self.in_pipeline.clear();
        self.requested_at.clear();
        for (_, mut tile) in self.tile_cache.clear() {
            tile.dispose(&self.gl);
        }
        self.cached_tile_gpu_bytes = 0;
        if let Some(tex) = self.glyph_atlas_tex.take() {
            self.gl.delete_texture(Some(&tex));
        }
        self.glyph_atlas_bytes = 0;
        if let Some(vao) = self.empty_vao.take() {
            self.gl.delete_vertex_array(Some(&vao));
        }
        self.targets.dispose(&self.gl);
        self.ubos.dispose(&self.gl);
        self.programs.dispose(&self.gl);
    }

    pub fn capital_coords(&self) -> Vec<f64> {
        let (lon, lat) = self.scheduler.capital_coord();
        vec![lon, lat]
    }

    pub fn bounds(&self) -> Vec<f64> {
        self.scheduler.world_bounds().to_vec()
    }
}

impl BakeoffWebGl2Engine {
    fn drain_ready_tiles(&mut self, upload_budget_ms: f64) {
        let drain_t0 = now_ms();
        while self.scheduler.ready_count() > 0 {
            let batch = self.scheduler.drain_ready(1);
            let Some(ready) = batch.into_iter().next() else { break };
            self.in_pipeline.remove(&ready.key);

            let up_t0 = now_ms();
            let Ok(gpu_tile) = GpuTile::upload(&self.gl, &ready.tile, self.float_linear_supported)
            else {
                continue;
            };
            let upload_ms = (now_ms() - up_t0).max(0.0);
            let total_ms = self
                .requested_at
                .remove(&ready.key)
                .map(|req| (now_ms() - req).max(ready.compile_ms + upload_ms))
                .unwrap_or(ready.compile_ms + upload_ms);

            self.cached_tile_gpu_bytes += gpu_tile.gpu_bytes;
            let pinned = ready.key.z <= 4;
            for (_, mut evicted) in self.tile_cache.insert_pinned(ready.key, gpu_tile, pinned) {
                self.cached_tile_gpu_bytes =
                    self.cached_tile_gpu_bytes.saturating_sub(evicted.gpu_bytes);
                evicted.dispose(&self.gl);
            }
            self.tile_samples.push(TileTimingSample {
                z: ready.key.z,
                x: ready.key.x,
                y: ready.key.y,
                total_ms,
                cpu_prep_ms: ready.compile_ms,
                upload_ms,
            });
            if upload_budget_ms > 0.0 && (now_ms() - drain_t0) >= upload_budget_ms {
                break;
            }
        }
    }

    fn resolve_and_request_slots(&mut self) -> (Vec<RenderSlot>, Vec<TileKey>) {
        let (slots, missing) = resolve_slots(&self.camera, &|k| self.tile_cache.contains(k), 4);
        self.scheduler.cancel_stale(&missing);
        self.in_pipeline.retain(|k| missing.contains(k));
        self.requested_at.retain(|k, _| missing.contains(k));
        let now = now_ms();
        for &key in &missing {
            if !self.in_pipeline.contains(&key) && self.scheduler.request_tile(key) {
                self.in_pipeline.insert(key);
                self.requested_at.insert(key, now);
            }
        }
        for slot in &slots {
            let _ = self.tile_cache.get(slot.data);
        }
        (slots, missing)
    }

    fn render_slots(&mut self, slots: &[RenderSlot], now: f64) {
        let (fb_w, fb_h) = (self.camera.fb_width(), self.camera.fb_height());
        if self.targets.ensure(&self.gl, fb_w, fb_h).is_err() {
            return;
        }
        let Some(empty_vao) = self.empty_vao.as_ref() else { return };
        let ctx = FrameDrawCtx {
            gl: &self.gl,
            programs: &self.programs,
            ubos: &self.ubos,
            targets: &self.targets,
            empty_vao,
            glyph_atlas: self.glyph_atlas_tex.as_ref(),
            cache: &self.tile_cache,
        };
        self.last_draw_calls =
            render_frame_passes(&ctx, self.theme, &self.camera, &self.draw_plan, slots, now);
    }
}
