//! Pure-Rust packing of `WorldGpuScene` + `WorldGpuLabels` into GPU-ready structs matching
//! `compute_cull_labels.wgsl` (`ChunkDesc`, `LabelDesc`, `CullUniforms`, `LabelCollideUniforms`),
//! tight per-label screen-space offset bounding boxes, and descending-priority label tiers.
//! Native-testable without WebGPU!

use fmg_worldgen::bakeoff_world_gpu::{
    ChunkedLineLayer, ChunkedPolyLayer, GpuLabelRecord, WorldChunkMeta, WorldGpuLabels,
    WorldGpuScene,
};

/// 32-byte uniform struct matching `compute_cull_labels.wgsl::CullUniforms`.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CullUniforms {
    pub view_bounds: [f32; 4],
    pub zoom: f32,
    pub chunk_count: u32,
    pub is_indexed: u32,
    pub compact_output: u32,
}

const _: () = assert!(std::mem::size_of::<CullUniforms>() == 32);

impl CullUniforms {
    #[inline]
    pub fn as_bytes(&self) -> &[u8] {
        // SAFETY: `#[repr(C)]` POD struct of `f32`/`u32` with no padding.
        unsafe {
            std::slice::from_raw_parts((self as *const Self).cast::<u8>(), std::mem::size_of::<Self>())
        }
    }
}

/// 48-byte storage record matching `compute_cull_labels.wgsl::ChunkDesc`.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ChunkDesc {
    pub aabb: [f32; 4],
    pub zoom_and_inst: [f32; 4],
    pub draw_args: [u32; 4],
}

const _: () = assert!(std::mem::size_of::<ChunkDesc>() == 48);

/// 64-byte uniform struct matching `compute_cull_labels.wgsl::LabelCollideUniforms`.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LabelCollideUniforms {
    pub cam_center_world: [f32; 4],
    pub viewport_pad: [f32; 4],
    pub grid_dims: [u32; 4],
    pub tier_range: [u32; 4],
}

const _: () = assert!(std::mem::size_of::<LabelCollideUniforms>() == 64);

impl LabelCollideUniforms {
    #[inline]
    pub fn as_bytes(&self) -> &[u8] {
        // SAFETY: `#[repr(C)]` POD struct of `f32`/`u32` with no padding.
        unsafe {
            std::slice::from_raw_parts((self as *const Self).cast::<u8>(), std::mem::size_of::<Self>())
        }
    }
}

/// 48-byte storage record matching `compute_cull_labels.wgsl::LabelDesc`.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LabelDesc {
    pub anchor_cat: [f32; 4],
    pub box_px: [f32; 4],
    pub draw_args: [u32; 4],
}

const _: () = assert!(std::mem::size_of::<LabelDesc>() == 48);

/// Contiguous slice of `ChunkDesc` indices belonging to one world layer.
#[derive(Clone, Copy, Debug, Default)]
pub struct LayerChunkSpan {
    pub first_desc: u32,
    pub desc_count: u32,
}

/// Contiguous slice of priority-sorted `LabelDesc` indices dispatched as one collision tier.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LabelTierRange {
    pub start: u32,
    pub count: u32,
}

/// All 6 world polygon layers in fixed pack order.
#[repr(usize)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorldPolyKind {
    MapOcean = 0,
    Landmass = 1,
    Lakes = 2,
    Polities = 3,
    RiverWater = 4,
    RiverBars = 5,
}

/// All 6 world line layers in fixed pack order.
#[repr(usize)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorldLineKind {
    Coastlines = 0,
    Borders = 1,
    MapFrame = 2,
    Rivers = 3,
    Routes = 4,
    Rails = 5,
}

/// Packed combined world polygon & line buffers plus per-chunk `ChunkDesc` tables.
pub struct PackedWorldGeometry {
    pub poly_verts: Vec<f32>,
    pub poly_indices: Vec<u32>,
    pub poly_descs: Vec<ChunkDesc>,
    pub poly_chunk_ids: Vec<u32>,
    pub poly_spans: [LayerChunkSpan; 6],
    pub line_segs: Vec<f32>,
    pub line_descs: Vec<ChunkDesc>,
    pub line_chunk_ids: Vec<u32>,
    pub line_spans: [LayerChunkSpan; 6],
}

