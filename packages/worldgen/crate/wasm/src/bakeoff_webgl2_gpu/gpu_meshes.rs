//! Core WebGL2 VAO/VBO/EBO primitives (`GpuPolyMesh`, `GpuLineBuf`, instanced line & SDF symbol
//! VAO layout helpers, and unique monotonic GPU resource tags).

use std::sync::atomic::{AtomicU64, Ordering};

use fmg_worldgen::bakeoff_tiles::RawMesh;
use web_sys::{WebGl2RenderingContext as GL, WebGlBuffer, WebGlVertexArrayObject};

use super::gl_helpers::{
    f32_slice_as_bytes, u32_slice_as_bytes, LINE_SYMBOL_STRIDE_BYTES, POLYGON_STRIDE_BYTES,
};

pub const LINE_SEG_STRIDE_BYTES: i32 = 64;

static NEXT_GPU_TAG: AtomicU64 = AtomicU64::new(1);

#[inline]
pub fn next_gpu_tag() -> u64 {
    NEXT_GPU_TAG.fetch_add(1, Ordering::Relaxed)
}

/// Upload-once indexed polygon mesh (24 B/vert VBO + u32 EBO + pre-baked VAO).
pub struct GpuPolyMesh {
    pub vao: WebGlVertexArrayObject,
    pub vao_tag: u64,
    pub vbo: WebGlBuffer,
    pub ebo: WebGlBuffer,
    pub index_count: i32,
    pub gpu_bytes: u64,
}

impl GpuPolyMesh {
    pub fn upload(gl: &GL, raw: &RawMesh) -> Result<Option<Self>, String> {
        if raw.is_empty() {
            return Ok(None);
        }
        Self::upload_slices(gl, &raw.vertices, &raw.indices).map(Some)
    }

    pub fn upload_slices(gl: &GL, vertices: &[f32], indices: &[u32]) -> Result<Self, String> {
        let vao = gl.create_vertex_array().ok_or("create_vertex_array (poly) failed")?;
        let vbo = gl.create_buffer().ok_or("create_buffer (poly VBO) failed")?;
        let ebo = gl.create_buffer().ok_or("create_buffer (poly EBO) failed")?;
        let vb = f32_slice_as_bytes(vertices);
        let ib = u32_slice_as_bytes(indices);

        gl.bind_vertex_array(Some(&vao));
        gl.bind_buffer(GL::ARRAY_BUFFER, Some(&vbo));
        gl.buffer_data_with_u8_array(GL::ARRAY_BUFFER, vb, GL::STATIC_DRAW);
        gl.bind_buffer(GL::ELEMENT_ARRAY_BUFFER, Some(&ebo));
        gl.buffer_data_with_u8_array(GL::ELEMENT_ARRAY_BUFFER, ib, GL::STATIC_DRAW);
        gl.enable_vertex_attrib_array(0);
        gl.vertex_attrib_pointer_with_i32(0, 2, GL::FLOAT, false, POLYGON_STRIDE_BYTES, 0);
        gl.enable_vertex_attrib_array(1);
        gl.vertex_attrib_pointer_with_i32(1, 4, GL::FLOAT, false, POLYGON_STRIDE_BYTES, 8);
        gl.bind_vertex_array(None);

        Ok(Self {
            vao,
            vao_tag: next_gpu_tag(),
            vbo,
            ebo,
            index_count: indices.len() as i32,
            gpu_bytes: (vb.len() + ib.len()) as u64,
        })
    }

    pub fn dispose(self, gl: &GL) {
        gl.delete_vertex_array(Some(&self.vao));
        gl.delete_buffer(Some(&self.vbo));
        gl.delete_buffer(Some(&self.ebo));
    }
}

/// Configures 4× `vec4` per-instance vertex attributes (`divisor = 1`, stride `64 B`) on the
/// currently bound VAO referencing `vbo` at `base_byte_offset`.
pub fn configure_instanced_line_vao(gl: &GL, vbo: &WebGlBuffer, base_byte_offset: i32) {
    gl.bind_buffer(GL::ARRAY_BUFFER, Some(vbo));
    for loc in 0..4u32 {
        gl.enable_vertex_attrib_array(loc);
        gl.vertex_attrib_pointer_with_i32(
            loc,
            4,
            GL::FLOAT,
            false,
            LINE_SEG_STRIDE_BYTES,
            base_byte_offset + (loc as i32) * 16,
        );
        gl.vertex_attrib_divisor(loc, 1);
    }
}

/// Upload-once instanced `64 B/seg` line buffer (1 VBO + 1 VAO with `divisor = 1`).
pub struct GpuLineBuf {
    pub vao: WebGlVertexArrayObject,
    pub vao_tag: u64,
    pub vbo: WebGlBuffer,
    pub seg_count: i32,
    pub gpu_bytes: u64,
}

impl GpuLineBuf {
    pub fn upload(gl: &GL, segments: &[f32]) -> Result<Option<Self>, String> {
        let seg_count = (segments.len() / 16) as i32;
        if seg_count <= 0 {
            return Ok(None);
        }
        let vao = gl.create_vertex_array().ok_or("create_vertex_array (line) failed")?;
        let vbo = gl.create_buffer().ok_or("create_buffer (line VBO) failed")?;
        let bytes = f32_slice_as_bytes(segments);
        gl.bind_vertex_array(Some(&vao));
        gl.bind_buffer(GL::ARRAY_BUFFER, Some(&vbo));
        gl.buffer_data_with_u8_array(GL::ARRAY_BUFFER, bytes, GL::STATIC_DRAW);
        configure_instanced_line_vao(gl, &vbo, 0);
        gl.bind_vertex_array(None);
        Ok(Some(Self { vao, vao_tag: next_gpu_tag(), vbo, seg_count, gpu_bytes: bytes.len() as u64 }))
    }

    pub fn dispose(self, gl: &GL) {
        gl.delete_vertex_array(Some(&self.vao));
        gl.delete_buffer(Some(&self.vbo));
    }
}

/// Configures the 40 B/vert SDF symbol attributes (`location 0..3`) on the bound VAO.
pub fn configure_symbol_vao(gl: &GL, vbo: &WebGlBuffer, ebo: &WebGlBuffer) {
    gl.bind_buffer(GL::ARRAY_BUFFER, Some(vbo));
    gl.bind_buffer(GL::ELEMENT_ARRAY_BUFFER, Some(ebo));
    gl.enable_vertex_attrib_array(0);
    gl.vertex_attrib_pointer_with_i32(0, 2, GL::FLOAT, false, LINE_SYMBOL_STRIDE_BYTES, 0);
    gl.enable_vertex_attrib_array(1);
    gl.vertex_attrib_pointer_with_i32(1, 2, GL::FLOAT, false, LINE_SYMBOL_STRIDE_BYTES, 8);
    gl.enable_vertex_attrib_array(2);
    gl.vertex_attrib_pointer_with_i32(2, 2, GL::FLOAT, false, LINE_SYMBOL_STRIDE_BYTES, 16);
    gl.enable_vertex_attrib_array(3);
    gl.vertex_attrib_pointer_with_i32(3, 4, GL::FLOAT, false, LINE_SYMBOL_STRIDE_BYTES, 24);
}
