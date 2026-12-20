//! Candidate C: Pure Rust/WASM (`web-sys`) WASM-Tiles + WebGL2 Render Engine featuring:
//! - Overlapped parallel GLSL compilation (`new_context` + `attach_world` + `KHR_parallel_shader_compile`)
//! - Dynamic UBO Ring + `bindBufferRange` (single `STREAM_DRAW` orphan per frame)
//! - Packed per-tile buffers (at most 2 VBOs + 1 EBO + 2 VAOs) & immutable `R32F` terrain textures
//! - Non-blocking `EXT_disjoint_timer_query_webgl2` ring & `gl.invalidateFramebuffer` MSAA discard.

pub mod glsl_city_line;
pub mod glsl_city_poly;
pub mod glsl_common;
pub mod glsl_line;
pub mod glsl_post;
pub mod glsl_terrain;
pub mod glsl_vector;
pub mod gpu_tile;
pub mod program_sources;
pub mod programs;
pub mod render;
pub mod state;
pub mod stats;
pub mod streaming;
pub mod targets;
pub mod timer_query;
pub mod ubo_ring;

#[cfg(test)]
mod tests;

use wasm_bindgen::prelude::*;
use web_sys::{
    OffscreenCanvas, WebGl2RenderingContext as GL, WebGlTexture, WebGlVertexArrayObject,
};

use crate::bakeoff_runtime::{
    clamp_lat, slice_draw_plan_ref, BakeoffPreparedWorld, CameraState, ThemeId, TileScheduler,
};

use gpu_tile::upload_glyph_atlas;
use programs::ProgramSet;
use render::{render_frame_passes, FrameDrawCtx, RenderScratch};
use state::{default_camera, init_gpu_core, initial_camera};
use stats::{format_stats_json, wasm_memory_bytes};
use streaming::TileStreamState;
use targets::{flip_rgba_rows_top_down, MrtTargets};
use timer_query::TimerQueryRing;
use ubo_ring::UboRing;

#[wasm_bindgen]
pub struct BakeoffWebGl2Engine {
    _canvas: OffscreenCanvas,
    gl: GL,
    scheduler: Option<TileScheduler>,
    camera: CameraState,
    theme: ThemeId,
    programs: ProgramSet,
    ubo_ring: UboRing,
    targets: MrtTargets,
    timer_queries: TimerQueryRing,
    empty_vao: Option<WebGlVertexArrayObject>,
    glyph_atlas_tex: Option<WebGlTexture>,
    glyph_atlas_bytes: u64,
    float_linear_supported: bool,
    stream: TileStreamState,
    render_scratch: RenderScratch,
    last_draw_calls: u32,
    disposed: bool,
}

#[wasm_bindgen]
impl BakeoffWebGl2Engine {
    /// Step 1 (`bootMs`): creates WebGL2 context, queries `KHR_parallel_shader_compile` &
    /// `EXT_disjoint_timer_query_webgl2`, and kicks off parallel GLSL compile+link WITHOUT blocking.
    pub fn new_context(
        canvas: OffscreenCanvas,
        width_px: f64,
        height_px: f64,
        dpr: f64,
        style_id: &str,
    ) -> Result<BakeoffWebGl2Engine, JsError> {
        let camera = default_camera(width_px, height_px, dpr);
        let gpu = init_gpu_core(&canvas, camera.fb_width(), camera.fb_height())?;
        Ok(Self {
            _canvas: canvas,
            gl: gpu.gl,
            scheduler: None,
            camera,
            theme: ThemeId::from_style_str(style_id),
            programs: gpu.programs,
            ubo_ring: gpu.ubo_ring,
            targets: gpu.targets,
            timer_queries: gpu.timer_queries,
            empty_vao: Some(gpu.empty_vao),
            glyph_atlas_tex: None,
            glyph_atlas_bytes: 0,
            float_linear_supported: gpu.float_linear_supported,
            stream: TileStreamState::new(),
            render_scratch: RenderScratch::default(),
            last_draw_calls: 0,
            disposed: false,
        })
    }

    /// Step 2 (`worldGenMs`): finalizes overlapped shader links, binds static UBOs/samplers,
    /// uploads the immutable `R8` glyph atlas, and attaches the generated `BakeoffPreparedWorld`.
    pub fn attach_world(
        &mut self,
        prepared: &mut BakeoffPreparedWorld,
        packed_glyph_metrics: &[f32],
        glyph_atlas_r8: &[u8],
        atlas_w: u32,
        atlas_h: u32,
    ) -> Result<(), JsError> {
        if self.disposed {
            return Err(JsError::new("BakeoffWebGl2Engine already disposed"));
        }
        self.programs.finalize(&self.gl).map_err(|e| JsError::new(&e))?;
        if let Some(old) = self.glyph_atlas_tex.take() {
            self.gl.delete_texture(Some(&old));
            self.glyph_atlas_bytes = 0;
        }
        let (tex, bytes) = match upload_glyph_atlas(&self.gl, glyph_atlas_r8, atlas_w, atlas_h)
            .map_err(|e| JsError::new(&e))?
        {
            Some((t, b)) => (Some(t), b),
            None => (None, 0),
        };
        let scheduler = match prepared.into_scheduler(packed_glyph_metrics) {
            Ok(s) => s,
            Err(e) => {
                if let Some(t) = tex {
                    self.gl.delete_texture(Some(&t));
                }
                return Err(JsError::new(&e));
            }
        };
        self.stream.clear(&self.gl);
        self.glyph_atlas_tex = tex;
        self.glyph_atlas_bytes = bytes;
        self.camera = initial_camera(
            &scheduler,
            self.camera.width_px,
            self.camera.height_px,
            self.camera.dpr,
        );
        self.scheduler = Some(scheduler);
        Ok(())
    }

