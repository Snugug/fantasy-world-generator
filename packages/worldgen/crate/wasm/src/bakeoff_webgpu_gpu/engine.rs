//! Top-level `#[wasm_bindgen]` GPU-First WebGPU engine (`BakeoffWebGpuGpuEngine`) for Contender A.

#![cfg(web_sys_unstable_apis)]

use std::fmt::Write as _;
use std::sync::Arc;

use fmg_worldgen::bakeoff_tiles::SliceTileCache;
use fmg_worldgen::bakeoff_world_gpu::WorldGpuCache;
use js_sys::{Array, Object};
use wasm_bindgen::prelude::*;
use web_sys::{
    GpuBindGroup, GpuBuffer, GpuCanvasContext, GpuDevice, GpuQueue, OffscreenCanvas,
};

use crate::bakeoff_runtime::{
    clamp_lat, decode_glyph_atlas, BakeoffPreparedWorld, CameraState, RenderSlot, ThemeId, TileKey,
};

use super::city_manager::CityGpuManager;
use super::device::wasm_memory_bytes;
use super::pipelines::{BakeoffWebGpuGpuPrecompile, GpuFirstPipelines};
use super::targets::{GlyphAtlasGpu, SceneTargets};
use super::terrain_gpu::TerrainGpuSystem;
use super::timestamps::TimestampRing;
use super::ubo_ring::DynamicUboRing;
use super::world_gpu::WorldGpuResources;

pub(super) struct TileTimingRecord {
    pub z: u32,
    pub x: u32,
    pub y: u32,
    pub total_ms: f64,
    pub compile_ms: f64,
    pub cpu_prep_ms: f64,
    pub upload_ms: f64,
}

/// Pure-Rust GPU-First WebGPU engine owned by Contender A's thin `OffscreenCanvas` worker.
#[wasm_bindgen]
pub struct BakeoffWebGpuGpuEngine {
    pub(super) _canvas: OffscreenCanvas,
    pub(super) device: GpuDevice,
    pub(super) queue: GpuQueue,
    pub(super) context: GpuCanvasContext,
    pub(super) frame_ubo: GpuBuffer,
    pub(super) frame_bg: GpuBindGroup,
    pub(super) ubo_ring: DynamicUboRing,
    pub(super) pipelines: GpuFirstPipelines,
    pub(super) targets: SceneTargets,
    pub(super) glyph_atlas: GlyphAtlasGpu,
    pub(super) terrain: TerrainGpuSystem,
    pub(super) world: WorldGpuResources,
    pub(super) cities: CityGpuManager,
    pub(super) timestamps: Option<TimestampRing>,
    pub(super) slice_cache: Arc<SliceTileCache>,
    pub(super) world_bounds: [f64; 4],
    pub(super) camera: CameraState,
    pub(super) theme: ThemeId,
    pub(super) slots_buf: Vec<RenderSlot>,
    pub(super) missing_buf: Vec<TileKey>,
    pub(super) tile_samples: Vec<TileTimingRecord>,
    pub(super) last_capture_dims: [u32; 3],
    pub(super) last_draw_calls: u32,
    pub(super) last_pending: u32,
    pub(super) disposed: bool,
}

#[wasm_bindgen]
impl BakeoffWebGpuGpuEngine {
    /// Attaches a `BakeoffPreparedWorld` + asynchronously pre-compiled pipelines and uploads all
    /// upload-once world GPU buffers (`WorldGpuCache::build`) via `mappedAtCreation`.
    #[allow(clippy::too_many_arguments)]
    pub fn from_prepared(
        canvas: OffscreenCanvas,
        precompile: &mut BakeoffWebGpuGpuPrecompile,
        resolved_pipelines: &Array,
        prepared: &mut BakeoffPreparedWorld,
        width_px: f64,
        height_px: f64,
        dpr: f64,
        packed_glyph_metrics: &[f32],
        glyph_atlas_r8: &[u8],
        atlas_w: u32,
        atlas_h: u32,
        style_id: &str,
    ) -> Result<BakeoffWebGpuGpuEngine, JsError> {
        let device = precompile.device.clone();
        let preferred_format = precompile.preferred_format;
        let ts_enabled = precompile.timestamp_query;
        let pipelines = GpuFirstPipelines::from_resolved(precompile, resolved_pipelines)?;

        let (world_arc, slice_cache) = prepared.take_parts().map_err(|e| JsError::new(&e))?;
        let atlas = decode_glyph_atlas(packed_glyph_metrics);
        let mut world_owned = Arc::try_unwrap(world_arc)
            .map_err(|_| JsError::new("BakeoffPreparedWorld world had extra strong references"))?;
        let world_gpu_cache = Arc::new(WorldGpuCache::build(&mut world_owned, &slice_cache, &atlas));
        let world_arc = Arc::new(world_owned);

        Self::init_gpu_state(
            canvas, device, preferred_format, ts_enabled, pipelines, world_arc, slice_cache,
            atlas, world_gpu_cache, width_px, height_px, dpr, glyph_atlas_r8, atlas_w, atlas_h, style_id,
        )
    }

    pub fn set_style(&mut self, style_id: &str) {
        self.theme = ThemeId::from_style_str(style_id);
    }

    pub fn set_camera(&mut self, center_lon: f64, center_lat: f64, zoom: f64) {
        self.camera.center_lon = center_lon;
        self.camera.center_lat = clamp_lat(center_lat);
        self.camera.zoom = zoom;
    }

