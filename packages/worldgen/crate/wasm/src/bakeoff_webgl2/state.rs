//! WebGL2 context setup, 6-mode stencil state table, timing helpers, and `BakeoffFrameStats`
//! JSON formatting for Candidate C.

use std::fmt::Write as _;

use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use web_sys::{
    OffscreenCanvas, WebGl2RenderingContext as GL, WebGlTexture, WebGlVertexArrayObject,
};

use crate::bakeoff_runtime::{clamp_lat, CameraState, StencilMode, TileScheduler};

use super::gpu_tile::upload_glyph_atlas;
use super::programs::ProgramSet;
use super::render::UboPair;
use super::targets::MrtTargets;

/// Exact GL stencil pipeline state for a `StencilMode` or 2-pass symbol mask.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StencilSpec {
    pub enabled: bool,
    pub func: u32,
    pub ref_val: i32,
    pub read_mask: u32,
    pub pass_op: u32,
    pub write_mask: u32,
}

pub const fn stencil_spec_for_mode(mode: StencilMode) -> StencilSpec {
    match mode {
        StencilMode::None => StencilSpec {
            enabled: false,
            func: GL::ALWAYS,
            ref_val: 0,
            read_mask: 0xff,
            pass_op: GL::KEEP,
            write_mask: 0x00,
        },
        StencilMode::WriteMask => StencilSpec {
            enabled: true,
            func: GL::ALWAYS,
            ref_val: 0x01,
            read_mask: 0xff,
            pass_op: GL::REPLACE,
            write_mask: 0xff,
        },
        StencilMode::ClearMask => StencilSpec {
            enabled: true,
            func: GL::ALWAYS,
            ref_val: 0x00,
            read_mask: 0xff,
            pass_op: GL::REPLACE,
            write_mask: 0xff,
        },
        StencilMode::TestMask => StencilSpec {
            enabled: true,
            func: GL::EQUAL,
            ref_val: 0x01,
            read_mask: 0x01,
            pass_op: GL::KEEP,
            write_mask: 0x00,
        },
        StencilMode::WriteWaterMask => StencilSpec {
            enabled: true,
            func: GL::EQUAL,
            ref_val: 0x03,
            read_mask: 0x01,
            pass_op: GL::REPLACE,
            write_mask: 0x02,
        },
        StencilMode::TestWaterMask => StencilSpec {
            enabled: true,
            func: GL::EQUAL,
            ref_val: 0x03,
            read_mask: 0x03,
            pass_op: GL::KEEP,
            write_mask: 0x00,
        },
    }
}

pub const fn symbol_stencil_spec(is_ocean_pass: bool) -> StencilSpec {
    StencilSpec {
        enabled: true,
        func: GL::EQUAL,
        ref_val: if is_ocean_pass { 0x00 } else { 0x01 },
        read_mask: 0x01,
        pass_op: GL::KEEP,
        write_mask: 0x00,
    }
}

pub fn apply_stencil_spec(gl: &GL, spec: StencilSpec) {
    if !spec.enabled {
        gl.disable(GL::STENCIL_TEST);
        return;
    }
    gl.enable(GL::STENCIL_TEST);
    gl.stencil_func(spec.func, spec.ref_val, spec.read_mask);
    gl.stencil_op(GL::KEEP, GL::KEEP, spec.pass_op);
    gl.stencil_mask(spec.write_mask);
}

pub fn create_webgl2_context(canvas: &OffscreenCanvas) -> Result<GL, JsError> {
    let opts = js_sys::Object::new();
    let _ = js_sys::Reflect::set(&opts, &JsValue::from_str("antialias"), &JsValue::TRUE);
    let _ = js_sys::Reflect::set(&opts, &JsValue::from_str("stencil"), &JsValue::TRUE);
    let _ = js_sys::Reflect::set(&opts, &JsValue::from_str("premultipliedAlpha"), &JsValue::FALSE);
    let _ = js_sys::Reflect::set(
        &opts,
        &JsValue::from_str("preserveDrawingBuffer"),
        &JsValue::FALSE,
    );
    let ctx = canvas
        .get_context_with_context_options("webgl2", &opts)
        .map_err(|e| JsError::new(&format!("OffscreenCanvas webgl2 context failed: {e:?}")))?
        .ok_or_else(|| JsError::new("WebGL2 context unavailable on OffscreenCanvas"))?;
    ctx.dyn_into::<GL>()
        .map_err(|_| JsError::new("Canvas context is not WebGL2RenderingContext"))
}

