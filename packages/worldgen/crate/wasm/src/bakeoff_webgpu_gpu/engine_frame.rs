//! Internal frame orchestration, terrain dispatch, target resizing, and transient RGBA8 capture
//! helpers for `BakeoffWebGpuGpuEngine` (`engine.rs`).

#![cfg(web_sys_unstable_apis)]

use std::sync::Arc;

use fmg_worldgen::bakeoff_tiles::{GlyphMetricsTable, SliceTileCache};
use fmg_worldgen::bakeoff_world_gpu::WorldGpuCache;
use fmg_worldgen::loaded_world::LoadedWorld;
use wasm_bindgen::JsError;
use web_sys::{
    GpuBindGroup, GpuBindGroupDescriptor, GpuBindGroupEntry, GpuBindGroupLayout, GpuBuffer,
    GpuBufferBinding, GpuBufferDescriptor, GpuDevice, GpuTextureFormat, OffscreenCanvas,
};

use crate::bakeoff_runtime::{
    build_frame_uniforms, clamp_lat, resolve_slots_into, visible_world_bounds_nx_ny, CameraState,
    ThemeId,
};

use super::city_gpu::GpuCityEntry;
use super::city_manager::{CityGpuManager, CityUploadSample};
use super::city_pass::{write_city_frame_ubos, CITY_UBO_SLOT_STRIDE};
use super::compute_pass::encode_cull_and_labels_compute;
use super::device::{
    aligned_rgba_bytes_per_row, buf_usage, configure_canvas_context, dynamic_ubo_stride, js_err,
};
use super::engine::{BakeoffWebGpuGpuEngine, TileTimingRecord};
use super::pipelines::GpuFirstPipelines;
use super::render_pass::{encode_capture_copy, encode_post_pass, encode_scene_pass};
use super::targets::{create_transient_capture_target, GlyphAtlasGpu, SceneTargets};
use super::terrain_gpu::TerrainGpuSystem;
use super::timestamps::TimestampRing;
use super::ubo_ring::DynamicUboRing;
use super::world_bundles::ensure_world_bundles;
use super::world_gpu::WorldGpuResources;

fn create_frame_ubo(
    device: &GpuDevice,
    frame_bgl: &GpuBindGroupLayout,
) -> Result<(GpuBuffer, GpuBindGroup), JsError> {
    let desc = GpuBufferDescriptor::new(128, buf_usage::UNIFORM | buf_usage::COPY_DST);
    desc.set_label("gf-frame-ubo");
    let buf = device.create_buffer(&desc).map_err(|e| js_err("gf-frame-ubo", e))?;
    let binding = GpuBufferBinding::new(&buf);
    binding.set_offset(0);
    binding.set_size(128);
    let entries = [GpuBindGroupEntry::new_with_gpu_buffer_binding(0, &binding)];
    let bg_desc = GpuBindGroupDescriptor::new(&entries, frame_bgl);
    bg_desc.set_label("gf-frame-bg");
    Ok((buf, device.create_bind_group(&bg_desc)))
}

