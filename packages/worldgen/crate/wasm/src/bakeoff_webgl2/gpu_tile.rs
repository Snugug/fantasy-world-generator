//! Direct WASM linear-memory GPU uploads for `CompiledSliceTile` into pre-baked WebGL2 VAOs
//! (`[Option<GpuMesh>; SLICE_LAYER_COUNT]`), `RGBA32F` `260×260` terrain texture, and `R8` SDF
//! glyph atlas texture — zero JS TypedArray copies.

use fmg_worldgen::bakeoff_tiles::{
    CompiledSliceTile, LayerKind, RawMesh, SliceLayerId, SLICE_LAYER_COUNT,
};
use web_sys::{
    WebGl2RenderingContext as GL, WebGlBuffer, WebGlTexture, WebGlVertexArrayObject,
};

pub const POLYGON_STRIDE_BYTES: i32 = 24;
pub const LINE_SYMBOL_STRIDE_BYTES: i32 = 40;

/// Pre-baked VAO + VBO + EBO for a single slice layer within a cached tile.
pub struct GpuMesh {
    pub vao: WebGlVertexArrayObject,
    pub vbo: WebGlBuffer,
    pub ebo: WebGlBuffer,
    pub index_count: i32,
    pub gpu_bytes: u64,
}

/// Complete GPU-resident slice tile: `RGBA32F` terrain texture + typed `[Option<GpuMesh>; 22]`.
pub struct GpuTile {
    pub terrain_tex: WebGlTexture,
    pub meshes: [Option<GpuMesh>; SLICE_LAYER_COUNT],
    pub gpu_bytes: u64,
}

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

fn configure_vao_attributes(gl: &GL, kind: LayerKind) {
    match kind {
        LayerKind::Polygon => {
            gl.enable_vertex_attrib_array(0);
            gl.vertex_attrib_pointer_with_i32(0, 2, GL::FLOAT, false, POLYGON_STRIDE_BYTES, 0);
            gl.enable_vertex_attrib_array(1);
            gl.vertex_attrib_pointer_with_i32(1, 4, GL::FLOAT, false, POLYGON_STRIDE_BYTES, 8);
        }
        LayerKind::Line | LayerKind::Symbol => {
            gl.enable_vertex_attrib_array(0);
            gl.vertex_attrib_pointer_with_i32(0, 2, GL::FLOAT, false, LINE_SYMBOL_STRIDE_BYTES, 0);
            gl.enable_vertex_attrib_array(1);
            gl.vertex_attrib_pointer_with_i32(1, 2, GL::FLOAT, false, LINE_SYMBOL_STRIDE_BYTES, 8);
            gl.enable_vertex_attrib_array(2);
            gl.vertex_attrib_pointer_with_i32(2, 2, GL::FLOAT, false, LINE_SYMBOL_STRIDE_BYTES, 16);
            gl.enable_vertex_attrib_array(3);
            gl.vertex_attrib_pointer_with_i32(3, 4, GL::FLOAT, false, LINE_SYMBOL_STRIDE_BYTES, 24);
        }
    }
}

fn upload_mesh(gl: &GL, raw: &RawMesh, kind: LayerKind) -> Result<GpuMesh, String> {
    let vao = gl.create_vertex_array().ok_or("create_vertex_array failed")?;
    let vbo = gl.create_buffer().ok_or("create_buffer (VBO) failed")?;
    let ebo = gl.create_buffer().ok_or("create_buffer (EBO) failed")?;

    let v_bytes = f32_slice_as_bytes(&raw.vertices);
    let i_bytes = u32_slice_as_bytes(&raw.indices);

    gl.bind_vertex_array(Some(&vao));
    gl.bind_buffer(GL::ARRAY_BUFFER, Some(&vbo));
    gl.buffer_data_with_u8_array(GL::ARRAY_BUFFER, v_bytes, GL::STATIC_DRAW);
    gl.bind_buffer(GL::ELEMENT_ARRAY_BUFFER, Some(&ebo));
    gl.buffer_data_with_u8_array(GL::ELEMENT_ARRAY_BUFFER, i_bytes, GL::STATIC_DRAW);
    configure_vao_attributes(gl, kind);
    gl.bind_vertex_array(None);

    Ok(GpuMesh {
        vao,
        vbo,
        ebo,
        index_count: raw.indices.len() as i32,
        gpu_bytes: (v_bytes.len() + i_bytes.len()) as u64,
    })
}

