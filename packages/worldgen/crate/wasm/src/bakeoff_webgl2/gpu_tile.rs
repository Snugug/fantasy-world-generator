//! Packed per-tile WebGL2 GPU uploads:
//! - At most 2 VBOs (24 B polygon layout + 40 B line/symbol layout) + 1 shared EBO + 2 VAOs
//!   (5 GL objects max per tile instead of up to 66!)
//! - Immutable `texStorage2D` `R32F` `260×260` terrain texture (`270 KB/tile`, 4× smaller than `RGBA32F`)
//! - Immutable `texStorage2D` `R8` SDF glyph atlas texture.

use fmg_worldgen::bakeoff_tiles::{
    CompiledSliceTile, LayerKind, SliceLayerId, SLICE_LAYER_COUNT,
};
use web_sys::{
    WebGl2RenderingContext as GL, WebGlBuffer, WebGlTexture, WebGlVertexArrayObject,
};

pub const TERRAIN_TEX_DIM: i32 = 260;
pub const TERRAIN_TEXELS: usize = (TERRAIN_TEX_DIM as usize) * (TERRAIN_TEX_DIM as usize);
pub const POLYGON_STRIDE_BYTES: i32 = 24;
pub const LINE_SYMBOL_STRIDE_BYTES: i32 = 40;

/// Draw slice into a tile's packed polygon or wide (line/symbol) VBO + shared EBO.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MeshSlice {
    pub is_wide: bool,
    pub index_offset_bytes: i32,
    pub index_count: i32,
}

/// Reusable CPU staging buffers eliminating heap allocations across tile uploads.
#[derive(Default)]
pub struct TileUploadScratch {
    pub poly_verts: Vec<f32>,
    pub wide_verts: Vec<f32>,
    pub indices: Vec<u32>,
    pub terrain_r32f: Vec<f32>,
}

