//! 4x MSAA MRT scene render targets (`color`, semantic `aux`, `depth24plus-stencil8`), single-sample
//! resolve targets (`@group(1)` for `postprocess_standalone.wgsl`), transient `rgba8unorm` capture
//! texture helper, and `r8unorm` SDF glyph atlas texture for Contender A.

#![cfg(web_sys_unstable_apis)]

use wasm_bindgen::JsError;
use web_sys::{
    GpuBindGroup, GpuBindGroupDescriptor, GpuBindGroupEntry, GpuBindGroupLayout, GpuDevice,
    GpuExtent3dDict, GpuQueue, GpuSampler, GpuTexelCopyBufferLayout, GpuTexelCopyTextureInfo,
    GpuTexture, GpuTextureDescriptor, GpuTextureFormat, GpuTextureView,
};

use super::device::{js_err, tex_usage};

/// MSAA sample count for the MRT scene render pass.
pub const MSAA_SAMPLE_COUNT: u32 = 4;

fn create_2d_texture(
    device: &GpuDevice,
    width: u32,
    height: u32,
    format: GpuTextureFormat,
    sample_count: u32,
    usage: u32,
    label: &str,
) -> Result<(GpuTexture, GpuTextureView), JsError> {
    let size = GpuExtent3dDict::new(width.max(1));
    size.set_height(height.max(1));
    size.set_depth_or_array_layers(1);
    let desc = GpuTextureDescriptor::new_with_gpu_extent_3d_dict(format, &size, usage);
    desc.set_sample_count(sample_count);
    desc.set_label(label);
    let tex = device.create_texture(&desc).map_err(|e| js_err(label, e))?;
    let view = tex.create_view().map_err(|e| js_err(label, e))?;
    Ok((tex, view))
}

/// Allocates a transient offscreen `rgba8unorm` (`RENDER_ATTACHMENT | COPY_SRC`) texture solely
/// for `capture_rgba` readback (caller destroys it right after submission).
pub fn create_transient_capture_target(
    device: &GpuDevice,
    width: u32,
    height: u32,
) -> Result<(GpuTexture, GpuTextureView), JsError> {
    create_2d_texture(
        device,
        width,
        height,
        GpuTextureFormat::Rgba8unorm,
        1,
        tex_usage::RENDER_ATTACHMENT | tex_usage::COPY_SRC,
        "gf-transient-capture-rgba8",
    )
}

/// 4x MSAA MRT scene targets + resolved single-sample color/aux views + standalone post `@group(1)`.
pub struct SceneTargets {
    pub width: u32,
    pub height: u32,
    msaa_color: GpuTexture,
    pub msaa_color_view: GpuTextureView,
    msaa_aux: GpuTexture,
    pub msaa_aux_view: GpuTextureView,
    depth_stencil: GpuTexture,
    pub depth_stencil_view: GpuTextureView,
    resolved_color: GpuTexture,
    pub resolved_color_view: GpuTextureView,
    resolved_aux: GpuTexture,
    pub resolved_aux_view: GpuTextureView,
    pub post_bind_group: GpuBindGroup,
}