    /// Pan/zoom frame: dispatches missing terrain tiles in 1 batched compute pass, drains/spawns
    /// lazy cities non-blockingly, runs GPU compute culling + label collision, and renders directly
    /// to the swapchain.
    pub fn pump_and_render(&mut self, frame_now_ms: f64, upload_budget_ms: f64) -> Result<u32, JsError> {
        if self.disposed {
            return Ok(0);
        }
        let city_samples = self.cities.drain_ready(&self.device, &self.pipelines.layouts, upload_budget_ms)?;
        self.record_city_samples(&city_samples);
        let vis_cities = self.cities.visible_settlement_indices(&self.camera);
        self.cities.request_visible_async(&vis_cities);

        self.dispatch_visible_terrain()?;
        self.render_current_frame(&vis_cities, frame_now_ms, false)?;
        let uncached_cities = vis_cities.iter().filter(|&&i| self.cities.get(i).is_none()).count();
        self.last_pending = (uncached_cities + self.cities.pending_count()) as u32;
        Ok(self.last_pending)
    }

    /// Settles the current viewpoint in 1 pass: computes ALL missing visible terrain tiles in 1
    /// batched compute pass, compiles ALL visible lazy cities in parallel on Rayon, uploads them,
    /// and renders 1 settled frame.
    pub fn settle_all(&mut self, frame_now_ms: f64) -> Result<u32, JsError> {
        if self.disposed {
            return Ok(0);
        }
        self.dispatch_visible_terrain()?;
        let vis_cities = self.cities.visible_settlement_indices(&self.camera);
        let city_samples =
            self.cities.settle_visible_sync(&self.device, &self.pipelines.layouts, &vis_cities)?;
        self.record_city_samples(&city_samples);
        self.render_current_frame(&vis_cities, frame_now_ms, false)?;
        self.last_pending = 0;
        Ok(1)
    }

    pub fn pending_tiles(&self) -> u32 {
        self.last_pending
    }

    /// Returns `{ slot, buffer, hasCompute }` for the last submitted timestamp readback slot, or `null`.
    pub fn take_timestamp_slot(&mut self) -> JsValue {
        let Some(ref mut ring) = self.timestamps else {
            return JsValue::NULL;
        };
        let Some((slot, buf, has_compute)) = ring.take_pending() else {
            return JsValue::NULL;
        };
        let obj = Object::new();
        let _ = js_sys::Reflect::set(&obj, &JsValue::from_str("slot"), &JsValue::from(slot));
        let _ = js_sys::Reflect::set(&obj, &JsValue::from_str("buffer"), &buf);
        let _ = js_sys::Reflect::set(&obj, &JsValue::from_str("hasCompute"), &JsValue::from(has_compute));
        obj.into()
    }

    /// Returns a completed timestamp readback slot to the ring after JS unmaps it.
    pub fn release_timestamp_slot(&mut self, slot: u32) {
        if let Some(ref mut ring) = self.timestamps {
            ring.release_slot(slot);
        }
    }

    /// Renders the current frame to a transient `rgba8unorm` (`RENDER_ATTACHMENT | COPY_SRC`)
    /// capture texture, copies to a `MAP_READ` staging buffer, and destroys the transient texture.
    pub fn prepare_capture_buffer(&mut self) -> Result<GpuBuffer, JsError> {
        if self.disposed {
            return Err(JsError::new("BakeoffWebGpuGpuEngine already disposed"));
        }
        self.dispatch_visible_terrain()?;
        let vis_cities = self.cities.visible_settlement_indices(&self.camera);
        let _ = self.cities.settle_visible_sync(&self.device, &self.pipelines.layouts, &vis_cities)?;
        let (buf, dims) = self.render_and_capture(&vis_cities)?;
        self.last_capture_dims = dims;
        Ok(buf)
    }

    pub fn capture_dims(&self) -> Vec<u32> {
        self.last_capture_dims.to_vec()
    }

    pub fn stats_json(&self) -> String {
        let tracked = self.tracked_gpu_bytes();
        let mut out = String::with_capacity(256 + self.tile_samples.len() * 96);
        let _ = write!(
            out,
            "{{\"pendingTiles\":{},\"cachedTiles\":{},\"drawCalls\":{},\"wasmMemoryBytes\":{},\"trackedGpuBytes\":{},\"tileSamples\":[",
            self.pending_tiles(),
            self.terrain.cached_count(),
            self.last_draw_calls,
            wasm_memory_bytes(),
            tracked,
        );
        for (i, s) in self.tile_samples.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            let _ = write!(
                out,
                "{{\"z\":{},\"x\":{},\"y\":{},\"totalMs\":{:.3},\"queueWaitMs\":0.000,\"compileMs\":{:.3},\"cpuPrepMs\":{:.3},\"gpuComputeMs\":0.000,\"uploadMs\":{:.3}}}",
                s.z, s.x, s.y, s.total_ms, s.compile_ms, s.cpu_prep_ms, s.upload_ms,
            );
        }
        out.push_str("]}");
        out
    }

    pub fn capital_coords(&self) -> Vec<f64> {
        let (lon, lat) = self.slice_cache.capital_coord();
        vec![lon, lat]
    }

    pub fn bounds(&self) -> Vec<f64> {
        self.world_bounds.to_vec()
    }

    pub fn dispose(&mut self) {
        if self.disposed {
            return;
        }
        self.disposed = true;
        self.terrain.destroy();
        self.world.destroy();
        self.cities.destroy();
        if let Some(ref mut ts) = self.timestamps {
            ts.destroy();
        }
        self.targets.destroy();
        self.glyph_atlas.destroy();
        self.ubo_ring.destroy();
        self.frame_ubo.destroy();
        self.context.unconfigure();
    }
}
