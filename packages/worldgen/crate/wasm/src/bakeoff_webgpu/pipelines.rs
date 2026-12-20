//! Single-source embedded WGSL shader modules and typed WebGPU render pipeline cache for
//! Candidate B (`bakeoff_webgpu`).

use crate::bakeoff_runtime::{ShaderFamily, StencilMode};

/// Typed lookup key for all MRT scene render pipelines.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct ScenePipelineKey {
    pub shader: ShaderFamily,
    pub stencil: StencilMode,
    /// `Some(true)` for symbol ocean/lake pass (`stencil == 0`, aux writes on),
    /// `Some(false)` for symbol land pass (`stencil == 1`, aux `writeMask = 0`).
    pub symbol_ocean: Option<bool>,
}

#[cfg(web_sys_unstable_apis)]
mod gpu_impl {
    use std::collections::HashMap;

    use js_sys::JsNullable;
    use wasm_bindgen::{JsCast, JsError, JsValue};
    use web_sys::{
        GpuBlendComponent, GpuBlendFactor, GpuBlendOperation, GpuBlendState, GpuColorTargetState,
        GpuCompareFunction, GpuDepthStencilState, GpuDevice, GpuFragmentState,
        GpuMultisampleState, GpuPipelineLayout, GpuPrimitiveState, GpuPrimitiveTopology,
        GpuRenderPipeline, GpuRenderPipelineDescriptor, GpuShaderModule,
        GpuShaderModuleDescriptor, GpuStencilFaceState, GpuStencilOperation, GpuTextureFormat,
        GpuVertexAttribute, GpuVertexBufferLayout, GpuVertexFormat, GpuVertexState,
        GpuVertexStepMode,
    };

    use crate::bakeoff_runtime::{PostProcessKind, ShaderFamily, StencilMode};

    use super::ScenePipelineKey;
    use crate::bakeoff_webgpu::device::{
        color_write, js_err, js_some, pop_error_scopes, push_error_scopes,
    };
    use crate::bakeoff_webgpu::layouts::PipelineLayouts;
    use crate::bakeoff_webgpu::targets::MSAA_SAMPLE_COUNT;

    const COMMON_WGSL: &str = include_str!("../bakeoff_wgsl/common.wgsl");
    const TERRAIN_HILLSHADE_WGSL: &str = include_str!("../bakeoff_wgsl/terrain_hillshade.wgsl");
    const TERRAIN_PARCHMENT_WGSL: &str = include_str!("../bakeoff_wgsl/terrain_parchment.wgsl");
    const POLYGON_WGSL: &str = include_str!("../bakeoff_wgsl/polygon.wgsl");
    const RIVER_WATER_WGSL: &str = include_str!("../bakeoff_wgsl/river_water.wgsl");
    const LINE_WGSL: &str = include_str!("../bakeoff_wgsl/line.wgsl");
    const CITY_POLYGON_WGSL: &str = include_str!("../bakeoff_wgsl/city_polygon.wgsl");
    const CITY_LINE_WGSL: &str = include_str!("../bakeoff_wgsl/city_line.wgsl");
    const SYMBOL_WGSL: &str = include_str!("../bakeoff_wgsl/symbol.wgsl");
    const POSTPROCESS_WGSL: &str = include_str!("../bakeoff_wgsl/postprocess.wgsl");

    fn compile_wgsl(device: &GpuDevice, label: &str, body: &str) -> GpuShaderModule {
        let code = format!("{COMMON_WGSL}\n{body}");
        let desc = GpuShaderModuleDescriptor::new(&code);
        desc.set_label(label);
        device.create_shader_module(&desc)
    }

