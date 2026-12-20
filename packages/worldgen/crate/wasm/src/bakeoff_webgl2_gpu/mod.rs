//! Contender D — Pure Rust/WASM (`web-sys`) GPU-First WebGL2 engine (`BakeoffWebGl2GpuEngine`):
//! - Overlapped parallel GLSL 300 es shader compile (`KHR_parallel_shader_compile`) during `bootMs`
//! - GPU terrain RTT rasterization into `260×260` `R32F` FBOs via 2048-wide `texelFetch` tables
//! - Instanced direct vertex-pulling `64 B/seg` lines (`vertexAttribDivisor(0..4, 1)`)
//! - Upload-once 16×16 RTC world polygons & lazy on-demand cities with GPU `(sh, sh)` shadow pass
//! - Dynamic UBO ring (1 `STREAM_DRAW` upload/frame), `GlStateCache`, `invalidateFramebuffer`
//! - Fast Rust/WASM 8×8 px `u64` bitmask label collision & `EXT_disjoint_timer_query_webgl2`

pub mod cities;
mod engine_ops;
pub mod glsl_city_line_pull;
pub mod glsl_city_poly;
pub mod glsl_common;
pub mod glsl_line_pull;
pub mod glsl_scene;
pub mod glsl_terrain_relief;
pub mod glsl_terrain_rtt;
pub mod label_cull;
pub mod programs;
pub mod render_exec;
mod render_passes;
pub mod render_plan;
pub mod state_cache;
pub mod stats;
pub mod targets;
pub mod terrain_rtt;
pub mod terrain_rtt_pack;
pub mod ubo_ring;
pub mod world_gpu;

#[cfg(test)]
mod tests;

use std::sync::Arc;

use fmg_worldgen::bakeoff_world_gpu::WorldGpuCache;
use wasm_bindgen::prelude::*;
use web_sys::{
    OffscreenCanvas, WebGl2RenderingContext as GL, WebGlTexture, WebGlVertexArrayObject,
};

use crate::bakeoff_runtime::{
    clamp_lat, decode_glyph_atlas, resolve_slots_into, BakeoffPreparedWorld, CameraState,
    LruTileCache, RenderSlot, ThemeId, TileKey, DEFAULT_TILE_CACHE_CAPACITY,
};
use crate::bakeoff_webgl2::gpu_tile::upload_glyph_atlas;
use crate::bakeoff_webgl2::targets::flip_rgba_rows_top_down;

use cities::CityGpuManager;
use engine_ops::AttachedWorld;
use programs::ProgramBank;
use render_plan::FrameScratch;
use state_cache::{GlStateCache, TimerQueryRing};
use stats::{
    create_webgl2_gpu_context, format_stats_json, wasm_memory_bytes, GlCaps, TileTimingSample,
};
use targets::MrtTargets;
use terrain_rtt::{TerrainRttGpu, TerrainTileTex};
use ubo_ring::UboRing;
use world_gpu::{next_gpu_tag, GpuWorldBuffers};

#[wasm_bindgen]
pub struct BakeoffWebGl2GpuEngine {
    _canvas: OffscreenCanvas,
    gl: GL,
    caps: GlCaps,
    camera: CameraState,
    theme: ThemeId,
    programs: ProgramBank,
    ubos: UboRing,
    targets: MrtTargets,
    state_cache: GlStateCache,
    timer_ring: TimerQueryRing,
    empty_vao: Option<WebGlVertexArrayObject>,
    empty_vao_tag: u64,
    glyph_atlas_tex: Option<(WebGlTexture, u64)>,
    glyph_atlas_bytes: u64,
    attached: Option<AttachedWorld>,
    terrain_cache: LruTileCache<TerrainTileTex>,
    terrain_tile_bytes: u64,
    slots_scratch: Vec<RenderSlot>,
    missing_scratch: Vec<TileKey>,
    frame_scratch: FrameScratch,
    tile_samples: Vec<TileTimingSample>,
    last_draw_calls: u32,
    disposed: bool,
}

