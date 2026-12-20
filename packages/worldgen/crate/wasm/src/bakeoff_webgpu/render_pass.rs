//! Render-pass encoders for the 4x MSAA MRT scene pass (replaying per-tile `GpuRenderBundle`s),
//! standalone post-process pass (`@group(0)` Frame + `@group(1)` SceneTargets), and capture copy.

#![cfg(web_sys_unstable_apis)]

use wasm_bindgen::JsError;
use web_sys::{
    GpuBindGroup, GpuBuffer, GpuColorDict, GpuCommandEncoder, GpuExtent3dDict, GpuLoadOp,
    GpuRenderBundle, GpuRenderPassColorAttachment, GpuRenderPassDepthStencilAttachment,
    GpuRenderPassDescriptor, GpuRenderPassTimestampWrites, GpuStoreOp, GpuTexelCopyBufferInfo,
    GpuTexelCopyTextureInfo, GpuTexture, GpuTextureView,
};

use crate::bakeoff_runtime::{
    post_process_for_theme, theme_globals, LruTileCache, RenderSlot, ThemeId, TileKey,
};

use super::device::{js_err, js_some};
use super::gpu_tile::GpuTile;
use super::pipelines::PipelineCache;
use super::targets::SceneTargets;

/// Reusable per-frame scratch buffers for collecting exact-tile symbol bundles without heap allocs.
#[derive(Default)]
pub struct PassBundleScratch {
    pub exact_seen: Vec<TileKey>,
    pub exact_ocean: Vec<GpuRenderBundle>,
    pub exact_land: Vec<GpuRenderBundle>,
}

impl PassBundleScratch {
    pub fn clear(&mut self) {
        self.exact_seen.clear();
        self.exact_ocean.clear();
        self.exact_land.clear();
    }
}

fn build_scene_pass_desc(
    targets: &SceneTargets,
    theme: ThemeId,
    timestamp_writes: Option<&GpuRenderPassTimestampWrites>,
) -> GpuRenderPassDescriptor {
    let bg = theme_globals(theme).background_color;
    let color_att = GpuRenderPassColorAttachment::new_with_gpu_texture_view(
        GpuLoadOp::Clear, GpuStoreOp::Discard, &targets.msaa_color_view,
    );
    color_att.set_resolve_target_gpu_texture_view(&targets.resolved_color_view);
    // GpuColorDict::new takes alphabetical (a, b, g, r).
    color_att.set_clear_value_gpu_color_dict(&GpuColorDict::new(
        bg[3] as f64, bg[2] as f64, bg[1] as f64, bg[0] as f64,
    ));

    let aux_att = GpuRenderPassColorAttachment::new_with_gpu_texture_view(
        GpuLoadOp::Clear, GpuStoreOp::Discard, &targets.msaa_aux_view,
    );
    aux_att.set_resolve_target_gpu_texture_view(&targets.resolved_aux_view);
    aux_att.set_clear_value_gpu_color_dict(&GpuColorDict::new(0.0, 0.0, 0.0, 0.0));

    let ds_att = GpuRenderPassDepthStencilAttachment::new_with_gpu_texture_view(
        &targets.depth_stencil_view,
    );
    ds_att.set_depth_load_op(GpuLoadOp::Clear);
    ds_att.set_depth_store_op(GpuStoreOp::Discard);
    ds_att.set_depth_clear_value(1.0);
    ds_att.set_stencil_load_op(GpuLoadOp::Clear);
    ds_att.set_stencil_store_op(GpuStoreOp::Discard);
    ds_att.set_stencil_clear_value(0);

    let color_atts = [js_some(color_att), js_some(aux_att)];
    let desc = GpuRenderPassDescriptor::new(&color_atts);
    desc.set_depth_stencil_attachment(&ds_att);
    if let Some(ts) = timestamp_writes {
        desc.set_timestamp_writes(ts);
    }
    desc
}

