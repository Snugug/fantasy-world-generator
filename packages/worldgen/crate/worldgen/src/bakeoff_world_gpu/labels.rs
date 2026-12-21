//! Upload-once world SDF label buffer (`WorldGpuLabels`) and `GpuLabelRecord` table covering
//! all 9 world-level symbol layers (`country-labels`, `city-labels`, `province-labels`,
//! `municipality-labels`, `natural-landmarks`, `volcanoes`, `waterfall-labels`, `mines-quarries`,
//! `rural-sites`) plus shared record layout for `city-micro-labels`.
//!
//! Vertex layout matches `symbol.wgsl` (`40 B/vert = 10 f32`):
//! `[anchor_x, anchor_y, off_x, off_y, u, v, font_size, halo_width, priority, category]`.

use super::label_mesh::{sort_label_records, GlyphMeshBuilder};
use super::labels_monotonic::solve_monotonic_icon_zooms;
use super::labels_regions::{append_country_labels, append_province_and_muni_labels};
use super::labels_world::{collect_world_point_drafts, emit_point_drafts};
use crate::bakeoff_tiles::{GlyphMetricsTable, RawMesh, SliceTileCache};
use crate::loaded_world::LoadedWorld;

/// `GpuLabelRecord::symbol_kind` tag for text runs.
pub const SYMBOL_KIND_TEXT: u32 = 0;
/// `GpuLabelRecord::symbol_kind` tag for analytical SDF icon markers.
pub const SYMBOL_KIND_ICON: u32 = 1;

const PLACEMENT_COUNT_MASK: u32 = 0x0F;
const FLAG_ICON_MONOTONIC: u32 = 1 << 4;
const FEATURE_ORDER_SHIFT: u32 = 8;

/// 64-byte (`#[repr(C)]`, 4× `vec4`) GPU-aligned label collision, visibility-mask, & picking record.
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
    /// `StudioLayerId as u32` for `visibility_mask` bit filtering & `VisibleSymbolHit.source`.
    pub layer_id: u32,
    /// Domain entity ID (`polity.id`, `province.id`, `municipality.id`, `settlement.id`,
    /// `volcano.id`, `waterfall.id`, `rural_site.id`, natural-landmark index, or micro-label id).
    pub entity_id: u32,
    /// Symbol kind tag: `0 = text` (`SYMBOL_KIND_TEXT`), `1 = icon` (`SYMBOL_KIND_ICON`).
    pub symbol_kind: u32,
    /// Packed layout metadata: bits `0..4` = pre-baked placement count, bit `4` = monotonic icon
    /// flag, bits `8..32` = deterministic source feature order for equal-priority tie-breaking.
    pub _pad0: u32,
    /// Optional `f32::to_bits(total_advance_px)` for exact 4-way point text box computation.
    pub _pad1: u32,
}

/// Number of 32-bit words per packed `GpuLabelRecord` (`64 B = 16 u32`).
pub const GPU_LABEL_RECORD_WORDS: usize = 16;

impl GpuLabelRecord {
    #[inline]
    pub const fn pack_meta(placement_count: u32, icon_monotonic: bool, feature_order: u32) -> u32 {
        (placement_count & PLACEMENT_COUNT_MASK)
            | if icon_monotonic { FLAG_ICON_MONOTONIC } else { 0 }
            | ((feature_order & 0x00FF_FFFF) << FEATURE_ORDER_SHIFT)
    }

    #[inline]
    pub const fn placement_count(self) -> u32 {
        let n = self._pad0 & PLACEMENT_COUNT_MASK;
        if n == 0 { 1 } else { n }
    }

    #[inline]
    pub const fn is_monotonic(self) -> bool {
        (self._pad0 & FLAG_ICON_MONOTONIC) != 0
    }

    #[inline]
    pub const fn feature_order(self) -> u32 {
        self._pad0 >> FEATURE_ORDER_SHIFT
    }

    #[inline]
    pub fn text_advance_px(self) -> f32 {
        if self._pad1 != 0 {
            f32::from_bits(self._pad1)
        } else {
            ((self.half_w_px - 3.5).max(0.0)) * 2.0
        }
    }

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
            self.layer_id,
            self.entity_id,
            self.symbol_kind,
            self._pad0,
            self._pad1,
        ]
    }
}

/// Upload-once flat SDF glyph mesh and descending-priority collision records for all 9 world symbol layers.
#[derive(Clone, Debug, Default)]
pub struct WorldGpuLabels {
    /// Flat 40 B/vert (`10 f32`) glyph quad mesh matching `symbol.wgsl` (normalized Mercator anchors).
    pub mesh: RawMesh,
    /// Label records sorted in descending `priority` order for deterministic GPU/WASM collision.
    pub records: Vec<GpuLabelRecord>,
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
    /// Builds the upload-once world label vertex/index buffer and descending-priority collision
    /// table across all 9 world-level symbol layers with globally solved monotonic icon zooms.
    pub fn build(world: &LoadedWorld, _slice_cache: &SliceTileCache, atlas: &GlyphMetricsTable) -> Self {
        let mut builder = GlyphMeshBuilder::default();
        let (drafts, mut candidates) = collect_world_point_drafts(world);
        solve_monotonic_icon_zooms(&mut candidates);

        let est = world.state.polities.len()
            + world.state.provinces.len()
            + world.state.municipalities.len()
            + drafts.len() * 2;
        let mut records = Vec::with_capacity(est);

        append_country_labels(world, atlas, &mut builder, &mut records);
        append_province_and_muni_labels(world, atlas, &mut builder, &mut records);
        emit_point_drafts(&drafts, &candidates, atlas, &mut builder, &mut records);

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
