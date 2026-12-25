//! Core typed contracts for the rendering bake-off representative tile compiler:
//! `SliceLayerId`, `RawMesh`, `CompiledSliceTile`, and `GlyphMetricsTable`.

use crate::bakeoff_world_gpu::studio_layers::ALL_MARKER_CHARS;
pub use crate::bakeoff_world_gpu::studio_layers::{StudioLayerId, STUDIO_LAYER_COUNT};
use rustc_hash::FxHashMap;

/// Total number of vector/symbol layers in the representative bake-off slice
/// (10 polygon + 9 line + 3 symbol = 22).
pub const SLICE_LAYER_COUNT: usize = 22;

/// Number of line layers in the representative slice.
pub const LINE_LAYER_COUNT: usize = 9;

/// Number of `f32` scalars per compact clipped line segment exported for GPU compute extrusion.
pub const CLIPPED_SEGMENT_FLOATS: usize = 16;

/// Analytic SDF rank-marker codepoints (drawn by `crate::glyph_atlas`):
/// index 0 = rank 1 (hollow ring), 1 = rank 2 (solid dot), 2 = rank 3 (dot in ring), 3 = rank 4 (capital star).
pub const RANK_MARKER_CHARS: [char; 4] = ['\u{E000}', '\u{E002}', '\u{E003}', '\u{E001}'];

/// Primitive family of a [`SliceLayerId`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum LayerKind {
    Polygon,
    Line,
    Symbol,
}

/// Strongly-typed identifier for every vector and symbol layer in the representative bake-off slice.
#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SliceLayerId {
    // Polygons (6 f32/vert = 24 B: [x, y, fid, cat, scalar_a, scalar_b])
    MapOcean = 0,
    Landmass = 1,
    Polities = 2,
    Lakes = 3,
    RiverWater = 4,
    RiverBars = 5,
    CityGround = 6,
    CityRailGround = 7,
    CityWater = 8,
    CityBuildings = 9,
    // Lines (10 f32/vert = 40 B: [x, y, ex, ey, dist_along, side, fid, cat, scalar_a, scalar_b])
    Rivers = 10,
    Borders = 11,
    Coastlines = 12,
    MapFrame = 13,
    Routes = 14,
    Rails = 15,
    CityStreets = 16,
    CityRailTracks = 17,
    CityWalls = 18,
    // Symbols (10 f32/vert = 40 B: [anchor_x, anchor_y, off_x, off_y, u, v, font_size, halo_width, priority, category])
    CountryLabels = 19,
    CityLabels = 20,
    CityMicroLabels = 21,
}

impl SliceLayerId {
    pub const ALL: [SliceLayerId; SLICE_LAYER_COUNT] = [
        Self::MapOcean,
        Self::Landmass,
        Self::Polities,
        Self::Lakes,
        Self::RiverWater,
        Self::RiverBars,
        Self::CityGround,
        Self::CityRailGround,
        Self::CityWater,
        Self::CityBuildings,
        Self::Rivers,
        Self::Borders,
        Self::Coastlines,
        Self::MapFrame,
        Self::Routes,
        Self::Rails,
        Self::CityStreets,
        Self::CityRailTracks,
        Self::CityWalls,
        Self::CountryLabels,
        Self::CityLabels,
        Self::CityMicroLabels,
    ];

    pub const POLYGON_LAYERS: [SliceLayerId; 10] = [
        Self::MapOcean,
        Self::Landmass,
        Self::Polities,
        Self::Lakes,
        Self::RiverWater,
        Self::RiverBars,
        Self::CityGround,
        Self::CityRailGround,
        Self::CityWater,
        Self::CityBuildings,
    ];

    pub const LINE_LAYERS: [SliceLayerId; LINE_LAYER_COUNT] = [
        Self::Rivers,
        Self::Borders,
        Self::Coastlines,
        Self::MapFrame,
        Self::Routes,
        Self::Rails,
        Self::CityStreets,
        Self::CityRailTracks,
        Self::CityWalls,
    ];

    pub const SYMBOL_LAYERS: [SliceLayerId; 3] = [
        Self::CountryLabels,
        Self::CityLabels,
        Self::CityMicroLabels,
    ];

