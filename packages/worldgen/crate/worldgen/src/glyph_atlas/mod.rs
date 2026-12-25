//! The SDF glyph atlas the map's labels and marker icons are drawn from: one single-channel
//! texture holding a distance-field bitmap per character, and each character's place in it.
//!
//! Marker glyphs are drawn here from analytic shapes. Text glyphs come from the host through a
//! callback (a 2D canvas in the browser, turned into distance bytes by [`SdfEncoder`]); hosts
//! without a canvas use [`synthetic_glyph`].

mod charset;
mod feature_markers;
mod ink;
mod jsmath;
mod markers;
mod pack;
mod sdf;

use std::rc::Rc;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::bakeoff_tiles::{GlyphEntry, RANK_MARKER_CHARS};
use crate::bakeoff_world_gpu::studio_layers::{
    ALL_MARKER_CHARS, NATURAL_MARKER_CHARS, RURAL_SITE_MARKER_CHARS, VOLCANO_ACTIVE_CHAR, VOLCANO_DORMANT_CHAR,
};

pub use charset::{world_atlas_charset, ARCHITECTURAL_LABEL_EXTRA_CHARS, DEFAULT_ASCII_CHARSET};
pub use ink::{InkBox, TextExtent};
pub use markers::synthetic_glyph;
pub use pack::{pack_boxes, Packing};
pub use sdf::{SdfEncoder, SdfSpec};

/// Smallest atlas side, in texels.
const MIN_ATLAS_SIDE: usize = 64;

/// One glyph's distance-field bitmap and how it sits on the text line (in texels at the atlas's
/// base font size).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RenderedGlyph {
    /// `width * height` distance bytes, row by row from the top.
    pub data: Vec<u8>,
    pub width: usize,
    pub height: usize,
    /// Pen position to the left edge of the ink.
    pub left: i32,
    /// Baseline to the top edge of the ink.
    pub top: i32,
    /// Pen advance to the next glyph.
    pub advance: i32,
}

/// The font size and padding the atlas's text glyphs were drawn with.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AtlasScale {
    pub base_font_size: f32,
    /// Padding round each glyph's ink box, in texels.
    pub buffer: f32,
}

impl AtlasScale {
    /// The scale of [`synthetic_glyph`]s.
    pub const SYNTHETIC: Self = Self { base_font_size: 24.0, buffer: 3.0 };
}

/// A packed glyph atlas.
#[derive(Clone, Debug, PartialEq)]
pub struct GlyphAtlas {
    pub width: usize,
    pub height: usize,
    /// `width * height` distance bytes (an `R8` texture).
    pub texels: Vec<u8>,
    pub scale: AtlasScale,
    /// Every character of the atlas with its texture rectangle and line metrics, in the order
    /// the characters were asked for (markers last).
    pub glyphs: Vec<(char, GlyphEntry)>,
}

impl GlyphAtlas {
    /// The metrics as the flat list `GlyphMetricsTable::from_packed_f32` reads:
    /// `[base_font_size, buffer, (code point, u0, v0, u1, v1, width, height, left, top, advance)*]`.
    pub fn packed_metrics(&self) -> Vec<f32> {
        let mut out = Vec::with_capacity(2 + self.glyphs.len() * 10);
        out.extend([self.scale.base_font_size, self.scale.buffer]);
        for &(ch, g) in &self.glyphs {
            out.extend([ch as u32 as f32, g.u0, g.v0, g.u1, g.v1, g.width, g.height, g.xoff, g.yoff, g.xadvance]);
        }
        out
    }
}

