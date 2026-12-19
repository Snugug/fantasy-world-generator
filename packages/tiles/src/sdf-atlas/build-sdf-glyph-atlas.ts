// `renderRuralSiteMarkerGlyph`, `RawGlyph`, `sharedTinySdf`, `renderedGlyphCache`, `getSharedTinySdf`, `buildSdfGlyphAtlas` and what goes with them.
import { ARCHITECTURAL_LABEL_EXTRA_CHARS } from '@fantasy-maps/core';
import { NATURAL_MARKER_CHARS, renderNaturalMarkerGlyph } from './render-natural-marker-glyph.js';
import {
  DEFAULT_CHARSET,
  type GlyphMetrics,
  RANK_MARKER_CHARS,
  renderRankMarkerGlyph,
  renderSyntheticFallbackGlyph,
  renderVolcanoMarkerGlyph,
  RURAL_SITE_MARKER_CHARS,
  type SdfGlyphAtlas,
  VOLCANO_ACTIVE_CHAR,
  VOLCANO_DORMANT_CHAR,
} from './render-rank-marker-glyph.js';
import TinySDF from '@mapbox/tiny-sdf';
import potpack from 'potpack';

function renderRuralSiteMarkerGlyph(category: 40 | 41 | 42 | 43 | 44) {
  // Analytical 28x28 SDF cartographic markers for countryside agriculture, orchards, pastures, mines & industry.
  const size = 28;
  const center = (size - 1) * 0.5;
  const data = new Uint8ClampedArray(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - center;
      const dy = y - center;
      const r = Math.hypot(dx, dy);
      let sd = -10;

      if (category === 40) {
        // Agriculture: crisp rotated diamond (wheat/field symbol)
        sd = 8.2 - (Math.abs(dx) + Math.abs(dy));
      } else if (category === 41) {
        // Orchard: trefoil tree crown + short trunk
        const c1 = 4.2 - Math.hypot(dx, dy + 3.2);
        const c2 = 3.8 - Math.hypot(dx - 3.6, dy - 0.6);
        const c3 = 3.8 - Math.hypot(dx + 3.6, dy - 0.6);
        const trunk = Math.min(1.6 - Math.abs(dx), 4.0 - Math.abs(dy - 5.0));
        sd = Math.max(c1, c2, c3, trunk);
      } else if (category === 42) {
        // Livestock: rounded square paddock frame with solid core dot
        const box = 7.4 - Math.max(Math.abs(dx), Math.abs(dy));
        const inner = Math.max(Math.abs(dx), Math.abs(dy)) - 4.4;
        const ring = Math.min(box, inner);
        const dot = 2.4 - r;
        sd = Math.max(ring, dot);
      } else if (category === 43) {
        // Mining / quarry / saltworks: crisp X-crossed bars (crossed picks)
        const u = (dx + dy) * 0.70710678;
        const v = (dx - dy) * 0.70710678;
        const bar1 = Math.min(2.1 - Math.abs(u), 8.6 - Math.abs(v));
        const bar2 = Math.min(2.1 - Math.abs(v), 8.6 - Math.abs(u));
        sd = Math.max(bar1, bar2);
      } else {
        // Rural industry (mills, smelters, kilns, tanneries): 6-spoke millwheel/gear
        const ang = Math.atan2(dy, dx);
        const gearR = 6.8 + 1.9 * Math.cos(ang * 6);
        const outer = gearR - r;
        const hole = r - 2.6;
        sd = Math.min(outer, hole);
      }

      let val = 0;
      if (sd >= 0) {
        val = Math.min(255, Math.round(194 + sd * 38));
      } else if (sd >= -2.1) {
        val = 172;
      } else {
        val = Math.max(0, Math.round(172 - (-sd - 2.1) * 38));
      }
      data[y * size + x] = val;
    }
  }

  return {
    data,
    width: size,
    height: size,
    glyphWidth: 22,
    glyphHeight: 22,
    glyphTop: 11,
    glyphLeft: 3,
    glyphAdvance: 24,
  };
}

const ATLAS_FONT_SIZE = 48;

const ATLAS_BUFFER = 12;

const ATLAS_FONT_FAMILY =
  "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

export type RawGlyph = ReturnType<typeof renderSyntheticFallbackGlyph>;

let sharedTinySdf: TinySDF | null | undefined;

