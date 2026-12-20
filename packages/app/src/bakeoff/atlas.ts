import { ARCHITECTURAL_LABEL_EXTRA_CHARS } from '@fantasy-maps/core';
import { buildSdfGlyphAtlas, type SdfGlyphAtlas } from '@fantasy-maps/tiles';

/** Canonical printable ASCII character set matching `packages/tiles` `DEFAULT_CHARSET`. */
export const DEFAULT_ASCII_CHARSET =
  " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~";

/**
 * Builds the canonical SDF glyph atlas shared across all pure-Rust contenders (A, B, C, D)
 * using the exact ASCII + accented architectural-label + cartographic marker charset as Baseline.
 */
export function buildBakeoffGlyphAtlas(extraChars = ''): SdfGlyphAtlas {
  return buildSdfGlyphAtlas(DEFAULT_ASCII_CHARSET + ARCHITECTURAL_LABEL_EXTRA_CHARS + extraChars);
}

/**
 * Packs `SdfGlyphAtlas` metrics into the flat `Float32Array` consumed by Rust's
 * `GlyphMetricsTable::from_packed_f32` without per-glyph temporary array allocations:
 * `[baseFontSize, buffer, codePoint, u0, v0, u1, v1, width, height, glyphLeft, glyphTop, glyphAdvance, ...]`.
 */
export function packBakeoffGlyphMetrics(atlas: SdfGlyphAtlas): Float32Array {
  const glyphs = atlas.glyphs;
  const keys = Object.keys(glyphs);
  const out = new Float32Array(2 + keys.length * 10);
  out[0] = atlas.baseFontSize;
  out[1] = atlas.buffer ?? (atlas.baseFontSize >= 48 ? 12 : atlas.baseFontSize >= 36 ? 4 : 3);
  let off = 2;
  for (let i = 0; i < keys.length; i++) {
    const ch = keys[i]!;
    const g = glyphs[ch]!;
    out[off] = ch.codePointAt(0) ?? 0;
    out[off + 1] = g.u0;
    out[off + 2] = g.v0;
    out[off + 3] = g.u1;
    out[off + 4] = g.v1;
    out[off + 5] = g.width;
    out[off + 6] = g.height;
    out[off + 7] = g.glyphLeft;
    out[off + 8] = g.glyphTop;
    out[off + 9] = g.glyphAdvance;
    off += 10;
  }
  return out;
}