/// Encodes the 4x MSAA MRT scene pass, executing cached per-tile `GpuRenderBundle`s.
#[allow(clippy::too_many_arguments)]
pub fn encode_scene_pass(
    encoder: &GpuCommandEncoder,
    targets: &SceneTargets,
    tile_cache: &LruTileCache<GpuTile>,
    theme: ThemeId,
    slots: &[RenderSlot],
    scratch: &mut PassBundleScratch,
    timestamp_writes: Option<&GpuRenderPassTimestampWrites>,
) -> Result<(), JsError> {
    scratch.clear();
    let pass_desc = build_scene_pass_desc(targets, theme, timestamp_writes);
    let pass = encoder
        .begin_render_pass(&pass_desc)
        .map_err(|e| js_err("scene pass", e))?;

    pass.set_stencil_reference(0x03);
    for slot in slots {
        let Some(cached) = tile_cache.peek(slot.data).and_then(|t| t.cached_bundles.as_ref()) else {
            continue;
        };
        if let Some(bundle) = &cached.non_symbol {
            let [sx, sy, sw, sh] = slot.scissor_wgpu;
            pass.set_scissor_rect(sx, sy, sw, sh);
            pass.execute_bundles(&[bundle.clone()]);
        }
        if slot.is_exact() && !scratch.exact_seen.contains(&slot.data) {
            scratch.exact_seen.push(slot.data);
            if let Some(b) = &cached.symbol_ocean {
                scratch.exact_ocean.push(b.clone());
            }
            if let Some(b) = &cached.symbol_land {
                scratch.exact_land.push(b.clone());
            }
        }
    }

    pass.set_scissor_rect(0, 0, targets.width, targets.height);
    if !scratch.exact_ocean.is_empty() {
        pass.set_stencil_reference(0x00);
        pass.execute_bundles(&scratch.exact_ocean);
    }
    if !scratch.exact_land.is_empty() {
        pass.set_stencil_reference(0x01);
        pass.execute_bundles(&scratch.exact_land);
    }

    for slot in slots {
        if slot.is_exact() {
            continue;
        }
        let Some(cached) = tile_cache.peek(slot.data).and_then(|t| t.cached_bundles.as_ref()) else {
            continue;
        };
        if cached.symbol_ocean.is_none() && cached.symbol_land.is_none() {
            continue;
        }
        let [sx, sy, sw, sh] = slot.scissor_wgpu;
        pass.set_scissor_rect(sx, sy, sw, sh);
        if let Some(b) = &cached.symbol_ocean {
            pass.set_stencil_reference(0x00);
            pass.execute_bundles(&[b.clone()]);
        }
        if let Some(b) = &cached.symbol_land {
            pass.set_stencil_reference(0x01);
            pass.execute_bundles(&[b.clone()]);
        }
    }
    pass.end();
    scratch.clear();
    Ok(())
}

/// Encodes the full-screen standalone post-process pass (`@group(0)` Frame + `@group(1)` Targets).
#[allow(clippy::too_many_arguments)]
pub fn encode_post_pass(
    encoder: &GpuCommandEncoder,
    pipelines: &PipelineCache,
    frame_bg: &GpuBindGroup,
    targets: &SceneTargets,
    theme: ThemeId,
    target_view: &GpuTextureView,
    for_capture_rgba8: bool,
    timestamp_writes: Option<&GpuRenderPassTimestampWrites>,
) -> Result<(), JsError> {
    let att = GpuRenderPassColorAttachment::new_with_gpu_texture_view(
        GpuLoadOp::Clear, GpuStoreOp::Store, target_view,
    );
    att.set_clear_value_gpu_color_dict(&GpuColorDict::new(1.0, 0.0, 0.0, 0.0));
    let atts = [js_some(att)];
    let desc = GpuRenderPassDescriptor::new(&atts);
    if let Some(ts) = timestamp_writes {
        desc.set_timestamp_writes(ts);
    }
    let pass = encoder
        .begin_render_pass(&desc)
        .map_err(|e| js_err("post pass", e))?;
    let pipe = pipelines.post_pipeline(post_process_for_theme(theme), for_capture_rgba8);
    pass.set_pipeline(pipe);
    pass.set_bind_group(0, Some(frame_bg));
    pass.set_bind_group(1, Some(&targets.post_bind_group));
    pass.draw(3);
    pass.end();
    Ok(())
}