/// Complete GPU-resident slice tile: `R32F` terrain texture + packed 2 VBO / 1 EBO / 2 VAO geometry.
pub struct GpuTile {
    pub terrain_tex: WebGlTexture,
    pub poly_vao: Option<WebGlVertexArrayObject>,
    pub poly_vao_id: u64,
    pub poly_vbo: Option<WebGlBuffer>,
    pub wide_vao: Option<WebGlVertexArrayObject>,
    pub wide_vao_id: u64,
    pub wide_vbo: Option<WebGlBuffer>,
    pub shared_ebo: Option<WebGlBuffer>,
    pub slices: [Option<MeshSlice>; SLICE_LAYER_COUNT],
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

/// Extracts the elevation `.r` channel from `260×260` RGBA32F terrain into a compact `R32F` buffer.
pub fn extract_terrain_r32f(terrain_rgba32f: &[f32], out: &mut Vec<f32>) {
    out.clear();
    out.reserve(TERRAIN_TEXELS);
    let avail = (terrain_rgba32f.len() / 4).min(TERRAIN_TEXELS);
    for i in 0..avail {
        out.push(terrain_rgba32f[i * 4]);
    }
    if out.len() < TERRAIN_TEXELS {
        out.resize(TERRAIN_TEXELS, 0.0);
    }
}

/// Concatenates all non-empty tile layers into packed poly/wide vertex arrays and one rebased EBO.
pub fn pack_tile_geometry(
    tile: &CompiledSliceTile,
    scratch: &mut TileUploadScratch,
) -> [Option<MeshSlice>; SLICE_LAYER_COUNT] {
    scratch.poly_verts.clear();
    scratch.wide_verts.clear();
    scratch.indices.clear();
    let mut slices: [Option<MeshSlice>; SLICE_LAYER_COUNT] = [None; SLICE_LAYER_COUNT];

    for layer in SliceLayerId::ALL {
        let raw = tile.mesh(layer);
        if raw.is_empty() {
            continue;
        }
        let is_wide = !matches!(layer.kind(), LayerKind::Polygon);
        let fpv = layer.floats_per_vertex();
        let verts = if is_wide { &mut scratch.wide_verts } else { &mut scratch.poly_verts };
        let base_vertex = (verts.len() / fpv) as u32;
        verts.extend_from_slice(&raw.vertices);

        let index_offset_bytes = (scratch.indices.len() * std::mem::size_of::<u32>()) as i32;
        scratch.indices.reserve(raw.indices.len());
        for &idx in &raw.indices {
            scratch.indices.push(idx + base_vertex);
        }
        slices[layer.index()] = Some(MeshSlice {
            is_wide,
            index_offset_bytes,
            index_count: raw.indices.len() as i32,
        });
    }
    slices
}

fn configure_vao_attributes(gl: &GL, is_wide: bool) {
    if !is_wide {
        gl.enable_vertex_attrib_array(0);
        gl.vertex_attrib_pointer_with_i32(0, 2, GL::FLOAT, false, POLYGON_STRIDE_BYTES, 0);
        gl.enable_vertex_attrib_array(1);
        gl.vertex_attrib_pointer_with_i32(1, 4, GL::FLOAT, false, POLYGON_STRIDE_BYTES, 8);
    } else {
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

fn upload_packed_vao(
    gl: &GL,
    verts: &[f32],
    ebo: &WebGlBuffer,
    is_wide: bool,
) -> Result<(WebGlVertexArrayObject, WebGlBuffer, u64), String> {
    let vao = gl.create_vertex_array().ok_or("create_vertex_array failed")?;
    let Some(vbo) = gl.create_buffer() else {
        gl.delete_vertex_array(Some(&vao));
        return Err("create_buffer (VBO) failed".to_string());
    };
    let v_bytes = f32_slice_as_bytes(verts);
    gl.bind_vertex_array(Some(&vao));
    gl.bind_buffer(GL::ARRAY_BUFFER, Some(&vbo));
    gl.buffer_data_with_u8_array(GL::ARRAY_BUFFER, v_bytes, GL::STATIC_DRAW);
    gl.bind_buffer(GL::ELEMENT_ARRAY_BUFFER, Some(ebo));
    configure_vao_attributes(gl, is_wide);
    Ok((vao, vbo, v_bytes.len() as u64))
}

fn upload_terrain_r32f(
    gl: &GL,
    terrain_rgba32f: &[f32],
    scratch: &mut Vec<f32>,
    float_linear: bool,
) -> Result<(WebGlTexture, u64), String> {
    extract_terrain_r32f(terrain_rgba32f, scratch);
    let tex = gl.create_texture().ok_or("create_texture failed for terrain")?;
    gl.bind_texture(GL::TEXTURE_2D, Some(&tex));
    gl.tex_storage_2d(GL::TEXTURE_2D, 1, GL::R32F, TERRAIN_TEX_DIM, TERRAIN_TEX_DIM);
    // SAFETY: view is consumed synchronously by `texSubImage2D` before any Rust allocation occurs.
    let view = unsafe { js_sys::Float32Array::view(scratch) };
    if let Err(e) = gl
        .tex_sub_image_2d_with_i32_and_i32_and_u32_and_type_and_opt_array_buffer_view(
            GL::TEXTURE_2D,
            0,
            0,
            0,
            TERRAIN_TEX_DIM,
            TERRAIN_TEX_DIM,
            GL::RED,
            GL::FLOAT,
            Some(&view),
        )
    {
        gl.delete_texture(Some(&tex));
        return Err(format!("tex_sub_image_2d terrain failed: {e:?}"));
    }
    let filter = if float_linear { GL::LINEAR as i32 } else { GL::NEAREST as i32 };
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_MIN_FILTER, filter);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_MAG_FILTER, filter);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_WRAP_S, GL::CLAMP_TO_EDGE as i32);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_WRAP_T, GL::CLAMP_TO_EDGE as i32);
    gl.bind_texture(GL::TEXTURE_2D, None);
    Ok((tex, (TERRAIN_TEXELS * std::mem::size_of::<f32>()) as u64))
}

