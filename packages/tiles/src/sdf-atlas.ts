import TinySDF from '@mapbox/tiny-sdf';
import potpack from 'potpack';

export const BURG_ICON_CHAR = '\uE000';
export const CAPITAL_ICON_CHAR = '\uE001';

export interface GlyphMetrics {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  width: number;
  height: number;
  glyphWidth: number;
  glyphHeight: number;
  glyphTop: number;
  glyphLeft: number;
  glyphAdvance: number;
}

export interface SdfGlyphAtlas {
  width: number;
  height: number;
  alphaTexels: Uint8Array;
  glyphs: Record<string, GlyphMetrics>;
  baseFontSize: number;
}

const DEFAULT_CHARSET =
  " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~";

function renderSyntheticFallbackGlyph(ch: string) {
  // Node/Vitest environment without HTMLCanvasElement: synthesize crisp SDF alpha stamp for deterministic unit tests
  const size = 30;
  const data = new Uint8ClampedArray(size * size);
  const isSpace = ch === ' ';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dist = Math.hypot(x - 15, y - 15);
      data[y * size + x] = isSpace ? 0 : Math.max(0, Math.min(255, Math.round(255 - dist * 14)));
    }
  }
  return {
    data,
    width: size,
    height: size,
    glyphWidth: isSpace ? 0 : 14,
    glyphHeight: isSpace ? 0 : 18,
    glyphTop: 14,
    glyphLeft: 1,
    glyphAdvance: isSpace ? 8 : 15,
  };
}

function renderAnalyticalBurgGlyph(isCapital: boolean) {
  // Analytical 28x28 SDF cartographic burg symbols:
  // Cutoff 0.75 (~191): values > 191 render in u_textColor (dark ink),
  // values in ~158..185 render in u_haloColor (ivory interior / halo), < 120 discard.
  const size = 28;
  const center = (size - 1) * 0.5;
  const data = new Uint8ClampedArray(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - center;
      const dy = y - center;
      const r = Math.hypot(dx, dy);
      let val = 0;

      if (isCapital) {
        // Capital emblem: 5-point inner star/dot + ivory separator ring + crisp outer stroke ring
        const theta = Math.atan2(dy, dx);
        const starRadius = 3.2 * (0.8 + 0.2 * Math.cos(5 * theta + Math.PI * 0.5));
        if (r <= starRadius) {
          const sd = starRadius - r;
          val = Math.min(255, Math.round(192 + sd * 40));
        } else if (r <= 5.7) {
          val = 172;
        } else if (r <= 8.5) {
          const sd = 1.4 - Math.abs(r - 7.1);
          val = Math.min(255, Math.round(191 + sd * 38));
        } else {
          val = Math.max(0, Math.round(191 - (r - 8.5) * 34));
        }
      } else {
        // Town/city burg dot: opaque ivory interior + crisp dark ink ring + subtle outer halo
        if (r <= 4.4) {
          val = 172;
        } else if (r <= 7.4) {
          const sd = 1.5 - Math.abs(r - 5.9);
          val = Math.min(255, Math.round(191 + sd * 38));
        } else {
          val = Math.max(0, Math.round(191 - (r - 7.4) * 32));
        }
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

export function buildSdfGlyphAtlas(charset: string = DEFAULT_CHARSET): SdfGlyphAtlas {
  let tinySdf: TinySDF | null = null;
  if (typeof document !== 'undefined' || typeof OffscreenCanvas !== 'undefined') {
    try {
      const candidate = new TinySDF({
        fontSize: 36,
        fontFamily: 'Georgia, serif',
        buffer: 4,
        radius: 10,
        cutoff: 0.25,
      });
      const probe = candidate.draw('M');
      if (Number.isFinite(probe.width) && Number.isFinite(probe.height) && probe.glyphWidth > 0) {
        tinySdf = candidate;
      }
    } catch {
      tinySdf = null;
    }
  }

  interface BoxItem {
    ch: string;
    w: number;
    h: number;
    x?: number;
    y?: number;
    raw: ReturnType<typeof renderSyntheticFallbackGlyph>;
  }

  const uniqueChars = Array.from(
    new Set([...Array.from(charset), BURG_ICON_CHAR, CAPITAL_ICON_CHAR]),
  );
  const boxes: BoxItem[] = uniqueChars.map((ch) => {
    let raw: ReturnType<typeof renderSyntheticFallbackGlyph>;
    if (ch === BURG_ICON_CHAR) {
      raw = renderAnalyticalBurgGlyph(false);
    } else if (ch === CAPITAL_ICON_CHAR) {
      raw = renderAnalyticalBurgGlyph(true);
    } else {
      raw = tinySdf
        ? (tinySdf.draw(ch) as ReturnType<typeof renderSyntheticFallbackGlyph>)
        : renderSyntheticFallbackGlyph(ch);
    }
    return { ch, w: raw.width + 2, h: raw.height + 2, raw };
  });

  const { w, h } = potpack(boxes);
  const width = Math.max(64, w);
  const height = Math.max(64, h);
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

  return { width, height, alphaTexels, glyphs, baseFontSize: tinySdf ? 36 : 24 };
}
