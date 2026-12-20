//! WebGPU bitflag constants, alignment helpers, `mappedAtCreation` buffer upload, canvas context
//! configuration (`RENDER_ATTACHMENT` only), and zero-copy WASM slice views for Contender A.

#[cfg(web_sys_unstable_apis)]
use js_sys::JsNullable;
#[cfg(web_sys_unstable_apis)]
use wasm_bindgen::{JsCast, JsError, JsGeneric, JsValue, Nullable};
#[cfg(web_sys_unstable_apis)]
use web_sys::{
    GpuBuffer, GpuBufferDescriptor, GpuCanvasConfiguration, GpuCanvasContext, GpuDevice,
    GpuTextureFormat, OffscreenCanvas,
};

/// WebGPU `GPUBufferUsage` bitflags (WebGPU spec §6.1).
pub mod buf_usage {
    pub const MAP_READ: u32 = 0x0001;
    pub const COPY_SRC: u32 = 0x0004;
    pub const COPY_DST: u32 = 0x0008;
    pub const INDEX: u32 = 0x0010;
    pub const VERTEX: u32 = 0x0020;
    pub const UNIFORM: u32 = 0x0040;
    pub const STORAGE: u32 = 0x0080;
    pub const INDIRECT: u32 = 0x0100;
    pub const QUERY_RESOLVE: u32 = 0x0200;
}

/// WebGPU `GPUTextureUsage` bitflags (WebGPU spec §7.1).
pub mod tex_usage {
    pub const COPY_SRC: u32 = 0x01;
    pub const COPY_DST: u32 = 0x02;
    pub const TEXTURE_BINDING: u32 = 0x04;
    pub const STORAGE_BINDING: u32 = 0x08;
    pub const RENDER_ATTACHMENT: u32 = 0x10;
}

/// WebGPU `GPUShaderStage` bitflags (WebGPU spec §8.1).
pub mod shader_stage {
    pub const VERTEX: u32 = 0x1;
    pub const FRAGMENT: u32 = 0x2;
    pub const COMPUTE: u32 = 0x4;
}

/// WebGPU `GPUColorWrite` bitflags (WebGPU spec §10.2).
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

/// Rounds `value` up to the next multiple of `alignment`.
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

/// Rounds `value` up to a 4-byte boundary (required by `mappedAtCreation` & `writeBuffer`).
#[inline]
pub const fn align_up_4(value: usize) -> usize {
    (value + 3) & !3
}

/// Returns 256-byte aligned `bytesPerRow` for copying an `RGBA8` image of `width_px`.
#[inline]
pub const fn aligned_rgba_bytes_per_row(width_px: u32) -> u32 {
    let raw = width_px.saturating_mul(4);
    let clamped = if raw == 0 { 4 } else { raw };
    align_up(clamped, COPY_BYTES_PER_ROW_ALIGN)
}

/// Dynamic uniform slot stride for `size` bytes honoring `max(256, min_uniform_offset_alignment)`.
#[inline]
pub const fn dynamic_ubo_stride_for(size: u32, min_uniform_offset_alignment: u32) -> u32 {
    let align = if min_uniform_offset_alignment > MIN_DYNAMIC_UBO_ALIGN {
        min_uniform_offset_alignment
    } else {
        MIN_DYNAMIC_UBO_ALIGN
    };
    align_up(size, align)
}

/// Dynamic uniform slot stride for `TileDrawUniforms` (192 B).
#[inline]
pub const fn dynamic_ubo_stride(min_uniform_offset_alignment: u32) -> u32 {
    dynamic_ubo_stride_for(TILE_UBO_SIZE, min_uniform_offset_alignment)
}

/// Zero-copy read-only byte view over a contiguous `&[f32]` in WASM linear memory.
#[inline]
pub fn f32_slice_as_bytes(slice: &[f32]) -> &[u8] {
    // SAFETY: `f32` has no padding bytes and `u8` has alignment 1; lifetime ties to `slice`.
    unsafe { std::slice::from_raw_parts(slice.as_ptr().cast::<u8>(), std::mem::size_of_val(slice)) }
}

/// Zero-copy read-only byte view over a contiguous `&[u32]` in WASM linear memory.
#[inline]
pub fn u32_slice_as_bytes(slice: &[u32]) -> &[u8] {
    // SAFETY: `u32` has no padding bytes and `u8` has alignment 1; lifetime ties to `slice`.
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

/// Creates a `mappedAtCreation` `GpuBuffer` and copies `bytes` directly into mapped memory.
/// Always pads buffer size up to at least `min_bytes` and a multiple of 4 bytes.
#[cfg(web_sys_unstable_apis)]
pub fn create_mapped_buffer(
    device: &GpuDevice,
    bytes: &[u8],
    min_bytes: usize,
    usage: u32,
    label: &str,
) -> Result<(GpuBuffer, u64), JsError> {
    let size = align_up_4(bytes.len().max(min_bytes).max(4));
    let desc = GpuBufferDescriptor::new(size as u32, usage);
    desc.set_mapped_at_creation(true);
    desc.set_label(label);
    let buf = device.create_buffer(&desc).map_err(|e| js_err(label, e))?;
    if !bytes.is_empty() {
        let range = buf.get_mapped_range().map_err(|e| js_err(label, e))?;
        let dst = js_sys::Uint8Array::new_with_byte_offset_and_length(&range, 0, bytes.len() as u32);
        dst.copy_from(bytes);
    }
    buf.unmap();
    Ok((buf, size as u64))
}

/// Creates a `mappedAtCreation` `GpuBuffer` from multiple contiguous byte slices (each written at
/// its given aligned byte offset) in a single allocation + single `unmap()`.
#[cfg(web_sys_unstable_apis)]
pub fn create_packed_mapped_buffer(
    device: &GpuDevice,
    total_bytes: usize,
    slices: &[(usize, &[u8])],
    usage: u32,
    label: &str,
) -> Result<(GpuBuffer, u64), JsError> {
    let size = align_up_4(total_bytes.max(4));
    let desc = GpuBufferDescriptor::new(size as u32, usage);
    desc.set_mapped_at_creation(true);
    desc.set_label(label);
    let buf = device.create_buffer(&desc).map_err(|e| js_err(label, e))?;
    let range = buf.get_mapped_range().map_err(|e| js_err(label, e))?;
    for &(offset, data) in slices {
        if !data.is_empty() {
            let dst = js_sys::Uint8Array::new_with_byte_offset_and_length(
                &range,
                offset as u32,
                data.len() as u32,
            );
            dst.copy_from(data);
        }
    }
    buf.unmap();
    Ok((buf, size as u64))
}

/// Configures `OffscreenCanvas`'s `"webgpu"` context with `RENDER_ATTACHMENT` ONLY (no `COPY_SRC`).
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
