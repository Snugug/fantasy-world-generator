//! Upfront asynchronous WebGPU render pipeline pre-compilation (`createRenderPipelineAsync`)
//! and immutable `PipelineCache` lookup for Candidate B (`bakeoff_webgpu`).

use crate::bakeoff_runtime::{slice_draw_plan_ref, ShaderFamily, StencilMode, ThemeId};

/// Typed lookup key for all MRT scene render pipelines.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct ScenePipelineKey {
    pub shader: ShaderFamily,
    pub stencil: StencilMode,
    /// `Some(true)` for symbol ocean/lake pass (`stencil == 0`, aux writes on),
    /// `Some(false)` for symbol land pass (`stencil == 1`, aux `writeMask = 0`).
    pub symbol_ocean: Option<bool>,
}

/// Returns every unique `ScenePipelineKey` required across both Clean Atlas and Fantasy Parchment
/// in deterministic order (all 16 MRT scene pipelines, pre-compiled asynchronously during `init()`).
pub fn all_scene_pipeline_keys() -> Vec<ScenePipelineKey> {
    let mut keys = Vec::with_capacity(16);
    for theme in [ThemeId::CleanAtlas, ThemeId::FantasyParchment] {
        for pass in slice_draw_plan_ref(theme) {
            let key = ScenePipelineKey {
                shader: pass.shader,
                stencil: pass.stencil,
                symbol_ocean: pass.symbol_ocean_pass,
            };
            if !keys.contains(&key) {
                keys.push(key);
            }
        }
    }
    keys
}

#[cfg(web_sys_unstable_apis)]
mod gpu_impl {
    use rustc_hash::FxHashMap;
    use wasm_bindgen::prelude::*;
    use wasm_bindgen::{JsCast, JsError, JsValue};
    use web_sys::{
        GpuColorTargetState, GpuDevice, GpuFragmentState, GpuMultisampleState, GpuPipelineLayout,
        GpuPrimitiveState, GpuPrimitiveTopology, GpuRenderPipeline, GpuRenderPipelineDescriptor,
        GpuShaderModule, GpuTextureFormat, GpuVertexState,
    };

    use crate::bakeoff_runtime::{PostProcessKind, ShaderFamily};

    use super::{all_scene_pipeline_keys, ScenePipelineKey};
    use crate::bakeoff_webgpu::device::{color_write, js_some, parse_canvas_format};
    use crate::bakeoff_webgpu::layouts::PipelineLayouts;
    use crate::bakeoff_webgpu::shaders::{
        build_depth_stencil, scene_blend_state, vertex_buffer_layouts, ShaderModules,
    };
    use crate::bakeoff_webgpu::targets::MSAA_SAMPLE_COUNT;

    fn post_pipeline_desc(
        layout: &GpuPipelineLayout,
        module: &GpuShaderModule,
        entry: &str,
        format: GpuTextureFormat,
    ) -> GpuRenderPipelineDescriptor {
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
        desc
    }