fn append_poly_layer(
    layer: &ChunkedPolyLayer,
    chunks: &[WorldChunkMeta],
    min_zoom: f32,
    out_verts: &mut Vec<f32>,
    out_indices: &mut Vec<u32>,
    out_descs: &mut Vec<ChunkDesc>,
    out_cids: &mut Vec<u32>,
) -> LayerChunkSpan {
    let first_desc = out_descs.len() as u32;
    let base_vertex = (out_verts.len() / 6) as u32;
    let base_index = out_indices.len() as u32;
    out_verts.extend_from_slice(&layer.vertices);
    out_indices.extend_from_slice(&layer.indices);
    for r in &layer.ranges {
        let c = &chunks[r.chunk_index as usize];
        out_descs.push(ChunkDesc {
            aabb: [c.min_nx, c.min_ny, c.max_nx, c.max_ny],
            zoom_and_inst: [min_zoom, 99.0, 1.0, 0.0],
            draw_args: [r.count, base_index + r.first, base_vertex, 0],
        });
        out_cids.push(r.chunk_index);
    }
    LayerChunkSpan { first_desc, desc_count: out_descs.len() as u32 - first_desc }
}

fn append_line_layer(
    layer: &ChunkedLineLayer,
    chunks: &[WorldChunkMeta],
    min_zoom: f32,
    out_segs: &mut Vec<f32>,
    out_descs: &mut Vec<ChunkDesc>,
    out_cids: &mut Vec<u32>,
) -> LayerChunkSpan {
    let first_desc = out_descs.len() as u32;
    let base_seg = (out_segs.len() / 16) as u32;
    out_segs.extend_from_slice(&layer.segments);
    for r in &layer.ranges {
        let c = &chunks[r.chunk_index as usize];
        out_descs.push(ChunkDesc {
            aabb: [c.min_nx, c.min_ny, c.max_nx, c.max_ny],
            zoom_and_inst: [min_zoom, 99.0, 1.0, 0.0],
            draw_args: [r.count * 6, (base_seg + r.first) * 6, 0, 0],
        });
        out_cids.push(r.chunk_index);
    }
    LayerChunkSpan { first_desc, desc_count: out_descs.len() as u32 - first_desc }
}

/// Packs all 6 world polygon layers into 1 combined VB+IB and all 6 world line layers into 1
/// combined 64 B/seg storage buffer alongside per-chunk `ChunkDesc` arrays for `cs_cull_chunks`.
pub fn pack_world_geometry(scene: &WorldGpuScene) -> PackedWorldGeometry {
    let mut poly_verts = Vec::new();
    let mut poly_indices = Vec::new();
    let mut poly_descs = Vec::new();
    let mut poly_chunk_ids = Vec::new();
    let poly_layers: [(&ChunkedPolyLayer, f32); 6] = [
        (&scene.map_ocean, 0.0),
        (&scene.landmass, 0.0),
        (&scene.lakes, 0.0),
        (&scene.polities, 0.0),
        (&scene.river_water, 0.0),
        (&scene.river_bars, 6.2),
    ];
    let mut poly_spans = [LayerChunkSpan::default(); 6];
    for (i, (layer, min_z)) in poly_layers.iter().enumerate() {
        poly_spans[i] = append_poly_layer(
            layer, &scene.chunks, *min_z,
            &mut poly_verts, &mut poly_indices, &mut poly_descs, &mut poly_chunk_ids,
        );
    }

    let mut line_segs = Vec::new();
    let mut line_descs = Vec::new();
    let mut line_chunk_ids = Vec::new();
    let line_layers: [(&ChunkedLineLayer, f32); 6] = [
        (&scene.coastlines, 0.0),
        (&scene.borders, 0.0),
        (&scene.map_frame, 0.0),
        (&scene.rivers, 0.0),
        (&scene.routes, 0.0),
        (&scene.rails, 0.0),
    ];
    let mut line_spans = [LayerChunkSpan::default(); 6];
    for (i, (layer, min_z)) in line_layers.iter().enumerate() {
        line_spans[i] = append_line_layer(
            layer, &scene.chunks, *min_z,
            &mut line_segs, &mut line_descs, &mut line_chunk_ids,
        );
    }

    PackedWorldGeometry {
        poly_verts,
        poly_indices,
        poly_descs,
        poly_chunk_ids,
        poly_spans,
        line_segs,
        line_descs,
        line_chunk_ids,
        line_spans,
    }
}

