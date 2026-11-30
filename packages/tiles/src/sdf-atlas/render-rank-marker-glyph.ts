// `GlyphMetrics`, `SdfGlyphAtlas`, `renderSyntheticFallbackGlyph`, `renderRankMarkerGlyph`, `renderVolcanoMarkerGlyph`, `RANK_MARKER_CHARS` and what goes with them.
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

export const DEFAULT_CHARSET =
  " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~";

export function renderSyntheticFallbackGlyph(ch: string) {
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

export function renderRankMarkerGlyph(rank: 1 | 2 | 3 | 4) {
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

export function renderVolcanoMarkerGlyph(active: boolean) {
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
