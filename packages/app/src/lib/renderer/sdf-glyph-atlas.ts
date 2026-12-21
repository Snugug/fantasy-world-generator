import { ARCHITECTURAL_LABEL_EXTRA_CHARS, type WorldState } from '@fantasy-maps/core';
import { CanvasSdfRenderer, packGlyphBoxes } from './sdf-canvas.js';
import {
  NATURAL_MARKER_CHARS,
  renderNaturalMarkerGlyph,
  renderRuralSiteMarkerGlyph,
  RURAL_SITE_MARKER_CHARS,
} from './sdf-feature-markers.js';
import {
  BURG_ICON_CHAR,
  CAPITAL_ICON_CHAR,
  DEFAULT_ASCII_CHARSET,
  DEFAULT_CHARSET,
  type GlyphMetrics,
  RANK_MARKER_CHARS,
  type RenderedSdfGlyph,
  renderRankMarkerGlyph,
  renderSyntheticFallbackGlyph,
  renderVolcanoMarkerGlyph,
  type SdfGlyphAtlas,
  VOLCANO_ACTIVE_CHAR,
  VOLCANO_DORMANT_CHAR,
} from './sdf-markers.js';

export {
  BURG_ICON_CHAR,
  CAPITAL_ICON_CHAR,
  DEFAULT_ASCII_CHARSET,
  DEFAULT_CHARSET,
  NATURAL_MARKER_CHARS,
  RANK_MARKER_CHARS,
  RURAL_SITE_MARKER_CHARS,
  VOLCANO_ACTIVE_CHAR,
  VOLCANO_DORMANT_CHAR,
};
export type { GlyphMetrics, RenderedSdfGlyph, SdfGlyphAtlas };

const ATLAS_FONT_SIZE = 48;
const ATLAS_BUFFER = 12;
const ATLAS_FONT_FAMILY =
  "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

let sharedSdfRenderer: CanvasSdfRenderer | null | undefined;
const renderedGlyphCache = new Map<string, RenderedSdfGlyph>();

function getSharedSdfRenderer(): CanvasSdfRenderer | null {
  if (sharedSdfRenderer !== undefined) return sharedSdfRenderer;
  sharedSdfRenderer = null;
  if (typeof document !== 'undefined' || typeof OffscreenCanvas !== 'undefined') {
    try {
      const candidate = new CanvasSdfRenderer({
        fontSize: ATLAS_FONT_SIZE,
        fontFamily: ATLAS_FONT_FAMILY,
        fontWeight: '600',
        buffer: ATLAS_BUFFER,
        radius: 12,
        cutoff: 0.25,
      });
      const probe = candidate.draw('M');
      if (Number.isFinite(probe.width) && Number.isFinite(probe.height) && probe.glyphWidth > 0) {
        sharedSdfRenderer = candidate;
        renderedGlyphCache.set('sdf:M', probe);
      }
    } catch {
      sharedSdfRenderer = null;
    }
  }
  return sharedSdfRenderer;
}

let defaultGlyphsWarmed = false;

/**
 * Pre-renders the base ASCII + accented + cartographic marker glyphs into the glyph cache once per
 * worker so subsequent `buildSdfGlyphAtlas` calls only pack cached glyphs.
 */
export function prewarmDefaultSdfGlyphs(): void {
  if (defaultGlyphsWarmed) return;
  defaultGlyphsWarmed = true;
  if (!getSharedSdfRenderer()) return;
  buildSdfGlyphAtlas(DEFAULT_ASCII_CHARSET + ARCHITECTURAL_LABEL_EXTRA_CHARS);
}

interface GlyphPackBox {
  ch: string;
  w: number;
  h: number;
  x?: number;
  y?: number;
  raw: RenderedSdfGlyph;
}

function resolveOrRenderGlyph(ch: string, sdfRenderer: CanvasSdfRenderer | null): RenderedSdfGlyph {
  const cacheKey = `${sdfRenderer ? 'sdf' : 'syn'}:${ch}`;
  const cached = renderedGlyphCache.get(cacheKey);
  if (cached) return cached;

  const rank = ([1, 2, 3, 4] as const).find((k) => RANK_MARKER_CHARS[k] === ch);
  const ruralCat = ([40, 41, 42, 43, 44] as const).find((k) => RURAL_SITE_MARKER_CHARS[k] === ch);
  const naturalCat = ([60, 61, 62, 63] as const).find((k) => NATURAL_MARKER_CHARS[k] === ch);

  let raw: RenderedSdfGlyph;
  if (rank) raw = renderRankMarkerGlyph(rank);
  else if (ch === VOLCANO_ACTIVE_CHAR) raw = renderVolcanoMarkerGlyph(true);
  else if (ch === VOLCANO_DORMANT_CHAR) raw = renderVolcanoMarkerGlyph(false);
  else if (ruralCat) raw = renderRuralSiteMarkerGlyph(ruralCat);
  else if (naturalCat) raw = renderNaturalMarkerGlyph(naturalCat);
  else if (sdfRenderer) raw = sdfRenderer.draw(ch);
  else raw = renderSyntheticFallbackGlyph(ch);

  renderedGlyphCache.set(cacheKey, raw);
  return raw;
}

