//! Explicit WebGPU bind group layouts, pipeline layouts, and shared samplers for Contender A
//! (GPU-First WebGPU engine: compute terrain, vertex-pulled lines, compute culling/labels,
//! standalone post-process with zero dummy empty bind groups).

#![cfg(web_sys_unstable_apis)]

use js_sys::JsNullable;
use wasm_bindgen::JsError;
use web_sys::{
    GpuAddressMode, GpuBindGroupLayout, GpuBindGroupLayoutDescriptor, GpuBindGroupLayoutEntry,
    GpuBufferBindingLayout, GpuBufferBindingType, GpuDevice, GpuFilterMode, GpuPipelineLayout,
    GpuPipelineLayoutDescriptor, GpuSampler, GpuSamplerBindingLayout, GpuSamplerBindingType,
    GpuSamplerDescriptor, GpuStorageTextureAccess, GpuStorageTextureBindingLayout,
    GpuTextureBindingLayout, GpuTextureFormat, GpuTextureSampleType, GpuTextureViewDimension,
};

use super::device::{js_err, js_some, shader_stage, TILE_UBO_SIZE};

/// Byte sizes for compute uniforms matching `compute_terrain.wgsl` and `compute_cull_labels.wgsl`.
pub const TERRAIN_COMPUTE_UBO_SIZE: u32 = 112;
pub const CULL_UBO_SIZE: u32 = 32;
pub const LABEL_COLLIDE_UBO_SIZE: u32 = 64;

/// Shared explicit bind group layouts, pipeline layouts, and samplers for Contender A.
pub struct GpuFirstLayouts {
    // Render BGLs
    pub frame_bgl: GpuBindGroupLayout,
    pub tile_ubo_bgl: GpuBindGroupLayout,
    pub terrain_tile_bgl: GpuBindGroupLayout,
    pub line_seg_bgl: GpuBindGroupLayout,
    pub symbol_atlas_bgl: GpuBindGroupLayout,
    pub post_standalone_bgl: GpuBindGroupLayout,
    // Compute BGLs
    pub compute_terrain_tile_bgl: GpuBindGroupLayout,
    pub compute_terrain_world_bgl: GpuBindGroupLayout,
    pub compute_cull_bgl: GpuBindGroupLayout,
    pub compute_clear_lbl_bgl: GpuBindGroupLayout,
    pub compute_collide_lbl_bgl: GpuBindGroupLayout,
    // Render PipelineLayouts
    pub mesh_layout: GpuPipelineLayout,
    pub terrain_layout: GpuPipelineLayout,
    pub line_pull_layout: GpuPipelineLayout,
    pub symbol_layout: GpuPipelineLayout,
    pub post_standalone_layout: GpuPipelineLayout,
    // Compute PipelineLayouts
    pub compute_terrain_layout: GpuPipelineLayout,
    pub compute_cull_layout: GpuPipelineLayout,
    pub compute_clear_lbl_layout: GpuPipelineLayout,
    pub compute_collide_lbl_layout: GpuPipelineLayout,
    // Samplers
    pub linear_sampler: GpuSampler,
    pub terrain_sampler: GpuSampler,
}

fn buf_entry(
    binding: u32,
    vis: u32,
    ty: GpuBufferBindingType,
    dynamic: bool,
    min_size: u32,
) -> GpuBindGroupLayoutEntry {
    let b = GpuBufferBindingLayout::new();
    b.set_type(ty);
    b.set_has_dynamic_offset(dynamic);
    if min_size > 0 {
        b.set_min_binding_size(min_size);
    }
    let e = GpuBindGroupLayoutEntry::new(binding, vis);
    e.set_buffer(&b);
    e
}

fn tex_entry(binding: u32, sample_type: GpuTextureSampleType) -> GpuBindGroupLayoutEntry {
    let tex = GpuTextureBindingLayout::new();
    tex.set_sample_type(sample_type);
    tex.set_view_dimension(GpuTextureViewDimension::N2d);
    let e = GpuBindGroupLayoutEntry::new(binding, shader_stage::FRAGMENT);
    e.set_texture(&tex);
    e
}

