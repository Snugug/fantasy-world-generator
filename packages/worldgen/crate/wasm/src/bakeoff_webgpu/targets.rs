//! 4x MSAA MRT scene render targets (`color`, semantic `aux`, `depth24plus-stencil8`), single-sample
//! resolve targets, lazy `rgba8unorm` capture target, and shared `r8unorm` SDF glyph atlas texture.

#![cfg(web_sys_unstable_apis)]

use wasm_bindgen::JsError;
use web_sys::{
    GpuBindGroup, GpuBindGroupDescriptor, GpuBindGroupEntry, GpuBindGroupLayout, GpuDevice,
    GpuExtent3dDict, GpuQueue, GpuSampler, GpuTexelCopyBufferLayout, GpuTexelCopyTextureInfo,
    GpuTexture, GpuTextureDescriptor, GpuTextureFormat, GpuTextureView,
};

use super::device::{js_err, pop_error_scopes, push_error_scopes, tex_usage};

/// MSAA sample count for the MRT scene render pass (Spec §5.1 / §5.3).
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
    let tex = device
        .create_texture(&desc)
        .map_err(|e| js_err(label, e))?;
    let view = tex.create_view().map_err(|e| js_err(label, e))?;
    Ok((tex, view))
}

/// 4x MSAA MRT scene targets + resolved single-sample color/aux views + post-process `@group(2)`.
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
    capture_tex: Option<GpuTexture>,
    capture_view: Option<GpuTextureView>,
}

impl SceneTargets {
    pub fn new(
        device: &GpuDevice,
        post_bgl: &GpuBindGroupLayout,
        scene_sampler: &GpuSampler,
        width: u32,
        height: u32,
    ) -> Result<Self, JsError> {
        let w = width.max(1);
        let h = height.max(1);
        push_error_scopes(device);
        let res = Self::allocate(device, post_bgl, scene_sampler, w, h);
        pop_error_scopes(device);
        res
    }

    fn allocate(
        device: &GpuDevice,
        post_bgl: &GpuBindGroupLayout,
        scene_sampler: &GpuSampler,
        w: u32,
        h: u32,
    ) -> Result<Self, JsError> {
        let (msaa_color, msaa_color_view) = create_2d_texture(
            device, w, h, GpuTextureFormat::Rgba8unorm, MSAA_SAMPLE_COUNT,
            tex_usage::RENDER_ATTACHMENT, "bakeoff-msaa-color",
        )?;
        let (msaa_aux, msaa_aux_view) = create_2d_texture(
            device, w, h, GpuTextureFormat::Rgba8unorm, MSAA_SAMPLE_COUNT,
            tex_usage::RENDER_ATTACHMENT, "bakeoff-msaa-aux",
        )?;
        let (depth_stencil, depth_stencil_view) = create_2d_texture(
            device, w, h, GpuTextureFormat::Depth24plusStencil8, MSAA_SAMPLE_COUNT,
            tex_usage::RENDER_ATTACHMENT, "bakeoff-msaa-depth-stencil",
        )?;
        let resolve_usage = tex_usage::RENDER_ATTACHMENT | tex_usage::TEXTURE_BINDING;
        let (resolved_color, resolved_color_view) = create_2d_texture(
            device, w, h, GpuTextureFormat::Rgba8unorm, 1, resolve_usage, "bakeoff-resolved-color",
        )?;
        let (resolved_aux, resolved_aux_view) = create_2d_texture(
            device, w, h, GpuTextureFormat::Rgba8unorm, 1, resolve_usage, "bakeoff-resolved-aux",
        )?;
        let entries = [
            GpuBindGroupEntry::new_with_gpu_texture_view(0, &resolved_color_view),
            GpuBindGroupEntry::new_with_gpu_texture_view(1, &resolved_aux_view),
            GpuBindGroupEntry::new(2, scene_sampler),
        ];
        let bg_desc = GpuBindGroupDescriptor::new(&entries, post_bgl);
        bg_desc.set_label("bakeoff-post-bg");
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
            capture_tex: None,
            capture_view: None,
        })
    }

    /// Ensures the offscreen `rgba8unorm` (`RENDER_ATTACHMENT | COPY_SRC`) capture target exists.
    pub fn ensure_capture_target(&mut self, device: &GpuDevice) -> Result<(), JsError> {
        if self.capture_tex.is_none() {
            let usage = tex_usage::RENDER_ATTACHMENT | tex_usage::COPY_SRC;
            let (tex, view) = create_2d_texture(
                device, self.width, self.height, GpuTextureFormat::Rgba8unorm, 1,
                usage, "bakeoff-capture-rgba8",
            )?;
            self.capture_tex = Some(tex);
            self.capture_view = Some(view);
        }
        Ok(())
    }

    /// Returns the lazily allocated `rgba8unorm` capture texture and view if initialized.
    pub fn capture_target(&self) -> Option<(&GpuTexture, &GpuTextureView)> {
        Some((self.capture_tex.as_ref()?, self.capture_view.as_ref()?))
    }

    /// Tracked VRAM bytes for MSAA MRT targets (48 B/px) + resolve targets (8 B/px) + capture.
    pub fn tracked_gpu_bytes(&self) -> u64 {
        let px = (self.width as u64) * (self.height as u64);
        let capture = if self.capture_tex.is_some() { px * 4 } else { 0 };
        px * 56 + capture
    }

    pub fn destroy(&mut self) {
        self.msaa_color.destroy();
        self.msaa_aux.destroy();
        self.depth_stencil.destroy();
        self.resolved_color.destroy();
        self.resolved_aux.destroy();
        if let Some(tex) = self.capture_tex.take() {
            tex.destroy();
        }
        self.capture_view = None;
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
        let usage = tex_usage::TEXTURE_BINDING | tex_usage::COPY_DST;
        let (texture, view) = create_2d_texture(
            device, w, h, GpuTextureFormat::R8unorm, 1, usage, "bakeoff-glyph-atlas",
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
        bg_desc.set_label("bakeoff-glyph-atlas-bg");
        let bind_group = device.create_bind_group(&bg_desc);
        Ok(Self { texture, bind_group, gpu_bytes: expected as u64 })
    }

    pub fn destroy(&mut self) {
        self.texture.destroy();
    }
}