    #[inline]
    pub const fn index(self) -> usize {
        self as usize
    }

    #[inline]
    pub const fn line_slot(self) -> Option<usize> {
        let idx = self as usize;
        if idx >= 10 && idx < 19 {
            Some(idx - 10)
        } else {
            None
        }
    }

    #[inline]
    pub const fn kind(self) -> LayerKind {
        match self as u8 {
            0..=9 => LayerKind::Polygon,
            10..=18 => LayerKind::Line,
            _ => LayerKind::Symbol,
        }
    }

    #[inline]
    pub const fn floats_per_vertex(self) -> usize {
        match self.kind() {
            LayerKind::Polygon => 6,
            LayerKind::Line | LayerKind::Symbol => 10,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::MapOcean => "map-ocean",
            Self::Landmass => "landmass",
            Self::Polities => "polities",
            Self::Lakes => "lakes",
            Self::RiverWater => "river-water",
            Self::RiverBars => "river-bars",
            Self::CityGround => "city-ground",
            Self::CityRailGround => "city-rail-ground",
            Self::CityWater => "city-water",
            Self::CityBuildings => "city-buildings",
            Self::Rivers => "rivers",
            Self::Borders => "borders",
            Self::Coastlines => "coastlines",
            Self::MapFrame => "map-frame",
            Self::Routes => "routes",
            Self::Rails => "rails",
            Self::CityStreets => "city-streets",
            Self::CityRailTracks => "city-rail-tracks",
            Self::CityWalls => "city-walls",
            Self::CountryLabels => "country-labels",
            Self::CityLabels => "city-labels",
            Self::CityMicroLabels => "city-micro-labels",
        }
    }
}

/// Interleaved `f32` vertex buffer + `u32` triangle index buffer ready for direct GPU upload.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RawMesh {
    pub vertices: Vec<f32>,
    pub indices: Vec<u32>,
}

impl RawMesh {
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.indices.is_empty()
    }

    #[inline]
    pub fn vertex_count(&self, floats_per_vertex: usize) -> usize {
        self.vertices.len() / floats_per_vertex
    }

    #[inline]
    pub fn triangle_count(&self) -> usize {
        self.indices.len() / 3
    }
}

/// Complete compiled representative tile (260×260 RGBA32F terrain + all 22 typed vector/symbol meshes).
#[derive(Clone, Debug)]
pub struct CompiledSliceTile {
    pub z: u32,
    pub x: u32,
    pub y: u32,
    pub terrain_rgba32f: Vec<f32>,
    pub meshes: [RawMesh; SLICE_LAYER_COUNT],
}

impl CompiledSliceTile {
    #[inline]
    pub fn mesh(&self, id: SliceLayerId) -> &RawMesh {
        &self.meshes[id.index()]
    }

    #[inline]
    pub fn mesh_mut(&mut self, id: SliceLayerId) -> &mut RawMesh {
        &mut self.meshes[id.index()]
    }
}

/// Per-codepoint SDF glyph atlas UV and layout metrics (in atlas pixels at `base_font_size`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct GlyphEntry {
    pub u0: f32,
    pub v0: f32,
    pub u1: f32,
    pub v1: f32,
    pub width: f32,
    pub height: f32,
    /// Horizontal bearing (`glyphLeft` in atlas px).
    pub xoff: f32,
    /// Vertical bearing above baseline (`glyphTop` in atlas px).
    pub yoff: f32,
    /// Horizontal cursor advance (`glyphAdvance` in atlas px).
    pub xadvance: f32,
}

/// Compact immutable SDF glyph metrics table shared across Rayon worker threads.
/// Uses an O(1) direct `[Option<GlyphEntry>; 128]` ASCII fast-path and `FxHashMap` for Unicode.
#[derive(Clone, Debug)]
pub struct GlyphMetricsTable {
    pub base_font_size: f32,
    pub atlas_pad: f32,
    ascii: [Option<GlyphEntry>; 128],
    glyphs: FxHashMap<u32, GlyphEntry>,
}

impl GlyphMetricsTable {
    fn insert_entry(ascii: &mut [Option<GlyphEntry>; 128], glyphs: &mut FxHashMap<u32, GlyphEntry>, cp: u32, e: GlyphEntry) {
        if cp < 128 {
            ascii[cp as usize] = Some(e);
        }
        glyphs.insert(cp, e);
    }