    fn scene_pipeline_desc(
        layouts: &PipelineLayouts,
        modules: &ShaderModules,
        float32_filterable: bool,
        key: ScenePipelineKey,
    ) -> GpuRenderPipelineDescriptor {
        let (module, fs_entry) = modules.for_family(key.shader);
        let layout = match key.shader {
            ShaderFamily::TerrainHillshade | ShaderFamily::TerrainParchment => &layouts.terrain_layout,
            ShaderFamily::Symbol => &layouts.symbol_layout,
            _ => &layouts.mesh_layout,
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
        t_aux.set_write_mask(if key.symbol_ocean == Some(false) {
            color_write::NONE
        } else {
            color_write::ALL
        });
        let targets = [js_some(t_color), js_some(t_aux)];

        let frag = GpuFragmentState::new(module, &targets);
        frag.set_entry_point(fs_entry);
        let is_terrain =
            matches!(key.shader, ShaderFamily::TerrainHillshade | ShaderFamily::TerrainParchment);
        if is_terrain && !float32_filterable {
            let overrides = js_sys::Object::new();
            let _ = js_sys::Reflect::set(
                &overrides,
                &JsValue::from_str("USE_MANUAL_BILINEAR"),
                &JsValue::from_f64(1.0),
            );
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
        desc
    }

    fn extract_pipeline(arr: &js_sys::Array, idx: u32) -> Result<GpuRenderPipeline, JsError> {
        arr.get(idx)
            .dyn_into::<GpuRenderPipeline>()
            .map_err(|_| JsError::new(&format!("missing resolved GpuRenderPipeline at index {idx}")))
    }

    /// Launches asynchronous compilation of ALL 16 scene pipelines + post-process pipelines via
    /// `device.createRenderPipelineAsync` during `bootMs` so Dawn compiles in parallel with worldgen.
    #[wasm_bindgen]
    pub struct BakeoffWebGpuPrecompile {
        layouts: Option<PipelineLayouts>,
        scene_keys: Vec<ScenePipelineKey>,
        same_capture_format: bool,
        promises: Option<js_sys::Array>,
    }

    #[wasm_bindgen]
    impl BakeoffWebGpuPrecompile {
        pub fn start(
            device: &GpuDevice,
            preferred_format: &str,
            float32_filterable: bool,
        ) -> Result<BakeoffWebGpuPrecompile, JsError> {
            let fmt = parse_canvas_format(preferred_format);
            let layouts = PipelineLayouts::new(device, float32_filterable)?;
            let modules = ShaderModules::compile_all(device);
            let scene_keys = all_scene_pipeline_keys();
            let promises = js_sys::Array::new();

            for &key in &scene_keys {
                let desc = scene_pipeline_desc(&layouts, &modules, float32_filterable, key);
                promises.push(&device.create_render_pipeline_async(&desc));
            }
            for entry in ["fs_coastal_shelf", "fs_parchment_grain"] {
                let desc = post_pipeline_desc(&layouts.post_layout, &modules.postprocess, entry, fmt);
                promises.push(&device.create_render_pipeline_async(&desc));
            }
            let same_capture_format = fmt == GpuTextureFormat::Rgba8unorm;
            if !same_capture_format {
                for entry in ["fs_coastal_shelf", "fs_parchment_grain"] {
                    let desc = post_pipeline_desc(
                        &layouts.post_layout,
                        &modules.postprocess,
                        entry,
                        GpuTextureFormat::Rgba8unorm,
                    );
                    promises.push(&device.create_render_pipeline_async(&desc));
                }
            }
            Ok(Self {
                layouts: Some(layouts),
                scene_keys,
                same_capture_format,
                promises: Some(promises),
            })
        }

        /// Returns the JS `Array<Promise<GPURenderPipeline>>` to await with `Promise.all(...)`.
        pub fn take_promises(&mut self) -> Result<js_sys::Array, JsError> {
            self.promises
                .take()
                .ok_or_else(|| JsError::new("BakeoffWebGpuPrecompile promises already taken"))
        }
    }

    impl BakeoffWebGpuPrecompile {
        pub(crate) fn finish(
            &mut self,
            resolved: &js_sys::Array,
        ) -> Result<PipelineCache, JsError> {
            let layouts = self
                .layouts
                .take()
                .ok_or_else(|| JsError::new("BakeoffWebGpuPrecompile already consumed"))?;
            let scene_n = self.scene_keys.len() as u32;
            let expected = scene_n + if self.same_capture_format { 2 } else { 4 };
            if resolved.length() < expected {
                return Err(JsError::new("resolved pipeline array shorter than expected"));
            }
            let mut scene_pipelines =
                FxHashMap::with_capacity_and_hasher(self.scene_keys.len(), Default::default());
            for (i, &key) in self.scene_keys.iter().enumerate() {
                scene_pipelines.insert(key, extract_pipeline(resolved, i as u32)?);
            }
            let post_swapchain = [
                extract_pipeline(resolved, scene_n)?,
                extract_pipeline(resolved, scene_n + 1)?,
            ];
            let post_capture_rgba8 = if self.same_capture_format {
                [post_swapchain[0].clone(), post_swapchain[1].clone()]
            } else {
                [
                    extract_pipeline(resolved, scene_n + 2)?,
                    extract_pipeline(resolved, scene_n + 3)?,
                ]
            };
            Ok(PipelineCache { layouts, scene_pipelines, post_swapchain, post_capture_rgba8 })
        }
    }

    /// Owns all explicit layouts and upfront pre-compiled scene & post-process render pipelines.
    pub struct PipelineCache {
        pub layouts: PipelineLayouts,
        scene_pipelines: FxHashMap<ScenePipelineKey, GpuRenderPipeline>,
        post_swapchain: [GpuRenderPipeline; 2],
        post_capture_rgba8: [GpuRenderPipeline; 2],
    }

    impl PipelineCache {
        #[inline]
        pub fn post_pipeline(
            &self,
            kind: PostProcessKind,
            for_capture_rgba8: bool,
        ) -> &GpuRenderPipeline {
            let idx = match kind {
                PostProcessKind::CoastalShelf => 0,
                PostProcessKind::ParchmentGrain => 1,
            };
            if for_capture_rgba8 {
                &self.post_capture_rgba8[idx]
            } else {
                &self.post_swapchain[idx]
            }
        }

        #[inline]
        pub fn scene_pipeline(&self, key: ScenePipelineKey) -> Result<&GpuRenderPipeline, JsError> {
            self.scene_pipelines
                .get(&key)
                .ok_or_else(|| JsError::new(&format!("missing precompiled scene pipeline: {key:?}")))
        }
    }
}

#[cfg(web_sys_unstable_apis)]
pub use gpu_impl::{BakeoffWebGpuPrecompile, PipelineCache};