    pub fn set_style(&mut self, style_id: &str) {
        self.theme = ThemeId::from_style_str(style_id);
    }

    pub fn set_camera(&mut self, center_lon: f64, center_lat: f64, zoom: f64) {
        self.camera.center_lon = center_lon;
        self.camera.center_lat = clamp_lat(center_lat);
        self.camera.zoom = zoom;
    }

    /// Cancels stale tiles, dispatches center-first missing tiles to Rayon, and drains ready tiles
    /// within `upload_budget_ms` (0 = unlimited) WITHOUT issuing a render pass.
    pub fn pump_tiles(&mut self, upload_budget_ms: f64) -> u32 {
        if self.disposed {
            return 0;
        }
        let Some(scheduler) = self.scheduler.as_ref() else { return 0 };
        self.stream.pump(
            &self.gl,
            &self.camera,
            scheduler,
            upload_budget_ms,
            self.float_linear_supported,
        )
    }

    pub fn pump_and_render(&mut self, now: f64, upload_budget_ms: f64, wait_gpu_done: bool) -> u32 {
        if self.disposed || self.scheduler.is_none() {
            return 0;
        }
        let pending = self.pump_tiles(upload_budget_ms);
        self.stream.touch_slots();
        self.render_current_slots(now, true);
        if wait_gpu_done {
            self.gl.finish();
        }
        pending
    }

    pub fn pending_tiles(&self) -> u32 {
        self.scheduler.as_ref().map(|s| s.pending_count() as u32).unwrap_or(0)
    }

    pub fn ready_tiles(&self) -> u32 {
        self.scheduler.as_ref().map(|s| s.ready_count() as u32).unwrap_or(0)
    }

    pub fn finish_gpu(&self) {
        if !self.disposed {
            self.gl.finish();
        }
    }

    pub fn last_gpu_timestamp_ms(&self) -> Option<f64> {
        self.timer_queries.last_gpu_ms()
    }

    pub fn stats_json(&self) -> String {
        let tracked_gpu = self.stream.cached_gpu_bytes()
            + self.glyph_atlas_bytes
            + self.targets.tracked_gpu_bytes()
            + self.ubo_ring.tracked_gpu_bytes();
        format_stats_json(
            self.pending_tiles() as usize,
            self.stream.cache().len(),
            self.last_draw_calls,
            wasm_memory_bytes(),
            tracked_gpu,
            self.stream.samples(),
        )
    }

    pub fn capture_rgba(&mut self) -> Result<Vec<u8>, JsError> {
        if self.disposed {
            return Err(JsError::new("BakeoffWebGl2Engine already disposed"));
        }
        if let Some(scheduler) = self.scheduler.as_ref() {
            let _ = self.stream.drain_ready(&self.gl, scheduler, 0.0, self.float_linear_supported);
        }
        self.stream.resolve_for_capture(&self.camera);
        self.render_current_slots(0.0, false);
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
        if let Some(sched) = self.scheduler.take() {
            sched.cancel_stale(&[]);
        }
        self.stream.clear(&self.gl);
        if let Some(tex) = self.glyph_atlas_tex.take() {
            self.gl.delete_texture(Some(&tex));
        }
        self.glyph_atlas_bytes = 0;
        if let Some(vao) = self.empty_vao.take() {
            self.gl.delete_vertex_array(Some(&vao));
        }
        self.timer_queries.dispose(&self.gl);
        self.targets.dispose(&self.gl);
        self.ubo_ring.dispose(&self.gl);
        self.programs.dispose(&self.gl);
    }

    pub fn capital_coords(&self) -> Vec<f64> {
        let (lon, lat) = self.scheduler.as_ref().map(|s| s.capital_coord()).unwrap_or((0.0, 0.0));
        vec![lon, lat]
    }

    pub fn bounds(&self) -> Vec<f64> {
        self.scheduler
            .as_ref()
            .map(|s| s.world_bounds().to_vec())
            .unwrap_or_else(|| vec![-180.0, -85.0, 180.0, 85.0])
    }
}

impl BakeoffWebGl2Engine {
    fn render_current_slots(&mut self, now: f64, record_timer: bool) {
        let (fb_w, fb_h) = (self.camera.fb_width(), self.camera.fb_height());
        if self.targets.ensure(&self.gl, fb_w, fb_h).is_err() {
            return;
        }
        let Some(empty_vao) = self.empty_vao.as_ref() else { return };
        if record_timer {
            self.timer_queries.begin_frame(&self.gl);
        }
        let mut ctx = FrameDrawCtx {
            gl: &self.gl,
            programs: &self.programs,
            ubo_ring: &mut self.ubo_ring,
            targets: &self.targets,
            empty_vao,
            glyph_atlas: self.glyph_atlas_tex.as_ref(),
            cache: self.stream.cache(),
            scratch: &mut self.render_scratch,
        };
        let draw_plan = slice_draw_plan_ref(self.theme);
        let slots = self.stream.slots();
        self.last_draw_calls =
            render_frame_passes(&mut ctx, self.theme, &self.camera, draw_plan, slots, now);
        if record_timer {
            self.timer_queries.end_frame(&self.gl);
        }
    }
}