fn upload_terrain_texture(
    gl: &GL,
    terrain_rgba32f: &[f32],
    float_linear: bool,
) -> Result<(WebGlTexture, u64), String> {
    let side = ((terrain_rgba32f.len() / 4) as f64).sqrt().round().max(4.0) as i32;
    let tex = gl.create_texture().ok_or("create_texture failed for terrain")?;
    gl.bind_texture(GL::TEXTURE_2D, Some(&tex));
    // SAFETY: view is consumed synchronously by `texImage2D` before any Rust allocation occurs.
    let view = unsafe { js_sys::Float32Array::view(terrain_rgba32f) };
    gl.tex_image_2d_with_i32_and_i32_and_i32_and_format_and_type_and_opt_array_buffer_view(
        GL::TEXTURE_2D,
        0,
        GL::RGBA32F as i32,
        side,
        side,
        0,
        GL::RGBA,
        GL::FLOAT,
        Some(&view),
    )
    .map_err(|e| format!("tex_image_2d terrain failed: {e:?}"))?;
    let filter = if float_linear { GL::LINEAR as i32 } else { GL::NEAREST as i32 };
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_MIN_FILTER, filter);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_MAG_FILTER, filter);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_WRAP_S, GL::CLAMP_TO_EDGE as i32);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_WRAP_T, GL::CLAMP_TO_EDGE as i32);
    gl.bind_texture(GL::TEXTURE_2D, None);
    let bytes = (side as u64) * (side as u64) * 16;
    Ok((tex, bytes))
}

impl GpuTile {
    pub fn upload(gl: &GL, tile: &CompiledSliceTile, float_linear: bool) -> Result<Self, String> {
        let (terrain_tex, mut gpu_bytes) = upload_terrain_texture(gl, &tile.terrain_rgba32f, float_linear)?;
        let mut meshes: [Option<GpuMesh>; SLICE_LAYER_COUNT] = std::array::from_fn(|_| None);
        for layer in SliceLayerId::ALL {
            let raw = tile.mesh(layer);
            if raw.is_empty() {
                continue;
            }
            match upload_mesh(gl, raw, layer.kind()) {
                Ok(m) => {
                    gpu_bytes += m.gpu_bytes;
                    meshes[layer.index()] = Some(m);
                }
                Err(e) => {
                    let mut partial = Self { terrain_tex, meshes, gpu_bytes };
                    partial.dispose(gl);
                    return Err(e);
                }
            }
        }
        Ok(Self { terrain_tex, meshes, gpu_bytes })
    }

    #[inline]
    pub fn mesh(&self, layer: SliceLayerId) -> Option<&GpuMesh> {
        self.meshes[layer.index()].as_ref()
    }

    pub fn dispose(&mut self, gl: &GL) {
        gl.delete_texture(Some(&self.terrain_tex));
        for slot in &mut self.meshes {
            if let Some(m) = slot.take() {
                gl.delete_vertex_array(Some(&m.vao));
                gl.delete_buffer(Some(&m.vbo));
                gl.delete_buffer(Some(&m.ebo));
            }
        }
        self.gpu_bytes = 0;
    }
}

/// Uploads the single-channel `R8` SDF glyph atlas texture directly from WASM bytes.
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
    gl.pixel_storei(GL::UNPACK_ALIGNMENT, 1);
    gl.tex_image_2d_with_i32_and_i32_and_i32_and_format_and_type_and_opt_u8_array(
        GL::TEXTURE_2D,
        0,
        GL::R8 as i32,
        width as i32,
        height as i32,
        0,
        GL::RED,
        GL::UNSIGNED_BYTE,
        Some(alpha_r8),
    )
    .map_err(|e| format!("tex_image_2d glyph atlas failed: {e:?}"))?;
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_MIN_FILTER, GL::LINEAR as i32);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_MAG_FILTER, GL::LINEAR as i32);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_WRAP_S, GL::CLAMP_TO_EDGE as i32);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_WRAP_T, GL::CLAMP_TO_EDGE as i32);
    gl.bind_texture(GL::TEXTURE_2D, None);
    Ok(Some((tex, (width as u64) * (height as u64))))
}
