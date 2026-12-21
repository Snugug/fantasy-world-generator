//! Upload-once GPU buffers for `WorldGpuScene` (16×16 RTC world polygons & 64 B/seg instanced
//! `WorldLineSegment` buffers), lazy on-demand `GpuLazyOverlays`, and `WorldGpuLabels`
//! (upload-once 40 B/vert SDF glyph VBO + streaming visible EBO).

use fmg_worldgen::bakeoff_world_gpu::{
    ChunkDrawRange, ChunkedLineLayer, ChunkedPolyLayer, StudioLayerId, WorldChunkMeta,
    WorldGpuLabels, WorldGpuScene, OVERVIEW_LINE_LOD_MAX_ZOOM, OVERVIEW_ROUTES_LOD_MAX_ZOOM,
};
use web_sys::{WebGl2RenderingContext as GL, WebGlBuffer, WebGlVertexArrayObject};

use super::gl_helpers::f32_slice_as_bytes;
use super::overlays_gpu::GpuLazyOverlays;

pub use super::gpu_meshes::{
    configure_instanced_line_vao, configure_symbol_vao, next_gpu_tag, GpuLineBuf, GpuPolyMesh,
    LINE_SEG_STRIDE_BYTES,
};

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

/// One non-empty chunk's pre-bound instanced VAO pointing into its layer's single shared VBO,
/// paired with this layer's own tight chunk-local RTC AABB for per-layer frustum culling.
pub struct ChunkLineVao {
    pub chunk_index: u32,
    pub vao: WebGlVertexArrayObject,
    pub vao_tag: u64,
    pub seg_count: i32,
    pub rtc_bounds: [f32; 4],
}

impl ChunkLineVao {
    /// Returns this chunk's own Mercator AABB `[min_nx, min_ny, max_nx, max_ny]`.
    #[inline]
    pub fn merc_bounds(&self, meta: &WorldChunkMeta) -> [f64; 4] {
        let inv = 1.0 / f64::from(meta.chunk_scale);
        [
            meta.origin_nx + f64::from(self.rtc_bounds[0]) * inv,
            meta.origin_ny + f64::from(self.rtc_bounds[1]) * inv,
            meta.origin_nx + f64::from(self.rtc_bounds[2]) * inv,
            meta.origin_ny + f64::from(self.rtc_bounds[3]) * inv,
        ]
    }