const renderedGlyphCache = new Map<string, RawGlyph>();

function getSharedTinySdf(): TinySDF | null {
  if (sharedTinySdf !== undefined) return sharedTinySdf;
  sharedTinySdf = null;
  if (typeof document !== 'undefined' || typeof OffscreenCanvas !== 'undefined') {
    try {
      const candidate = new TinySDF({
        fontSize: ATLAS_FONT_SIZE,
        fontFamily: ATLAS_FONT_FAMILY,
        fontWeight: '600',
        buffer: ATLAS_BUFFER,
        radius: 12,
        cutoff: 0.25,
      });
      const probe = candidate.draw('M');
      if (Number.isFinite(probe.width) && Number.isFinite(probe.height) && probe.glyphWidth > 0) {
        sharedTinySdf = candidate;
        renderedGlyphCache.set('sdf:M', {
          ...(probe as RawGlyph),
          data: new Uint8ClampedArray(probe.data),
        });
      }
    } catch {
      sharedTinySdf = null;
    }
  }
  return sharedTinySdf;
}

let defaultGlyphsWarmed = false;

/**
 * Pre-renders the base ASCII + accented + cartographic marker glyphs into `renderedGlyphCache`
 * once per worker. Safe to invoke during otherwise-idle cold-start windows (e.g. while awaiting
 * Rayon thread-pool boot) so `buildSdfGlyphAtlas` during `tile-pipeline` only packs cached glyphs.
 */
export function prewarmDefaultSdfGlyphs(): void {
  if (defaultGlyphsWarmed) return;
  defaultGlyphsWarmed = true;
  if (!getSharedTinySdf()) return;
  buildSdfGlyphAtlas(DEFAULT_CHARSET + ARCHITECTURAL_LABEL_EXTRA_CHARS);
}

interface GlyphPackBox {
  ch: string;
  w: number;
  h: number;
  x?: number;
  y?: number;
  raw: RawGlyph;
}

function resolveOrRenderGlyph(ch: string, tinySdf: TinySDF | null): RawGlyph {
  const cacheKey = `${tinySdf ? 'sdf' : 'syn'}:${ch}`;
  const cached = renderedGlyphCache.get(cacheKey);
  if (cached) return cached;

  const rank = ([1, 2, 3, 4] as const).find((k) => RANK_MARKER_CHARS[k] === ch);
  const ruralCat = ([40, 41, 42, 43, 44] as const).find((k) => RURAL_SITE_MARKER_CHARS[k] === ch);
  const naturalCat = ([60, 61, 62, 63] as const).find((k) => NATURAL_MARKER_CHARS[k] === ch);

  let raw: RawGlyph;
  if (rank) {
    raw = renderRankMarkerGlyph(rank);
  } else if (ch === VOLCANO_ACTIVE_CHAR) {
    raw = renderVolcanoMarkerGlyph(true);
  } else if (ch === VOLCANO_DORMANT_CHAR) {
    raw = renderVolcanoMarkerGlyph(false);
  } else if (ruralCat) {
    raw = renderRuralSiteMarkerGlyph(ruralCat);
  } else if (naturalCat) {
    raw = renderNaturalMarkerGlyph(naturalCat);
  } else if (tinySdf) {
    const drawn = tinySdf.draw(ch) as RawGlyph;
    // Clone data because TinySDF may reuse or expose a slice of an internal buffer
    raw = { ...drawn, data: new Uint8ClampedArray(drawn.data) };
  } else {
    raw = renderSyntheticFallbackGlyph(ch);
  }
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

export function buildSdfGlyphAtlas(charset: string = DEFAULT_CHARSET): SdfGlyphAtlas {
  const tinySdf = getSharedTinySdf();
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
    const raw = resolveOrRenderGlyph(ch, tinySdf);
    return { ch, w: raw.width + 2, h: raw.height + 2, raw };
  });

  const { w, h } = potpack(boxes);
  const width = Math.max(64, w);
  const height = Math.max(64, h);
  const { alphaTexels, glyphs } = blitPackedGlyphBoxes(boxes, width, height);

  return {
    width,
    height,
    alphaTexels,
    glyphs,
    baseFontSize: tinySdf ? ATLAS_FONT_SIZE : 24,
    buffer: tinySdf ? ATLAS_BUFFER : 3,
  };
}
