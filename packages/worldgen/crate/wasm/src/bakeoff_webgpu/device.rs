//! WebGPU bitflag constants, canvas context setup, error-scope helpers, zero-copy WASM slice
//! byte views, and alignment utilities for Candidate B (`bakeoff_webgpu`).

#[cfg(web_sys_unstable_apis)]
use js_sys::JsNullable;
#[cfg(web_sys_unstable_apis)]
use wasm_bindgen::{JsCast, JsError, JsGeneric, JsValue, Nullable};
#[cfg(web_sys_unstable_apis)]
use web_sys::{
    GpuCanvasConfiguration, GpuCanvasContext, GpuDevice, GpuErrorFilter, GpuTextureFormat,
    OffscreenCanvas,
};

/// WebGPU `GPUBufferUsage` bitflags (matching WebGPU spec §6.1).
pub mod buf_usage {
    pub const MAP_READ: u32 = 0x0001;
    pub const COPY_SRC: u32 = 0x0004;
    pub const COPY_DST: u32 = 0x0008;
    pub const INDEX: u32 = 0x0010;
    pub const VERTEX: u32 = 0x0020;
    pub const UNIFORM: u32 = 0x0040;
}

/// WebGPU `GPUTextureUsage` bitflags (matching WebGPU spec §7.1).
pub mod tex_usage {
    pub const COPY_SRC: u32 = 0x01;
    pub const COPY_DST: u32 = 0x02;
    pub const TEXTURE_BINDING: u32 = 0x04;
    pub const RENDER_ATTACHMENT: u32 = 0x10;
}

/// WebGPU `GPUShaderStage` bitflags (matching WebGPU spec §8.1).
pub mod shader_stage {
    pub const VERTEX: u32 = 0x1;
    pub const FRAGMENT: u32 = 0x2;
}

/// WebGPU `GPUColorWrite` bitflags (matching WebGPU spec §10.2).
pub mod color_write {
    pub const NONE: u32 = 0x0;
    pub const ALL: u32 = 0xF;
}

/// Size in bytes of `TileDrawUniforms` (`@group(1) @binding(0)`).
pub const TILE_UBO_SIZE: u32 = 192;

/// Minimum dynamic uniform buffer offset alignment in WebGPU (256 bytes).
pub const MIN_DYNAMIC_UBO_ALIGN: u32 = 256;

/// WebGPU `copyTextureToBuffer` `bytesPerRow` alignment requirement (256 bytes).
pub const COPY_BYTES_PER_ROW_ALIGN: u32 = 256;

/// Rounds `value` up to the next multiple of `alignment` (power-of-two or arbitrary positive).
#[inline]
pub const fn align_up(value: u32, alignment: u32) -> u32 {
    if alignment <= 1 {
        return value;
    }
    let rem = value % alignment;
    if rem == 0 {
        value
    } else {
        value + (alignment - rem)
    }
}

/// Returns the 256-byte aligned `bytesPerRow` for copying an `RGBA8` (`4 B/px`) image of `width`.
#[inline]
pub const fn aligned_rgba_bytes_per_row(width_px: u32) -> u32 {
    let raw = width_px.saturating_mul(4);
    let clamped = if raw == 0 { 4 } else { raw };
    align_up(clamped, COPY_BYTES_PER_ROW_ALIGN)
}

/// Computes the dynamic uniform buffer slot stride for `TileDrawUniforms` (192 B), honoring
/// `max(256, device.limits.minUniformBufferOffsetAlignment)`.
#[inline]
pub const fn dynamic_ubo_stride(min_uniform_offset_alignment: u32) -> u32 {
    let align = if min_uniform_offset_alignment > MIN_DYNAMIC_UBO_ALIGN {
        min_uniform_offset_alignment
    } else {
        MIN_DYNAMIC_UBO_ALIGN
    };
    align_up(TILE_UBO_SIZE, align)
}

/// Zero-copy read-only byte view over a contiguous `&[f32]` in WASM linear memory.
#[inline]
pub fn f32_slice_as_bytes(slice: &[f32]) -> &[u8] {
    // SAFETY: `f32` has no uninitialized padding bytes and `u8` has alignment 1; the lifetime
    // of the returned slice is tied strictly to `slice`.
    unsafe { std::slice::from_raw_parts(slice.as_ptr().cast::<u8>(), std::mem::size_of_val(slice)) }
}

/// Zero-copy read-only byte view over a contiguous `&[u32]` in WASM linear memory.
#[inline]
pub fn u32_slice_as_bytes(slice: &[u32]) -> &[u8] {
    // SAFETY: `u32` has no uninitialized padding bytes and `u8` has alignment 1; the lifetime
    // of the returned slice is tied strictly to `slice`.
    unsafe { std::slice::from_raw_parts(slice.as_ptr().cast::<u8>(), std::mem::size_of_val(slice)) }
}

