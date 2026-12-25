//! WebGL2 context creation for the engine's `OffscreenCanvas` and the capability probe taken
//! from it (`GlCaps`).

use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use web_sys::{OffscreenCanvas, WebGl2RenderingContext as GL};

/// WebGL2 capability probe collected during `new_context`.
#[derive(Clone, Copy, Debug)]
pub struct GlCaps {
    pub color_buffer_float: bool,
    pub float_linear: bool,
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
        is_software_renderer: detect_software_renderer(&gl),
    };
    // The one blend function every blended pass uses; nothing changes it afterwards.
    gl.blend_func_separate(GL::SRC_ALPHA, GL::ONE_MINUS_SRC_ALPHA, GL::ONE, GL::ONE_MINUS_SRC_ALPHA);
    Ok((gl, caps))
}
