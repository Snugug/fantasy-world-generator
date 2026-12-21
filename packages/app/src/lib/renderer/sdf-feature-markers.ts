import { encodeMarkerSd, type RenderedSdfGlyph } from './sdf-markers.js';

export const RURAL_SITE_MARKER_CHARS: Record<40 | 41 | 42 | 43 | 44, string> = {
  40: '\uE006', // agriculture: diamond sheaf
  41: '\uE007', // orchard: trefoil canopy
  42: '\uE008', // livestock: rounded square paddock
  43: '\uE009', // mining/quarry: crossed-pick/hexagon
  44: '\uE00A', // rural industry: 6-tooth millwheel
};

export const NATURAL_MARKER_CHARS: Record<60 | 61 | 62 | 63, string> = {
  60: '\uE020', // mountain peak: crisp double-peak alpine triangle
  61: '\uE021', // forest: three-crown woodland canopy cluster
  62: '\uE022', // lake: twin cartographic water wave ribbons
  63: '\uE023', // waterfall: stepped cascade crest with falling streams and plunge mist
};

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

function sampleRuralSiteMarkerSd(category: 40 | 41 | 42 | 43 | 44, dx: number, dy: number): number {
  const r = Math.hypot(dx, dy);
  if (category === 40) return 8.2 - (Math.abs(dx) + Math.abs(dy));
  if (category === 41) {
    const c1 = 4.2 - Math.hypot(dx, dy + 3.2);
    const c2 = 3.8 - Math.hypot(dx - 3.6, dy - 0.6);
    const c3 = 3.8 - Math.hypot(dx + 3.6, dy - 0.6);
    const trunk = Math.min(1.6 - Math.abs(dx), 4.0 - Math.abs(dy - 5.0));
    return Math.max(c1, c2, c3, trunk);
  }
  if (category === 42) {
    const box = 7.4 - Math.max(Math.abs(dx), Math.abs(dy));
    const inner = Math.max(Math.abs(dx), Math.abs(dy)) - 4.4;
    return Math.max(Math.min(box, inner), 2.4 - r);
  }
  if (category === 43) {
    const u = (dx + dy) * 0.70710678;
    const v = (dx - dy) * 0.70710678;
    const bar1 = Math.min(2.1 - Math.abs(u), 8.6 - Math.abs(v));
    const bar2 = Math.min(2.1 - Math.abs(v), 8.6 - Math.abs(u));
    return Math.max(bar1, bar2);
  }
  const ang = Math.atan2(dy, dx);
  const gearR = 6.8 + 1.9 * Math.cos(ang * 6);
  return Math.min(gearR - r, r - 2.6);
}

export function renderRuralSiteMarkerGlyph(category: 40 | 41 | 42 | 43 | 44): RenderedSdfGlyph {
  const size = 28;
  const center = (size - 1) * 0.5;
  const data = new Uint8ClampedArray(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      data[y * size + x] = encodeMarkerSd(sampleRuralSiteMarkerSd(category, x - center, y - center));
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

function sampleNaturalMarkerSd(
  category: 60 | 61 | 62 | 63,
  dx: number,
  dy: number,
  waveXs: ReadonlyArray<number>,
): number {
  if (category === 60) {
    const mainPeak = sdTriangle(dx, dy, -1.5, -9.2, -10.0, 8.2, 6.2, 8.2);
    const sidePeak = sdTriangle(dx, dy, 4.8, -5.0, -0.8, 8.2, 10.2, 8.2);
    return Math.max(mainPeak, sidePeak);
  }
  if (category === 61) {
    const centerCrown = sdTriangle(dx, dy, 0, -10.2, -4.7, 5.2, 4.7, 5.2);
    const leftCrown = sdTriangle(dx, dy, -6.2, -4.6, -10.4, 6.0, -2.0, 6.0);
    const rightCrown = sdTriangle(dx, dy, 6.2, -4.6, 2.0, 6.0, 10.4, 6.0);
    const sideCrowns = Math.min(Math.max(leftCrown, rightCrown), -(centerCrown + 1.45));
    const centerTrunk = Math.min(1.55 - Math.abs(dx), 2.6 - Math.abs(dy - 7.2));
    return Math.max(centerCrown, centerTrunk, sideCrowns);
  }
  if (category === 63) {
    const crestBar = 1.45 - pointToSegDist(dx, dy, -7.8, -6.8, 7.8, -6.8);
    const dropL = 1.35 - pointToSegDist(dx, dy, -4.6, -6.4, -5.6, 3.6);
    const dropC = 1.45 - pointToSegDist(dx, dy, 0.0, -6.4, 0.0, 4.4);
    const dropR = 1.35 - pointToSegDist(dx, dy, 4.6, -6.4, 5.6, 3.6);
    let minSplashDist = Infinity;
    for (let i = 0; i < waveXs.length - 1; i++) {
      const x0 = waveXs[i]!;
      const x1 = waveXs[i + 1]!;
      const sy0 = 7.2 + 1.15 * Math.cos(x0 * 0.55);
      const sy1 = 7.2 + 1.15 * Math.cos(x1 * 0.55);
      minSplashDist = Math.min(minSplashDist, pointToSegDist(dx, dy, x0, sy0, x1, sy1));
    }
    return Math.max(crestBar, dropL, dropC, dropR, 1.45 - minSplashDist);
  }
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
  return 1.68 - minCurveDist;
}

export function renderNaturalMarkerGlyph(category: 60 | 61 | 62 | 63): RenderedSdfGlyph {
  const size = 28;
  const center = (size - 1) * 0.5;
  const data = new Uint8ClampedArray(size * size);

  const waveXs: number[] = [];
  if (category === 62 || category === 63) {
    for (let i = 0; i <= 16; i++) {
      waveXs.push(-9.2 + (18.4 * i) / 16);
    }
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      data[y * size + x] = encodeMarkerSd(
        sampleNaturalMarkerSd(category, x - center, y - center, waveXs),
      );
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
