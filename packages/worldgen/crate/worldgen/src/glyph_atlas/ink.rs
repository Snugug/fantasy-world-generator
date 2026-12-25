//! From a canvas's measurement of a character to the whole-pixel box its ink is drawn in.

use super::jsmath::round_half_up;

/// What a 2D canvas measures for a string drawn at the pen position on an alphabetic baseline
/// (`TextMetrics`), in pixels.
#[derive(Clone, Copy, Debug)]
pub struct TextExtent {
    /// Ink reach left of the pen (`actualBoundingBoxLeft`; negative when the ink starts right of it).
    pub left: f64,
    /// Ink reach right of the pen (`actualBoundingBoxRight`).
    pub right: f64,
    /// Ink reach above the baseline (`actualBoundingBoxAscent`).
    pub ascent: f64,
    /// Ink reach below the baseline (`actualBoundingBoxDescent`).
    pub descent: f64,
    /// Pen advance (`width`).
    pub advance: f64,
}

/// The whole-pixel box holding a glyph's ink, and its place on the text line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct InkBox {
    /// Pen position to the box's left edge.
    pub left: i32,
    /// Baseline to the box's top edge.
    pub top: i32,
    pub width: usize,
    pub height: usize,
    /// Pen advance, to the nearest pixel.
    pub advance: i32,
}

impl InkBox {
    /// The box round `extent`'s ink, grown outward to whole pixels and at most `max_side` on a side.
    pub fn of(extent: &TextExtent, max_side: usize) -> Self {
        let left = (-extent.left).floor();
        let top = extent.ascent.ceil();
        let side = |span: f64| span.clamp(0.0, max_side as f64) as usize;
        Self {
            left: left as i32,
            top: top as i32,
            width: side(extent.right.ceil() - left),
            height: side(top + extent.descent.ceil()),
            advance: round_half_up(extent.advance) as i32,
        }
    }

    /// True when the character leaves no ink (a space).
    pub fn is_empty(&self) -> bool {
        self.width == 0 || self.height == 0
    }
}
