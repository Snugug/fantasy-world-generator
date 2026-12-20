//! Upload-once world SDF label buffer (`WorldGpuLabels`) and `GpuLabelRecord` table shared by
//! Contender A's GPU compute atomic-bitmask collision pass and Contender D's fast WASM collision pass.
//!
//! Vertex layout matches `symbol.wgsl` (`40 B/vert = 10 f32`):
//! `[anchor_x, anchor_y, off_x, off_y, u, v, font_size, halo_width, priority, category]`.

use super::label_mesh::{measure_text, sort_label_records, GlyphMeshBuilder};
use crate::bakeoff_tiles::{GlyphMetricsTable, RawMesh, SliceTileCache, RANK_MARKER_CHARS};

/// 48-byte (`#[repr(C)]`, 3× `vec4`) GPU-aligned label collision & indirect-draw record.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct GpuLabelRecord {
    pub anchor_nx: f32,
    pub anchor_ny: f32,
    pub half_w_px: f32,
    pub half_h_px: f32,
    pub priority: f32,
    pub min_zoom: f32,
    pub max_zoom: f32,
    pub category: u32,
    pub first_index: u32,
    pub index_count: u32,
    pub is_ocean_pass: u32,
    pub _pad: u32,
}

/// Number of 32-bit words per packed `GpuLabelRecord`.
pub const GPU_LABEL_RECORD_WORDS: usize = 12;

impl GpuLabelRecord {
    #[inline]
    pub fn to_words(self) -> [u32; GPU_LABEL_RECORD_WORDS] {
        [
            self.anchor_nx.to_bits(),
            self.anchor_ny.to_bits(),
            self.half_w_px.to_bits(),
            self.half_h_px.to_bits(),
            self.priority.to_bits(),
            self.min_zoom.to_bits(),
            self.max_zoom.to_bits(),
            self.category,
            self.first_index,
            self.index_count,
            self.is_ocean_pass,
            self._pad,
        ]
    }
}

/// Upload-once flat SDF glyph mesh and descending-priority collision records for world labels
/// (`country_labels` + `city_labels` icons & names).
#[derive(Clone, Debug, Default)]
pub struct WorldGpuLabels {
    /// Flat 40 B/vert (`10 f32`) glyph quad mesh matching `symbol.wgsl` (normalized Mercator anchors).
    pub mesh: RawMesh,
    /// Label records sorted in descending `priority` order for deterministic GPU/WASM collision.
    pub records: Vec<GpuLabelRecord>,
}

fn append_country_records(
    cache: &SliceTileCache,
    atlas: &GlyphMetricsTable,
    builder: &mut GlyphMeshBuilder,
    records: &mut Vec<GpuLabelRecord>,
) {
    let font_size = 21.0;
    let tracking = 2.4 * (21.0 / 24.0);
    let half_h_px = (font_size * 0.65 + 5.0) as f32;
    let baseline_y = font_size * 0.34;
    for a in &cache.country_labels {
        if a.name.is_empty() {
            continue;
        }
        let adv = measure_text(&a.name, atlas, font_size, tracking);
        let anchor = [a.nx as f32, a.ny as f32];
        let params = [font_size as f32, 3.2, a.priority, 5.0];
        let (first_index, index_count) =
            builder.push_text_run(atlas, anchor, &a.name, -adv * 0.5, baseline_y, font_size, tracking, params);
        if index_count > 0 {
            records.push(GpuLabelRecord {
                anchor_nx: anchor[0],
                anchor_ny: anchor[1],
                half_w_px: (adv * 0.5 + 8.0) as f32,
                half_h_px,
                priority: a.priority,
                min_zoom: a.min_zoom as f32,
                max_zoom: 22.0,
                category: 5,
                first_index,
                index_count,
                is_ocean_pass: 0,
                _pad: 0,
            });
        }
    }
}

