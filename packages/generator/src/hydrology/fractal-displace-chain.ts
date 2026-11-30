// `clamp`, `edgeJitterHash`, `isOnMapBoundary`, `roundChainCorners`, `fractalDisplaceChain`, `SYLLABLES_A` and what goes with them.
import type { Point2D } from '../spline.js';

export const SYLLABLES_A = [
  'Al',
  'Bel',
  'Cor',
  'Dan',
  'El',
  'Fae',
  'Gar',
  'Hal',
  'Is',
  'Kel',
  'Lor',
  'Mor',
  'Nar',
  'Or',
  'Pel',
  'Rhi',
  'Sil',
  'Tor',
  'Val',
  'Wyr',
];

export const SYLLABLES_B = ['uin', 'ar', 'en', 'is', 'on', 'ia', 'eth', 'or', 'an', 'ir', 'os', 'yn'];

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function edgeJitterHash(x0: number, y0: number, x1: number, y1: number, seed: number): number {
  const qx0 = Math.round(x0 * 100_000) | 0;
  const qy0 = Math.round(y0 * 100_000) | 0;
  const qx1 = Math.round(x1 * 100_000) | 0;
  const qy1 = Math.round(y1 * 100_000) | 0;
  const loX = Math.min(qx0, qx1);
  const hiX = Math.max(qx0, qx1);
  const loY = Math.min(qy0, qy1);
  const hiY = Math.max(qy0, qy1);
  let h =
    (seed ^
      Math.imul(loX ^ 0x5bd1e995, 0x9e3779b1) ^
      Math.imul(hiX ^ 0x27d4eb2d, 0x85ebca77) ^
      Math.imul(loY + 17, 0xc2b2ae35) ^
      Math.imul(hiY + 31, 0x165667b1)) >>>
    0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return (h >>> 0) / 4294967296 - 0.5;
}

export function isOnMapBoundary(
  lon: number,
  lat: number,
  minLon: number,
  minLat: number,
  maxLon: number,
  maxLat: number,
  epsLon: number,
  epsLat: number,
): boolean {
  return (
    Math.abs(lon - minLon) <= epsLon ||
    Math.abs(lon - maxLon) <= epsLon ||
    Math.abs(lat - minLat) <= epsLat ||
    Math.abs(lat - maxLat) <= epsLat
  );
}

function roundChainCorners(
  pts: ReadonlyArray<Point2D>,
  closed: boolean,
  minLon: number,
  minLat: number,
  maxLon: number,
  maxLat: number,
): Array<Point2D> {
  const n = pts.length;
  if (n < 3) return pts.map((p) => [p[0], p[1]]);

  if (closed) {
    const out: Array<Point2D> = [];
    for (let i = 0; i < n; i++) {
      const p0 = pts[i]!;
      const p1 = pts[(i + 1) % n]!;
      out.push([
        clamp(p0[0] * 0.75 + p1[0] * 0.25, minLon, maxLon),
        clamp(p0[1] * 0.75 + p1[1] * 0.25, minLat, maxLat),
      ]);
      out.push([
        clamp(p0[0] * 0.25 + p1[0] * 0.75, minLon, maxLon),
        clamp(p0[1] * 0.25 + p1[1] * 0.75, minLat, maxLat),
      ]);
    }
    return out;
  }

  // Open chain: preserve exact boundary anchor endpoints pts[0] and pts[n - 1]
  const out: Array<Point2D> = [[pts[0]![0], pts[0]![1]]];
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[i]!;
    const p1 = pts[i + 1]!;
    if (i > 0) {
      out.push([
        clamp(p0[0] * 0.75 + p1[0] * 0.25, minLon, maxLon),
        clamp(p0[1] * 0.75 + p1[1] * 0.25, minLat, maxLat),
      ]);
    }
    if (i < n - 2) {
      out.push([
        clamp(p0[0] * 0.25 + p1[0] * 0.75, minLon, maxLon),
        clamp(p0[1] * 0.25 + p1[1] * 0.75, minLat, maxLat),
      ]);
    }
  }
  out.push([pts[n - 1]![0], pts[n - 1]![1]]);
  return out;
}

export function fractalDisplaceChain(
  pts: ReadonlyArray<Point2D>,
  closed: boolean,
  seed: number,
  minLon: number,
  minLat: number,
  maxLon: number,
  maxLat: number,
): Array<Point2D> {
  // 2 passes of Chaikin corner-cutting on Voronoi coastal chains before subtle fractal + Catmull-Rom
  let cur = roundChainCorners(pts, closed, minLon, minLat, maxLon, maxLat);
  cur = roundChainCorners(cur, closed, minLon, minLat, maxLon, maxLat);
  const scales = [0.095, 0.035];

  for (let pass = 0; pass < scales.length; pass++) {
    const scale = scales[pass]!;
    const passSeed = (seed + pass * 0x9e3779b9) >>> 0;
    const next: Array<Point2D> = [];
    const segCount = closed ? cur.length : cur.length - 1;

    for (let i = 0; i < segCount; i++) {
      const p0 = cur[i]!;
      const p1 = cur[(i + 1) % cur.length]!;
      next.push(p0);

      const dx = p1[0] - p0[0];
      const dy = p1[1] - p0[1];
      const jit = edgeJitterHash(p0[0], p0[1], p1[0], p1[1], passSeed) * scale;
      const mx = clamp((p0[0] + p1[0]) * 0.5 - dy * jit, minLon, maxLon);
      const my = clamp((p0[1] + p1[1]) * 0.5 + dx * jit, minLat, maxLat);
      next.push([mx, my]);
    }

    if (!closed && cur.length > 0) {
      next.push(cur[cur.length - 1]!);
    }

    // Gentle vertex relaxation so midpoint displacement blends into smooth headlands & coves
    const relaxed: Array<Point2D> = new Array(next.length);
    for (let i = 0; i < next.length; i++) {
      if (!closed && (i === 0 || i === next.length - 1)) {
        relaxed[i] = [next[i]![0], next[i]![1]];
        continue;
      }
      const prev = next[(i - 1 + next.length) % next.length]!;
      const c = next[i]!;
      const nxt = next[(i + 1) % next.length]!;
      relaxed[i] = [
        clamp(prev[0] * 0.16 + c[0] * 0.68 + nxt[0] * 0.16, minLon, maxLon),
        clamp(prev[1] * 0.16 + c[1] * 0.68 + nxt[1] * 0.16, minLat, maxLat),
      ];
    }
    cur = relaxed;
  }

  return cur;
}
