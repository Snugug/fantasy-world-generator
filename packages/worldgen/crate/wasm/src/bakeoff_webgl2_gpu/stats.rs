//! High-performance WebGL2 context initialization, timing helpers, and exact Stage 1C
//! `BakeoffFrameStats` JSON serialization for Contender D.

use std::fmt::Write as _;

use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use web_sys::{OffscreenCanvas, WebGl2RenderingContext as GL};

/// WebGL2 capability probe collected during `new_context`.
#[derive(Clone, Copy, Debug)]
pub struct GlCaps {
    pub color_buffer_float: bool,
    pub float_linear: bool,
    pub parallel_compile: bool,
    pub disjoint_timer: bool,
    pub is_software_renderer: bool,
}

fn detect_software_renderer(gl: &GL) -> bool {
    const UNMASKED_RENDERER_WEBGL: u32 = 0x9246;
    let renderer = if gl.get_extension("WEBGL_debug_renderer_info").ok().flatten().is_some() {
        gl.get_parameter(UNMASKED_RENDERER_WEBGL)
            .ok()
            .and_then(|v| v.as_string())
    } else {
        None
    }
    .or_else(|| gl.get_parameter(GL::RENDERER).ok().and_then(|v| v.as_string()))
    .unwrap_or_default()
    .to_ascii_lowercase();
    renderer.contains("swiftshader")
        || renderer.contains("llvmpipe")
        || renderer.contains("softpipe")
        || renderer.contains("software")
        || renderer.contains("microsoft basic render")
}

/// Creates a lean high-performance WebGL2 context (scene uses internal 4x MSAA MRT FBO).
pub fn create_webgl2_gpu_context(canvas: &OffscreenCanvas) -> Result<(GL, GlCaps), JsError> {
    let opts = js_sys::Object::new();
    for (k, v) in [
        ("antialias", JsValue::FALSE),
        ("depth", JsValue::FALSE),
        ("stencil", JsValue::FALSE),
        ("alpha", JsValue::FALSE),
        ("premultipliedAlpha", JsValue::FALSE),
        ("preserveDrawingBuffer", JsValue::FALSE),
        ("powerPreference", JsValue::from_str("high-performance")),
    ] {
        let _ = js_sys::Reflect::set(&opts, &JsValue::from_str(k), &v);
    }
    let ctx = canvas
        .get_context_with_context_options("webgl2", &opts)
        .map_err(|e| JsError::new(&format!("OffscreenCanvas webgl2 context failed: {e:?}")))?
        .ok_or_else(|| JsError::new("WebGL2 context unavailable on OffscreenCanvas"))?;
    let gl = ctx
        .dyn_into::<GL>()
        .map_err(|_| JsError::new("Canvas context is not WebGL2RenderingContext"))?;

    let has = |name: &str| gl.get_extension(name).ok().flatten().is_some();
    let caps = GlCaps {
        color_buffer_float: has("EXT_color_buffer_float"),
        float_linear: has("OES_texture_float_linear"),
        parallel_compile: has("KHR_parallel_shader_compile"),
        disjoint_timer: has("EXT_disjoint_timer_query_webgl2"),
        is_software_renderer: detect_software_renderer(&gl),
    };
    Ok((gl, caps))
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

/// Per-tile terrain RTT (or CPU fallback) timing sample matching Stage 1C `TileTimingSample`.
#[derive(Clone, Copy, Debug)]
pub struct TileTimingSample {
    pub z: u32,
    pub x: u32,
    pub y: u32,
    pub total_ms: f64,
    pub gpu_compute_ms: Option<f64>,
    pub cpu_prep_ms: Option<f64>,
    pub upload_ms: f64,
}

/// Formats `BakeoffFrameStats` JSON matching `packages/app/src/bakeoff/types.ts` (Stage 1C schema).
pub fn format_stats_json(
    pending_tiles: usize,
    cached_tiles: usize,
    draw_calls: u32,
    wasm_memory_bytes: u64,
    tracked_gpu_bytes: u64,
    samples: &[TileTimingSample],
) -> String {
    let mut out = String::with_capacity(160 + samples.len() * 104);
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
            "{{\"z\":{},\"x\":{},\"y\":{},\"totalMs\":{:.3}",
            s.z, s.x, s.y, s.total_ms
        );
        if let Some(gc) = s.gpu_compute_ms {
            let _ = write!(out, ",\"gpuComputeMs\":{gc:.3}");
        }
        if let Some(cp) = s.cpu_prep_ms {
            let _ = write!(out, ",\"cpuPrepMs\":{cp:.3}");
        }
        let _ = write!(out, ",\"uploadMs\":{:.3}}}", s.upload_ms);
    }
    out.push_str("]}");
    out
}