#[wasm_bindgen]
impl BakeoffWebGl2GpuEngine {
    /// Phase 1 (`bootMs`): creates WebGL2 context, probes extensions, and kicks off parallel
    /// GLSL 300 es compilation of all 13 programs BEFORE worldgen runs.
    #[wasm_bindgen]
    pub fn new_context(
        canvas: OffscreenCanvas,
        width_px: f64,
        height_px: f64,
        dpr: f64,
        style_id: &str,
    ) -> Result<BakeoffWebGl2GpuEngine, JsError> {
        let cam = CameraState {
            center_lon: 0.0,
            center_lat: 0.0,
            zoom: 5.0,
            width_px: width_px.max(1.0),
            height_px: height_px.max(1.0),
            dpr: dpr.max(1.0),
            planet_radius_m: 6_371_000.0,
        };
        let (fb_w, fb_h) = (cam.fb_width(), cam.fb_height());
        canvas.set_width(fb_w);
        canvas.set_height(fb_h);
        let (gl, caps) = create_webgl2_gpu_context(&canvas)?;
        let programs = ProgramBank::begin_parallel_compile(&gl, !caps.float_linear)
            .map_err(|e| JsError::new(&e))?;
        let ubos = UboRing::new(&gl).map_err(|e| JsError::new(&e))?;
        let empty_vao = gl
            .create_vertex_array()
            .ok_or_else(|| JsError::new("create_vertex_array failed"))?;
        let mut targets = MrtTargets::new();
        targets.ensure(&gl, fb_w, fb_h).map_err(|e| JsError::new(&e))?;
        let timer_ring = TimerQueryRing::new(&gl, caps.disjoint_timer);

        Ok(Self {
            _canvas: canvas,
            gl,
            caps,
            camera: cam,
            theme: ThemeId::from_style_str(style_id),
            programs,
            ubos,
            targets,
            state_cache: GlStateCache::default(),
            timer_ring,
            empty_vao: Some(empty_vao),
            empty_vao_tag: next_gpu_tag(),
            glyph_atlas_tex: None,
            glyph_atlas_bytes: 0,
            attached: None,
            terrain_cache: LruTileCache::new(DEFAULT_TILE_CACHE_CAPACITY),
            terrain_tile_bytes: 0,
            slots_scratch: Vec::with_capacity(24),
            missing_scratch: Vec::with_capacity(24),
            frame_scratch: FrameScratch::default(),
            tile_samples: Vec::new(),
            last_draw_calls: 0,
            disposed: false,
        })
    }