impl BakeoffWebGpuGpuEngine {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn init_gpu_state(
        canvas: OffscreenCanvas,
        device: GpuDevice,
        preferred_format: GpuTextureFormat,
        ts_enabled: bool,
        pipelines: GpuFirstPipelines,
        world_arc: Arc<LoadedWorld>,
        slice_cache: Arc<SliceTileCache>,
        atlas: Arc<GlyphMetricsTable>,
        world_gpu_cache: Arc<WorldGpuCache>,
        width_px: f64,
        height_px: f64,
        dpr: f64,
        glyph_atlas_r8: &[u8],
        atlas_w: u32,
        atlas_h: u32,
        style_id: &str,
    ) -> Result<Self, JsError> {
        let b = &world_arc.state.meta.bounds;
        let world_bounds = [b.min_lon, b.min_lat, b.max_lon, b.max_lat];
        let camera = CameraState {
            center_lon: (b.min_lon + b.max_lon) * 0.5,
            center_lat: clamp_lat((b.min_lat + b.max_lat) * 0.5),
            zoom: 5.0,
            width_px: width_px.max(1.0),
            height_px: height_px.max(1.0),
            dpr: dpr.max(1.0),
            planet_radius_m: world_arc.state.meta.planet_radius_meters,
        };
        let (fb_w, fb_h) = (camera.fb_width(), camera.fb_height());
        if canvas.width() != fb_w { canvas.set_width(fb_w); }
        if canvas.height() != fb_h { canvas.set_height(fb_h); }

        let context = configure_canvas_context(&canvas, &device, preferred_format)?;
        let queue = device.queue();
        let stride = dynamic_ubo_stride(device.limits().min_uniform_buffer_offset_alignment());
        let (frame_ubo, frame_bg) = create_frame_ubo(&device, &pipelines.layouts.frame_bgl)?;
        let ubo_ring = DynamicUboRing::new(&device, &pipelines.layouts.tile_ubo_bgl, stride)?;
        let targets = SceneTargets::new(
            &device, &pipelines.layouts.post_standalone_bgl, &pipelines.layouts.linear_sampler,
            fb_w, fb_h,
        )?;
        let glyph_atlas = GlyphAtlasGpu::upload(
            &device, &queue, &pipelines.layouts.symbol_atlas_bgl, &pipelines.layouts.linear_sampler,
            glyph_atlas_r8, atlas_w, atlas_h,
        )?;
        let terrain = TerrainGpuSystem::upload(&device, &pipelines.layouts, &world_gpu_cache.terrain)?;
        let world = WorldGpuResources::upload(
            &device, &pipelines.layouts, &world_gpu_cache.scene, &world_gpu_cache.labels,
        )?;
        let cities = CityGpuManager::new(world_arc, Arc::clone(&slice_cache), atlas, world_gpu_cache);
        let timestamps = TimestampRing::try_new(&device, ts_enabled)?;

        Ok(Self {
            _canvas: canvas, device, queue, context, frame_ubo, frame_bg, ubo_ring, pipelines,
            targets, glyph_atlas, terrain, world, cities, timestamps, slice_cache, world_bounds,
            camera, theme: ThemeId::from_style_str(style_id),
            slots_buf: Vec::with_capacity(24), missing_buf: Vec::with_capacity(16),
            tile_samples: Vec::new(),
            last_capture_dims: [fb_w, fb_h, aligned_rgba_bytes_per_row(fb_w)],
            last_draw_calls: 0, last_pending: 0, disposed: false,
        })
    }

    pub(super) fn tracked_gpu_bytes(&self) -> u64 {
        self.terrain.tracked_gpu_bytes()
            + self.world.gpu_bytes
            + self.cities.tracked_gpu_bytes()
            + self.targets.tracked_gpu_bytes()
            + self.glyph_atlas.gpu_bytes
            + self.ubo_ring.gpu_bytes()
            + self.timestamps.as_ref().map_or(0, TimestampRing::tracked_gpu_bytes)
            + 128
    }

    pub(super) fn dispatch_visible_terrain(&mut self) -> Result<(), JsError> {
        let terrain = &self.terrain;
        resolve_slots_into(&self.camera, &|k| terrain.has_tile(k), 4, &mut self.slots_buf, &mut self.missing_buf);
        if !self.missing_buf.is_empty() {
            let (built, prep_ms) = self.terrain.dispatch_missing_batch(
                &self.device, &self.queue, &self.pipelines, &self.missing_buf,
            )?;
            let per_tile = if built.is_empty() { 0.0 } else { prep_ms / built.len() as f64 };
            for k in built {
                self.tile_samples.push(TileTimingRecord {
                    z: k.z, x: k.x, y: k.y, total_ms: per_tile, compile_ms: 0.0,
                    cpu_prep_ms: per_tile, upload_ms: 0.0,
                });
            }
            let terrain = &self.terrain;
            resolve_slots_into(&self.camera, &|k| terrain.has_tile(k), 4, &mut self.slots_buf, &mut self.missing_buf);
        }
        Ok(())
    }

    pub(super) fn record_city_samples(&mut self, samples: &[CityUploadSample]) {
        let z = self.camera.zoom.floor().max(7.0) as u32;
        for s in samples {
            self.tile_samples.push(TileTimingRecord {
                z, x: s.index as u32, y: 0,
                total_ms: s.compile_ms + s.upload_ms,
                compile_ms: s.compile_ms,
                cpu_prep_ms: 0.0,
                upload_ms: s.upload_ms,
            });
        }
    }

    fn ensure_targets_size(&mut self, fb_w: u32, fb_h: u32) -> Result<(), JsError> {
        if self.targets.width == fb_w && self.targets.height == fb_h {
            return Ok(());
        }
        self.targets.destroy();
        self.targets = SceneTargets::new(
            &self.device, &self.pipelines.layouts.post_standalone_bgl,
            &self.pipelines.layouts.linear_sampler, fb_w, fb_h,
        )?;
        Ok(())
    }

