import TinySDF from '@mapbox/tiny-sdf';
import potpack from 'potpack';

export const RANK_MARKER_CHARS: Record<1 | 2 | 3 | 4, string> = {
  1: '\uE000', // hollow ring: other towns
  2: '\uE002', // solid dot: local seat
  3: '\uE003', // dot in ring: regional seat
  4: '\uE001', // star: capital
};
export const BURG_ICON_CHAR = RANK_MARKER_CHARS[1];
export const CAPITAL_ICON_CHAR = RANK_MARKER_CHARS[4];
export const VOLCANO_ACTIVE_CHAR = '\uE004';
export const VOLCANO_DORMANT_CHAR = '\uE005';
export const RURAL_SITE_MARKER_CHARS: Record<40 | 41 | 42 | 43 | 44, string> = {
  40: '\uE006', // agriculture: diamond sheaf
  41: '\uE007', // orchard: trefoil canopy
  42: '\uE008', // livestock: rounded square paddock
  43: '\uE009', // mining/quarry: crossed-pick/hexagon
  44: '\uE00A', // rural industry: 6-tooth millwheel
};
export const NATURAL_MARKER_CHARS: Record<60 | 61 | 62, string> = {
  60: '\uE020', // mountain peak: crisp double-peak alpine triangle
  61: '\uE021', // forest: three-crown woodland canopy cluster
  62: '\uE022', // lake: twin cartographic water wave ribbons
};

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
  /** Padding around each glyph's ink box in atlas pixels (TinySDF `buffer`). */
  buffer?: number;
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

