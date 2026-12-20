//! WebGL2 context creation (no redundant default backbuffer MSAA/depth/stencil/alpha), 6-mode
//! stencil state table, per-frame `GlStateCache`, and GPU core bootstrap with full partial-init
//! cleanup for Candidate C.

use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use web_sys::{
    OffscreenCanvas, WebGl2RenderingContext as GL, WebGlVertexArrayObject,
};

use crate::bakeoff_runtime::{clamp_lat, CameraState, StencilMode, TileScheduler};

use super::programs::{ProgramId, ProgramSet};
pub use super::stats::{format_stats_json, wasm_memory_bytes, TileTimingSample};
use super::targets::MrtTargets;
use super::timer_query::TimerQueryRing;
use super::ubo_ring::UboRing;

pub const EMPTY_VAO_ID: u64 = 0;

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

/// Per-frame WebGL2 state cache eliminating redundant program, stencil, scissor, drawBuffers,
/// and VAO state transitions.
#[derive(Default)]
pub struct GlStateCache {
    active_prog: Option<ProgramId>,
    active_stencil: Option<StencilSpec>,
    scissor_enabled: Option<bool>,
    scissor_rect: Option<[i32; 4]>,
    aux_write_enabled: Option<bool>,
    active_vao_id: Option<u64>,
}

impl GlStateCache {
    #[inline]
    pub fn use_program(&mut self, gl: &GL, programs: &ProgramSet, id: ProgramId) -> bool {
        if self.active_prog == Some(id) {
            return true;
        }
        let Some(prog) = programs.get(id) else { return false };
        gl.use_program(Some(prog));
        self.active_prog = Some(id);
        true
    }

    #[inline]
    pub fn set_stencil(&mut self, gl: &GL, spec: StencilSpec) {
        if self.active_stencil == Some(spec) {
            return;
        }
        apply_stencil_spec(gl, spec);
        self.active_stencil = Some(spec);
    }

    #[inline]
    pub fn set_scissor_enabled(&mut self, gl: &GL, enabled: bool) {
        if self.scissor_enabled == Some(enabled) {
            return;
        }
        if enabled {
            gl.enable(GL::SCISSOR_TEST);
        } else {
            gl.disable(GL::SCISSOR_TEST);
        }
        self.scissor_enabled = Some(enabled);
    }

    #[inline]
    pub fn set_scissor_rect(&mut self, gl: &GL, rect: [i32; 4]) {
        self.set_scissor_enabled(gl, true);
        if self.scissor_rect == Some(rect) {
            return;
        }
        gl.scissor(rect[0], rect[1], rect[2], rect[3]);
        self.scissor_rect = Some(rect);
    }

    #[inline]
    pub fn set_aux_write_enabled(&mut self, gl: &GL, targets: &MrtTargets, enabled: bool) {
        if self.aux_write_enabled == Some(enabled) {
            return;
        }
        targets.set_aux_write_enabled(gl, enabled);
        self.aux_write_enabled = Some(enabled);
    }

    #[inline]
    pub fn bind_vao(&mut self, gl: &GL, vao_id: u64, vao: &WebGlVertexArrayObject) {
        if self.active_vao_id == Some(vao_id) {
            return;
        }
        gl.bind_vertex_array(Some(vao));
        self.active_vao_id = Some(vao_id);
    }
}

pub fn create_webgl2_context(canvas: &OffscreenCanvas) -> Result<GL, JsError> {
    let opts = js_sys::Object::new();
    let _ = js_sys::Reflect::set(&opts, &JsValue::from_str("antialias"), &JsValue::FALSE);
    let _ = js_sys::Reflect::set(&opts, &JsValue::from_str("depth"), &JsValue::FALSE);
    let _ = js_sys::Reflect::set(&opts, &JsValue::from_str("stencil"), &JsValue::FALSE);
    let _ = js_sys::Reflect::set(&opts, &JsValue::from_str("alpha"), &JsValue::FALSE);
    let _ = js_sys::Reflect::set(&opts, &JsValue::from_str("premultipliedAlpha"), &JsValue::FALSE);
    let _ = js_sys::Reflect::set(
        &opts,
        &JsValue::from_str("preserveDrawingBuffer"),
        &JsValue::FALSE,
    );
    let _ = js_sys::Reflect::set(
        &opts,
        &JsValue::from_str("powerPreference"),
        &JsValue::from_str("high-performance"),
    );
    let ctx = canvas
        .get_context_with_context_options("webgl2", &opts)
        .map_err(|e| JsError::new(&format!("OffscreenCanvas webgl2 context failed: {e:?}")))?
        .ok_or_else(|| JsError::new("WebGL2 context unavailable on OffscreenCanvas"))?;
    ctx.dyn_into::<GL>()
        .map_err(|_| JsError::new("Canvas context is not WebGL2RenderingContext"))
}

pub fn default_camera(width_px: f64, height_px: f64, dpr: f64) -> CameraState {
    CameraState {
        center_lon: 0.0,
        center_lat: 0.0,
        zoom: 5.0,
        width_px: width_px.max(1.0),
        height_px: height_px.max(1.0),
        dpr: dpr.max(1.0),
        planet_radius_m: 6_371_000.0,
    }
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
    pub ubo_ring: UboRing,
    pub targets: MrtTargets,
    pub timer_queries: TimerQueryRing,
    pub empty_vao: WebGlVertexArrayObject,
    pub float_linear_supported: bool,
}

/// Initializes the WebGL2 context, hoists invariant state, kicks off non-blocking parallel shader
/// compilation (`KHR_parallel_shader_compile`), and allocates UBO ring, MRT targets, and timer
/// queries — disposing all partial GPU resources if any step fails.
pub fn init_gpu_core(canvas: &OffscreenCanvas, fb_w: u32, fb_h: u32) -> Result<GpuCore, JsError> {
    canvas.set_width(fb_w);
    canvas.set_height(fb_h);
    let gl = create_webgl2_context(canvas)?;
    let _ = gl.get_extension("KHR_parallel_shader_compile");
    let float_linear_supported = gl
        .get_extension("OES_texture_float_linear")
        .ok()
        .flatten()
        .is_some();

    gl.disable(GL::DEPTH_TEST);
    gl.blend_func_separate(
        GL::SRC_ALPHA,
        GL::ONE_MINUS_SRC_ALPHA,
        GL::ONE,
        GL::ONE_MINUS_SRC_ALPHA,
    );

    let mut programs = ProgramSet::begin_compile_all(&gl, !float_linear_supported)
        .map_err(|e| JsError::new(&e))?;
    let ubo_ring = match UboRing::new(&gl) {
        Ok(u) => u,
        Err(e) => {
            programs.dispose(&gl);
            return Err(JsError::new(&e));
        }
    };
    let Some(empty_vao) = gl.create_vertex_array() else {
        ubo_ring.dispose(&gl);
        programs.dispose(&gl);
        return Err(JsError::new("create_vertex_array failed"));
    };
    let mut targets = MrtTargets::new();
    if let Err(e) = targets.ensure(&gl, fb_w, fb_h) {
        gl.delete_vertex_array(Some(&empty_vao));
        ubo_ring.dispose(&gl);
        programs.dispose(&gl);
        return Err(JsError::new(&e));
    }
    let timer_queries = TimerQueryRing::new(&gl);

    Ok(GpuCore {
        gl,
        programs,
        ubo_ring,
        targets,
        timer_queries,
        empty_vao,
        float_linear_supported,
    })
}
