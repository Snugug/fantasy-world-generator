//! Overlapped async WebGPU pipeline pre-compilation (`BakeoffWebGpuGpuPrecompile`) and typed
//! `GpuFirstPipelines` bank for Contender A (`bakeoff_webgpu_gpu`).

#![cfg(web_sys_unstable_apis)]

use js_sys::{Array, Object};
use wasm_bindgen::prelude::*;
use wasm_bindgen::{JsCast, JsError, JsValue};
use web_sys::{GpuComputePipeline, GpuDevice, GpuRenderPipeline, GpuTextureFormat};

use crate::bakeoff_runtime::PostProcessKind;

use super::device::{js_err, parse_canvas_format};
use super::layouts::GpuFirstLayouts;
use super::pipelines_desc::{
    async_compute, async_post_render, async_scene_render, compile_standalone, compile_with_common,
    poly_vbuf_layout, set_bool_override, symbol_vbuf_layout, GfStencil,
};

const COMPUTE_TERRAIN_WGSL: &str = include_str!("../bakeoff_wgsl/compute_terrain.wgsl");
const COMPUTE_CULL_LABELS_WGSL: &str = include_str!("../bakeoff_wgsl/compute_cull_labels.wgsl");
const TERRAIN_HILLSHADE_WGSL: &str = include_str!("../bakeoff_wgsl/terrain_hillshade.wgsl");
const TERRAIN_PARCHMENT_WGSL: &str = include_str!("../bakeoff_wgsl/terrain_parchment.wgsl");
const POLYGON_WGSL: &str = include_str!("../bakeoff_wgsl/polygon.wgsl");
const RIVER_WATER_WGSL: &str = include_str!("../bakeoff_wgsl/river_water.wgsl");
const LINE_PULL_WGSL: &str = include_str!("../bakeoff_wgsl/line_pull.wgsl");
const CITY_POLYGON_WGSL: &str = include_str!("../bakeoff_wgsl/city_polygon.wgsl");
const CITY_LINE_PULL_WGSL: &str = include_str!("../bakeoff_wgsl/city_line_pull.wgsl");
const SYMBOL_WGSL: &str = include_str!("../bakeoff_wgsl/symbol.wgsl");
const POST_STANDALONE_WGSL: &str = include_str!("../bakeoff_wgsl/postprocess_standalone.wgsl");

/// Stage-1 async pipeline pre-compiler owned by JS during `bootMs` + `worldGenMs` overlap.
#[wasm_bindgen]
pub struct BakeoffWebGpuGpuPrecompile {
    pub(super) device: GpuDevice,
    pub(super) preferred_format: GpuTextureFormat,
    pub(super) float32_filterable: bool,
    pub(super) timestamp_query: bool,
    pub(super) layouts: Option<GpuFirstLayouts>,
}

#[wasm_bindgen]
impl BakeoffWebGpuGpuPrecompile {
    #[wasm_bindgen(constructor)]
    pub fn new(
        device: GpuDevice,
        preferred_format_str: &str,
        float32_filterable: bool,
        timestamp_query: bool,
    ) -> Result<BakeoffWebGpuGpuPrecompile, JsError> {
        let preferred_format = parse_canvas_format(preferred_format_str);
        let layouts = GpuFirstLayouts::new(&device, float32_filterable)?;
        Ok(Self {
            device,
            preferred_format,
            float32_filterable,
            timestamp_query,
            layouts: Some(layouts),
        })
    }

    /// Launches async compilation of all 4 compute + 21..23 render pipelines, returning
    /// `Array<Promise>` for JS `Promise.all(...)` overlapped with `BakeoffPreparedWorld.generate`.
    pub fn start_async_pipelines(&self) -> Result<Array, JsError> {
        let l = self.layouts.as_ref().ok_or_else(|| JsError::new("precompile already consumed"))?;
        let d = &self.device;
        let out = Array::new();
        let mut push = |p: JsValue| {
            out.push(&p);
        };

        let m_c_terr = compile_standalone(d, "compute_terrain.wgsl", COMPUTE_TERRAIN_WGSL);
        let m_c_cull = compile_standalone(d, "compute_cull_labels.wgsl", COMPUTE_CULL_LABELS_WGSL);
        push(async_compute(d, &l.compute_terrain_layout, &m_c_terr, "cs_terrain_tile"));
        push(async_compute(d, &l.compute_cull_layout, &m_c_cull, "cs_cull_chunks"));
        push(async_compute(d, &l.compute_clear_lbl_layout, &m_c_cull, "cs_clear_label_grid"));
        push(async_compute(d, &l.compute_collide_lbl_layout, &m_c_cull, "cs_collide_labels"));

        self.push_scene_promises(l, &mut push);
        self.push_post_promises(l, &mut push);
        Ok(out)
    }
}

