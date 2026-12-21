//! Shared WebGL2 helper utilities owned by `bakeoff_webgl2_gpu`:
//! - Zero-copy slice-to-byte views (`f32_slice_as_bytes`, `u32_slice_as_bytes`)
//! - Vertex stride constants (`POLYGON_STRIDE_BYTES`, `LINE_SYMBOL_STRIDE_BYTES`)
//! - `R8` SDF glyph atlas upload (`upload_glyph_atlas`)
//! - In-place top-down RGBA row flip (`flip_rgba_rows_top_down`)
//! - 6-mode stencil specification & GL state application (`StencilSpec`, `stencil_spec_for_mode`,
//!   `symbol_stencil_spec`, `apply_stencil_spec`)

use web_sys::{WebGl2RenderingContext as GL, WebGlTexture};

use crate::bakeoff_runtime::StencilMode;

pub const POLYGON_STRIDE_BYTES: i32 = 24;
pub const LINE_SYMBOL_STRIDE_BYTES: i32 = 40;

#[inline]
pub fn f32_slice_as_bytes(slice: &[f32]) -> &[u8] {
    // SAFETY: `f32` is a plain value type with no uninitialized padding bytes.
    unsafe { std::slice::from_raw_parts(slice.as_ptr().cast::<u8>(), std::mem::size_of_val(slice)) }
}

#[inline]
pub fn u32_slice_as_bytes(slice: &[u32]) -> &[u8] {
    // SAFETY: `u32` is a plain value type with no uninitialized padding bytes.
    unsafe { std::slice::from_raw_parts(slice.as_ptr().cast::<u8>(), std::mem::size_of_val(slice)) }
}

/// Uploads the single-channel `R8` SDF glyph atlas texture via immutable `texStorage2D`.
pub fn upload_glyph_atlas(
    gl: &GL,
    alpha_r8: &[u8],
    width: u32,
    height: u32,
) -> Result<Option<(WebGlTexture, u64)>, String> {
    if alpha_r8.is_empty() || width == 0 || height == 0 {
        return Ok(None);
    }
    let tex = gl.create_texture().ok_or("create_texture failed for glyph atlas")?;
    gl.bind_texture(GL::TEXTURE_2D, Some(&tex));
    gl.tex_storage_2d(GL::TEXTURE_2D, 1, GL::R8, width as i32, height as i32);
    gl.pixel_storei(GL::UNPACK_ALIGNMENT, 1);
    let res = gl.tex_sub_image_2d_with_i32_and_i32_and_u32_and_type_and_opt_u8_array(
        GL::TEXTURE_2D,
        0,
        0,
        0,
        width as i32,
        height as i32,
        GL::RED,
        GL::UNSIGNED_BYTE,
        Some(alpha_r8),
    );
    gl.pixel_storei(GL::UNPACK_ALIGNMENT, 4);
    if let Err(e) = res {
        gl.delete_texture(Some(&tex));
        return Err(format!("tex_sub_image_2d glyph atlas failed: {e:?}"));
    }
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_MIN_FILTER, GL::LINEAR as i32);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_MAG_FILTER, GL::LINEAR as i32);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_WRAP_S, GL::CLAMP_TO_EDGE as i32);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_WRAP_T, GL::CLAMP_TO_EDGE as i32);
    gl.bind_texture(GL::TEXTURE_2D, None);
    Ok(Some((tex, (width as u64) * (height as u64))))
}

/// Flips WebGL bottom-up `readPixels` RGBA8 rows into top-down image order in-place.
pub fn flip_rgba_rows_top_down(rgba: &mut [u8], width: usize, height: usize) {
    let row_bytes = width.saturating_mul(4);
    if row_bytes == 0 || height <= 1 || rgba.len() < row_bytes * height {
        return;
    }
    for top in 0..(height / 2) {
        let bot = height - 1 - top;
        let (head, tail) = rgba.split_at_mut(bot * row_bytes);
        let top_row = &mut head[top * row_bytes..(top + 1) * row_bytes];
        let bot_row = &mut tail[..row_bytes];
        top_row.swap_with_slice(bot_row);
    }
}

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