    /// Deterministic ASCII + rank-marker metrics table for unit tests without a browser Canvas.
    pub fn ascii_default() -> Self {
        let (base_font_size, atlas_pad, cols) = (48.0_f32, 12.0_f32, 16usize);
        let cell = 1.0_f32 / cols as f32;
        let mut ascii = [None; 128];
        let mut glyphs = FxHashMap::default();
        for (idx, cp) in (32u32..=126u32).enumerate() {
            let (col, row) = ((idx % cols) as f32, (idx / cols) as f32);
            let e = GlyphEntry {
                u0: col * cell, v0: row * cell, u1: (col + 0.9) * cell, v1: (row + 0.9) * cell,
                width: 48.0, height: 48.0, xoff: 2.0, yoff: 36.0, xadvance: if cp == 32 { 16.0 } else { 28.0 },
            };
            Self::insert_entry(&mut ascii, &mut glyphs, cp, e);
        }
        for (k, ch) in ALL_MARKER_CHARS.iter().enumerate() {
            let (col, row) = ((k % cols) as f32, (6 + k / cols) as f32);
            let e = GlyphEntry {
                u0: col * cell, v0: row * cell, u1: (col + 0.9) * cell, v1: (row + 0.9) * cell,
                width: 28.0, height: 28.0, xoff: 3.0, yoff: 11.0, xadvance: 24.0,
            };
            Self::insert_entry(&mut ascii, &mut glyphs, *ch as u32, e);
        }
        Self { base_font_size, atlas_pad, ascii, glyphs }
    }

    /// Unpacks a flat JS-provided `Float32Array`:
    /// `[base_font_size, atlas_pad, (codepoint, u0, v0, u1, v1, width, height, xoff, yoff, xadvance)*]`.
    pub fn from_packed_f32(data: &[f32]) -> Self {
        let base_font_size = data.first().copied().filter(|v| *v > 0.0).unwrap_or(48.0);
        let default_pad = if base_font_size >= 48.0 { 12.0 } else if base_font_size >= 36.0 { 4.0 } else { 3.0 };
        let atlas_pad = data.get(1).copied().filter(|v| v.is_finite() && *v >= 0.0).unwrap_or(default_pad);
        let mut ascii = [None; 128];
        let mut glyphs = FxHashMap::default();
        if data.len() > 2 {
            for rec in data[2..].as_chunks::<10>().0 {
                let cp = rec[0].round() as u32;
                let e = GlyphEntry {
                    u0: rec[1], v0: rec[2], u1: rec[3], v1: rec[4],
                    width: rec[5], height: rec[6], xoff: rec[7], yoff: rec[8], xadvance: rec[9],
                };
                Self::insert_entry(&mut ascii, &mut glyphs, cp, e);
            }
        }
        Self { base_font_size, atlas_pad, ascii, glyphs }
    }

    /// Packs this metrics table back into the flat `f32` representation used by `from_packed_f32`.
    pub fn to_packed_f32(&self) -> Vec<f32> {
        let mut keys: Vec<u32> = self.glyphs.keys().copied().collect();
        keys.sort_unstable();
        let mut out = Vec::with_capacity(2 + keys.len() * 10);
        out.push(self.base_font_size);
        out.push(self.atlas_pad);
        for cp in keys {
            let g = self.glyphs[&cp];
            out.extend_from_slice(&[
                cp as f32, g.u0, g.v0, g.u1, g.v1, g.width, g.height, g.xoff, g.yoff, g.xadvance,
            ]);
        }
        out
    }

    #[inline]
    pub fn get(&self, ch: char) -> Option<&GlyphEntry> {
        let cp = ch as u32;
        if cp < 128 {
            self.ascii[cp as usize].as_ref()
        } else {
            self.glyphs.get(&cp)
        }
    }
}

/// A run of text to lay out: where its first glyph starts and its baseline sits about the anchor, its
/// font size and its tracking.
#[derive(Clone, Copy)]
pub struct GlyphRun<'p> {
    pub text: &'p str,
    pub start_x: f64,
    pub baseline_y: f64,
    pub font_size: f64,
    pub tracking: f64,
}
