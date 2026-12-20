//! Upload-once GPU buffers for `WorldGpuScene` (16×16 RTC world polygons & 64 B/seg instanced
//! `WorldLineSegment` buffers) and `WorldGpuLabels` (upload-once 40 B/vert SDF glyph VBO +
//! streaming visible EBO).

use std::sync::atomic::{AtomicU64, Ordering};

use fmg_worldgen::bakeoff_tiles::RawMesh;
use fmg_worldgen::bakeoff_world_gpu::{
    ChunkDrawRange, ChunkedLineLayer, ChunkedPolyLayer, WorldGpuLabels, WorldGpuScene,
};
use web_sys::{WebGl2RenderingContext as GL, WebGlBuffer, WebGlVertexArrayObject};

use crate::bakeoff_webgl2::gpu_tile::{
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

/// Upload-once 16×16 chunked world polygon layer (1 VBO + 1 EBO + 1 VAO + per-chunk index ranges).
pub struct GpuChunkedPolys {
    pub mesh: Option<GpuPolyMesh>,
    pub ranges: Vec<ChunkDrawRange>,
    pub gpu_bytes: u64,
}

impl GpuChunkedPolys {
    pub fn upload(gl: &GL, layer: &ChunkedPolyLayer) -> Result<Self, String> {
        if layer.indices.is_empty() {
            return Ok(Self { mesh: None, ranges: Vec::new(), gpu_bytes: 0 });
        }
        let mesh = GpuPolyMesh::upload_slices(gl, &layer.vertices, &layer.indices)?;
        let gpu_bytes = mesh.gpu_bytes;
        Ok(Self { mesh: Some(mesh), ranges: layer.ranges.clone(), gpu_bytes })
    }

    pub fn dispose(self, gl: &GL) {
        if let Some(m) = self.mesh {
            m.dispose(gl);
        }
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

/// One non-empty chunk's pre-bound instanced VAO pointing into its layer's single shared VBO.
pub struct ChunkLineVao {
    pub chunk_index: u32,
    pub vao: WebGlVertexArrayObject,
    pub vao_tag: u64,
    pub seg_count: i32,
}

/// Upload-once 16×16 chunked world line layer: 1 shared `64 B/seg` VBO + per-chunk instanced VAOs.
pub struct GpuChunkedLines {
    pub vbo: Option<WebGlBuffer>,
    pub chunks: Vec<ChunkLineVao>,
    pub gpu_bytes: u64,
}

impl GpuChunkedLines {
    pub fn upload(gl: &GL, layer: &ChunkedLineLayer) -> Result<Self, String> {
        if layer.segments.is_empty() || layer.ranges.is_empty() {
            return Ok(Self { vbo: None, chunks: Vec::new(), gpu_bytes: 0 });
        }
        let vbo = gl.create_buffer().ok_or("create_buffer (chunked line VBO) failed")?;
        let bytes = f32_slice_as_bytes(&layer.segments);
        gl.bind_buffer(GL::ARRAY_BUFFER, Some(&vbo));
        gl.buffer_data_with_u8_array(GL::ARRAY_BUFFER, bytes, GL::STATIC_DRAW);

        let mut chunks = Vec::with_capacity(layer.ranges.len());
        for r in &layer.ranges {
            let vao = gl.create_vertex_array().ok_or("create_vertex_array (chunk line) failed")?;
            gl.bind_vertex_array(Some(&vao));
            configure_instanced_line_vao(gl, &vbo, (r.first as i32) * LINE_SEG_STRIDE_BYTES);
            chunks.push(ChunkLineVao {
                chunk_index: r.chunk_index,
                vao,
                vao_tag: next_gpu_tag(),
                seg_count: r.count as i32,
            });
        }
        gl.bind_vertex_array(None);
        Ok(Self { vbo: Some(vbo), chunks, gpu_bytes: bytes.len() as u64 })
    }

    pub fn dispose(self, gl: &GL) {
        for c in self.chunks {
            gl.delete_vertex_array(Some(&c.vao));
        }
        if let Some(vbo) = self.vbo {
            gl.delete_buffer(Some(&vbo));
        }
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

/// Upload-once world SDF label VBO + streaming visible EBO + pre-baked VAO.
pub struct GpuWorldLabelsBuf {
    pub vao: Option<WebGlVertexArrayObject>,
    pub vao_tag: u64,
    pub vbo: Option<WebGlBuffer>,
    pub ebo: WebGlBuffer,
    pub vbo_bytes: u64,
}

impl GpuWorldLabelsBuf {
    pub fn upload(gl: &GL, labels: &WorldGpuLabels) -> Result<Self, String> {
        let ebo = gl.create_buffer().ok_or("create_buffer (world label EBO) failed")?;
        gl.bind_buffer(GL::ELEMENT_ARRAY_BUFFER, Some(&ebo));
        gl.buffer_data_with_i32(GL::ELEMENT_ARRAY_BUFFER, 4, GL::STREAM_DRAW);
        if labels.mesh.vertices.is_empty() {
            return Ok(Self { vao: None, vao_tag: 0, vbo: None, ebo, vbo_bytes: 0 });
        }
        let vao = gl.create_vertex_array().ok_or("create_vertex_array (world labels) failed")?;
        let vbo = gl.create_buffer().ok_or("create_buffer (world label VBO) failed")?;
        let vb = f32_slice_as_bytes(&labels.mesh.vertices);
        gl.bind_vertex_array(Some(&vao));
        gl.bind_buffer(GL::ARRAY_BUFFER, Some(&vbo));
        gl.buffer_data_with_u8_array(GL::ARRAY_BUFFER, vb, GL::STATIC_DRAW);
        configure_symbol_vao(gl, &vbo, &ebo);
        gl.bind_vertex_array(None);
        Ok(Self { vao: Some(vao), vao_tag: next_gpu_tag(), vbo: Some(vbo), ebo, vbo_bytes: vb.len() as u64 })
    }

    pub fn dispose(self, gl: &GL) {
        if let Some(vao) = self.vao { gl.delete_vertex_array(Some(&vao)); }
        if let Some(vbo) = self.vbo { gl.delete_buffer(Some(&vbo)); }
        gl.delete_buffer(Some(&self.ebo));
    }
}

/// Complete upload-once GPU world vector & label buffers for Contender D.
pub struct GpuWorldBuffers {
    pub map_ocean: GpuChunkedPolys,
    pub landmass: GpuChunkedPolys,
    pub lakes: GpuChunkedPolys,
    pub polities: GpuChunkedPolys,
    pub river_water: GpuChunkedPolys,
    pub river_bars: GpuChunkedPolys,
    pub coastlines: GpuChunkedLines,
    pub borders: GpuChunkedLines,
    pub map_frame: GpuChunkedLines,
    pub rivers: GpuChunkedLines,
    pub routes: GpuChunkedLines,
    pub rails: GpuChunkedLines,
    pub world_labels: GpuWorldLabelsBuf,
    pub total_gpu_bytes: u64,
}

impl GpuWorldBuffers {
    pub fn upload(gl: &GL, scene: &WorldGpuScene, labels: &WorldGpuLabels) -> Result<Self, String> {
        let map_ocean = GpuChunkedPolys::upload(gl, &scene.map_ocean)?;
        let landmass = GpuChunkedPolys::upload(gl, &scene.landmass)?;
        let lakes = GpuChunkedPolys::upload(gl, &scene.lakes)?;
        let polities = GpuChunkedPolys::upload(gl, &scene.polities)?;
        let river_water = GpuChunkedPolys::upload(gl, &scene.river_water)?;
        let river_bars = GpuChunkedPolys::upload(gl, &scene.river_bars)?;
        let coastlines = GpuChunkedLines::upload(gl, &scene.coastlines)?;
        let borders = GpuChunkedLines::upload(gl, &scene.borders)?;
        let map_frame = GpuChunkedLines::upload(gl, &scene.map_frame)?;
        let rivers = GpuChunkedLines::upload(gl, &scene.rivers)?;
        let routes = GpuChunkedLines::upload(gl, &scene.routes)?;
        let rails = GpuChunkedLines::upload(gl, &scene.rails)?;
        let world_labels = GpuWorldLabelsBuf::upload(gl, labels)?;
        let total_gpu_bytes = map_ocean.gpu_bytes
            + landmass.gpu_bytes
            + lakes.gpu_bytes
            + polities.gpu_bytes
            + river_water.gpu_bytes
            + river_bars.gpu_bytes
            + coastlines.gpu_bytes
            + borders.gpu_bytes
            + map_frame.gpu_bytes
            + rivers.gpu_bytes
            + routes.gpu_bytes
            + rails.gpu_bytes
            + world_labels.vbo_bytes;
        Ok(Self {
            map_ocean, landmass, lakes, polities, river_water, river_bars,
            coastlines, borders, map_frame, rivers, routes, rails,
            world_labels, total_gpu_bytes,
        })
    }

    pub fn dispose(self, gl: &GL) {
        self.map_ocean.dispose(gl);
        self.landmass.dispose(gl);
        self.lakes.dispose(gl);
        self.polities.dispose(gl);
        self.river_water.dispose(gl);
        self.river_bars.dispose(gl);
        self.coastlines.dispose(gl);
        self.borders.dispose(gl);
        self.map_frame.dispose(gl);
        self.rivers.dispose(gl);
        self.routes.dispose(gl);
        self.rails.dispose(gl);
        self.world_labels.dispose(gl);
    }
}