pub fn initial_camera(
    scheduler: &TileScheduler,
    width_px: f64,
    height_px: f64,
    dpr: f64,
) -> CameraState {
    let [min_lon, min_lat, max_lon, max_lat] = scheduler.world_bounds();
    CameraState {
        center_lon: (min_lon + max_lon) * 0.5,
        center_lat: clamp_lat((min_lat + max_lat) * 0.5),
        zoom: 5.0,
        width_px: width_px.max(1.0),
        height_px: height_px.max(1.0),
        dpr: dpr.max(1.0),
        planet_radius_m: scheduler.planet_radius_m(),
    }
}

pub struct GpuCore {
    pub gl: GL,
    pub programs: ProgramSet,
    pub ubos: UboPair,
    pub targets: MrtTargets,
    pub empty_vao: WebGlVertexArrayObject,
    pub glyph_atlas_tex: Option<WebGlTexture>,
    pub glyph_atlas_bytes: u64,
    pub float_linear_supported: bool,
}

pub fn init_gpu_core(
    canvas: &OffscreenCanvas,
    fb_w: u32,
    fb_h: u32,
    glyph_atlas_r8: &[u8],
    atlas_w: u32,
    atlas_h: u32,
) -> Result<GpuCore, JsError> {
    canvas.set_width(fb_w);
    canvas.set_height(fb_h);
    let gl = create_webgl2_context(canvas)?;
    let _ = gl.get_extension("EXT_color_buffer_float");
    let float_linear_supported = gl
        .get_extension("OES_texture_float_linear")
        .ok()
        .flatten()
        .is_some();
    let programs =
        ProgramSet::compile_all(&gl, !float_linear_supported).map_err(|e| JsError::new(&e))?;
    let ubos = UboPair::new(&gl).map_err(|e| JsError::new(&e))?;
    let empty_vao = gl
        .create_vertex_array()
        .ok_or_else(|| JsError::new("create_vertex_array failed"))?;
    let mut targets = MrtTargets::new();
    targets.ensure(&gl, fb_w, fb_h).map_err(|e| JsError::new(&e))?;
    let (glyph_atlas_tex, glyph_atlas_bytes) =
        match upload_glyph_atlas(&gl, glyph_atlas_r8, atlas_w, atlas_h)
            .map_err(|e| JsError::new(&e))?
        {
            Some((tex, bytes)) => (Some(tex), bytes),
            None => (None, 0),
        };
    Ok(GpuCore {
        gl,
        programs,
        ubos,
        targets,
        empty_vao,
        glyph_atlas_tex,
        glyph_atlas_bytes,
        float_linear_supported,
    })
}

#[cfg(target_arch = "wasm32")]
pub fn now_ms() -> f64 {
    js_sys::global()
        .dyn_into::<web_sys::WorkerGlobalScope>()
        .ok()
        .and_then(|g| g.performance())
        .map(|p| p.now())
        .unwrap_or_else(js_sys::Date::now)
}

#[cfg(not(target_arch = "wasm32"))]
pub fn now_ms() -> f64 {
    0.0
}

#[cfg(target_arch = "wasm32")]
pub fn wasm_memory_bytes() -> u64 {
    let Ok(mem) = wasm_bindgen::memory().dyn_into::<js_sys::WebAssembly::Memory>() else {
        return 0;
    };
    let buf = mem.buffer();
    js_sys::Reflect::get(&buf, &JsValue::from_str("byteLength"))
        .ok()
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0) as u64
}

#[cfg(not(target_arch = "wasm32"))]
pub fn wasm_memory_bytes() -> u64 {
    0
}

#[derive(Clone, Copy, Debug)]
pub struct TileTimingSample {
    pub z: u32,
    pub x: u32,
    pub y: u32,
    pub total_ms: f64,
    pub cpu_prep_ms: f64,
    pub upload_ms: f64,
}

/// Formats `BakeoffFrameStats` JSON matching `packages/app/src/bakeoff/types.ts`.
pub fn format_stats_json(
    pending_tiles: usize,
    cached_tiles: usize,
    draw_calls: u32,
    wasm_memory_bytes: u64,
    tracked_gpu_bytes: u64,
    samples: &[TileTimingSample],
) -> String {
    let mut out = String::with_capacity(160 + samples.len() * 88);
    let _ = write!(
        out,
        "{{\"pendingTiles\":{pending_tiles},\"cachedTiles\":{cached_tiles},\"drawCalls\":{draw_calls},\"wasmMemoryBytes\":{wasm_memory_bytes},\"trackedGpuBytes\":{tracked_gpu_bytes},\"tileSamples\":["
    );
    for (i, s) in samples.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        let _ = write!(
            out,
            "{{\"z\":{},\"x\":{},\"y\":{},\"totalMs\":{:.3},\"cpuPrepMs\":{:.3},\"uploadMs\":{:.3}}}",
            s.z, s.x, s.y, s.total_ms, s.cpu_prep_ms, s.upload_ms
        );
    }
    out.push_str("]}");
    out
}