fn append_city_records(
    cache: &SliceTileCache,
    atlas: &GlyphMetricsTable,
    builder: &mut GlyphMeshBuilder,
    records: &mut Vec<GpuLabelRecord>,
) {
    for a in &cache.city_labels {
        if a.name.is_empty() {
            continue;
        }
        let rank = (a.category.round() as i32).clamp(1, 4) as usize;
        let (icon_size, halo, font_size) = match rank {
            4 => (14.0_f64, 3.2_f32, 19.0_f64),
            3 => (13.2, 3.0, 16.8),
            2 => (12.5, 2.7, 15.2),
            _ => (12.0, 2.6, 14.0),
        };
        let half_icon = icon_size * 0.5;
        let anchor = [a.nx as f32, a.ny as f32];

        if let Some(g) = atlas.get(RANK_MARKER_CHARS[rank - 1]) {
            let first_index = builder.indices.len() as u32;
            let h = half_icon as f32;
            let icon_prio = a.priority + if rank == 4 { 10.0 } else { 5.0 };
            let icon_cat = 10 + rank as u32;
            builder.push_quad(
                anchor[0], anchor[1], -h, -h, h, h, [g.u0, g.v0, g.u1, g.v1],
                [icon_size as f32, halo, icon_prio, icon_cat as f32],
            );
            let icon_pad = (half_icon * 0.88 + 0.5) as f32;
            records.push(GpuLabelRecord {
                anchor_nx: anchor[0], anchor_ny: anchor[1], half_w_px: icon_pad, half_h_px: icon_pad,
                priority: icon_prio, min_zoom: a.min_zoom as f32, max_zoom: 11.0,
                category: icon_cat, first_index, index_count: 6, is_ocean_pass: 0, _pad: 0,
            });
        }

        let adv = measure_text(&a.name, atlas, font_size, 0.0);
        let baseline_y = -(half_icon + 3.6);
        let params = [font_size as f32, halo, a.priority, rank as f32];
        let (first_index, index_count) =
            builder.push_text_run(atlas, anchor, &a.name, -adv * 0.5, baseline_y, font_size, 0.0, params);
        if index_count > 0 {
            records.push(GpuLabelRecord {
                anchor_nx: anchor[0], anchor_ny: anchor[1],
                half_w_px: (adv * 0.5 + 3.5) as f32, half_h_px: (font_size * 0.55 + 2.0) as f32,
                priority: a.priority, min_zoom: a.min_zoom as f32, max_zoom: 14.5,
                category: rank as u32, first_index, index_count, is_ocean_pass: 0, _pad: 0,
            });
        }
    }
}

/// Packs a slice of `GpuLabelRecord`s into flat `u32` words for direct GPU storage buffer upload.
pub fn pack_label_records_u32(records: &[GpuLabelRecord]) -> Vec<u32> {
    let mut out = Vec::with_capacity(records.len() * GPU_LABEL_RECORD_WORDS);
    for r in records {
        out.extend_from_slice(&r.to_words());
    }
    out
}

/// Packs a slice of `GpuLabelRecord`s into little-endian bytes for WebGPU `write_buffer`.
pub fn pack_label_records_bytes(records: &[GpuLabelRecord]) -> Vec<u8> {
    let mut out = Vec::with_capacity(records.len() * GPU_LABEL_RECORD_WORDS * 4);
    for r in records {
        for w in r.to_words() {
            out.extend_from_slice(&w.to_le_bytes());
        }
    }
    out
}

impl WorldGpuLabels {
    /// Builds the upload-once world label vertex/index buffer and descending-priority collision table.
    pub fn build(cache: &SliceTileCache, atlas: &GlyphMetricsTable) -> Self {
        let mut builder = GlyphMeshBuilder::default();
        let mut records = Vec::with_capacity(cache.country_labels.len() + cache.city_labels.len() * 2);
        append_country_records(cache, atlas, &mut builder, &mut records);
        append_city_records(cache, atlas, &mut builder, &mut records);
        sort_label_records(&mut records);
        Self { mesh: builder.into_raw(), records }
    }

    pub fn pack_records_u32(&self) -> Vec<u32> {
        pack_label_records_u32(&self.records)
    }

    pub fn pack_records_bytes(&self) -> Vec<u8> {
        pack_label_records_bytes(&self.records)
    }
}