fn storage_tex_r32f_entry(binding: u32) -> GpuBindGroupLayoutEntry {
    let st = GpuStorageTextureBindingLayout::new(GpuTextureFormat::R32float);
    st.set_access(GpuStorageTextureAccess::WriteOnly);
    st.set_view_dimension(GpuTextureViewDimension::N2d);
    let e = GpuBindGroupLayoutEntry::new(binding, shader_stage::COMPUTE);
    e.set_storage_texture(&st);
    e
}

fn samp_entry(binding: u32, ty: GpuSamplerBindingType) -> GpuBindGroupLayoutEntry {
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

fn build_compute_bgls(
    device: &GpuDevice,
) -> Result<
    (
        GpuBindGroupLayout,
        GpuBindGroupLayout,
        GpuBindGroupLayout,
        GpuBindGroupLayout,
        GpuBindGroupLayout,
    ),
    JsError,
> {
    let cs = shader_stage::COMPUTE;
    let ro = GpuBufferBindingType::ReadOnlyStorage;
    let rw = GpuBufferBindingType::Storage;
    let ubo = GpuBufferBindingType::Uniform;

    let terrain_tile = make_bgl(
        device,
        "gpu-first-compute-terrain-tile-bgl",
        &[
            buf_entry(0, cs, ubo, true, TERRAIN_COMPUTE_UBO_SIZE),
            storage_tex_r32f_entry(1),
        ],
    )?;
    let terrain_world = make_bgl(
        device,
        "gpu-first-compute-terrain-world-bgl",
        &[
            buf_entry(0, cs, ro, false, 8),
            buf_entry(1, cs, ro, false, 16),
            buf_entry(2, cs, ro, false, 4),
            buf_entry(3, cs, ro, false, 4),
            buf_entry(4, cs, ro, false, 4),
            buf_entry(5, cs, ro, false, 4),
            buf_entry(6, cs, ro, false, 16),
        ],
    )?;
    let cull = make_bgl(
        device,
        "gpu-first-compute-cull-bgl",
        &[
            buf_entry(0, cs, ubo, true, CULL_UBO_SIZE),
            buf_entry(1, cs, ro, false, 48),
            buf_entry(2, cs, rw, false, 16),
            buf_entry(3, cs, rw, false, 4),
        ],
    )?;
    let clear_lbl = make_bgl(
        device,
        "gpu-first-compute-clear-lbl-bgl",
        &[
            buf_entry(4, cs, ubo, true, LABEL_COLLIDE_UBO_SIZE),
            buf_entry(6, cs, rw, false, 4),
            buf_entry(9, cs, rw, false, 4),
        ],
    )?;
    let collide_lbl = make_bgl(
        device,
        "gpu-first-compute-collide-lbl-bgl",
        &[
            buf_entry(4, cs, ubo, true, LABEL_COLLIDE_UBO_SIZE),
            buf_entry(5, cs, ro, false, 48),
            buf_entry(6, cs, rw, false, 4),
            buf_entry(7, cs, rw, false, 4),
            buf_entry(8, cs, rw, false, 20),
            buf_entry(9, cs, rw, false, 4),
        ],
    )?;
    Ok((terrain_tile, terrain_world, cull, clear_lbl, collide_lbl))
}

struct RenderBgls {
    frame_bgl: GpuBindGroupLayout,
    tile_ubo_bgl: GpuBindGroupLayout,
    terrain_tile_bgl: GpuBindGroupLayout,
    line_seg_bgl: GpuBindGroupLayout,
    symbol_atlas_bgl: GpuBindGroupLayout,
    post_standalone_bgl: GpuBindGroupLayout,
    t_filter: GpuFilterMode,
}

fn build_render_bgls(device: &GpuDevice, float32_filterable: bool) -> Result<RenderBgls, JsError> {
    let vf = shader_stage::VERTEX | shader_stage::FRAGMENT;
    let ubo = GpuBufferBindingType::Uniform;
    let ro = GpuBufferBindingType::ReadOnlyStorage;
    let frame_bgl = make_bgl(device, "gf-frame-bgl", &[buf_entry(0, vf, ubo, false, 128)])?;
    let tile_ubo_bgl =
        make_bgl(device, "gf-tile-ubo-bgl", &[buf_entry(0, vf, ubo, true, TILE_UBO_SIZE)])?;
    let (t_sample, s_type, t_filter) = if float32_filterable {
        (GpuTextureSampleType::Float, GpuSamplerBindingType::Filtering, GpuFilterMode::Linear)
    } else {
        (
            GpuTextureSampleType::UnfilterableFloat,
            GpuSamplerBindingType::NonFiltering,
            GpuFilterMode::Nearest,
        )
    };
    let terrain_tile_bgl = make_bgl(
        device,
        "gf-terrain-tile-bgl",
        &[
            buf_entry(0, vf, ubo, false, TILE_UBO_SIZE),
            tex_entry(1, t_sample),
            samp_entry(2, s_type),
        ],
    )?;
    let line_seg_bgl =
        make_bgl(device, "gf-line-seg-bgl", &[buf_entry(0, shader_stage::VERTEX, ro, false, 64)])?;
    let symbol_atlas_bgl = make_bgl(
        device,
        "gf-symbol-atlas-bgl",
        &[tex_entry(0, GpuTextureSampleType::Float), samp_entry(1, GpuSamplerBindingType::Filtering)],
    )?;
    let post_standalone_bgl = make_bgl(
        device,
        "gf-post-standalone-bgl",
        &[
            tex_entry(0, GpuTextureSampleType::Float),
            tex_entry(1, GpuTextureSampleType::Float),
            samp_entry(2, GpuSamplerBindingType::Filtering),
        ],
    )?;
    Ok(RenderBgls {
        frame_bgl,
        tile_ubo_bgl,
        terrain_tile_bgl,
        line_seg_bgl,
        symbol_atlas_bgl,
        post_standalone_bgl,
        t_filter,
    })
}

impl GpuFirstLayouts {
    pub fn new(device: &GpuDevice, float32_filterable: bool) -> Result<Self, JsError> {
        let r = build_render_bgls(device, float32_filterable)?;
        let (c_tt, c_tw, c_cull, c_clr, c_col) = build_compute_bgls(device)?;
        let mesh_layout = make_pl(device, "gf-mesh-pl", &[&r.frame_bgl, &r.tile_ubo_bgl]);
        let terrain_layout = make_pl(device, "gf-terrain-pl", &[&r.frame_bgl, &r.terrain_tile_bgl]);
        let line_pull_layout =
            make_pl(device, "gf-line-pull-pl", &[&r.frame_bgl, &r.tile_ubo_bgl, &r.line_seg_bgl]);
        let symbol_layout =
            make_pl(device, "gf-symbol-pl", &[&r.frame_bgl, &r.tile_ubo_bgl, &r.symbol_atlas_bgl]);
        let post_standalone_layout =
            make_pl(device, "gf-post-standalone-pl", &[&r.frame_bgl, &r.post_standalone_bgl]);
        let compute_terrain_layout = make_pl(device, "gf-compute-terrain-pl", &[&c_tt, &c_tw]);
        let compute_cull_layout = make_pl(device, "gf-compute-cull-pl", &[&c_cull]);
        let compute_clear_lbl_layout = make_pl(device, "gf-compute-clear-lbl-pl", &[&c_clr]);
        let compute_collide_lbl_layout = make_pl(device, "gf-compute-collide-lbl-pl", &[&c_col]);
        Ok(Self {
            frame_bgl: r.frame_bgl,
            tile_ubo_bgl: r.tile_ubo_bgl,
            terrain_tile_bgl: r.terrain_tile_bgl,
            line_seg_bgl: r.line_seg_bgl,
            symbol_atlas_bgl: r.symbol_atlas_bgl,
            post_standalone_bgl: r.post_standalone_bgl,
            compute_terrain_tile_bgl: c_tt,
            compute_terrain_world_bgl: c_tw,
            compute_cull_bgl: c_cull,
            compute_clear_lbl_bgl: c_clr,
            compute_collide_lbl_bgl: c_col,
            mesh_layout,
            terrain_layout,
            line_pull_layout,
            symbol_layout,
            post_standalone_layout,
            compute_terrain_layout,
            compute_cull_layout,
            compute_clear_lbl_layout,
            compute_collide_lbl_layout,
            linear_sampler: make_sampler(device, GpuFilterMode::Linear, "gf-linear-sampler"),
            terrain_sampler: make_sampler(device, r.t_filter, "gf-terrain-sampler"),
        })
    }
}