impl BakeoffWebGpuGpuPrecompile {
    fn push_scene_promises(&self, l: &GpuFirstLayouts, push: &mut impl FnMut(JsValue)) {
        let d = &self.device;
        let m_th = compile_with_common(d, "terrain_hillshade.wgsl", TERRAIN_HILLSHADE_WGSL);
        let m_tp = compile_with_common(d, "terrain_parchment.wgsl", TERRAIN_PARCHMENT_WGSL);
        let m_poly = compile_with_common(d, "polygon.wgsl", POLYGON_WGSL);
        let m_riv = compile_with_common(d, "river_water.wgsl", RIVER_WATER_WGSL);
        let m_lp = compile_with_common(d, "line_pull.wgsl", LINE_PULL_WGSL);
        let m_cp = compile_with_common(d, "city_polygon.wgsl", CITY_POLYGON_WGSL);
        let m_clp = compile_with_common(d, "city_line_pull.wgsl", CITY_LINE_PULL_WGSL);
        let m_sym = compile_with_common(d, "symbol.wgsl", SYMBOL_WGSL);

        let manual = (!self.float32_filterable).then(|| {
            let o = Object::new();
            set_bool_override(&o, "USE_MANUAL_BILINEAR", true);
            o
        });
        let shadow = Object::new();
        set_bool_override(&shadow, "IS_SHADOW_PASS", true);
        let pvb = poly_vbuf_layout();
        let svb = symbol_vbuf_layout();

        push(async_scene_render(d, &l.terrain_layout, &m_th, "fs_main", &[], GfStencil::TestLand, None, manual.as_ref(), "terrain-hillshade"));
        push(async_scene_render(d, &l.terrain_layout, &m_tp, "fs_main", &[], GfStencil::TestLand, None, manual.as_ref(), "terrain-parchment"));
        push(async_scene_render(d, &l.mesh_layout, &m_poly, "fs_main", &pvb, GfStencil::None, None, None, "poly-none"));
        push(async_scene_render(d, &l.mesh_layout, &m_poly, "fs_main", &pvb, GfStencil::WriteLand, None, None, "poly-write-land"));
        push(async_scene_render(d, &l.mesh_layout, &m_poly, "fs_main", &pvb, GfStencil::TestLand, None, None, "poly-test-land"));
        push(async_scene_render(d, &l.mesh_layout, &m_poly, "fs_main", &pvb, GfStencil::ClearLand, None, None, "poly-clear-land"));
        push(async_scene_render(d, &l.mesh_layout, &m_poly, "fs_main", &pvb, GfStencil::WriteCityOverride, None, None, "poly-city-override"));
        push(async_scene_render(d, &l.mesh_layout, &m_riv, "fs_river_water", &pvb, GfStencil::WriteWater, None, None, "river-water"));
        push(async_scene_render(d, &l.mesh_layout, &m_riv, "fs_river_bar", &pvb, GfStencil::TestLand, None, None, "river-bar"));
        push(async_scene_render(d, &l.line_pull_layout, &m_lp, "fs_main", &[], GfStencil::None, None, None, "line-pull-none"));
        push(async_scene_render(d, &l.line_pull_layout, &m_lp, "fs_main", &[], GfStencil::TestLand, None, None, "line-pull-test-land"));
        push(async_scene_render(d, &l.line_pull_layout, &m_lp, "fs_main", &[], GfStencil::WriteWater, None, None, "line-pull-write-water"));
        push(async_scene_render(d, &l.line_pull_layout, &m_lp, "fs_main", &[], GfStencil::TestNotCityOverride, None, None, "line-pull-not-city"));
        push(async_scene_render(d, &l.mesh_layout, &m_cp, "fs_main", &pvb, GfStencil::TestLand, None, None, "city-poly-test-land"));
        push(async_scene_render(d, &l.mesh_layout, &m_cp, "fs_main", &pvb, GfStencil::None, None, None, "city-poly-none"));
        push(async_scene_render(d, &l.mesh_layout, &m_cp, "fs_main", &pvb, GfStencil::None, Some(&shadow), Some(&shadow), "city-poly-shadow"));
        push(async_scene_render(d, &l.line_pull_layout, &m_clp, "fs_main", &[], GfStencil::None, None, None, "city-line-pull"));
        push(async_scene_render(d, &l.symbol_layout, &m_sym, "fs_main", &svb, GfStencil::SymbolOcean, None, None, "symbol-ocean"));
        push(async_scene_render(d, &l.symbol_layout, &m_sym, "fs_main", &svb, GfStencil::SymbolLand, None, None, "symbol-land"));
    }

    fn push_post_promises(&self, l: &GpuFirstLayouts, push: &mut impl FnMut(JsValue)) {
        let d = &self.device;
        let m_post = compile_standalone(d, "postprocess_standalone.wgsl", POST_STANDALONE_WGSL);
        push(async_post_render(d, &l.post_standalone_layout, &m_post, "fs_coastal_shelf", self.preferred_format));
        push(async_post_render(d, &l.post_standalone_layout, &m_post, "fs_parchment_grain", self.preferred_format));
        if self.preferred_format != GpuTextureFormat::Rgba8unorm {
            push(async_post_render(d, &l.post_standalone_layout, &m_post, "fs_coastal_shelf", GpuTextureFormat::Rgba8unorm));
            push(async_post_render(d, &l.post_standalone_layout, &m_post, "fs_parchment_grain", GpuTextureFormat::Rgba8unorm));
        }
    }
}

