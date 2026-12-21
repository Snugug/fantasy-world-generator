//! Pure Rust/WASM (`web-sys`) GPU-First Studio WebGL2 engine (`BakeoffWebGl2GpuEngine`):
//! - 49-layer × 4-theme production Studio draw plan with dynamic `u64` layer visibility mask
//! - Overlapped parallel GLSL 300 es compile (`KHR_parallel_shader_compile`, all 14 programs)
//! - GPU terrain RTT rasterization into `260×260` `R32F` FBOs via 2048-wide `texelFetch` tables
//! - Lazy on-demand GPU upload for all 15 optional world overlays (0 ms / 0 B when hidden)
//! - Upload-once 16×16 RTC world scene, lazy on-demand cities with GPU `(sh, sh)` shadow pass,
//!   GPU ward highlight ring, and synchronous visible-symbol picking snapshots

pub mod cities;
mod engine_invalidate;
mod engine_ops;
pub mod gl_helpers;
pub mod glsl_city_line_pull;
pub mod glsl_city_poly;
pub mod glsl_common;
pub mod glsl_line_pull;
pub mod glsl_line_pull_fs;
pub mod glsl_line_pull_modes;
pub mod glsl_polygon;
pub mod glsl_scene;
pub mod glsl_terrain_and_river;
pub mod glsl_terrain_relief;
pub mod glsl_terrain_rtt;
pub mod gpu_meshes;
pub mod highlight_gpu;
pub mod label_cull;
mod label_layout;
pub mod overlays_gpu;
pub mod programs;
pub mod render_exec;
mod render_exec_city;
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

use fmg_worldgen::bakeoff_world_gpu::{StudioLayerId, STUDIO_LAYER_COUNT};
use wasm_bindgen::prelude::*;
use web_sys::{
    OffscreenCanvas, WebGl2RenderingContext as GL, WebGlSync, WebGlTexture, WebGlVertexArrayObject,
};

use crate::bakeoff_runtime::{
    clamp_lat, default_visibility_mask, resolve_slots_into, BakeoffPreparedWorld, CameraState,
    LruTileCache, RenderSlot, ThemeId, TileKey, DEFAULT_TILE_CACHE_CAPACITY,
};

use engine_ops::AttachedWorld;
use highlight_gpu::HighlightRingGpu;
use programs::ProgramBank;
use render_plan::FrameScratch;
use state_cache::{GlStateCache, TimerQueryRing};
use stats::{
    create_webgl2_gpu_context, format_stats_json, wasm_memory_bytes, GlCaps, TileTimingSample,
};
use targets::MrtTargets;
use terrain_rtt::TerrainTileTex;
use ubo_ring::UboRing;
use world_gpu::next_gpu_tag;

#[wasm_bindgen]
pub struct BakeoffWebGl2GpuEngine {
    _canvas: OffscreenCanvas,
    gl: GL,
    caps: GlCaps,
    camera: CameraState,
    theme: ThemeId,
    visibility_mask: u64,
    layer_opacities: [Option<f32>; STUDIO_LAYER_COUNT],
    programs: ProgramBank,
    ubos: UboRing,
    targets: MrtTargets,
    state_cache: GlStateCache,
    timer_ring: TimerQueryRing,
    empty_vao: Option<WebGlVertexArrayObject>,
    empty_vao_tag: u64,
    glyph_atlas_tex: Option<(WebGlTexture, u64)>,
    glyph_atlas_bytes: u64,
    highlight_ring: HighlightRingGpu,
    attached: Option<AttachedWorld>,
    terrain_cache: LruTileCache<TerrainTileTex>,
    terrain_tile_bytes: u64,
    slots_scratch: Vec<RenderSlot>,
    missing_scratch: Vec<TileKey>,
    frame_scratch: FrameScratch,
    tile_samples: Vec<TileTimingSample>,
    last_draw_calls: u32,
    in_flight_sync: Option<WebGlSync>,
    disposed: bool,
}

#[wasm_bindgen]
impl BakeoffWebGl2GpuEngine {
    /// Phase 1 (`bootMs`): creates WebGL2 context, probes extensions, and kicks off parallel
    /// GLSL 300 es compilation of all 14 programs BEFORE worldgen runs.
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
        targets.ensure(&gl, fb_w, fb_h, !caps.is_software_renderer).map_err(|e| JsError::new(&e))?;
        let timer_ring = TimerQueryRing::new(&gl, caps.disjoint_timer);
        let theme = ThemeId::from_style_str(style_id);