impl SceneTargets {
    pub fn new(
        device: &GpuDevice,
        post_standalone_bgl: &GpuBindGroupLayout,
        scene_sampler: &GpuSampler,
        width: u32,
        height: u32,
    ) -> Result<Self, JsError> {
        let w = width.max(1);
        let h = height.max(1);
        let (msaa_color, msaa_color_view) = create_2d_texture(
            device, w, h, GpuTextureFormat::Rgba8unorm, MSAA_SAMPLE_COUNT,
            tex_usage::RENDER_ATTACHMENT, "gf-msaa-color",
        )?;
        let (msaa_aux, msaa_aux_view) = create_2d_texture(
            device, w, h, GpuTextureFormat::Rgba8unorm, MSAA_SAMPLE_COUNT,
            tex_usage::RENDER_ATTACHMENT, "gf-msaa-aux",
        )?;
        let (depth_stencil, depth_stencil_view) = create_2d_texture(
            device, w, h, GpuTextureFormat::Depth24plusStencil8, MSAA_SAMPLE_COUNT,
            tex_usage::RENDER_ATTACHMENT, "gf-msaa-depth-stencil",
        )?;
        let resolve_usage = tex_usage::RENDER_ATTACHMENT | tex_usage::TEXTURE_BINDING;
        let (resolved_color, resolved_color_view) = create_2d_texture(
            device, w, h, GpuTextureFormat::Rgba8unorm, 1, resolve_usage, "gf-resolved-color",
        )?;
        let (resolved_aux, resolved_aux_view) = create_2d_texture(
            device, w, h, GpuTextureFormat::Rgba8unorm, 1, resolve_usage, "gf-resolved-aux",
        )?;
        let entries = [
            GpuBindGroupEntry::new_with_gpu_texture_view(0, &resolved_color_view),
            GpuBindGroupEntry::new_with_gpu_texture_view(1, &resolved_aux_view),
            GpuBindGroupEntry::new(2, scene_sampler),
        ];
        let bg_desc = GpuBindGroupDescriptor::new(&entries, post_standalone_bgl);
        bg_desc.set_label("gf-post-standalone-bg");
        let post_bind_group = device.create_bind_group(&bg_desc);
        Ok(Self {
            width: w,
            height: h,
            msaa_color,
            msaa_color_view,
            msaa_aux,
            msaa_aux_view,
            depth_stencil,
            depth_stencil_view,
            resolved_color,
            resolved_color_view,
            resolved_aux,
            resolved_aux_view,
            post_bind_group,
        })
    }

    /// Tracked VRAM bytes for 4x MSAA MRT targets (48 B/px) + resolve targets (8 B/px).
    pub fn tracked_gpu_bytes(&self) -> u64 {
        (self.width as u64) * (self.height as u64) * 56
    }

    pub fn destroy(&mut self) {
        self.msaa_color.destroy();
        self.msaa_aux.destroy();
        self.depth_stencil.destroy();
        self.resolved_color.destroy();
        self.resolved_aux.destroy();
    }
}

/// Shared `r8unorm` SDF glyph atlas texture and `@group(2)` bind group for `symbol.wgsl`.
pub struct GlyphAtlasGpu {
    texture: GpuTexture,
    pub bind_group: GpuBindGroup,
    pub gpu_bytes: u64,
}

impl GlyphAtlasGpu {
    pub fn upload(
        device: &GpuDevice,
        queue: &GpuQueue,
        symbol_atlas_bgl: &GpuBindGroupLayout,
        glyph_sampler: &GpuSampler,
        atlas_r8: &[u8],
        atlas_w: u32,
        atlas_h: u32,
    ) -> Result<Self, JsError> {
        let w = atlas_w.max(1);
        let h = atlas_h.max(1);
        let (texture, view) = create_2d_texture(
            device, w, h, GpuTextureFormat::R8unorm, 1,
            tex_usage::TEXTURE_BINDING | tex_usage::COPY_DST, "gf-glyph-atlas",
        )?;
        let expected = (w as usize) * (h as usize);
        if atlas_r8.len() >= expected {
            let dst = GpuTexelCopyTextureInfo::new(&texture);
            let layout = GpuTexelCopyBufferLayout::new();
            layout.set_bytes_per_row(w);
            layout.set_rows_per_image(h);
            let extent = GpuExtent3dDict::new(w);
            extent.set_height(h);
            extent.set_depth_or_array_layers(1);
            queue
                .write_texture_with_u8_slice_and_gpu_extent_3d_dict(
                    &dst, &atlas_r8[..expected], &layout, &extent,
                )
                .map_err(|e| js_err("upload glyph atlas", e))?;
        }
        let entries = [
            GpuBindGroupEntry::new_with_gpu_texture_view(0, &view),
            GpuBindGroupEntry::new(1, glyph_sampler),
        ];
        let bg_desc = GpuBindGroupDescriptor::new(&entries, symbol_atlas_bgl);
        bg_desc.set_label("gf-glyph-atlas-bg");
        let bind_group = device.create_bind_group(&bg_desc);
        Ok(Self { texture, bind_group, gpu_bytes: expected as u64 })
    }

    pub fn destroy(&mut self) {
        self.texture.destroy();
    }
}