/// Complete resolved pipeline bank constructed from `BakeoffWebGpuGpuPrecompile` + `Promise.all`.
pub struct GpuFirstPipelines {
    pub layouts: GpuFirstLayouts,
    pub cs_terrain: GpuComputePipeline,
    pub cs_cull: GpuComputePipeline,
    pub cs_clear_labels: GpuComputePipeline,
    pub cs_collide_labels: GpuComputePipeline,
    pub terrain_hillshade: GpuRenderPipeline,
    pub terrain_parchment: GpuRenderPipeline,
    pub poly_none: GpuRenderPipeline,
    pub poly_write_land: GpuRenderPipeline,
    pub poly_test_land: GpuRenderPipeline,
    pub poly_clear_land: GpuRenderPipeline,
    pub poly_city_override: GpuRenderPipeline,
    pub river_water: GpuRenderPipeline,
    pub river_bar: GpuRenderPipeline,
    pub line_pull_none: GpuRenderPipeline,
    pub line_pull_test_land: GpuRenderPipeline,
    pub line_pull_write_water: GpuRenderPipeline,
    pub line_pull_not_city: GpuRenderPipeline,
    pub city_poly_test_land: GpuRenderPipeline,
    pub city_poly_none: GpuRenderPipeline,
    pub city_poly_shadow: GpuRenderPipeline,
    pub city_line_pull: GpuRenderPipeline,
    pub symbol_ocean: GpuRenderPipeline,
    pub symbol_land: GpuRenderPipeline,
    post_swapchain: [GpuRenderPipeline; 2],
    post_capture_rgba8: [GpuRenderPipeline; 2],
}

fn take_compute(arr: &Array, idx: u32) -> Result<GpuComputePipeline, JsError> {
    arr.get(idx)
        .dyn_into::<GpuComputePipeline>()
        .map_err(|e| js_err(&format!("compute pipeline [{idx}]"), e))
}

fn take_render(arr: &Array, idx: u32) -> Result<GpuRenderPipeline, JsError> {
    arr.get(idx)
        .dyn_into::<GpuRenderPipeline>()
        .map_err(|e| js_err(&format!("render pipeline [{idx}]"), e))
}

impl GpuFirstPipelines {
    pub fn from_resolved(
        pre: &mut BakeoffWebGpuGpuPrecompile,
        resolved: &Array,
    ) -> Result<Self, JsError> {
        let layouts = pre.layouts.take().ok_or_else(|| JsError::new("precompile already consumed"))?;
        let swap0 = take_render(resolved, 23)?;
        let swap1 = take_render(resolved, 24)?;
        let post_capture_rgba8 = if pre.preferred_format == GpuTextureFormat::Rgba8unorm {
            [swap0.clone(), swap1.clone()]
        } else {
            [take_render(resolved, 25)?, take_render(resolved, 26)?]
        };
        Ok(Self {
            layouts,
            cs_terrain: take_compute(resolved, 0)?,
            cs_cull: take_compute(resolved, 1)?,
            cs_clear_labels: take_compute(resolved, 2)?,
            cs_collide_labels: take_compute(resolved, 3)?,
            terrain_hillshade: take_render(resolved, 4)?,
            terrain_parchment: take_render(resolved, 5)?,
            poly_none: take_render(resolved, 6)?,
            poly_write_land: take_render(resolved, 7)?,
            poly_test_land: take_render(resolved, 8)?,
            poly_clear_land: take_render(resolved, 9)?,
            poly_city_override: take_render(resolved, 10)?,
            river_water: take_render(resolved, 11)?,
            river_bar: take_render(resolved, 12)?,
            line_pull_none: take_render(resolved, 13)?,
            line_pull_test_land: take_render(resolved, 14)?,
            line_pull_write_water: take_render(resolved, 15)?,
            line_pull_not_city: take_render(resolved, 16)?,
            city_poly_test_land: take_render(resolved, 17)?,
            city_poly_none: take_render(resolved, 18)?,
            city_poly_shadow: take_render(resolved, 19)?,
            city_line_pull: take_render(resolved, 20)?,
            symbol_ocean: take_render(resolved, 21)?,
            symbol_land: take_render(resolved, 22)?,
            post_swapchain: [swap0, swap1],
            post_capture_rgba8,
        })
    }

    pub fn post_pipeline(&self, kind: PostProcessKind, capture_rgba8: bool) -> &GpuRenderPipeline {
        let idx = match kind {
            PostProcessKind::CoastalShelf => 0,
            PostProcessKind::ParchmentGrain => 1,
        };
        if capture_rgba8 { &self.post_capture_rgba8[idx] } else { &self.post_swapchain[idx] }
    }
}