    pub(super) fn render_current_frame(
        &mut self,
        vis_city_indices: &[usize],
        now_ms: f64,
        skip_timestamps: bool,
    ) -> Result<(), JsError> {
        self.ensure_targets_size(self.camera.fb_width(), self.camera.fb_height())?;
        let active_cities: Vec<(usize, &GpuCityEntry)> = vis_city_indices
            .iter()
            .filter_map(|&idx| self.cities.get(idx).map(|c| (idx, c)))
            .collect();
        let needed_ubos = self.world.total_world_ubo_slots + (active_cities.len() as u32) * CITY_UBO_SLOT_STRIDE;
        if self.ubo_ring.ensure_capacity(&self.device, &self.pipelines.layouts.tile_ubo_bgl, needed_ubos)? {
            self.world.invalidate_bundles();
        }
        ensure_world_bundles(
            &mut self.world, &self.device, &self.pipelines, &self.frame_bg, &self.ubo_ring,
            &self.glyph_atlas.bind_group, self.theme, !active_cities.is_empty(),
        )?;

        let view_bounds = visible_world_bounds_nx_ny(&self.camera);
        let frame_ubo = build_frame_uniforms(self.theme, &self.camera, (now_ms * 0.001) as f32);
        self.queue.write_buffer_with_u32_and_u8_slice(&self.frame_ubo, 0, frame_ubo.as_bytes()).map_err(|e| js_err("frame ubo", e))?;
        self.ubo_ring.begin_frame();
        let _ = self.world.write_frame_ubos(&self.camera, self.theme, view_bounds, &mut self.ubo_ring);
        let city_slots = write_city_frame_ubos(&self.camera, self.theme, &active_cities, self.world.total_world_ubo_slots, &mut self.ubo_ring);
        self.ubo_ring.flush(&self.queue)?;

        let ts_slot = if skip_timestamps { None } else { self.timestamps.as_mut().and_then(TimestampRing::begin_frame) };
        let ts_ref = ts_slot.and_then(|_| self.timestamps.as_ref());
        let swap_tex = self.context.get_current_texture().map_err(|e| js_err("get_current_texture", e))?;
        let swap_view = swap_tex.create_view().map_err(|e| js_err("swap view", e))?;

        let encoder = self.device.create_command_encoder();
        encode_cull_and_labels_compute(&self.queue, &encoder, &self.pipelines, &self.world, &self.camera, view_bounds, ts_ref)?;
        let scene_draws = encode_scene_pass(
            &self.device, &self.queue, &encoder, &self.pipelines, &self.targets, &self.frame_bg,
            &self.ubo_ring, &self.glyph_atlas.bind_group, &mut self.terrain, &self.world,
            &active_cities, &city_slots, &self.slots_buf, &self.camera, self.theme, ts_ref,
        )?;
        encode_post_pass(&encoder, &self.pipelines, &self.frame_bg, &self.targets, self.theme, &swap_view, false, ts_ref)?;
        if let (Some(slot), Some(ref mut ring)) = (ts_slot, &mut self.timestamps) {
            ring.resolve_frame(&encoder, slot, true)?;
        }
        self.queue.submit(&[encoder.finish()]);
        self.last_draw_calls = scene_draws + 1;
        Ok(())
    }

    /// Allocates a transient `rgba8unorm` (`RENDER_ATTACHMENT | COPY_SRC`) capture target solely
    /// for readback, copies to `MAP_READ` staging buffer, and destroys the transient texture!
    pub(super) fn render_and_capture(&mut self, vis_city_indices: &[usize]) -> Result<(GpuBuffer, [u32; 3]), JsError> {
        let (fb_w, fb_h) = (self.camera.fb_width(), self.camera.fb_height());
        self.render_current_frame(vis_city_indices, 0.0, true)?;

        let (cap_tex, cap_view) = create_transient_capture_target(&self.device, fb_w, fb_h)?;
        let bytes_per_row = aligned_rgba_bytes_per_row(fb_w);
        let buf_desc = GpuBufferDescriptor::new(bytes_per_row * fb_h, buf_usage::MAP_READ | buf_usage::COPY_DST);
        buf_desc.set_label("gf-capture-readback");
        let staging = self.device.create_buffer(&buf_desc).map_err(|e| js_err("capture buffer", e))?;

        let encoder = self.device.create_command_encoder();
        encode_post_pass(&encoder, &self.pipelines, &self.frame_bg, &self.targets, self.theme, &cap_view, true, None)?;
        encode_capture_copy(&encoder, &cap_tex, &staging, fb_w, fb_h, bytes_per_row)?;
        self.queue.submit(&[encoder.finish()]);
        cap_tex.destroy();
        Ok((staging, [fb_w, fb_h, bytes_per_row]))
    }
}
