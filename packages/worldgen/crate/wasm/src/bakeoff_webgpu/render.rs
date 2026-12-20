//! WebGPU renderer state coordinator: `@group(0)` FrameUniforms, lean per-tile dynamic UBO ring,
//! `LruTileCache<GpuTile>` with per-tile cached `GPURenderBundle`s, optional hardware
//! `timestamp-query` ring, and clean transient `RGBA8` readback orchestration.

#![cfg(web_sys_unstable_apis)]

use fmg_worldgen::bakeoff_tiles::CompiledSliceTile;
use wasm_bindgen::JsError;
use web_sys::{
    GpuBindGroup, GpuBindGroupDescriptor, GpuBindGroupEntry, GpuBindGroupLayout, GpuBuffer,
    GpuBufferBinding, GpuBufferDescriptor, GpuCanvasContext, GpuDevice, GpuQueue, OffscreenCanvas,
};

use crate::bakeoff_runtime::{
    build_frame_uniforms, now_ms, slice_draw_plan_ref, CameraState, FrameUniforms, LruTileCache,
    RenderSlot, ThemeId, TileKey, DEFAULT_TILE_CACHE_CAPACITY,
};

use super::bundles::{record_tile_bundles, zoom_visibility_mask, BundleEncoderTemplates};
use super::device::{
    buf_usage, configure_canvas_context, dynamic_ubo_stride, js_err, parse_canvas_format,
};
use super::gpu_tile::{compute_tile_pass_slots, GpuTile, TileUploadScratch};
use super::gpu_timer::GpuTimestampRing;
use super::pipelines::PipelineCache;
use super::render_pass::{
    count_frame_draw_calls, encode_capture_frame, encode_post_pass, encode_scene_pass,
    PassBundleScratch,
};
use super::targets::{GlyphAtlasGpu, SceneTargets};
use super::ubo_ring::DynamicUboRing;

/// Complete WebGPU renderer owning device/queue/context, precompiled pipelines, targets, and tiles.
pub struct WebGpuRenderer {
    device: GpuDevice,
    queue: GpuQueue,
    context: GpuCanvasContext,
    frame_ubo: GpuBuffer,
    frame_bg: GpuBindGroup,
    ubo_ring: DynamicUboRing,
    pipelines: PipelineCache,
    targets: SceneTargets,
    glyph_atlas: GlyphAtlasGpu,
    bundle_templates: BundleEncoderTemplates,
    gpu_timer: Option<GpuTimestampRing>,
    tile_cache: LruTileCache<GpuTile>,
    upload_scratch: TileUploadScratch,
    visible_tiles_scratch: Vec<(TileKey, [f32; 16])>,
    pass_scratch: PassBundleScratch,
    cached_tiles_bytes: u64,
    next_tile_gen: u64,
    last_draw_calls: u32,
}

fn create_frame_ubo(
    device: &GpuDevice,
    frame_bgl: &GpuBindGroupLayout,
) -> Result<(GpuBuffer, GpuBindGroup), JsError> {
    let desc = GpuBufferDescriptor::new(128, buf_usage::UNIFORM | buf_usage::COPY_DST);
    desc.set_label("frame-ubo");
    let buf = device.create_buffer(&desc).map_err(|e| js_err("frame-ubo", e))?;
    let binding = GpuBufferBinding::new(&buf);
    binding.set_offset(0);
    binding.set_size(128);
    let entries = [GpuBindGroupEntry::new_with_gpu_buffer_binding(0, &binding)];
    let bg_desc = GpuBindGroupDescriptor::new(&entries, frame_bgl);
    bg_desc.set_label("frame-bg");
    let bg = device.create_bind_group(&bg_desc);
    Ok((buf, bg))
}

impl WebGpuRenderer {
    #[allow(clippy::too_many_arguments)]
    pub fn from_precompiled(
        canvas: &OffscreenCanvas,
        device: GpuDevice,
        preferred_format_str: &str,
        timestamp_query: bool,
        fb_width: u32,
        fb_height: u32,
        pipelines: PipelineCache,
        glyph_atlas_r8: &[u8],
        atlas_w: u32,
        atlas_h: u32,
    ) -> Result<Self, JsError> {
        let preferred_format = parse_canvas_format(preferred_format_str);
        let context = configure_canvas_context(canvas, &device, preferred_format)?;
        let queue = device.queue();
        let min_align = device.limits().min_uniform_buffer_offset_alignment();
        let stride = dynamic_ubo_stride(min_align);

        let (frame_ubo, frame_bg) = create_frame_ubo(&device, &pipelines.layouts.frame_bgl)?;
        let ubo_ring = DynamicUboRing::new(&device, &pipelines.layouts.mesh_tile_bgl, stride)?;
        let targets = SceneTargets::new(
            &device, &pipelines.layouts.post_bgl, &pipelines.layouts.linear_sampler,
            fb_width, fb_height,
        )?;
        let glyph_atlas = GlyphAtlasGpu::upload(
            &device, &queue, &pipelines.layouts.symbol_atlas_bgl,
            &pipelines.layouts.linear_sampler, glyph_atlas_r8, atlas_w, atlas_h,
        )?;
        let gpu_timer = if timestamp_query { GpuTimestampRing::new(&device).ok() } else { None };

        Ok(Self {
            device, queue, context, frame_ubo, frame_bg, ubo_ring, pipelines, targets, glyph_atlas,
            bundle_templates: BundleEncoderTemplates::new(),
            gpu_timer,
            tile_cache: LruTileCache::new(DEFAULT_TILE_CACHE_CAPACITY),
            upload_scratch: TileUploadScratch::default(),
            visible_tiles_scratch: Vec::with_capacity(24),
            pass_scratch: PassBundleScratch::default(),
            cached_tiles_bytes: 0,
            next_tile_gen: 1,
            last_draw_calls: 0,
        })
    }

