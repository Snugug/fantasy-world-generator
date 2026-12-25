//! The browser side of the glyph atlas: text glyphs are drawn by a 2D canvas (the browser's own
//! fonts and rasteriser) and turned into distance fields; each thread keeps the glyphs it has
//! drawn. Without a working canvas (Node) text glyphs are synthetic.

use std::cell::RefCell;
use std::rc::Rc;

use fmg_worldgen::glyph_atlas::{
    synthetic_glyph, AtlasScale, GlyphAtlas, GlyphCache, InkBox, RenderedGlyph, SdfEncoder, SdfSpec, TextExtent,
    ARCHITECTURAL_LABEL_EXTRA_CHARS, DEFAULT_ASCII_CHARSET,
};
use wasm_bindgen::prelude::*;
use web_sys::{OffscreenCanvas, OffscreenCanvasRenderingContext2d};

/// Pixel size text glyphs are drawn at.
const FONT_SIZE: usize = 48;
/// Padding round each text glyph's ink box, in texels.
const BUFFER: usize = 12;
/// Side of the scratch canvas, and so of the largest glyph bitmap.
const MAX_DIM: usize = FONT_SIZE + BUFFER * 4;
const FONT: &str =
    "600 48px Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
const SDF: SdfSpec = SdfSpec { buffer: BUFFER, radius: 12.0, cutoff: 0.25 };
const CANVAS_SCALE: AtlasScale = AtlasScale { base_font_size: FONT_SIZE as f32, buffer: BUFFER as f32 };

/// Draws text glyphs on a scratch canvas.
struct CanvasGlyphs {
    ctx: OffscreenCanvasRenderingContext2d,
    encoder: SdfEncoder,
}

impl CanvasGlyphs {
    fn new() -> Result<Self, JsValue> {
        let canvas = OffscreenCanvas::new(MAX_DIM as u32, MAX_DIM as u32)?;
        let options = js_sys::Object::new();
        js_sys::Reflect::set(&options, &"willReadFrequently".into(), &JsValue::TRUE)?;
        let ctx: OffscreenCanvasRenderingContext2d = canvas
            .get_context_with_context_options("2d", &options)?
            .ok_or("no 2d canvas context")?
            .dyn_into()?;
        ctx.set_font(FONT);
        ctx.set_text_baseline("alphabetic");
        ctx.set_text_align("left");
        ctx.set_fill_style_str("#000");
        Ok(Self { ctx, encoder: SdfEncoder::new(SDF, MAX_DIM) })
    }

    /// The glyph of `ch`: its ink box measured and filled by the canvas, padded by `BUFFER`.
    fn draw(&mut self, ch: char) -> Result<RenderedGlyph, JsValue> {
        let mut utf8 = [0; 4];
        let text: &str = ch.encode_utf8(&mut utf8);
        let m = self.ctx.measure_text(text)?;
        let extent = TextExtent {
            left: m.actual_bounding_box_left(),
            right: m.actual_bounding_box_right(),
            ascent: m.actual_bounding_box_ascent(),
            descent: m.actual_bounding_box_descent(),
            advance: m.width(),
        };
        let ink = InkBox::of(&extent, MAX_DIM - 2 * BUFFER);
        if ink.is_empty() {
            return Ok(self.encoder.glyph(&ink, &[]));
        }
        let (w, h) = (ink.width as f64, ink.height as f64);
        self.ctx.clear_rect(0.0, 0.0, w, h);
        self.ctx.fill_text(text, -f64::from(ink.left), f64::from(ink.top))?;
        let rgba = self.ctx.get_image_data(0.0, 0.0, w, h)?.data();
        Ok(self.encoder.glyph(&ink, &rgba))
    }
}

/// A thread's glyph source and the glyphs it has drawn.
struct Workshop {
    /// `None` where no canvas draws text (then every text glyph is synthetic).
    canvas: Option<CanvasGlyphs>,
    cache: GlyphCache,
    prewarmed: bool,
}

impl Workshop {
    /// Takes the canvas only if it draws: an `M` with ink.
    fn new() -> Self {
        let mut cache = GlyphCache::default();
        let canvas = CanvasGlyphs::new().ok().and_then(|mut canvas| {
            let probe = canvas.draw('M').ok().filter(|m| m.width > 2 * BUFFER)?;
            cache.insert('M', probe);
            Some(canvas)
        });
        Self { canvas, cache, prewarmed: false }
    }

    fn scale(&self) -> AtlasScale {
        if self.canvas.is_some() {
            CANVAS_SCALE
        } else {
            AtlasScale::SYNTHETIC
        }
    }

    fn build(&mut self, charset: &str) -> GlyphAtlas {
        let scale = self.scale();
        let Self { canvas, cache, .. } = self;
        cache.build_atlas(charset, scale, |ch| draw_text(canvas, ch))
    }
}

/// The text glyph of `ch`; one the canvas fails on is left blank.
fn draw_text(canvas: &mut Option<CanvasGlyphs>, ch: char) -> RenderedGlyph {
    let Some(canvas) = canvas else { return synthetic_glyph(ch) };
    canvas.draw(ch).unwrap_or_else(|_| RenderedGlyph {
        data: vec![0; 4 * BUFFER * BUFFER],
        width: 2 * BUFFER,
        height: 2 * BUFFER,
        left: 0,
        top: 0,
        advance: 0,
    })
}

thread_local! {
    static WORKSHOP: RefCell<Option<Workshop>> = const { RefCell::new(None) };
}

fn with_workshop<T>(run: impl FnOnce(&mut Workshop) -> T) -> T {
    WORKSHOP.with_borrow_mut(|workshop| run(workshop.get_or_insert_with(Workshop::new)))
}

/// Builds the atlas of `charset` plus every marker on this thread.
pub fn build_atlas(charset: &str) -> GlyphAtlas {
    with_workshop(|workshop| workshop.build(charset))
}

/// Draws the glyphs every world needs (ASCII, the accented label letters, the markers) once per
/// thread, so a world's atlas only has to draw its own extra characters. Meant for idle time, as
/// while the thread pool boots. Does nothing where text glyphs are synthetic.
#[wasm_bindgen]
pub fn prewarm_default_glyphs() {
    with_workshop(|workshop| {
        if !std::mem::replace(&mut workshop.prewarmed, true) && workshop.canvas.is_some() {
            let charset = [DEFAULT_ASCII_CHARSET, ARCHITECTURAL_LABEL_EXTRA_CHARS].concat();
            workshop.build(&charset);
        }
    });
}

/// A world's glyph atlas as JavaScript reads it.
#[wasm_bindgen]
pub struct GlyphAtlasView {
    atlas: Rc<GlyphAtlas>,
}

impl GlyphAtlasView {
    pub fn new(atlas: Rc<GlyphAtlas>) -> Self {
        Self { atlas }
    }
}

#[wasm_bindgen]
impl GlyphAtlasView {
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 {
        self.atlas.width as u32
    }

    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 {
        self.atlas.height as u32
    }

    /// `width * height` distance bytes, row by row from the top.
    pub fn texels(&self) -> Vec<u8> {
        self.atlas.texels.clone()
    }

    /// `[base font size, buffer, (code point, u0, v0, u1, v1, width, height, left, top, advance)*]`.
    pub fn metrics(&self) -> Vec<f32> {
        self.atlas.packed_metrics()
    }
}