    /// Phase 2 (`worldGenMs`): finalizes parallel shader links, builds `WorldGpuCache`, uploads
    /// immutable terrain data textures, upload-once 16×16 RTC world geometry, and glyph atlas.
    pub fn attach_world(
        &mut self,
        prepared: &mut BakeoffPreparedWorld,
        packed_glyph_metrics: &[f32],
        glyph_atlas_r8: &[u8],
        atlas_w: u32,
        atlas_h: u32,
    ) -> Result<(), JsError> {
        if self.disposed {
            return Err(JsError::new("BakeoffWebGl2GpuEngine already disposed"));
        }
        self.programs.finish_links(&self.gl).map_err(|e| JsError::new(&e))?;
        self.clear_attached();

        let (mut world, slice_cache) = prepared.take_parts().map_err(|e| JsError::new(&e))?;
        let atlas = decode_glyph_atlas(packed_glyph_metrics);
        let world_mut = Arc::get_mut(&mut world)
            .ok_or_else(|| JsError::new("BakeoffPreparedWorld has shared references"))?;
        let world_gpu = Arc::new(WorldGpuCache::build(world_mut, &slice_cache, &atlas));

        let b = &world.state.meta.bounds;
        self.camera.center_lon = (b.min_lon + b.max_lon) * 0.5;
        self.camera.center_lat = clamp_lat((b.min_lat + b.max_lat) * 0.5);
        self.camera.planet_radius_m = world.state.meta.planet_radius_meters;

        let terrain_rtt = TerrainRttGpu::upload(&self.gl, &world_gpu.terrain)
            .map_err(|e| JsError::new(&e))?;
        let world_bufs = GpuWorldBuffers::upload(&self.gl, &world_gpu.scene, &world_gpu.labels)
            .map_err(|e| JsError::new(&e))?;
        let cities = CityGpuManager::new(&self.gl).map_err(|e| JsError::new(&e))?;

        if let Some((tex, bytes)) = upload_glyph_atlas(&self.gl, glyph_atlas_r8, atlas_w, atlas_h)
            .map_err(|e| JsError::new(&e))?
        {
            self.glyph_atlas_tex = Some((tex, next_gpu_tag()));
            self.glyph_atlas_bytes = bytes;
        }
        self.attached = Some(AttachedWorld {
            world,
            slice_cache,
            atlas,
            world_gpu,
            terrain_rtt,
            world_bufs,
            cities,
        });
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

    /// Runs terrain RTT for missing visible tiles, prepares lazy visible cities, executes the full
    /// scene + post-process frame, and returns remaining pending work count (`0` = settled).
    pub fn render_frame(
        &mut self,
        now: f64,
        max_rtt_tiles: u32,
        allow_sync_cities: bool,
        wait_gpu_done: bool,
    ) -> u32 {
        if self.disposed || self.attached.is_none() {
            return 0;
        }
        let (fb_w, fb_h) = (self.camera.fb_width(), self.camera.fb_height());
        if self.targets.ensure(&self.gl, fb_w, fb_h).is_err() {
            return 0;
        }
        self.timer_ring.begin_frame(&self.gl);
        let remaining_tiles = self.ensure_visible_terrain_tiles(max_rtt_tiles);
        let pending_cities = self.prepare_and_draw_scene(now, allow_sync_cities);
        self.timer_ring.end_frame(&self.gl);
        if wait_gpu_done {
            self.gl.finish();
            self.timer_ring.poll(&self.gl);
        }
        (remaining_tiles + pending_cities) as u32
    }

    pub fn pending_work(&self) -> u32 {
        let Some(att) = self.attached.as_ref() else { return 0 };
        let mut slots = Vec::new();
        let mut missing = Vec::new();
        resolve_slots_into(&self.camera, &|k| self.terrain_cache.contains(k), 4, &mut slots, &mut missing);
        (missing.len() + att.cities.pending_count()) as u32
    }

    /// Returns the most recently completed hardware GPU duration in ms (`NaN` if unavailable).
    pub fn last_gpu_timestamp_ms(&mut self) -> f64 {
        self.timer_ring.poll(&self.gl);
        self.timer_ring.take_last_gpu_ms().unwrap_or(f64::NAN)
    }

    pub fn finish_gpu(&mut self) {
        if !self.disposed {
            self.gl.finish();
            self.timer_ring.poll(&self.gl);
        }
    }

    pub fn stats_json(&self) -> String {
        let tracked = self.tracked_gpu_bytes();
        let pending = self.attached.as_ref().map(|a| a.cities.pending_count()).unwrap_or(0);
        format_stats_json(
            pending,
            self.terrain_cache.len(),
            self.last_draw_calls,
            wasm_memory_bytes(),
            tracked,
            &self.tile_samples,
        )
    }

    pub fn capture_rgba(&mut self) -> Result<Vec<u8>, JsError> {
        if self.disposed || self.attached.is_none() {
            return Err(JsError::new("BakeoffWebGl2GpuEngine not ready for capture"));
        }
        let _ = self.ensure_visible_terrain_tiles(0);
        let _ = self.prepare_and_draw_scene(0.0, true);
        self.gl.finish();

        let (w, h) = (self.camera.fb_width() as usize, self.camera.fb_height() as usize);
        let mut rgba = vec![0u8; w * h * 4];
        self.gl.bind_framebuffer(GL::FRAMEBUFFER, None);
        self.gl
            .read_pixels_with_opt_u8_array(
                0, 0, w as i32, h as i32, GL::RGBA, GL::UNSIGNED_BYTE, Some(&mut rgba),
            )
            .map_err(|e| JsError::new(&format!("readPixels failed: {e:?}")))?;
        flip_rgba_rows_top_down(&mut rgba, w, h);
        Ok(rgba)
    }

    pub fn capture_dims(&self) -> Vec<u32> {
        vec![self.camera.fb_width(), self.camera.fb_height()]
    }

    pub fn capital_coords(&self) -> Vec<f64> {
        let Some(att) = self.attached.as_ref() else { return vec![0.0, 0.0] };
        let (lon, lat) = att.slice_cache.capital_coord();
        vec![lon, lat]
    }

    pub fn bounds(&self) -> Vec<f64> {
        let Some(att) = self.attached.as_ref() else { return vec![0.0; 4] };
        let b = &att.world.state.meta.bounds;
        vec![b.min_lon, b.min_lat, b.max_lon, b.max_lat]
    }

    pub fn dispose(&mut self) {
        if self.disposed {
            return;
        }
        self.disposed = true;
        self.clear_attached();
        if let Some(vao) = self.empty_vao.take() {
            self.gl.delete_vertex_array(Some(&vao));
        }
        self.timer_ring.dispose(&self.gl);
        self.targets.dispose(&self.gl);
        self.ubos.dispose(&self.gl);
        self.programs.dispose(&self.gl);
    }
}
