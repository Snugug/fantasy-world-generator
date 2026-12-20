//! Single-source embedded WGSL shader modules and WebGPU pipeline state builders
//! (blending, 2-bit stencil table, and vertex buffer layouts) for Candidate B (`bakeoff_webgpu`).

#![cfg(web_sys_unstable_apis)]

use js_sys::JsNullable;
use web_sys::{
    GpuBlendComponent, GpuBlendFactor, GpuBlendOperation, GpuBlendState, GpuCompareFunction,
    GpuDepthStencilState, GpuDevice, GpuShaderModule, GpuShaderModuleDescriptor,
    GpuStencilFaceState, GpuStencilOperation, GpuTextureFormat, GpuVertexAttribute,
    GpuVertexBufferLayout, GpuVertexFormat, GpuVertexStepMode,
};

use crate::bakeoff_runtime::{ShaderFamily, StencilMode};

use super::device::js_some;
use super::pipelines::ScenePipelineKey;

const COMMON_WGSL: &str = include_str!("../bakeoff_wgsl/common.wgsl");
const TERRAIN_HILLSHADE_WGSL: &str = include_str!("../bakeoff_wgsl/terrain_hillshade.wgsl");
const TERRAIN_PARCHMENT_WGSL: &str = include_str!("../bakeoff_wgsl/terrain_parchment.wgsl");
const POLYGON_WGSL: &str = include_str!("../bakeoff_wgsl/polygon.wgsl");
const RIVER_WATER_WGSL: &str = include_str!("../bakeoff_wgsl/river_water.wgsl");
const LINE_WGSL: &str = include_str!("../bakeoff_wgsl/line.wgsl");
const CITY_POLYGON_WGSL: &str = include_str!("../bakeoff_wgsl/city_polygon.wgsl");
const CITY_LINE_WGSL: &str = include_str!("../bakeoff_wgsl/city_line.wgsl");
const SYMBOL_WGSL: &str = include_str!("../bakeoff_wgsl/symbol.wgsl");
const POSTPROCESS_STANDALONE_WGSL: &str =
    include_str!("../bakeoff_wgsl/postprocess_standalone.wgsl");

fn compile_scene_wgsl(device: &GpuDevice, label: &str, body: &str) -> GpuShaderModule {
    let code = format!("{COMMON_WGSL}\n{body}");
    let desc = GpuShaderModuleDescriptor::new(&code);
    desc.set_label(label);
    device.create_shader_module(&desc)
}

fn compile_standalone_wgsl(device: &GpuDevice, label: &str, code: &str) -> GpuShaderModule {
    let desc = GpuShaderModuleDescriptor::new(code);
    desc.set_label(label);
    device.create_shader_module(&desc)
}

/// Compiled WGSL shader modules for all scene layers plus standalone post-process.
pub struct ShaderModules {
    pub terrain_hillshade: GpuShaderModule,
    pub terrain_parchment: GpuShaderModule,
    pub polygon: GpuShaderModule,
    pub river_water: GpuShaderModule,
    pub line: GpuShaderModule,
    pub city_polygon: GpuShaderModule,
    pub city_line: GpuShaderModule,
    pub symbol: GpuShaderModule,
    pub postprocess: GpuShaderModule,
}

impl ShaderModules {
    pub fn compile_all(device: &GpuDevice) -> Self {
        Self {
            terrain_hillshade: compile_scene_wgsl(
                device, "terrain_hillshade.wgsl", TERRAIN_HILLSHADE_WGSL,
            ),
            terrain_parchment: compile_scene_wgsl(
                device, "terrain_parchment.wgsl", TERRAIN_PARCHMENT_WGSL,
            ),
            polygon: compile_scene_wgsl(device, "polygon.wgsl", POLYGON_WGSL),
            river_water: compile_scene_wgsl(device, "river_water.wgsl", RIVER_WATER_WGSL),
            line: compile_scene_wgsl(device, "line.wgsl", LINE_WGSL),
            city_polygon: compile_scene_wgsl(device, "city_polygon.wgsl", CITY_POLYGON_WGSL),
            city_line: compile_scene_wgsl(device, "city_line.wgsl", CITY_LINE_WGSL),
            symbol: compile_scene_wgsl(device, "symbol.wgsl", SYMBOL_WGSL),
            postprocess: compile_standalone_wgsl(
                device, "postprocess_standalone.wgsl", POSTPROCESS_STANDALONE_WGSL,
            ),
        }
    }

    pub fn for_family(&self, shader: ShaderFamily) -> (&GpuShaderModule, &'static str) {
        match shader {
            ShaderFamily::TerrainHillshade => (&self.terrain_hillshade, "fs_main"),
            ShaderFamily::TerrainParchment => (&self.terrain_parchment, "fs_main"),
            ShaderFamily::Polygon => (&self.polygon, "fs_main"),
            ShaderFamily::RiverWater => (&self.river_water, "fs_river_water"),
            ShaderFamily::RiverBar => (&self.river_water, "fs_river_bar"),
            ShaderFamily::Line => (&self.line, "fs_main"),
            ShaderFamily::CityPolygon => (&self.city_polygon, "fs_main"),
            ShaderFamily::CityLine => (&self.city_line, "fs_main"),
            ShaderFamily::Symbol => (&self.symbol, "fs_main"),
        }
    }
}

pub fn scene_blend_state() -> GpuBlendState {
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

pub fn build_depth_stencil(key: ScenePipelineKey) -> GpuDepthStencilState {
    let (cmp, pass_op, read_mask, write_mask) = match (key.symbol_ocean, key.stencil) {
        (Some(_), _) => (GpuCompareFunction::Equal, GpuStencilOperation::Keep, 0x01, 0x00),
        (None, StencilMode::None) => {
            (GpuCompareFunction::Always, GpuStencilOperation::Keep, 0x00, 0x00)
        }
        (None, StencilMode::WriteMask) => {
            (GpuCompareFunction::Always, GpuStencilOperation::Replace, 0xff, 0x01)
        }
        (None, StencilMode::ClearMask) => {
            (GpuCompareFunction::Always, GpuStencilOperation::Zero, 0xff, 0xff)
        }
        (None, StencilMode::TestMask) => {
            (GpuCompareFunction::Equal, GpuStencilOperation::Keep, 0x01, 0x00)
        }
        (None, StencilMode::WriteWaterMask) => {
            (GpuCompareFunction::Equal, GpuStencilOperation::Replace, 0x01, 0x02)
        }
        (None, StencilMode::TestWaterMask) => {
            (GpuCompareFunction::Equal, GpuStencilOperation::Keep, 0x03, 0x00)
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

pub fn vertex_buffer_layouts(shader: ShaderFamily) -> Vec<JsNullable<GpuVertexBufferLayout>> {
    match shader {
        ShaderFamily::TerrainHillshade | ShaderFamily::TerrainParchment => Vec::new(),
        ShaderFamily::Polygon
        | ShaderFamily::RiverWater
        | ShaderFamily::RiverBar
        | ShaderFamily::CityPolygon => {
            let attrs = [
                GpuVertexAttribute::new(GpuVertexFormat::Float32x2, 0, 0),
                GpuVertexAttribute::new(GpuVertexFormat::Float32x4, 8, 1),
            ];
            let layout = GpuVertexBufferLayout::new(24, &attrs);
            layout.set_step_mode(GpuVertexStepMode::Vertex);
            vec![js_some(layout)]
        }
        ShaderFamily::Line | ShaderFamily::CityLine | ShaderFamily::Symbol => {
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
    }
}
