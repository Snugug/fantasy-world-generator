//! Render-pass encoders for the 4x MSAA MRT scene pass (replaying `GpuRenderBundle`s),
//! direct swapchain / `rgba8unorm` post-process pass, and `copy_texture_to_buffer` readback.

#![cfg(web_sys_unstable_apis)]

use wasm_bindgen::JsError;
use web_sys::{
    GpuBindGroup, GpuBuffer, GpuColorDict, GpuCommandEncoder, GpuExtent3dDict, GpuLoadOp,
    GpuRenderPassColorAttachment, GpuRenderPassDepthStencilAttachment, GpuRenderPassDescriptor,
    GpuStoreOp, GpuTexelCopyBufferInfo, GpuTexelCopyTextureInfo, GpuTexture, GpuTextureView,
};

use crate::bakeoff_runtime::{post_process_for_theme, theme_globals, RenderSlot, ThemeId};

use super::bundles::CachedFrameBundles;
use super::device::{js_err, js_some};
use super::pipelines::PipelineCache;
use super::targets::SceneTargets;

fn build_scene_pass_desc(targets: &SceneTargets, theme: ThemeId) -> GpuRenderPassDescriptor {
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
    desc
}

/// Encodes the 4x MSAA MRT scene pass, executing cached `GpuRenderBundle`s per scissor/stencil group.
pub fn encode_scene_pass(
    encoder: &GpuCommandEncoder,
    targets: &SceneTargets,
    theme: ThemeId,
    slots: &[RenderSlot],
    cached: &CachedFrameBundles,
) -> Result<(), JsError> {
    let pass_desc = build_scene_pass_desc(targets, theme);
    let pass = encoder
        .begin_render_pass(&pass_desc)
        .map_err(|e| js_err("scene pass", e))?;

    pass.set_stencil_reference(0x03);
    for (idx, slot) in slots.iter().enumerate() {
        if let Some(Some(bundle)) = cached.slot_bundles.get(idx) {
            let [sx, sy, sw, sh] = slot.scissor_wgpu;
            pass.set_scissor_rect(sx, sy, sw, sh);
            pass.execute_bundles(&[bundle.clone()]);
        }
    }

    pass.set_scissor_rect(0, 0, targets.width, targets.height);
    if let Some(bundle) = &cached.exact_symbol_ocean {
        pass.set_stencil_reference(0x00);
        pass.execute_bundles(&[bundle.clone()]);
    }
    if let Some(bundle) = &cached.exact_symbol_land {
        pass.set_stencil_reference(0x01);
        pass.execute_bundles(&[bundle.clone()]);
    }

    for (slot_idx, ocean, land) in &cached.fallback_symbol_bundles {
        let [sx, sy, sw, sh] = slots[*slot_idx].scissor_wgpu;
        pass.set_scissor_rect(sx, sy, sw, sh);
        if let Some(b) = ocean {
            pass.set_stencil_reference(0x00);
            pass.execute_bundles(&[b.clone()]);
        }
        if let Some(b) = land {
            pass.set_stencil_reference(0x01);
            pass.execute_bundles(&[b.clone()]);
        }
    }
    pass.end();
    Ok(())
}

/// Encodes the full-screen post-process pass (`fs_coastal_shelf` or `fs_parchment_grain`).
pub fn encode_post_pass(
    encoder: &GpuCommandEncoder,
    pipelines: &PipelineCache,
    frame_bg: &GpuBindGroup,
    targets: &SceneTargets,
    theme: ThemeId,
    target_view: &GpuTextureView,
    for_capture_rgba8: bool,
) -> Result<(), JsError> {
    let att = GpuRenderPassColorAttachment::new_with_gpu_texture_view(
        GpuLoadOp::Clear, GpuStoreOp::Store, target_view,
    );
    att.set_clear_value_gpu_color_dict(&GpuColorDict::new(1.0, 0.0, 0.0, 0.0));
    let atts = [js_some(att)];
    let desc = GpuRenderPassDescriptor::new(&atts);
    let pass = encoder
        .begin_render_pass(&desc)
        .map_err(|e| js_err("post pass", e))?;
    let pipe = pipelines.post_pipeline(post_process_for_theme(theme), for_capture_rgba8);
    pass.set_pipeline(pipe);
    pass.set_bind_group(0, Some(frame_bg));
    pass.set_bind_group(2, Some(&targets.post_bind_group));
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