    /// Returns `true` if this chunk's own Mercator AABB intersects `[min_nx, min_ny, max_nx, max_ny]`.
    #[inline]
    pub fn intersects_view(
        &self,
        meta: &WorldChunkMeta,
        min_nx: f64,
        min_ny: f64,
        max_nx: f64,
        max_ny: f64,
    ) -> bool {
        if self.rtc_bounds[0] > self.rtc_bounds[2] || self.rtc_bounds[1] > self.rtc_bounds[3] {
            return false;
        }
        let [b0, b1, b2, b3] = self.merc_bounds(meta);
        b2 >= min_nx && b0 <= max_nx && b3 >= min_ny && b1 <= max_ny
    }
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
                rtc_bounds: r.rtc_bounds,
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

/// Complete upload-once GPU world vector, lazy overlay, & label buffers for the Studio engine.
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
    pub waterfalls: GpuChunkedLines,
    pub routes: GpuChunkedLines,
    pub rails: GpuChunkedLines,
    pub overview_coastlines: GpuChunkedLines,
    pub overview_borders: GpuChunkedLines,
    pub overview_rivers: GpuChunkedLines,
    pub overview_routes: GpuChunkedLines,
    pub overview_rails: GpuChunkedLines,
    pub overlays: GpuLazyOverlays,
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
        let waterfalls = GpuChunkedLines::upload(gl, &scene.waterfalls)?;
        let routes = GpuChunkedLines::upload(gl, &scene.routes)?;
        let rails = GpuChunkedLines::upload(gl, &scene.rails)?;
        let overview_coastlines = GpuChunkedLines::upload(gl, &scene.overview.coastlines)?;
        let overview_borders = GpuChunkedLines::upload(gl, &scene.overview.borders)?;
        let overview_rivers = GpuChunkedLines::upload(gl, &scene.overview.rivers)?;
        let overview_routes = GpuChunkedLines::upload(gl, &scene.overview.routes)?;
        let overview_rails = GpuChunkedLines::upload(gl, &scene.overview.rails)?;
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
            + waterfalls.gpu_bytes
            + routes.gpu_bytes
            + rails.gpu_bytes
            + overview_coastlines.gpu_bytes
            + overview_borders.gpu_bytes
            + overview_rivers.gpu_bytes
            + overview_routes.gpu_bytes
            + overview_rails.gpu_bytes
            + world_labels.vbo_bytes;
        Ok(Self {
            map_ocean, landmass, lakes, polities, river_water, river_bars,
            coastlines, borders, map_frame, rivers, waterfalls, routes, rails,
            overview_coastlines, overview_borders, overview_rivers, overview_routes, overview_rails,
            overlays: GpuLazyOverlays::default(),
            world_labels, total_gpu_bytes,
        })
    }

    /// Looks up either an eager world polygon layer or a resident lazy polygon overlay.
    pub fn world_poly(&self, layer: StudioLayerId) -> Option<&GpuChunkedPolys> {
        match layer {
            StudioLayerId::MapOcean => Some(&self.map_ocean),
            StudioLayerId::Landmass => Some(&self.landmass),
            StudioLayerId::Lakes => Some(&self.lakes),
            StudioLayerId::Polities => Some(&self.polities),
            StudioLayerId::RiverWater => Some(&self.river_water),
            StudioLayerId::RiverBars => Some(&self.river_bars),
            _ => self.overlays.poly(layer),
        }
    }

    /// Looks up either an eager world line layer or a resident lazy line overlay, selecting the
    /// simplified overview LOD buffer at overview zooms (`z < 5.5`, `routes` `z < 4.1`).
    pub fn world_line_for_zoom(&self, layer: StudioLayerId, zoom: f64) -> Option<&GpuChunkedLines> {
        if zoom < OVERVIEW_LINE_LOD_MAX_ZOOM {
            match layer {
                StudioLayerId::Coastlines => return Some(&self.overview_coastlines),
                StudioLayerId::Borders => return Some(&self.overview_borders),
                StudioLayerId::Rivers => return Some(&self.overview_rivers),
                StudioLayerId::Rails => return Some(&self.overview_rails),
                StudioLayerId::Routes if zoom < OVERVIEW_ROUTES_LOD_MAX_ZOOM => {
                    return Some(&self.overview_routes);
                }
                _ => {}
            }
        }
        self.world_line(layer)
    }

    /// Looks up either an eager world line layer or a resident lazy line overlay.
    pub fn world_line(&self, layer: StudioLayerId) -> Option<&GpuChunkedLines> {
        match layer {
            StudioLayerId::Rivers => Some(&self.rivers),
            StudioLayerId::Waterfalls => Some(&self.waterfalls),
            StudioLayerId::Borders => Some(&self.borders),
            StudioLayerId::Routes => Some(&self.routes),
            StudioLayerId::Rails => Some(&self.rails),
            StudioLayerId::Coastlines => Some(&self.coastlines),
            StudioLayerId::MapFrame => Some(&self.map_frame),
            _ => self.overlays.line(layer),
        }
    }

    #[inline]
    pub fn tracked_gpu_bytes(&self) -> u64 {
        self.total_gpu_bytes + self.overlays.total_gpu_bytes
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
        self.waterfalls.dispose(gl);
        self.routes.dispose(gl);
        self.rails.dispose(gl);
        self.overview_coastlines.dispose(gl);
        self.overview_borders.dispose(gl);
        self.overview_rivers.dispose(gl);
        self.overview_routes.dispose(gl);
        self.overview_rails.dispose(gl);
        self.overlays.dispose(gl);
        self.world_labels.dispose(gl);
    }
}
