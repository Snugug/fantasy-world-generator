//! Explicit WebGPU bind group layouts, pipeline layouts, and shared samplers for Candidate B.
//!
//! Uses `postprocess_standalone.wgsl` (`@group(0)` Frame + `@group(1)` SceneTargets) with zero
//! dummy empty bind group.

#![cfg(web_sys_unstable_apis)]

use js_sys::JsNullable;
use wasm_bindgen::JsError;
use web_sys::{
    GpuAddressMode, GpuBindGroupLayout, GpuBindGroupLayoutDescriptor, GpuBindGroupLayoutEntry,
    GpuBufferBindingLayout, GpuBufferBindingType, GpuDevice, GpuFilterMode, GpuPipelineLayout,
    GpuPipelineLayoutDescriptor, GpuSampler, GpuSamplerBindingLayout, GpuSamplerBindingType,
    GpuSamplerDescriptor, GpuTextureBindingLayout, GpuTextureSampleType, GpuTextureViewDimension,
};

use super::device::{js_err, js_some, shader_stage, TILE_UBO_SIZE};

/// Shared explicit bind group layouts, pipeline layouts, and samplers.
pub struct PipelineLayouts {
    pub frame_bgl: GpuBindGroupLayout,
    pub mesh_tile_bgl: GpuBindGroupLayout,
    pub terrain_tile_bgl: GpuBindGroupLayout,
    pub symbol_atlas_bgl: GpuBindGroupLayout,
    pub post_bgl: GpuBindGroupLayout,
    pub mesh_layout: GpuPipelineLayout,
    pub terrain_layout: GpuPipelineLayout,
    pub symbol_layout: GpuPipelineLayout,
    pub post_layout: GpuPipelineLayout,
    pub linear_sampler: GpuSampler,
    pub terrain_sampler: GpuSampler,
}

fn ubo_bgl_entry(binding: u32, dynamic: bool, min_size: u32) -> GpuBindGroupLayoutEntry {
    let buf = GpuBufferBindingLayout::new();
    buf.set_type(GpuBufferBindingType::Uniform);
    buf.set_has_dynamic_offset(dynamic);
    buf.set_min_binding_size(min_size);
    let e = GpuBindGroupLayoutEntry::new(binding, shader_stage::VERTEX | shader_stage::FRAGMENT);
    e.set_buffer(&buf);
    e
}

fn tex_bgl_entry(binding: u32, sample_type: GpuTextureSampleType) -> GpuBindGroupLayoutEntry {
    let tex = GpuTextureBindingLayout::new();
    tex.set_sample_type(sample_type);
    tex.set_view_dimension(GpuTextureViewDimension::N2d);
    let e = GpuBindGroupLayoutEntry::new(binding, shader_stage::FRAGMENT);
    e.set_texture(&tex);
    e
}

fn samp_bgl_entry(binding: u32, ty: GpuSamplerBindingType) -> GpuBindGroupLayoutEntry {
    let samp = GpuSamplerBindingLayout::new();
    samp.set_type(ty);
    let e = GpuBindGroupLayoutEntry::new(binding, shader_stage::FRAGMENT);
    e.set_sampler(&samp);
    e
}

fn make_bgl(
    device: &GpuDevice,
    label: &str,
    entries: &[GpuBindGroupLayoutEntry],
) -> Result<GpuBindGroupLayout, JsError> {
    let desc = GpuBindGroupLayoutDescriptor::new(entries);
    desc.set_label(label);
    device
        .create_bind_group_layout(&desc)
        .map_err(|e| js_err(label, e))
}

fn make_pl(device: &GpuDevice, label: &str, bgls: &[&GpuBindGroupLayout]) -> GpuPipelineLayout {
    let arr: Vec<JsNullable<GpuBindGroupLayout>> =
        bgls.iter().map(|b| js_some((*b).clone())).collect();
    let desc = GpuPipelineLayoutDescriptor::new(&arr);
    desc.set_label(label);
    device.create_pipeline_layout(&desc)
}

fn make_sampler(device: &GpuDevice, filter: GpuFilterMode, label: &str) -> GpuSampler {
    let desc = GpuSamplerDescriptor::new();
    desc.set_address_mode_u(GpuAddressMode::ClampToEdge);
    desc.set_address_mode_v(GpuAddressMode::ClampToEdge);
    desc.set_mag_filter(filter);
    desc.set_min_filter(filter);
    desc.set_label(label);
    device.create_sampler_with_descriptor(&desc)
}

fn terrain_sampling_mode(
    float32_filterable: bool,
) -> (GpuTextureSampleType, GpuSamplerBindingType, GpuFilterMode) {
    if float32_filterable {
        (GpuTextureSampleType::Float, GpuSamplerBindingType::Filtering, GpuFilterMode::Linear)
    } else {
        (
            GpuTextureSampleType::UnfilterableFloat,
            GpuSamplerBindingType::NonFiltering,
            GpuFilterMode::Nearest,
        )
    }
}

impl PipelineLayouts {
    pub fn new(device: &GpuDevice, float32_filterable: bool) -> Result<Self, JsError> {
        let frame_bgl = make_bgl(device, "frame-bgl", &[ubo_bgl_entry(0, false, 128)])?;
        let mesh_tile_bgl =
            make_bgl(device, "mesh-tile-bgl", &[ubo_bgl_entry(0, true, TILE_UBO_SIZE)])?;
        let (t_sample, s_type, t_filter) = terrain_sampling_mode(float32_filterable);
        let terrain_tile_bgl = make_bgl(
            device,
            "terrain-tile-bgl",
            &[
                ubo_bgl_entry(0, true, TILE_UBO_SIZE),
                tex_bgl_entry(1, t_sample),
                samp_bgl_entry(2, s_type),
            ],
        )?;
        let symbol_atlas_bgl = make_bgl(
            device,
            "symbol-atlas-bgl",
            &[
                tex_bgl_entry(0, GpuTextureSampleType::Float),
                samp_bgl_entry(1, GpuSamplerBindingType::Filtering),
            ],
        )?;
        let post_bgl = make_bgl(
            device,
            "post-bgl",
            &[
                tex_bgl_entry(0, GpuTextureSampleType::Float),
                tex_bgl_entry(1, GpuTextureSampleType::Float),
                samp_bgl_entry(2, GpuSamplerBindingType::Filtering),
            ],
        )?;
        let mesh_layout = make_pl(device, "mesh-pl", &[&frame_bgl, &mesh_tile_bgl]);
        let terrain_layout = make_pl(device, "terrain-pl", &[&frame_bgl, &terrain_tile_bgl]);
        let symbol_layout =
            make_pl(device, "symbol-pl", &[&frame_bgl, &mesh_tile_bgl, &symbol_atlas_bgl]);
        let post_layout = make_pl(device, "post-pl", &[&frame_bgl, &post_bgl]);
        let linear_sampler = make_sampler(device, GpuFilterMode::Linear, "linear-clamp-sampler");
        let terrain_sampler = make_sampler(device, t_filter, "terrain-sampler");
        Ok(Self {
            frame_bgl,
            mesh_tile_bgl,
            terrain_tile_bgl,
            symbol_atlas_bgl,
            post_bgl,
            mesh_layout,
            terrain_layout,
            symbol_layout,
            post_layout,
            linear_sampler,
            terrain_sampler,
        })
    }
}