impl GpuTile {
    pub fn upload(
        gl: &GL,
        tile: &CompiledSliceTile,
        scratch: &mut TileUploadScratch,
        float_linear: bool,
        next_vao_id: &mut u64,
    ) -> Result<Self, String> {
        let (terrain_tex, terrain_bytes) =
            upload_terrain_r32f(gl, &tile.terrain_rgba32f, &mut scratch.terrain_r32f, float_linear)?;
        let slices = pack_tile_geometry(tile, scratch);
        let mut out = Self {
            terrain_tex,
            poly_vao: None,
            poly_vao_id: 0,
            poly_vbo: None,
            wide_vao: None,
            wide_vao_id: 0,
            wide_vbo: None,
            shared_ebo: None,
            slices,
            gpu_bytes: terrain_bytes,
        };
        if let Err(e) = out.upload_buffers(gl, scratch, next_vao_id) {
            out.dispose(gl);
            return Err(e);
        }
        Ok(out)
    }

    fn upload_buffers(
        &mut self,
        gl: &GL,
        scratch: &TileUploadScratch,
        next_vao_id: &mut u64,
    ) -> Result<(), String> {
        if scratch.indices.is_empty() {
            return Ok(());
        }
        gl.bind_vertex_array(None);
        let ebo = gl.create_buffer().ok_or("create_buffer (shared EBO) failed")?;
        let i_bytes = u32_slice_as_bytes(&scratch.indices);
        gl.bind_buffer(GL::ELEMENT_ARRAY_BUFFER, Some(&ebo));
        gl.buffer_data_with_u8_array(GL::ELEMENT_ARRAY_BUFFER, i_bytes, GL::STATIC_DRAW);
        self.gpu_bytes += i_bytes.len() as u64;
        self.shared_ebo = Some(ebo);

        let ebo_ref = self.shared_ebo.as_ref().expect("shared_ebo just set");
        if !scratch.poly_verts.is_empty() {
            let (vao, vbo, bytes) = upload_packed_vao(gl, &scratch.poly_verts, ebo_ref, false)?;
            *next_vao_id += 1;
            self.poly_vao = Some(vao);
            self.poly_vao_id = *next_vao_id;
            self.poly_vbo = Some(vbo);
            self.gpu_bytes += bytes;
        }
        if !scratch.wide_verts.is_empty() {
            let (vao, vbo, bytes) = upload_packed_vao(gl, &scratch.wide_verts, ebo_ref, true)?;
            *next_vao_id += 1;
            self.wide_vao = Some(vao);
            self.wide_vao_id = *next_vao_id;
            self.wide_vbo = Some(vbo);
            self.gpu_bytes += bytes;
        }
        gl.bind_vertex_array(None);
        Ok(())
    }

    #[inline]
    pub fn slice(&self, layer: SliceLayerId) -> Option<MeshSlice> {
        self.slices[layer.index()]
    }

    #[inline]
    pub fn vao_for(&self, is_wide: bool) -> Option<(u64, &WebGlVertexArrayObject)> {
        if is_wide {
            self.wide_vao.as_ref().map(|v| (self.wide_vao_id, v))
        } else {
            self.poly_vao.as_ref().map(|v| (self.poly_vao_id, v))
        }
    }

    pub fn dispose(&mut self, gl: &GL) {
        gl.delete_texture(Some(&self.terrain_tex));
        if let Some(v) = self.poly_vao.take() { gl.delete_vertex_array(Some(&v)); }
        if let Some(b) = self.poly_vbo.take() { gl.delete_buffer(Some(&b)); }
        if let Some(v) = self.wide_vao.take() { gl.delete_vertex_array(Some(&v)); }
        if let Some(b) = self.wide_vbo.take() { gl.delete_buffer(Some(&b)); }
        if let Some(b) = self.shared_ebo.take() { gl.delete_buffer(Some(&b)); }
        self.gpu_bytes = 0;
    }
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