    #[inline]
    pub fn has_tile(&self, key: TileKey) -> bool {
        self.tile_cache.contains(key)
    }

    #[inline]
    pub fn cached_tile_count(&self) -> usize {
        self.tile_cache.len()
    }

    #[inline]
    pub fn last_draw_calls(&self) -> u32 {
        self.last_draw_calls
    }

    pub fn tracked_gpu_bytes(&self) -> u64 {
        let timer_bytes = self.gpu_timer.as_ref().map_or(0, GpuTimestampRing::gpu_bytes);
        self.cached_tiles_bytes
            + self.targets.tracked_gpu_bytes()
            + self.glyph_atlas.gpu_bytes
            + self.ubo_ring.gpu_bytes()
            + timer_bytes
            + 128
    }

    /// Uploads a compiled tile using `r32float` terrain + 1 packed `mappedAtCreation` buffer.
    /// Returns `(cpu_prep_ms, upload_ms)` and pins `z <= DEFAULT_PIN_MAX_ZOOM` (`z <= 5`).
    pub fn upload_ready_tile(
        &mut self,
        key: TileKey,
        tile: &CompiledSliceTile,
    ) -> Result<(f64, f64), JsError> {
        let t_prep0 = now_ms();
        let (meshes, _) = GpuTile::prepare_cpu(tile, &mut self.upload_scratch);
        let (pass_local, ubo_count) = compute_tile_pass_slots(&meshes);
        let cpu_prep_ms = (now_ms() - t_prep0).max(0.0);

        let t_up0 = now_ms();
        let (ubo_base, high_water) = self.ubo_ring.allocate_slots(ubo_count);
        if let Err(e) = self.ensure_ubo_capacity(high_water) {
            self.ubo_ring.free_slots(ubo_base, ubo_count);
            return Err(e);
        }
        let gen = self.next_tile_gen;
        self.next_tile_gen = self.next_tile_gen.wrapping_add(1).max(1);
        let gpu_tile = match GpuTile::upload_prepared(
            &self.device, &self.queue, &self.pipelines.layouts.terrain_tile_bgl,
            &self.ubo_ring.buffer, &self.pipelines.layouts.terrain_sampler,
            &self.upload_scratch, meshes, ubo_base, ubo_count, pass_local, gen,
        ) {
            Ok(t) => t,
            Err(e) => {
                self.ubo_ring.free_slots(ubo_base, ubo_count);
                return Err(e);
            }
        };
        let upload_ms = (now_ms() - t_up0).max(0.0);

        self.cached_tiles_bytes += gpu_tile.gpu_bytes;
        let evicted = self.tile_cache.insert_default_pinned(key, gpu_tile);
        for (_, mut old) in evicted {
            self.cached_tiles_bytes = self.cached_tiles_bytes.saturating_sub(old.gpu_bytes);
            self.ubo_ring.free_slots(old.ubo_base, old.ubo_count);
            old.destroy();
        }
        Ok((cpu_prep_ms, upload_ms))
    }

    fn ensure_ubo_capacity(&mut self, needed_slots: u32) -> Result<(), JsError> {
        if self.ubo_ring.ensure_capacity(
            &self.device, &self.pipelines.layouts.mesh_tile_bgl, needed_slots,
        )? {
            for k in self.tile_cache.keys() {
                if let Some(t) = self.tile_cache.get_mut(k) {
                    t.rebuild_terrain_bind_group(
                        &self.device, &self.pipelines.layouts.terrain_tile_bgl,
                        &self.ubo_ring.buffer, &self.pipelines.layouts.terrain_sampler,
                    );
                }
            }
        }
        Ok(())
    }

    fn ensure_targets_size(&mut self, fb_w: u32, fb_h: u32) -> Result<(), JsError> {
        if self.targets.width == fb_w && self.targets.height == fb_h {
            return Ok(());
        }
        self.targets.destroy();
        self.targets = SceneTargets::new(
            &self.device, &self.pipelines.layouts.post_bgl, &self.pipelines.layouts.linear_sampler,
            fb_w, fb_h,
        )?;
        Ok(())
    }

