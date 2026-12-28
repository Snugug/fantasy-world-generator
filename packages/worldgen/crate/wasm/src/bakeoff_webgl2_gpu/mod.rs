//! Pure Rust/WASM (`web-sys`) GPU-First Studio WebGL2 engine (`BakeoffWebGl2GpuEngine`):
//! - 49-layer × 4-theme production Studio draw plan with dynamic `u64` layer visibility mask
//! - Overlapped parallel GLSL 300 es compile (`KHR_parallel_shader_compile`, all 14 programs)
//! - GPU terrain RTT rasterization into `260×260` `R32F` FBOs via 2048-wide `texelFetch` tables
//! - Lazy on-demand GPU upload for all 15 optional world overlays (0 ms / 0 B when hidden)
//! - Upload-once 16×16 RTC world scene, lazy on-demand cities with GPU `(sh, sh)` shadow pass,
//!   GPU ward highlight ring, and synchronous visible-symbol picking snapshots

pub mod cities;
mod cities_rural;
mod city_layers;
pub mod draw_cmd;
mod engine_attach;
mod engine_invalidate;
mod engine_ops;
pub(crate) mod engine_relabel;
pub mod gl_context;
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
    clamp_lat, default_visibility_mask, CameraState, LruTileCache, RenderSlot, ThemeId, TileKey,
    DEFAULT_TILE_CACHE_CAPACITY,
};

use engine_attach::AttachedWorld;
use gl_context::{create_webgl2_gpu_context, GlCaps};
use highlight_gpu::HighlightRingGpu;
use label_cull::LabelIndexStreams;
use programs::ProgramBank;
use render_plan::FrameScratch;
use state_cache::GlStateCache;
use targets::MrtTargets;
use terrain_rtt::TerrainTileTex;
use ubo_ring::UboRing;
use world_gpu::next_gpu_tag;

#[wasm_bindgen]
pub struct BakeoffWebGl2GpuEngine {
    canvas: OffscreenCanvas,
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
    label_streams: LabelIndexStreams,
    empty_vao: Option<WebGlVertexArrayObject>,
    empty_vao_tag: u64,
    glyph_atlas_tex: Option<(WebGlTexture, u64)>,
    highlight_ring: HighlightRingGpu,
    attached: Option<AttachedWorld>,
    terrain_cache: LruTileCache<TerrainTileTex>,
    slots_scratch: Vec<RenderSlot>,
    missing_scratch: Vec<TileKey>,
    frame_scratch: FrameScratch,
    in_flight_sync: Option<WebGlSync>,
    last_pending_terrain_tiles: u32,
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
        let theme = ThemeId::from_style_str(style_id);

        Ok(Self {
            canvas,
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
            label_streams: LabelIndexStreams::default(),
            empty_vao: Some(empty_vao),
            empty_vao_tag: next_gpu_tag(),
            glyph_atlas_tex: None,
            highlight_ring: HighlightRingGpu::default(),
            attached: None,
            terrain_cache: LruTileCache::new(DEFAULT_TILE_CACHE_CAPACITY),
            slots_scratch: Vec::with_capacity(24),
            missing_scratch: Vec::with_capacity(24),
            frame_scratch: FrameScratch::default(),
            in_flight_sync: None,
            last_pending_terrain_tiles: 0,
            disposed: false,
        })
    }

    pub fn set_style(&mut self, style_id: &str) {
        self.theme = ThemeId::from_style_str(style_id);
        self.visibility_mask = default_visibility_mask(self.theme);
        self.layer_opacities = [None; STUDIO_LAYER_COUNT];
    }

    pub fn set_layer_visibility(&mut self, layer_id: &str, visible: bool) {
        let Some(layer) = StudioLayerId::from_id(layer_id) else { return };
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
        let Some(layer) = StudioLayerId::from_id(layer_id) else { return };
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
        self.canvas.set_width(fb_w);
        self.canvas.set_height(fb_h);
    }

    pub fn set_camera(&mut self, center_lon: f64, center_lat: f64, zoom: f64) {
        self.camera.center_lon = center_lon;
        self.camera.center_lat = clamp_lat(center_lat);
        self.camera.zoom = zoom;
    }

    /// Returns the compact 12-`f32`/entry snapshot of surviving visible symbols from the last frame:
    /// `[left_css, top_css, right_css, bottom_css, anchor_x_css, anchor_y_css, lon, lat, category, layer_id, entity_id, symbol_kind]`.
    pub fn visible_symbols_snapshot(&self) -> js_sys::Float32Array {
        js_sys::Float32Array::from(self.frame_scratch.label_grid.drawn_symbols_packed())
    }

    /// Runs terrain RTT for missing visible tiles, uploads newly visible lazy overlays, prepares
    /// lazy visible cities, executes the full scene + post-process frame, and returns pending count.
    pub fn render_frame(&mut self, max_rtt_tiles: u32) -> u32 {
        self.render_frame_inner(max_rtt_tiles)
    }

    /// Terrain RTT tiles still missing after the last `render_frame` (excludes lazy background cities).
    pub fn pending_terrain_tiles(&self) -> u32 {
        self.last_pending_terrain_tiles
    }

    /// Non-blocking O(1) check whether any background Rayon city or rural-site scene is ready to upload.
    pub fn has_ready_sites(&self) -> bool {
        self.attached.as_ref().is_some_and(|a| a.cities.has_ready())
    }

    /// Non-blocking 0 ns WebGL2 GPU fence poll: returns `true` once the last submitted frame's
    /// GPU commands have completed (caps GPU queue depth to 1 frame -> zero command-queue lag).
    pub fn poll_gpu_fence(&mut self) -> bool {
        if self.disposed || self.gl.is_context_lost() {
            if let Some(s) = self.in_flight_sync.take() {
                self.gl.delete_sync(Some(&s));
            }
            return true;
        }
        let Some(sync) = self.in_flight_sync.as_ref() else { return true };
        let status = self.gl.client_wait_sync_with_u32(sync, 0, 0);
        if status != GL::TIMEOUT_EXPIRED {
            if let Some(s) = self.in_flight_sync.take() {
                self.gl.delete_sync(Some(&s));
            }
            return true;
        }
        false
    }

    /// Draws the current view whole (every town prepared) and returns its pixels, top row first.
    #[wasm_bindgen(unchecked_return_type = "{ width: number; height: number; rgba: Uint8Array }")]
    pub fn capture_rgba(&mut self) -> Result<js_sys::Object, JsError> {
        let (width, height, rgba) = self.capture_rgba_inner()?;
        let out = js_sys::Object::new();
        for (key, value) in [
            ("width", JsValue::from(width)),
            ("height", JsValue::from(height)),
            ("rgba", js_sys::Uint8Array::from(rgba.as_slice()).into()),
        ] {
            js_sys::Reflect::set(&out, &JsValue::from_str(key), &value)
                .map_err(|e| JsError::new(&format!("capture result: {e:?}")))?;
        }
        Ok(out)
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
        self.targets.dispose(&self.gl);
        self.ubos.dispose(&self.gl);
        self.programs.dispose(&self.gl);
    }
}
