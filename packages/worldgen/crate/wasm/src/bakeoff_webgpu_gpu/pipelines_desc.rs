//! Descriptor builders & async pipeline launch helpers for Contender A (`pipelines.rs`).

#![cfg(web_sys_unstable_apis)]

use js_sys::{JsNullable, Object};
use wasm_bindgen::{JsCast, JsValue};
use web_sys::{
    GpuBlendComponent, GpuBlendFactor, GpuBlendOperation, GpuBlendState, GpuColorTargetState,
    GpuCompareFunction, GpuComputePipelineDescriptor, GpuDepthStencilState, GpuDevice,
    GpuFragmentState, GpuMultisampleState, GpuPipelineLayout, GpuPrimitiveState,
    GpuPrimitiveTopology, GpuProgrammableStage, GpuRenderPipelineDescriptor, GpuShaderModule,
    GpuShaderModuleDescriptor, GpuStencilFaceState, GpuStencilOperation, GpuTextureFormat,
    GpuVertexAttribute, GpuVertexBufferLayout, GpuVertexFormat, GpuVertexState, GpuVertexStepMode,
};

use super::device::{color_write, js_some};
use super::targets::MSAA_SAMPLE_COUNT;

const COMMON_WGSL: &str = include_str!("../bakeoff_wgsl/common.wgsl");

/// Stencil configuration for Contender A MRT scene render pipelines.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GfStencil {
    None,
    WriteLand,
    TestLand,
    ClearLand,
    WriteWater,
    /// Writes stencil bit 2 (`0x04`) for visible city `override_box_merc` (zero color/aux write).
    WriteCityOverride,
    /// Passes only outside synthesized cities (`(stencil & 0x04) != 0x04`).
    TestNotCityOverride,
    /// Symbol ocean/lake pass (`(stencil & 0x01) == 0`, ref = `0x00`, aux writes on).
    SymbolOcean,
    /// Symbol land pass (`(stencil & 0x01) == 1`, ref = `0x01`, aux writes off).
    SymbolLand,
}

pub fn compile_with_common(device: &GpuDevice, label: &str, body: &str) -> GpuShaderModule {
    let code = format!("{COMMON_WGSL}\n{body}");
    let desc = GpuShaderModuleDescriptor::new(&code);
    desc.set_label(label);
    device.create_shader_module(&desc)
}

pub fn compile_standalone(device: &GpuDevice, label: &str, code: &str) -> GpuShaderModule {
    let desc = GpuShaderModuleDescriptor::new(code);
    desc.set_label(label);
    device.create_shader_module(&desc)
}

fn scene_blend() -> GpuBlendState {
    let color = GpuBlendComponent::new();
    color.set_src_factor(GpuBlendFactor::SrcAlpha);
    color.set_dst_factor(GpuBlendFactor::OneMinusSrcAlpha);
    color.set_operation(GpuBlendOperation::Add);
    let alpha = GpuBlendComponent::new();
    alpha.set_src_factor(GpuBlendFactor::One);
    alpha.set_dst_factor(GpuBlendFactor::OneMinusSrcAlpha);
    alpha.set_operation(GpuBlendOperation::Add);
    GpuBlendState::new(&alpha, &color)
}

fn depth_stencil_for(mode: GfStencil) -> GpuDepthStencilState {
    let (cmp, pass_op, read_mask, write_mask) = match mode {
        GfStencil::None => (GpuCompareFunction::Always, GpuStencilOperation::Keep, 0x00, 0x00),
        GfStencil::WriteLand => (GpuCompareFunction::Always, GpuStencilOperation::Replace, 0xff, 0x01),
        GfStencil::TestLand => (GpuCompareFunction::Equal, GpuStencilOperation::Keep, 0x01, 0x00),
        GfStencil::ClearLand => (GpuCompareFunction::Always, GpuStencilOperation::Zero, 0xff, 0xff),
        GfStencil::WriteWater => (GpuCompareFunction::Equal, GpuStencilOperation::Replace, 0x01, 0x02),
        GfStencil::WriteCityOverride => {
            (GpuCompareFunction::Always, GpuStencilOperation::Replace, 0xff, 0x04)
        }
        GfStencil::TestNotCityOverride => {
            (GpuCompareFunction::NotEqual, GpuStencilOperation::Keep, 0x04, 0x00)
        }
        GfStencil::SymbolOcean | GfStencil::SymbolLand => {
            (GpuCompareFunction::Equal, GpuStencilOperation::Keep, 0x01, 0x00)
        }
    };
    let face = GpuStencilFaceState::new();
    face.set_compare(cmp);
    face.set_fail_op(GpuStencilOperation::Keep);
    face.set_depth_fail_op(GpuStencilOperation::Keep);
    face.set_pass_op(pass_op);
    let ds = GpuDepthStencilState::new(GpuTextureFormat::Depth24plusStencil8);
    ds.set_depth_write_enabled(false);
    ds.set_depth_compare(GpuCompareFunction::Always);
    ds.set_stencil_front(&face);
    ds.set_stencil_back(&face);
    ds.set_stencil_read_mask(read_mask);
    ds.set_stencil_write_mask(write_mask);
    ds
}