        Ok(Self {
            _canvas: canvas,
            gl,
            caps,
            camera: cam,
            theme,
            visibility_mask: default_visibility_mask(theme),
            layer_opacities: [None; STUDIO_LAYER_COUNT],
            programs,
            ubos,
            targets,
            state_cache: GlStateCache::default(),
            timer_ring,
            empty_vao: Some(empty_vao),
            empty_vao_tag: next_gpu_tag(),
            glyph_atlas_tex: None,
            glyph_atlas_bytes: 0,
            highlight_ring: HighlightRingGpu::default(),
            attached: None,
            terrain_cache: LruTileCache::new(DEFAULT_TILE_CACHE_CAPACITY),
            terrain_tile_bytes: 0,
            slots_scratch: Vec::with_capacity(24),
            missing_scratch: Vec::with_capacity(24),
            frame_scratch: FrameScratch::default(),
            tile_samples: Vec::new(),
            last_draw_calls: 0,
            in_flight_sync: None,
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
        let (world, slice_cache) = prepared.take_parts().map_err(|e| JsError::new(&e))?;
        self.attach_loaded_world(world, slice_cache, packed_glyph_metrics, glyph_atlas_r8, atlas_w, atlas_h)
            .map(|_| ())
    }

    pub fn set_style(&mut self, style_id: &str) {
        self.theme = ThemeId::from_style_str(style_id);
        self.visibility_mask = default_visibility_mask(self.theme);
        self.layer_opacities = [None; STUDIO_LAYER_COUNT];
    }

    pub fn set_layer_visibility(&mut self, layer_id: &str, visible: bool) {
        let Some(layer) = StudioLayerId::from_str(layer_id) else { return };
        if visible {
            self.visibility_mask |= layer.bit();
        } else {
            self.visibility_mask &= !layer.bit();
        }
    }

    pub fn set_visibility_mask(&mut self, lo: u32, hi: u32) {
        self.visibility_mask = u64::from(lo) | (u64::from(hi) << 32);
    }

    pub fn set_layer_opacity(&mut self, layer_id: &str, opacity: f32) {
        let Some(layer) = StudioLayerId::from_str(layer_id) else { return };
        if opacity.is_finite() {
            self.layer_opacities[layer.index()] = Some(opacity.clamp(0.0, 1.0));
        }
    }

    pub fn invalidate_region(&mut self, min_lon: f64, min_lat: f64, max_lon: f64, max_lat: f64) {
        self.invalidate_region_inner(min_lon, min_lat, max_lon, max_lat);
    }

    pub fn invalidate_settlement(&mut self, settlement_idx: u32) {
        self.invalidate_settlement_inner(settlement_idx);
    }

    pub fn set_planet_radius_meters(&mut self, radius_m: f64) {
        if radius_m.is_finite() && radius_m > 1.0 {
            self.camera.planet_radius_m = radius_m;
        }
    }

    pub fn set_highlight_ring(&mut self, lon_lat_flat: &[f64]) {
        if !self.disposed {
            self.highlight_ring.set(&self.gl, lon_lat_flat);
        }
    }

    pub fn resize(&mut self, width_px: f64, height_px: f64, dpr: f64) {
        self.camera.width_px = width_px.max(1.0);
        self.camera.height_px = height_px.max(1.0);
        self.camera.dpr = dpr.max(1.0);
        let (fb_w, fb_h) = (self.camera.fb_width(), self.camera.fb_height());
        self._canvas.set_width(fb_w);
        self._canvas.set_height(fb_h);
    }

    pub fn set_camera(&mut self, center_lon: f64, center_lat: f64, zoom: f64) {
        self.camera.center_lon = center_lon;
        self.camera.center_lat = clamp_lat(center_lat);
        self.camera.zoom = zoom;
    }

    /// Returns the compact 12-`f32`/entry snapshot of surviving visible symbols from the last frame:
    /// `[left_css, top_css, right_css, bottom_css, anchor_x_css, anchor_y_css, lon, lat, category, layer_id, entity_id, symbol_kind]`.
    pub fn visible_symbols_snapshot(&self) -> Vec<f32> {
        self.frame_scratch.label_grid.pack_drawn_symbols_f32()
    }

    /// Runs terrain RTT for missing visible tiles, uploads newly visible lazy overlays, prepares
    /// lazy visible cities, executes the full scene + post-process frame, and returns pending count.
    pub fn render_frame(
        &mut self,
        now: f64,
        max_rtt_tiles: u32,
        allow_sync_cities: bool,
        wait_gpu_done: bool,
    ) -> u32 {
        self.render_frame_inner(now, max_rtt_tiles, allow_sync_cities, wait_gpu_done)
    }

    pub fn pending_work(&self) -> u32 {
        let Some(att) = self.attached.as_ref() else { return 0 };
        let mut slots = Vec::new();
        let mut missing = Vec::new();
        resolve_slots_into(&self.camera, &|k| self.terrain_cache.contains(k), 4, &mut slots, &mut missing);
        (missing.len() + att.cities.pending_count()) as u32
    }

    pub fn last_gpu_timestamp_ms(&mut self) -> f64 {
        self.timer_ring.poll(&self.gl);
        self.timer_ring.take_last_gpu_ms().unwrap_or(f64::NAN)
    }

    pub fn finish_gpu(&mut self) {
        if !self.disposed {
            self.gl.finish();
            self.timer_ring.poll(&self.gl);
            if let Some(sync) = self.in_flight_sync.take() {
                self.gl.delete_sync(Some(&sync));
            }
        }
    }

    /// Non-blocking 0 ns WebGL2 GPU fence poll: returns `true` once the last submitted frame's
    /// GPU commands have completed (caps GPU queue depth to 1 frame -> zero command-queue lag).
    pub fn poll_gpu_fence(&mut self) -> bool {
        if self.disposed { return true; }
        let Some(sync) = self.in_flight_sync.as_ref() else { return true };
        let status = self.gl.client_wait_sync_with_u32(sync, 0, 0);
        if status == GL::ALREADY_SIGNALED || status == GL::CONDITION_SATISFIED || status == GL::WAIT_FAILED {
            if let Some(s) = self.in_flight_sync.take() {
                self.gl.delete_sync(Some(&s));
            }
            return true;
        }
        false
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
        self.capture_rgba_inner()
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
        if let Some(sync) = self.in_flight_sync.take() {
            self.gl.delete_sync(Some(&sync));
        }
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