/// Wraps a non-null JS value into `JsNullable<T>` for `web-sys` WebGPU descriptor slices.
#[cfg(web_sys_unstable_apis)]
#[inline]
pub fn js_some<T: JsGeneric>(val: T) -> JsNullable<T> {
    JsNullable::from(Nullable::Value(val))
}

/// Maps `navigator.gpu.getPreferredCanvasFormat()` string to `GpuTextureFormat`.
#[cfg(web_sys_unstable_apis)]
pub fn parse_canvas_format(name: &str) -> GpuTextureFormat {
    match name {
        "rgba8unorm" => GpuTextureFormat::Rgba8unorm,
        "bgra8unorm" => GpuTextureFormat::Bgra8unorm,
        "rgba8unorm-srgb" => GpuTextureFormat::Rgba8unormSrgb,
        "bgra8unorm-srgb" => GpuTextureFormat::Bgra8unormSrgb,
        _ => GpuTextureFormat::Bgra8unorm,
    }
}

/// Converts a `JsValue` error returned by `web-sys` into `JsError`.
#[cfg(web_sys_unstable_apis)]
pub fn js_err(context: &str, val: JsValue) -> JsError {
    let detail = val.as_string().unwrap_or_else(|| format!("{val:?}"));
    JsError::new(&format!("{context}: {detail}"))
}

/// Configures the `OffscreenCanvas`'s `"webgpu"` context for direct swapchain presentation.
#[cfg(web_sys_unstable_apis)]
pub fn configure_canvas_context(
    canvas: &OffscreenCanvas,
    device: &GpuDevice,
    format: GpuTextureFormat,
) -> Result<GpuCanvasContext, JsError> {
    let raw = canvas
        .get_context("webgpu")
        .map_err(|e| js_err("OffscreenCanvas.getContext('webgpu')", e))?
        .ok_or_else(|| JsError::new("OffscreenCanvas.getContext('webgpu') returned null"))?;
    let ctx: GpuCanvasContext = raw
        .dyn_into()
        .map_err(|e| js_err("cast OffscreenCanvas webgpu context", e.into()))?;
    let cfg = GpuCanvasConfiguration::new(device, format);
    cfg.set_usage(tex_usage::RENDER_ATTACHMENT);
    ctx.configure(&cfg)
        .map_err(|e| js_err("GpuCanvasContext.configure", e))?;
    Ok(ctx)
}

/// Pushes matched `OutOfMemory` and `Validation` error scopes around pipeline/buffer/bundle work.
#[cfg(web_sys_unstable_apis)]
#[inline]
pub fn push_error_scopes(device: &GpuDevice) {
    device.push_error_scope(GpuErrorFilter::OutOfMemory);
    device.push_error_scope(GpuErrorFilter::Validation);
}

/// Pops the matched `Validation` and `OutOfMemory` error scopes via `device.popErrorScope()`.
/// Uses `js_sys::Reflect` so `GpuError` does not need to be added to `Cargo.toml`.
#[cfg(web_sys_unstable_apis)]
pub fn pop_error_scopes(device: &GpuDevice) {
    if let Ok(val) = js_sys::Reflect::get(device.as_ref(), &JsValue::from_str("popErrorScope")) {
        if let Ok(func) = val.dyn_into::<js_sys::Function>() {
            let _ = func.call0(device.as_ref());
            let _ = func.call0(device.as_ref());
        }
    }
}

/// Current WASM linear memory size in bytes (`0` on non-wasm32 test hosts).
#[inline]
pub fn wasm_memory_bytes() -> u64 {
    #[cfg(target_arch = "wasm32")]
    {
        (core::arch::wasm32::memory_size(0) as u64) * 65_536
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        0
    }
}

/// Monotonic millisecond timestamp matching worker `performance.now()` on wasm32.
#[inline]
pub fn now_ms() -> f64 {
    #[cfg(target_arch = "wasm32")]
    {
        use wasm_bindgen::JsCast;
        js_sys::global()
            .dyn_into::<web_sys::WorkerGlobalScope>()
            .ok()
            .and_then(|g| g.performance())
            .map(|p| p.now())
            .unwrap_or_else(js_sys::Date::now)
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        use std::sync::OnceLock;
        use std::time::Instant;
        static EPOCH: OnceLock<Instant> = OnceLock::new();
        EPOCH.get_or_init(Instant::now).elapsed().as_secs_f64() * 1000.0
    }
}