function blitPackedGlyphBoxes(
  boxes: ReadonlyArray<GlyphPackBox>,
  width: number,
  height: number,
): { alphaTexels: Uint8Array; glyphs: Record<string, GlyphMetrics> } {
  const alphaTexels = new Uint8Array(width * height);
  const glyphs: Record<string, GlyphMetrics> = {};
  for (const box of boxes) {
    const bx = (box.x ?? 0) + 1;
    const by = (box.y ?? 0) + 1;
    const { raw } = box;
    for (let row = 0; row < raw.height; row++) {
      const srcStart = row * raw.width;
      const dstStart = (by + row) * width + bx;
      alphaTexels.set(raw.data.subarray(srcStart, srcStart + raw.width), dstStart);
    }
    glyphs[box.ch] = {
      u0: bx / width,
      v0: by / height,
      u1: (bx + raw.width) / width,
      v1: (by + raw.height) / height,
      width: raw.width,
      height: raw.height,
      glyphWidth: raw.glyphWidth,
      glyphHeight: raw.glyphHeight,
      glyphTop: raw.glyphTop,
      glyphLeft: raw.glyphLeft,
      glyphAdvance: raw.glyphAdvance,
    };
  }
  return { alphaTexels, glyphs };
}

export function buildSdfGlyphAtlas(charset: string = DEFAULT_ASCII_CHARSET): SdfGlyphAtlas {
  const sdfRenderer = getSharedSdfRenderer();
  const uniqueChars = Array.from(
    new Set([
      ...Array.from(charset),
      ...Object.values(RANK_MARKER_CHARS),
      VOLCANO_ACTIVE_CHAR,
      VOLCANO_DORMANT_CHAR,
      ...Object.values(RURAL_SITE_MARKER_CHARS),
      ...Object.values(NATURAL_MARKER_CHARS),
    ]),
  );
  const boxes: GlyphPackBox[] = uniqueChars.map((ch) => {
    const raw = resolveOrRenderGlyph(ch, sdfRenderer);
    return { ch, w: raw.width + 2, h: raw.height + 2, raw };
  });

  const { width: packedW, height: packedH } = packGlyphBoxes(boxes);
  const width = Math.max(64, packedW);
  const height = Math.max(64, packedH);
  const { alphaTexels, glyphs } = blitPackedGlyphBoxes(boxes, width, height);

  return {
    width,
    height,
    alphaTexels,
    glyphs,
    baseFontSize: sdfRenderer ? ATLAS_FONT_SIZE : 24,
    buffer: sdfRenderer ? ATLAS_BUFFER : 3,
  };
}

export type WorldAtlasCharsetSource = Pick<
  WorldState,
  'settlements' | 'polities' | 'provinces' | 'municipalities' | 'rivers' | 'waterfalls' | 'volcanoes' | 'ruralSites'
>;

/**
 * Returns the canonical sorted deduplicated character set needed for `state`'s SDF glyph atlas.
 * Used both to construct the atlas and as a cache key so identical charsets reuse one atlas.
 */
export function collectWorldAtlasCharset(
  state: WorldAtlasCharsetSource,
  extraChars = '',
): string {
  const raw =
    DEFAULT_ASCII_CHARSET +
    ARCHITECTURAL_LABEL_EXTRA_CHARS +
    Object.values(NATURAL_MARKER_CHARS).join('') +
    state.settlements.map((s) => s.name + s.wards.map((w) => w.name).join('')).join('') +
    state.polities.map((p) => p.name).join('') +
    (state.provinces ?? []).map((p) => p.name + p.name.toUpperCase()).join('') +
    (state.municipalities ?? []).map((m) => m.name).join('') +
    state.rivers.map((r) => r.name).join('') +
    (state.waterfalls ?? []).map((w) => w.name).join('') +
    (state.volcanoes ?? []).map((v) => v.name).join('') +
    (state.ruralSites ?? []).map((rs) => rs.name).join('') +
    extraChars;
  return Array.from(new Set(Array.from(raw))).sort().join('');
}

/**
 * Packs `SdfGlyphAtlas` metrics into the flat `Float32Array` consumed by Rust's
 * `GlyphMetricsTable::from_packed_f32`:
 * `[baseFontSize, buffer, codePoint, u0, v0, u1, v1, width, height, glyphLeft, glyphTop, glyphAdvance, ...]`.
 */
export function packGlyphMetricsForWasm(atlas: SdfGlyphAtlas): Float32Array {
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
