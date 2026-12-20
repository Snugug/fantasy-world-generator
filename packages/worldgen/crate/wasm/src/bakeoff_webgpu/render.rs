//! WebGPU renderer state coordinator: `@group(0)` FrameUniforms, dynamic-offset `@group(1)` ring,
//! `LruTileCache<GpuTile>`, `BundleCache`, frame submission, and `RGBA8` readback orchestration.

#![cfg(web_sys_unstable_apis)]

use fmg_worldgen::bakeoff_tiles::CompiledSliceTile;
use wasm_bindgen::JsError;
use web_sys::{
    GpuBindGroup, GpuBindGroupDescriptor, GpuBindGroupEntry, GpuBindGroupLayout, GpuBuffer,
    GpuBufferBinding, GpuBufferDescriptor, GpuCanvasContext, GpuDevice, GpuQueue, OffscreenCanvas,
};

use crate::bakeoff_runtime::{
    build_frame_uniforms, slice_draw_plan, CameraState, FrameUniforms, LruTileCache, RenderSlot,
    ThemeId, TileKey, DEFAULT_TILE_CACHE_CAPACITY,
};

use super::bundles::{record_frame_bundles, zoom_visibility_mask, BundleCache, BundleCacheKey};
use super::device::{
    aligned_rgba_bytes_per_row, buf_usage, configure_canvas_context, dynamic_ubo_stride, js_err,
    parse_canvas_format, pop_error_scopes, push_error_scopes,
};
use super::gpu_tile::GpuTile;
use super::pipelines::PipelineCache;
use super::render_pass::{encode_capture_copy, encode_post_pass, encode_scene_pass};
use super::targets::{GlyphAtlasGpu, SceneTargets};
use super::ubo_ring::DynamicUboRing;