/// The analytic glyph of marker character `ch`, or `None` for a text character.
fn marker_glyph_of(ch: char) -> Option<RenderedGlyph> {
    let index_in = |chars: &[char]| chars.iter().position(|&c| c == ch).map(|i| i as u8);
    if let Some(i) = index_in(&RANK_MARKER_CHARS) {
        Some(markers::rank_marker(i + 1))
    } else if ch == VOLCANO_ACTIVE_CHAR || ch == VOLCANO_DORMANT_CHAR {
        Some(markers::volcano_marker(ch == VOLCANO_ACTIVE_CHAR))
    } else if let Some(i) = index_in(&RURAL_SITE_MARKER_CHARS) {
        Some(feature_markers::rural_site_marker(40 + i))
    } else {
        index_in(&NATURAL_MARKER_CHARS).map(|i| feature_markers::natural_marker(60 + i))
    }
}

/// Glyphs already drawn, kept so each character is drawn once however many atlases hold it.
#[derive(Default)]
pub struct GlyphCache {
    glyphs: FxHashMap<char, Rc<RenderedGlyph>>,
}

impl GlyphCache {
    /// The glyph of `ch`: a marker's analytic glyph, or else what `draw_text` draws for it.
    pub fn glyph(&mut self, ch: char, draw_text: &mut impl FnMut(char) -> RenderedGlyph) -> Rc<RenderedGlyph> {
        let drawn = self.glyphs.entry(ch).or_insert_with(|| Rc::new(marker_glyph_of(ch).unwrap_or_else(|| draw_text(ch))));
        Rc::clone(drawn)
    }

    /// Keeps `glyph` as the glyph of `ch`.
    pub fn insert(&mut self, ch: char, glyph: RenderedGlyph) {
        self.glyphs.insert(ch, Rc::new(glyph));
    }

    /// Builds the atlas of every character of `charset` plus every marker, drawing with
    /// `draw_text` the text glyphs not drawn before. Each glyph keeps a one-texel gutter.
    pub fn build_atlas(&mut self, charset: &str, scale: AtlasScale, mut draw_text: impl FnMut(char) -> RenderedGlyph) -> GlyphAtlas {
        let mut seen = FxHashSet::default();
        let glyphs: Vec<(char, Rc<RenderedGlyph>)> = charset
            .chars()
            .chain(ALL_MARKER_CHARS)
            .filter(|&ch| seen.insert(ch))
            .map(|ch| (ch, self.glyph(ch, &mut draw_text)))
            .collect();
        let sizes: Vec<(usize, usize)> = glyphs.iter().map(|(_, g)| (g.width + 2, g.height + 2)).collect();
        let packing = pack_boxes(&sizes);
        let (width, height) = (packing.width.max(MIN_ATLAS_SIDE), packing.height.max(MIN_ATLAS_SIDE));
        let mut texels = vec![0u8; width * height];
        let mut entries = Vec::with_capacity(glyphs.len());
        for ((ch, glyph), &(x, y)) in glyphs.iter().zip(&packing.origins) {
            let (bx, by) = (x + 1, y + 1);
            for (row, src) in glyph.data.chunks_exact(glyph.width.max(1)).take(glyph.height).enumerate() {
                let at = (by + row) * width + bx;
                texels[at..at + glyph.width].copy_from_slice(src);
            }
            let share = |texel: usize, side: usize| (texel as f64 / side as f64) as f32;
            entries.push((*ch, GlyphEntry {
                u0: share(bx, width),
                v0: share(by, height),
                u1: share(bx + glyph.width, width),
                v1: share(by + glyph.height, height),
                width: glyph.width as f32,
                height: glyph.height as f32,
                xoff: glyph.left as f32,
                yoff: glyph.top as f32,
                xadvance: glyph.advance as f32,
            }));
        }
        GlyphAtlas { width, height, texels, scale, glyphs: entries }
    }
}

/// The atlas of `charset` (plus markers) with [`synthetic_glyph`]s for text: what hosts without
/// a canvas draw labels from.
pub fn synthetic_atlas(charset: &str) -> GlyphAtlas {
    GlyphCache::default().build_atlas(charset, AtlasScale::SYNTHETIC, synthetic_glyph)
}