/// Computes exact screen-space offset bbox `[min_off_x, min_off_y, max_off_x, max_off_y]` from
/// `WorldGpuLabels.mesh` vertices so city text sitting above its icon never collides with its own icon.
pub fn compute_tight_label_box(labels: &WorldGpuLabels, r: &GpuLabelRecord) -> [f32; 4] {
    // City rank marker icons (categories 11..=14) use a compact 6×6 px core collision box so a
    // city's text baseline (`-(half_icon + 3.6)`) never collides with its own marker dot.
    if (11..=14).contains(&r.category) {
        return [-3.0, -3.0, 3.0, 3.0];
    }
    let start = r.first_index as usize;
    let end = (start + r.index_count as usize).min(labels.mesh.indices.len());
    let (mut min_x, mut min_y, mut max_x, mut max_y) =
        (f32::INFINITY, f32::INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY);
    for &vi in &labels.mesh.indices[start..end] {
        let base = (vi as usize) * 10;
        if base + 3 < labels.mesh.vertices.len() {
            let ox = labels.mesh.vertices[base + 2];
            let oy = labels.mesh.vertices[base + 3];
            min_x = min_x.min(ox);
            min_y = min_y.min(oy);
            max_x = max_x.max(ox);
            max_y = max_y.max(oy);
        }
    }
    if min_x <= max_x && min_y <= max_y {
        [min_x, min_y, max_x, max_y]
    } else {
        [-r.half_w_px, -r.half_h_px, r.half_w_px, r.half_h_px]
    }
}

/// Packs `WorldGpuLabels` into `LabelDesc` records + contiguous priority tiers (`<= 6` tiers)
/// so higher-priority labels always win the atomic occupancy bitmask grid before lower tiers run.
pub fn pack_world_label_descs(labels: &WorldGpuLabels) -> (Vec<LabelDesc>, Vec<LabelTierRange>) {
    let mut descs = Vec::with_capacity(labels.records.len());
    for r in &labels.records {
        let box_px = compute_tight_label_box(labels, r);
        descs.push(LabelDesc {
            anchor_cat: [r.anchor_nx, r.anchor_ny, r.category as f32, r.priority],
            box_px,
            draw_args: [r.index_count, r.first_index, 0, 0],
        });
    }
    let n = descs.len() as u32;
    if n == 0 {
        return (descs, Vec::new());
    }
    // Split priority-sorted labels into up to 5 geometric-size tiers (capitals/countries first).
    let cuts = [16u32, 48, 128, 320, n];
    let mut tiers = Vec::with_capacity(5);
    let mut cur = 0u32;
    for cut in cuts {
        let end = cut.min(n);
        if end > cur {
            tiers.push(LabelTierRange { start: cur, count: end - cur });
            cur = end;
        }
    }
    (descs, tiers)
}

/// Zero-copy raw bytes for `&[ChunkDesc]`.
#[inline]
pub fn chunk_descs_as_bytes(slice: &[ChunkDesc]) -> &[u8] {
    // SAFETY: `ChunkDesc` is `#[repr(C)]` POD (`f32`/`u32`, 48 B, no padding).
    unsafe { std::slice::from_raw_parts(slice.as_ptr().cast::<u8>(), std::mem::size_of_val(slice)) }
}

/// Zero-copy raw bytes for `&[LabelDesc]`.
#[inline]
pub fn label_descs_as_bytes(slice: &[LabelDesc]) -> &[u8] {
    // SAFETY: `LabelDesc` is `#[repr(C)]` POD (`f32`/`u32`, 48 B, no padding).
    unsafe { std::slice::from_raw_parts(slice.as_ptr().cast::<u8>(), std::mem::size_of_val(slice)) }
}
