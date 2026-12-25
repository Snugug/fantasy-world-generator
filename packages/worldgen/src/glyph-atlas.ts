/**
 * A world's SDF glyph atlas as the app reads it. The atlas itself (glyph bitmaps, packing, the
 * texture) is built and kept in WASM; only the metrics cross to JavaScript.
 */
import type { WorldState } from '@fantasy-maps/core';
import { getWasm } from './init-wasm.js';
import { handleOf } from './tile-accel.js';

/** Where one character sits in the atlas texture and on the text line (texels at `baseFontSize`). */
export interface GlyphMetrics {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  width: number;
  height: number;
  glyphLeft: number;
  glyphTop: number;
  glyphAdvance: number;
}

/** The characters a world's labels and markers are drawn with, and how each is laid out. */
export interface GlyphAtlasMetrics {
  /** Font size, in pixels, the text glyphs were drawn at. */
  baseFontSize: number;
  /** Padding round each glyph's ink box, in atlas texels. */
  buffer: number;
  glyphs: Record<string, GlyphMetrics>;
}

const FLOATS_PER_GLYPH = 10;

/**
 * The metrics of `state`'s glyph atlas: every character of its names, the default label
 * characters and the map markers. The first call for a world builds its atlas; attaching the
 * world to the renderer uses the same one.
 */
export function worldGlyphAtlas(state: WorldState): GlyphAtlasMetrics {
  const view = handleOf(state).glyph_atlas();
  const packed = view.metrics();
  view.free();
  const glyphs: Record<string, GlyphMetrics> = {};
  for (let i = 2; i + FLOATS_PER_GLYPH <= packed.length; i += FLOATS_PER_GLYPH) {
    glyphs[String.fromCodePoint(packed[i]!)] = {
      u0: packed[i + 1]!,
      v0: packed[i + 2]!,
      u1: packed[i + 3]!,
      v1: packed[i + 4]!,
      width: packed[i + 5]!,
      height: packed[i + 6]!,
      glyphLeft: packed[i + 7]!,
      glyphTop: packed[i + 8]!,
      glyphAdvance: packed[i + 9]!,
    };
  }
  return { baseFontSize: packed[0]!, buffer: packed[1]!, glyphs };
}

/**
 * Draws the glyphs every world needs (once per worker), so a world's atlas only has to draw its
 * own extra characters. For idle time, as while the thread pool boots.
 */
export function prewarmDefaultGlyphs(): void {
  getWasm().prewarm_default_glyphs();
}