    fn scene_blend_state() -> GpuBlendState {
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

    fn build_depth_stencil(key: ScenePipelineKey) -> GpuDepthStencilState {
        let (cmp, pass_op, read_mask, write_mask) = match (key.symbol_ocean, key.stencil) {
            (Some(_), _) => (GpuCompareFunction::Equal, GpuStencilOperation::Keep, 0x01, 0x00),
            (None, StencilMode::None) => {
                (GpuCompareFunction::Always, GpuStencilOperation::Keep, 0x00, 0x00)
            }
            // Scene pass sets stencilReference = 0x03; bit 0 write_mask writes 0x01 on cleared stencil.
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

    fn vertex_buffer_layouts(shader: ShaderFamily) -> Vec<JsNullable<GpuVertexBufferLayout>> {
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

    struct ShaderModules {
        terrain_hillshade: GpuShaderModule,
        terrain_parchment: GpuShaderModule,
        polygon: GpuShaderModule,
        river_water: GpuShaderModule,
        line: GpuShaderModule,
        city_polygon: GpuShaderModule,
        city_line: GpuShaderModule,
        symbol: GpuShaderModule,
        postprocess: GpuShaderModule,
    }

    impl ShaderModules {
        fn compile_all(device: &GpuDevice) -> Self {
            Self {
                terrain_hillshade: compile_wgsl(device, "terrain_hillshade.wgsl", TERRAIN_HILLSHADE_WGSL),
                terrain_parchment: compile_wgsl(device, "terrain_parchment.wgsl", TERRAIN_PARCHMENT_WGSL),
                polygon: compile_wgsl(device, "polygon.wgsl", POLYGON_WGSL),
                river_water: compile_wgsl(device, "river_water.wgsl", RIVER_WATER_WGSL),
                line: compile_wgsl(device, "line.wgsl", LINE_WGSL),
                city_polygon: compile_wgsl(device, "city_polygon.wgsl", CITY_POLYGON_WGSL),
                city_line: compile_wgsl(device, "city_line.wgsl", CITY_LINE_WGSL),
                symbol: compile_wgsl(device, "symbol.wgsl", SYMBOL_WGSL),
                postprocess: compile_wgsl(device, "postprocess.wgsl", POSTPROCESS_WGSL),
            }
        }

        fn for_family(&self, shader: ShaderFamily) -> (&GpuShaderModule, &'static str) {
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

    fn create_post_pipeline(
        device: &GpuDevice,
        layout: &GpuPipelineLayout,
        module: &GpuShaderModule,
        entry: &str,
        format: GpuTextureFormat,
    ) -> Result<GpuRenderPipeline, JsError> {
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
        device.create_render_pipeline(&desc).map_err(|e| js_err(entry, e))
    }

    /// Owns all compiled WGSL modules, explicit layouts, scene pipelines, and post-process pipelines.
    pub struct PipelineCache {
        pub layouts: PipelineLayouts,
        float32_filterable: bool,
        modules: ShaderModules,
        scene_pipelines: HashMap<ScenePipelineKey, GpuRenderPipeline>,
        post_swapchain: [GpuRenderPipeline; 2],
        post_capture_rgba8: [GpuRenderPipeline; 2],
    }

    impl PipelineCache {
        pub fn new(
            device: &GpuDevice,
            preferred_format: GpuTextureFormat,
            float32_filterable: bool,
        ) -> Result<Self, JsError> {
            push_error_scopes(device);
            let res = Self::init_inner(device, preferred_format, float32_filterable);
            pop_error_scopes(device);
            res
        }

        fn init_inner(
            device: &GpuDevice,
            preferred_format: GpuTextureFormat,
            float32_filterable: bool,
        ) -> Result<Self, JsError> {
            let layouts = PipelineLayouts::new(device, float32_filterable)?;
            let modules = ShaderModules::compile_all(device);
            let post_swapchain = [
                create_post_pipeline(device, &layouts.post_layout, &modules.postprocess, "fs_coastal_shelf", preferred_format)?,
                create_post_pipeline(device, &layouts.post_layout, &modules.postprocess, "fs_parchment_grain", preferred_format)?,
            ];
            let post_capture_rgba8 = if preferred_format == GpuTextureFormat::Rgba8unorm {
                [post_swapchain[0].clone(), post_swapchain[1].clone()]
            } else {
                [
                    create_post_pipeline(device, &layouts.post_layout, &modules.postprocess, "fs_coastal_shelf", GpuTextureFormat::Rgba8unorm)?,
                    create_post_pipeline(device, &layouts.post_layout, &modules.postprocess, "fs_parchment_grain", GpuTextureFormat::Rgba8unorm)?,
                ]
            };
            Ok(Self {
                layouts,
                float32_filterable,
                modules,
                scene_pipelines: HashMap::with_capacity(20),
                post_swapchain,
                post_capture_rgba8,
            })
        }

        pub fn post_pipeline(&self, kind: PostProcessKind, for_capture_rgba8: bool) -> &GpuRenderPipeline {
            let idx = match kind {
                PostProcessKind::CoastalShelf => 0,
                PostProcessKind::ParchmentGrain => 1,
            };
            if for_capture_rgba8 { &self.post_capture_rgba8[idx] } else { &self.post_swapchain[idx] }
        }

        pub fn get_or_create_scene(
            &mut self,
            device: &GpuDevice,
            key: ScenePipelineKey,
        ) -> Result<&GpuRenderPipeline, JsError> {
            if !self.scene_pipelines.contains_key(&key) {
                push_error_scopes(device);
                let pipe = self.build_scene_pipeline(device, key);
                pop_error_scopes(device);
                self.scene_pipelines.insert(key, pipe?);
            }
            Ok(&self.scene_pipelines[&key])
        }

        fn build_scene_pipeline(
            &self,
            device: &GpuDevice,
            key: ScenePipelineKey,
        ) -> Result<GpuRenderPipeline, JsError> {
            let (module, fs_entry) = self.modules.for_family(key.shader);
            let layout = match key.shader {
                ShaderFamily::TerrainHillshade | ShaderFamily::TerrainParchment => &self.layouts.terrain_layout,
                ShaderFamily::Symbol => &self.layouts.symbol_layout,
                _ => &self.layouts.mesh_layout,
            };
            let vbufs = vertex_buffer_layouts(key.shader);
            let vert = GpuVertexState::new(module);
            vert.set_entry_point("vs_main");
            vert.set_buffers(&vbufs);

            let blend = scene_blend_state();
            let t_color = GpuColorTargetState::new(GpuTextureFormat::Rgba8unorm);
            t_color.set_blend(&blend);
            t_color.set_write_mask(color_write::ALL);
            let t_aux = GpuColorTargetState::new(GpuTextureFormat::Rgba8unorm);
            t_aux.set_blend(&blend);
            t_aux.set_write_mask(if key.symbol_ocean == Some(false) { color_write::NONE } else { color_write::ALL });
            let targets = [js_some(t_color), js_some(t_aux)];

            let frag = GpuFragmentState::new(module, &targets);
            frag.set_entry_point(fs_entry);
            let is_terrain = matches!(key.shader, ShaderFamily::TerrainHillshade | ShaderFamily::TerrainParchment);
            if is_terrain && !self.float32_filterable {
                let overrides = js_sys::Object::new();
                let _ = js_sys::Reflect::set(&overrides, &JsValue::from_str("USE_MANUAL_BILINEAR"), &JsValue::from_f64(1.0));
                frag.set_constants(overrides.unchecked_ref());
            }

            let prim = GpuPrimitiveState::new();
            prim.set_topology(GpuPrimitiveTopology::TriangleList);
            let msaa = GpuMultisampleState::new();
            msaa.set_count(MSAA_SAMPLE_COUNT);
            let ds = build_depth_stencil(key);

            let desc = GpuRenderPipelineDescriptor::new(layout, &vert);
            desc.set_fragment(&frag);
            desc.set_primitive(&prim);
            desc.set_multisample(&msaa);
            desc.set_depth_stencil(&ds);
            device.create_render_pipeline(&desc).map_err(|e| js_err("create_render_pipeline", e))
        }
    }
}

#[cfg(web_sys_unstable_apis)]
pub use gpu_impl::PipelineCache;