    fn prepare_visible_and_uniforms(
        &mut self,
        cam: &CameraState,
        theme: ThemeId,
        slots: &[RenderSlot],
        frame_now_ms: f64,
    ) -> Result<(), JsError> {
        let plan = slice_draw_plan_ref(theme);
        let zoom_mask = zoom_visibility_mask(plan, cam.zoom);
        let ubo_gen = self.ubo_ring.generation;

        self.visible_tiles_scratch.clear();
        for slot in slots {
            if !self.visible_tiles_scratch.iter().any(|(k, _)| *k == slot.data) {
                self.visible_tiles_scratch.push((slot.data, slot.matrix_wgpu));
            }
        }
        for &(data_key, _) in &self.visible_tiles_scratch {
            let Some(tile) = self.tile_cache.get_mut(data_key) else {
                continue;
            };
            if !tile.bundles_match(theme, zoom_mask, ubo_gen) {
                let recorded = record_tile_bundles(
                    &self.device, &self.bundle_templates, &self.pipelines, tile,
                    &self.frame_bg, &self.ubo_ring.mesh_tile_bg, &self.glyph_atlas.bind_group,
                    plan, theme, zoom_mask, ubo_gen, self.ubo_ring.stride,
                )?;
                tile.cached_bundles = Some(recorded);
            }
        }

        let frame_ubo: FrameUniforms = build_frame_uniforms(theme, cam, (frame_now_ms * 0.001) as f32);
        self.queue
            .write_buffer_with_u32_and_u8_slice(&self.frame_ubo, 0, frame_ubo.as_bytes())
            .map_err(|e| js_err("write frame ubo", e))?;
        self.ubo_ring.upload_visible_tiles(
            &self.queue, &self.tile_cache, &self.visible_tiles_scratch, plan,
        )?;
        self.last_draw_calls = count_frame_draw_calls(&self.tile_cache, slots);
        Ok(())
    }

    /// Renders one complete frame (4x MSAA MRT scene pass + standalone post-process + GPU timer).
    pub fn render_frame(
        &mut self,
        cam: &CameraState,
        theme: ThemeId,
        slots: &[RenderSlot],
        frame_now_ms: f64,
    ) -> Result<(), JsError> {
        self.ensure_targets_size(cam.fb_width(), cam.fb_height())?;
        self.prepare_visible_and_uniforms(cam, theme, slots, frame_now_ms)?;
        let swap_tex = self.context.get_current_texture().map_err(|e| js_err("get_current_texture", e))?;
        let swap_view = swap_tex.create_view().map_err(|e| js_err("swapchain view", e))?;
        let ts_writes = self.gpu_timer.as_mut().and_then(GpuTimestampRing::begin_frame);
        let encoder = self.device.create_command_encoder();
        encode_scene_pass(
            &encoder, &self.targets, &self.tile_cache, theme, slots,
            &mut self.pass_scratch, ts_writes.as_ref().map(|t| &t.scene),
        )?;
        encode_post_pass(
            &encoder, &self.pipelines, &self.frame_bg, &self.targets, theme, &swap_view,
            false, ts_writes.as_ref().map(|t| &t.post),
        )?;
        if let (Some(timer), Some(ts)) = (self.gpu_timer.as_mut(), ts_writes) {
            timer.resolve_frame(&encoder, ts.slot);
        }
        self.queue.submit(&[encoder.finish()]);
        Ok(())
    }

    /// Renders the current frame and copies exact top-down `RGBA8` pixels into a `MAP_READ` buffer.
    pub fn render_and_capture(
        &mut self,
        cam: &CameraState,
        theme: ThemeId,
        slots: &[RenderSlot],
        frame_now_ms: f64,
    ) -> Result<(GpuBuffer, [u32; 3]), JsError> {
        let (fb_w, fb_h) = (cam.fb_width(), cam.fb_height());
        self.ensure_targets_size(fb_w, fb_h)?;
        self.prepare_visible_and_uniforms(cam, theme, slots, frame_now_ms)?;
        let (cmd, staging, dims) = encode_capture_frame(
            &self.device, &self.context, &self.pipelines, &self.frame_bg,
            &mut self.targets, &self.tile_cache, theme, slots, &mut self.pass_scratch, fb_w, fb_h,
        )?;
        self.queue.submit(&[cmd]);
        Ok((staging, dims))
    }

    pub fn release_capture_target(&mut self) {
        self.targets.release_capture_target();
    }

    pub fn take_submitted_timestamp_slot(&mut self) -> i32 {
        self.gpu_timer.as_mut().map_or(-1, GpuTimestampRing::take_submitted_slot)
    }

    pub fn timestamp_readback_buffer(&self, slot: usize) -> Option<GpuBuffer> {
        self.gpu_timer.as_ref().and_then(|t| t.readback_buffer(slot))
    }

    pub fn release_timestamp_slot(&mut self, slot: usize) {
        if let Some(timer) = self.gpu_timer.as_mut() {
            timer.release_slot(slot);
        }
    }

    pub fn dispose(&mut self) {
        if let Some(timer) = self.gpu_timer.as_mut() {
            timer.destroy();
        }
        for (_, mut tile) in self.tile_cache.clear() {
            tile.destroy();
        }
        self.cached_tiles_bytes = 0;
        self.targets.destroy();
        self.glyph_atlas.destroy();
        self.ubo_ring.destroy();
        self.frame_ubo.destroy();
        self.context.unconfigure();
    }
}