function renderRankMarkerGlyph(rank: 1 | 2 | 3 | 4) {
  // Analytical 28x28 SDF cartographic settlement markers, one per rank:
  // Cutoff 0.75 (~191): values > 191 render in u_textColor (dark ink),
  // values in ~158..185 render in u_haloColor (ivory interior / halo), < 120 discard.
  const size = 28;
  const center = (size - 1) * 0.5;
  const data = new Uint8ClampedArray(size * size);

  // Five-point star, one point up: outer r 11, inner r 4.5.
  const starPts: Array<[number, number]> = [];
  for (let i = 0; i < 10; i++) {
    const ang = -Math.PI / 2 + (i * Math.PI) / 5;
    const rad = i % 2 === 0 ? 11 : 4.5;
    starPts.push([rad * Math.cos(ang), rad * Math.sin(ang)]);
  }
  // Signed distance to the star polygon: positive inside, negative outside.
  const starSigned = (px: number, py: number) => {
    let minD = Infinity;
    let inside = false;
    for (let i = 0, j = starPts.length - 1; i < starPts.length; j = i++) {
      const [ax, ay] = starPts[j]!;
      const [bx, by] = starPts[i]!;
      const ex = bx - ax;
      const ey = by - ay;
      const t = Math.max(0, Math.min(1, ((px - ax) * ex + (py - ay) * ey) / (ex * ex + ey * ey)));
      minD = Math.min(minD, Math.hypot(px - ax - t * ex, py - ay - t * ey));
      if (ay > py !== by > py && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) inside = !inside;
    }
    return inside ? minD : -minD;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - center;
      const dy = y - center;
      const r = Math.hypot(dx, dy);
      let val = 0;

      if (rank === 4) {
        // Solid ink star with an ivory halo ~2 px outside its edge
        const sd = starSigned(dx, dy);
        if (sd >= 0) {
          val = Math.min(255, Math.round(192 + sd * 40));
        } else if (sd >= -2) {
          val = 172;
        } else {
          val = Math.max(0, Math.round(172 - (-sd - 2) * 40));
        }
      } else if (rank === 3) {
        // Regional seat: round ink centre dot + ivory gap + crisp outer ring
        if (r <= 3.2) {
          const sd = 3.2 - r;
          val = Math.min(255, Math.round(192 + sd * 40));
        } else if (r <= 5.7) {
          val = 172;
        } else if (r <= 8.5) {
          const sd = 1.4 - Math.abs(r - 7.1);
          val = Math.min(255, Math.round(191 + sd * 38));
        } else {
          val = Math.max(0, Math.round(191 - (r - 8.5) * 34));
        }
      } else if (rank === 2) {
        // Local seat: solid ink disc with halo falloff
        if (r <= 7.6) {
          val = Math.min(255, Math.round(192 + (7.6 - r) * 40));
        } else {
          val = Math.max(0, Math.round(191 - (r - 7.6) * 32));
        }
      } else {
        // Town: opaque ivory interior + crisp dark ink ring + subtle outer halo
        if (r <= 5.0) {
          val = 172;
        } else if (r <= 8.2) {
          const sd = 1.6 - Math.abs(r - 6.6);
          val = Math.min(255, Math.round(191 + sd * 38));
        } else {
          val = Math.max(0, Math.round(191 - (r - 8.2) * 32));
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

function renderVolcanoMarkerGlyph(active: boolean) {
  // Analytical 28x28 SDF cartographic volcano peak (truncated triangle with summit crater notch)
  const size = 28;
  const center = (size - 1) * 0.5;
  const data = new Uint8ClampedArray(size * size);

  // Volcano silhouette polygon (trapezoidal volcanic cone with shallow summit crater dip)
  const pts: Array<[number, number]> = [
    [-10.2, 8.2],
    [10.2, 8.2],
    [3.6, -7.8],
    [0.0, -5.0],
    [-3.6, -7.8],
  ];
  const polySigned = (px: number, py: number) => {
    let minD = Infinity;
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [ax, ay] = pts[j]!;
      const [bx, by] = pts[i]!;
      const ex = bx - ax;
      const ey = by - ay;
      const t = Math.max(0, Math.min(1, ((px - ax) * ex + (py - ay) * ey) / (ex * ex + ey * ey)));
      minD = Math.min(minD, Math.hypot(px - ax - t * ex, py - ay - t * ey));
      if (ay > py !== by > py && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) inside = !inside;
    }
    return inside ? minD : -minD;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - center;
      const dy = y - center;
      const sd = polySigned(dx, dy);
      let val = 0;
      if (active) {
        if (sd >= 0) {
          val = Math.min(255, Math.round(194 + sd * 38));
        } else if (sd >= -2.1) {
          val = 172;
        } else {
          val = Math.max(0, Math.round(172 - (-sd - 2.1) * 38));
        }
      } else {
        // Dormant: hollow outlined volcanic cone (ivory interior, crisp dark rim, subtle outer halo)
        const rim = 1.65 - Math.abs(sd - 1.15);
        if (sd > 2.8) {
          val = 172;
        } else if (rim >= 0) {
          val = Math.min(255, Math.round(192 + rim * 38));
        } else if (sd >= -1.8) {
          val = 172;
        } else {
          val = Math.max(0, Math.round(172 - (-sd - 1.8) * 36));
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

function pointToSegDist(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const lenSq = vx * vx + vy * vy;
  const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, (wx * vx + wy * vy) / lenSq)) : 0;
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function sdTriangle(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): number {
  const d0 = pointToSegDist(px, py, ax, ay, bx, by);
  const d1 = pointToSegDist(px, py, bx, by, cx, cy);
  const d2 = pointToSegDist(px, py, cx, cy, ax, ay);
  const minDist = Math.min(d0, d1, d2);
  const c0 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const c1 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  const c2 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  const inside = (c0 >= 0 && c1 >= 0 && c2 >= 0) || (c0 <= 0 && c1 <= 0 && c2 <= 0);
  return inside ? minDist : -minDist;
}

function renderNaturalMarkerGlyph(category: 60 | 61 | 62) {
  // Analytical 28x28 SDF cartographic markers matching rural-site icon density & halo calibration.
  const size = 28;
  const center = (size - 1) * 0.5;
  const data = new Uint8ClampedArray(size * size);

  const waveXs: number[] = [];
  if (category === 62) {
    for (let i = 0; i <= 16; i++) {
      waveXs.push(-9.2 + (18.4 * i) / 16);
    }
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - center;
      const dy = y - center;
      let sd = -10;

      if (category === 60) {
        // Mountain peak: bold double-summit alpine silhouette
        const mainPeak = sdTriangle(dx, dy, -1.5, -9.2, -10.0, 8.2, 6.2, 8.2);
        const sidePeak = sdTriangle(dx, dy, 4.8, -5.0, -0.8, 8.2, 10.2, 8.2);
        sd = Math.max(mainPeak, sidePeak);
      } else if (category === 61) {
        // Forest: tall center conifer in front of flanking left/right pines separated by a crisp halo gap
        const centerCrown = sdTriangle(dx, dy, 0, -10.2, -4.7, 5.2, 4.7, 5.2);
        const leftCrown = sdTriangle(dx, dy, -6.2, -4.6, -10.4, 6.0, -2.0, 6.0);
        const rightCrown = sdTriangle(dx, dy, 6.2, -4.6, 2.0, 6.0, 10.4, 6.0);
        const sideCrowns = Math.min(Math.max(leftCrown, rightCrown), -(centerCrown + 1.45));
        const centerTrunk = Math.min(1.55 - Math.abs(dx), 2.6 - Math.abs(dy - 7.2));
        sd = Math.max(centerCrown, centerTrunk, sideCrowns);
      } else {
        // Lake: twin horizontal cartographic water-wave ribbons
        let minCurveDist = Infinity;
        for (let i = 0; i < waveXs.length - 1; i++) {
          const x0 = waveXs[i]!;
          const x1 = waveXs[i + 1]!;
          const wy0 = 1.65 * Math.sin(x0 * 0.56);
          const wy1 = 1.65 * Math.sin(x1 * 0.56);
          minCurveDist = Math.min(
            minCurveDist,
            pointToSegDist(dx, dy, x0, wy0 - 3.25, x1, wy1 - 3.25),
            pointToSegDist(dx, dy, x0, wy0 + 3.25, x1, wy1 + 3.25),
          );
        }
        sd = 1.68 - minCurveDist;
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

type RawGlyph = ReturnType<typeof renderSyntheticFallbackGlyph>;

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

export function buildSdfGlyphAtlas(charset: string = DEFAULT_CHARSET): SdfGlyphAtlas {
  const tinySdf = getSharedTinySdf();

  interface BoxItem {
    ch: string;
    w: number;
    h: number;
    x?: number;
    y?: number;
    raw: RawGlyph;
  }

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
  const boxes: BoxItem[] = uniqueChars.map((ch) => {
    const cacheKey = `${tinySdf ? 'sdf' : 'syn'}:${ch}`;
    let raw = renderedGlyphCache.get(cacheKey);
    if (!raw) {
      const rank = ([1, 2, 3, 4] as const).find((k) => RANK_MARKER_CHARS[k] === ch);
      const ruralCat = ([40, 41, 42, 43, 44] as const).find(
        (k) => RURAL_SITE_MARKER_CHARS[k] === ch,
      );
      const naturalCat = ([60, 61, 62] as const).find(
        (k) => NATURAL_MARKER_CHARS[k] === ch,
      );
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

  return {
    width,
    height,
    alphaTexels,
    glyphs,
    baseFontSize: tinySdf ? ATLAS_FONT_SIZE : 24,
    buffer: tinySdf ? ATLAS_BUFFER : 3,
  };
}