/// Complete WebGPU renderer owning device/queue/context, pipelines, targets, bundles, and tile cache.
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
    bundles: BundleCache,
    tile_cache: LruTileCache<GpuTile>,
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
    pub fn new(
        canvas: &OffscreenCanvas,
        device: GpuDevice,
        preferred_format_str: &str,
        float32_filterable: bool,
        fb_width: u32,
        fb_height: u32,
        glyph_atlas_r8: &[u8],
        atlas_w: u32,
        atlas_h: u32,
    ) -> Result<Self, JsError> {
        let preferred_format = parse_canvas_format(preferred_format_str);
        let context = configure_canvas_context(canvas, &device, preferred_format)?;
        let queue = device.queue();
        let min_align = device.limits().min_uniform_buffer_offset_alignment();
        let stride = dynamic_ubo_stride(min_align);

        let pipelines = PipelineCache::new(&device, preferred_format, float32_filterable)?;
        let (frame_ubo, frame_bg) = create_frame_ubo(&device, &pipelines.layouts.frame_bgl)?;
        let ubo_ring = DynamicUboRing::new(&device, &pipelines.layouts.mesh_tile_bgl, stride)?;
        let targets = SceneTargets::new(
            &device, &pipelines.layouts.post_bgl, &pipelines.layouts.linear_sampler,
            fb_width, fb_height,
        )?;
        let glyph_atlas = GlyphAtlasGpu::upload(
            &device, &queue, &pipelines.layouts.symbol_atlas_bgl, &pipelines.layouts.linear_sampler,
            glyph_atlas_r8, atlas_w, atlas_h,
        )?;

        Ok(Self {
            device, queue, context, frame_ubo, frame_bg, ubo_ring, pipelines, targets, glyph_atlas,
            bundles: BundleCache::default(),
            tile_cache: LruTileCache::new(DEFAULT_TILE_CACHE_CAPACITY),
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

    #[inline]
    pub fn invalidate_bundles(&mut self) {
        self.bundles.invalidate();
    }

    pub fn tracked_gpu_bytes(&self) -> u64 {
        self.cached_tiles_bytes
            + self.targets.tracked_gpu_bytes()
            + self.glyph_atlas.gpu_bytes
            + self.ubo_ring.gpu_bytes()
            + 128
    }

    pub fn upload_ready_tile(
        &mut self,
        key: TileKey,
        tile: &CompiledSliceTile,
        pinned: bool,
    ) -> Result<(), JsError> {
        let gen = self.next_tile_gen;
        self.next_tile_gen = self.next_tile_gen.wrapping_add(1).max(1);
        let gpu_tile = GpuTile::upload(
            &self.device, &self.queue, &self.pipelines.layouts.terrain_tile_bgl,
            &self.ubo_ring.buffer, &self.pipelines.layouts.terrain_sampler, tile, gen,
        )?;
        self.cached_tiles_bytes += gpu_tile.gpu_bytes;
        let evicted = self.tile_cache.insert_pinned(key, gpu_tile, pinned);
        for (_, mut old) in evicted {
            self.cached_tiles_bytes = self.cached_tiles_bytes.saturating_sub(old.gpu_bytes);
            old.destroy();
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

    fn prepare_bundles_and_uniforms(
        &mut self,
        cam: &CameraState,
        theme: ThemeId,
        slots: &[RenderSlot],
        now_ms: f64,
    ) -> Result<(), JsError> {
        let plan = slice_draw_plan(theme);
        let needed_ubo = (slots.len() * plan.len()) as u32;
        if self.ubo_ring.ensure_capacity(&self.device, &self.pipelines.layouts.mesh_tile_bgl, needed_ubo)? {
            for k in self.tile_cache.keys() {
                if let Some(t) = self.tile_cache.get_mut(k) {
                    t.rebuild_terrain_bind_group(
                        &self.device, &self.pipelines.layouts.terrain_tile_bgl,
                        &self.ubo_ring.buffer, &self.pipelines.layouts.terrain_sampler,
                    );
                }
            }
            self.bundles.invalidate();
        }
        for s in slots {
            let _ = self.tile_cache.get(s.data);
        }
        let zoom_mask = zoom_visibility_mask(&plan, cam.zoom);
        let key = BundleCacheKey::build(theme, zoom_mask, slots, |k| {
            self.tile_cache.peek(k).map_or(0, |t| t.generation)
        });
        if !self.bundles.matches(&key) {
            let recorded = record_frame_bundles(
                &self.device, &mut self.pipelines, &self.tile_cache, &self.frame_bg,
                &self.ubo_ring.mesh_tile_bg, &self.glyph_atlas.bind_group,
                &plan, slots, key, self.ubo_ring.stride,
            )?;
            self.bundles.set(recorded);
        }

        let frame_ubo: FrameUniforms = build_frame_uniforms(theme, cam, (now_ms * 0.001) as f32);
        self.queue
            .write_buffer_with_u32_and_u8_slice(&self.frame_ubo, 0, frame_ubo.as_bytes())
            .map_err(|e| js_err("write frame ubo", e))?;
        if let Some(cached) = self.bundles.current() {
            self.ubo_ring.upload_frame_slots(&self.queue, slots, &plan, &cached.ubo_writes)?;
            self.last_draw_calls = cached.scene_draw_calls + 1;
        }
        Ok(())
    }

    /// Renders one complete frame (4x MSAA MRT scene pass + direct swapchain post-process pass).
    pub fn render_frame(
        &mut self,
        cam: &CameraState,
        theme: ThemeId,
        slots: &[RenderSlot],
        now_ms: f64,
    ) -> Result<(), JsError> {
        self.ensure_targets_size(cam.fb_width(), cam.fb_height())?;
        self.prepare_bundles_and_uniforms(cam, theme, slots, now_ms)?;
        let swap_tex = self.context.get_current_texture().map_err(|e| js_err("get_current_texture", e))?;
        let swap_view = swap_tex.create_view().map_err(|e| js_err("swapchain view", e))?;
        let encoder = self.device.create_command_encoder();
        if let Some(cached) = self.bundles.current() {
            encode_scene_pass(&encoder, &self.targets, theme, slots, cached)?;
        }
        encode_post_pass(&encoder, &self.pipelines, &self.frame_bg, &self.targets, theme, &swap_view, false)?;
        self.queue.submit(&[encoder.finish()]);
        Ok(())
    }

    /// Renders the current frame and copies exact top-down `RGBA8` pixels into a `MAP_READ` buffer.
    pub fn render_and_capture(
        &mut self,
        cam: &CameraState,
        theme: ThemeId,
        slots: &[RenderSlot],
        now_ms: f64,
    ) -> Result<(GpuBuffer, [u32; 3]), JsError> {
        let (fb_w, fb_h) = (cam.fb_width(), cam.fb_height());
        self.ensure_targets_size(fb_w, fb_h)?;
        self.prepare_bundles_and_uniforms(cam, theme, slots, now_ms)?;
        self.targets.ensure_capture_target(&self.device)?;

        let bytes_per_row = aligned_rgba_bytes_per_row(fb_w);
        push_error_scopes(&self.device);
        let buf_desc = GpuBufferDescriptor::new(bytes_per_row * fb_h, buf_usage::MAP_READ | buf_usage::COPY_DST);
        buf_desc.set_label("bakeoff-capture-readback");
        let staging = self.device.create_buffer(&buf_desc).map_err(|e| js_err("capture buffer", e));
        pop_error_scopes(&self.device);
        let staging = staging?;

        let swap_tex = self.context.get_current_texture().map_err(|e| js_err("get_current_texture", e))?;
        let swap_view = swap_tex.create_view().map_err(|e| js_err("swapchain view", e))?;
        let (cap_tex, cap_view) = self
            .targets
            .capture_target()
            .ok_or_else(|| JsError::new("capture target unavailable"))?;

        let encoder = self.device.create_command_encoder();
        if let Some(cached) = self.bundles.current() {
            encode_scene_pass(&encoder, &self.targets, theme, slots, cached)?;
        }
        encode_post_pass(&encoder, &self.pipelines, &self.frame_bg, &self.targets, theme, &swap_view, false)?;
        encode_post_pass(&encoder, &self.pipelines, &self.frame_bg, &self.targets, theme, cap_view, true)?;
        encode_capture_copy(&encoder, cap_tex, &staging, fb_w, fb_h, bytes_per_row)?;
        self.queue.submit(&[encoder.finish()]);
        Ok((staging, [fb_w, fb_h, bytes_per_row]))
    }

    pub fn dispose(&mut self) {
        self.bundles.invalidate();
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