/// Encodes `copyTextureToBuffer` from the `rgba8unorm` capture target into a 256-byte-aligned buffer.
pub fn encode_capture_copy(
    encoder: &GpuCommandEncoder,
    capture_tex: &GpuTexture,
    staging: &GpuBuffer,
    fb_w: u32,
    fb_h: u32,
    bytes_per_row: u32,
) -> Result<(), JsError> {
    let src = GpuTexelCopyTextureInfo::new(capture_tex);
    let dst = GpuTexelCopyBufferInfo::new(staging);
    dst.set_bytes_per_row(bytes_per_row);
    dst.set_rows_per_image(fb_h);
    let extent = GpuExtent3dDict::new(fb_w);
    extent.set_height(fb_h);
    extent.set_depth_or_array_layers(1);
    encoder
        .copy_texture_to_buffer_with_gpu_extent_3d_dict(&src, &dst, &extent)
        .map_err(|e| js_err("copy_texture_to_buffer", e))
}

/// Counts total GPU draw calls (per-slot non-symbol + deduplicated exact & fallback symbol + post).
pub fn count_frame_draw_calls(tile_cache: &LruTileCache<GpuTile>, slots: &[RenderSlot]) -> u32 {
    let mut draws = 1u32;
    for (idx, slot) in slots.iter().enumerate() {
        let Some(cached) = tile_cache.peek(slot.data).and_then(|t| t.cached_bundles.as_ref())
        else {
            continue;
        };
        draws += cached.non_symbol_draws;
        let is_dup_exact =
            slot.is_exact() && slots[..idx].iter().any(|s| s.is_exact() && s.data == slot.data);
        if !is_dup_exact {
            draws += cached.symbol_draws;
        }
    }
    draws
}

/// Allocates a `MAP_READ | COPY_DST` staging buffer and encodes scene + swapchain + capture copy.
#[allow(clippy::too_many_arguments)]
pub fn encode_capture_frame(
    device: &web_sys::GpuDevice,
    context: &web_sys::GpuCanvasContext,
    pipelines: &PipelineCache,
    frame_bg: &GpuBindGroup,
    targets: &mut SceneTargets,
    tile_cache: &LruTileCache<GpuTile>,
    theme: ThemeId,
    slots: &[RenderSlot],
    scratch: &mut PassBundleScratch,
    fb_w: u32,
    fb_h: u32,
) -> Result<(web_sys::GpuCommandBuffer, GpuBuffer, [u32; 3]), JsError> {
    use super::device::{aligned_rgba_bytes_per_row, buf_usage};
    use web_sys::GpuBufferDescriptor;

    targets.ensure_capture_target(device)?;
    let bytes_per_row = aligned_rgba_bytes_per_row(fb_w);
    let buf_desc =
        GpuBufferDescriptor::new(bytes_per_row * fb_h, buf_usage::MAP_READ | buf_usage::COPY_DST);
    buf_desc.set_label("bakeoff-capture-readback");
    let staging = match device.create_buffer(&buf_desc) {
        Ok(b) => b,
        Err(e) => {
            targets.release_capture_target();
            return Err(js_err("capture buffer", e));
        }
    };
    let swap_tex = context.get_current_texture().map_err(|e| js_err("get_current_texture", e))?;
    let swap_view = swap_tex.create_view().map_err(|e| js_err("swapchain view", e))?;
    let (cap_tex, cap_view) = targets
        .capture_target()
        .ok_or_else(|| JsError::new("capture target unavailable"))?;

    let encoder = device.create_command_encoder();
    encode_scene_pass(&encoder, targets, tile_cache, theme, slots, scratch, None)?;
    encode_post_pass(&encoder, pipelines, frame_bg, targets, theme, &swap_view, false, None)?;
    encode_post_pass(&encoder, pipelines, frame_bg, targets, theme, cap_view, true, None)?;
    encode_capture_copy(&encoder, cap_tex, &staging, fb_w, fb_h, bytes_per_row)?;
    Ok((encoder.finish(), staging, [fb_w, fb_h, bytes_per_row]))
}