pub fn poly_vbuf_layout() -> Vec<JsNullable<GpuVertexBufferLayout>> {
    let attrs = [
        GpuVertexAttribute::new(GpuVertexFormat::Float32x2, 0, 0),
        GpuVertexAttribute::new(GpuVertexFormat::Float32x4, 8, 1),
    ];
    let layout = GpuVertexBufferLayout::new(24, &attrs);
    layout.set_step_mode(GpuVertexStepMode::Vertex);
    vec![js_some(layout)]
}

pub fn symbol_vbuf_layout() -> Vec<JsNullable<GpuVertexBufferLayout>> {
    let attrs = [
        GpuVertexAttribute::new(GpuVertexFormat::Float32x2, 0, 0),
        GpuVertexAttribute::new(GpuVertexFormat::Float32x2, 8, 1),
        GpuVertexAttribute::new(GpuVertexFormat::Float32x2, 16, 2),
        GpuVertexAttribute::new(GpuVertexFormat::Float32x4, 24, 3),
    ];
    let layout = GpuVertexBufferLayout::new(40, &attrs);
    layout.set_step_mode(GpuVertexStepMode::Vertex);
    vec![js_some(layout)]
}

pub fn set_bool_override(obj: &Object, name: &str, value: bool) {
    let val = if value { 1.0 } else { 0.0 };
    let _ = js_sys::Reflect::set(obj, &JsValue::from_str(name), &JsValue::from_f64(val));
}

pub fn async_compute(
    device: &GpuDevice,
    layout: &GpuPipelineLayout,
    module: &GpuShaderModule,
    entry: &str,
) -> JsValue {
    let stage = GpuProgrammableStage::new(module);
    stage.set_entry_point(entry);
    let desc = GpuComputePipelineDescriptor::new(layout, &stage);
    desc.set_label(entry);
    device.create_compute_pipeline_async(&desc).into()
}

#[allow(clippy::too_many_arguments)]
pub fn async_scene_render(
    device: &GpuDevice,
    layout: &GpuPipelineLayout,
    module: &GpuShaderModule,
    fs_entry: &str,
    vbufs: &[JsNullable<GpuVertexBufferLayout>],
    stencil: GfStencil,
    vs_const: Option<&Object>,
    fs_const: Option<&Object>,
    label: &str,
) -> JsValue {
    let vert = GpuVertexState::new(module);
    vert.set_entry_point("vs_main");
    vert.set_buffers(vbufs);
    if let Some(c) = vs_const {
        vert.set_constants(c.unchecked_ref());
    }
    let blend = scene_blend();
    let t_color = GpuColorTargetState::new(GpuTextureFormat::Rgba8unorm);
    t_color.set_blend(&blend);
    t_color.set_write_mask(if stencil == GfStencil::WriteCityOverride {
        color_write::NONE
    } else {
        color_write::ALL
    });
    let t_aux = GpuColorTargetState::new(GpuTextureFormat::Rgba8unorm);
    t_aux.set_blend(&blend);
    t_aux.set_write_mask(if matches!(stencil, GfStencil::WriteCityOverride | GfStencil::SymbolLand) {
        color_write::NONE
    } else {
        color_write::ALL
    });
    let targets = [js_some(t_color), js_some(t_aux)];
    let frag = GpuFragmentState::new(module, &targets);
    frag.set_entry_point(fs_entry);
    if let Some(c) = fs_const {
        frag.set_constants(c.unchecked_ref());
    }
    let prim = GpuPrimitiveState::new();
    prim.set_topology(GpuPrimitiveTopology::TriangleList);
    let msaa = GpuMultisampleState::new();
    msaa.set_count(MSAA_SAMPLE_COUNT);
    let ds = depth_stencil_for(stencil);
    let desc = GpuRenderPipelineDescriptor::new(layout, &vert);
    desc.set_fragment(&frag);
    desc.set_primitive(&prim);
    desc.set_multisample(&msaa);
    desc.set_depth_stencil(&ds);
    desc.set_label(label);
    device.create_render_pipeline_async(&desc).into()
}

pub fn async_post_render(
    device: &GpuDevice,
    layout: &GpuPipelineLayout,
    module: &GpuShaderModule,
    entry: &str,
    format: GpuTextureFormat,
) -> JsValue {
    let vert = GpuVertexState::new(module);
    vert.set_entry_point("vs_fullscreen");
    let target = GpuColorTargetState::new(format);
    target.set_write_mask(color_write::ALL);
    let targets = [js_some(target)];
    let frag = GpuFragmentState::new(module, &targets);
    frag.set_entry_point(entry);
    let prim = GpuPrimitiveState::new();
    prim.set_topology(GpuPrimitiveTopology::TriangleList);
    let desc = GpuRenderPipelineDescriptor::new(layout, &vert);
    desc.set_fragment(&frag);
    desc.set_primitive(&prim);
    desc.set_label(entry);
    device.create_render_pipeline_async(&desc).into()
}
