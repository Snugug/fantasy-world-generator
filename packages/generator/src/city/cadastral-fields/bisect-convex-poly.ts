// `clipPolyOutsideWallSegment`, `sliceConvexPolyIntoStrips`, `convexPolyPerimeter`, `bisectConvexPoly`, `VoronoiParcelSeed`, `OrganicVoronoiCell` and what goes with them.
import { ensureWinding, type Pt } from '../geom-helpers.js';
import { clipPolygonHalfPlane, polygonStats } from './split-poly-against-corridor-segment.js';
import type { Prng, TradeGood } from '@fantasy-maps/core';
import { Delaunay } from 'd3-delaunay';

/**
 * Clips a convex polygon strictly onto the OUTSIDE of a wall segment (away from `centerX, centerY`)
 * so an exterior field or pasture NEVER gets sliced through by a city wall curtain.
 */
export function clipPolyOutsideWallSegment(
  poly: readonly Pt[],
  centerX: number,
  centerY: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  clearHalfW: number,
): Pt[] {
  if (poly.length < 3) return [];
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-4) return [...poly];
  const len = Math.sqrt(lenSq);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
  }
  if (
    maxX < Math.min(ax, bx) - clearHalfW ||
    minX > Math.max(ax, bx) + clearHalfW ||
    maxY < Math.min(ay, by) - clearHalfW ||
    minY > Math.max(ay, by) + clearHalfW
  ) {
    return [...poly];
  }

  const nx0 = -dy / len;
  const ny0 = dx / len;
  const centerSide = (centerX - ax) * nx0 + (centerY - ay) * ny0;
  // Outward normal points AWAY from the city center
  const outSign = centerSide >= 0 ? -1 : 1;
  const nx = nx0 * outSign;
  const ny = ny0 * outSign;

  let tMin = Infinity;
  let tMax = -Infinity;
  let minOut = Infinity;
  for (const p of poly) {
    const t = ((p[0] - ax) * dx + (p[1] - ay) * dy) / lenSq;
    if (t < tMin) tMin = t;
    if (t > tMax) tMax = t;
    const sd = (p[0] - ax) * nx + (p[1] - ay) * ny;
    if (sd < minOut) minOut = sd;
  }
  if (tMax < -0.05 || tMin > 1.05) return [...poly];
  if (minOut >= clearHalfW) return [...poly];
  return clipPolygonHalfPlane(poly, ax + nx * clearHalfW, ay + ny * clearHalfW, nx, ny);
}

/**
 * Slices an organic convex polygon into `count` parallel abutting strips/terraces oriented along
 * `angleRad`, separated by a narrow `gapM` balk/ditch/wall gap.
 */
export function sliceConvexPolyIntoStrips(
  poly: readonly Pt[],
  angleRad: number,
  count: number,
  gapM: number,
): Pt[][] {
  if (poly.length < 3 || count <= 1) return poly.length >= 3 ? [[...poly]] : [];
  const nx = -Math.sin(angleRad);
  const ny = Math.cos(angleRad);
  let uMin = Infinity;
  let uMax = -Infinity;
  for (const p of poly) {
    const u = p[0] * nx + p[1] * ny;
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
  }
  const span = uMax - uMin;
  if (span < count * (gapM + 14)) {
    const reduced = Math.max(1, Math.floor(span / (gapM + 16)));
    if (reduced <= 1) return [[...poly]];
    count = reduced;
  }

  const out: Pt[][] = [];
  const bandW = span / count;
  const halfGap = gapM * 0.5;
  for (let i = 0; i < count; i++) {
    const lo = uMin + i * bandW + (i > 0 ? halfGap : 0);
    const hi = uMin + (i + 1) * bandW - (i < count - 1 ? halfGap : 0);
    if (hi - lo < 10) continue;
    let strip = clipPolygonHalfPlane(poly, nx * lo, ny * lo, nx, ny);
    strip = clipPolygonHalfPlane(strip, nx * hi, ny * hi, -nx, -ny);
    if (strip.length >= 3 && polygonStats(strip).area >= 750) {
      out.push(strip);
    }
  }
  return out.length > 0 ? out : [[...poly]];
}

function convexPolyPerimeter(poly: readonly Pt[]): number {
  let p = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    p += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return p;
}

/**
 * Recursively bisects an organic convex polygon across its longest axis into interlocking
 * irregular sub-parcels without ever creating house-sized scraps or razor slivers.
 */
export function bisectConvexPoly(
  poly: readonly Pt[],
  depth: number,
  gapM: number,
  rng: Prng,
  minPieceAreaM2 = 1050,
  minPieceWidthM = 15,
): Pt[][] {
  if (depth <= 0 || poly.length < 3) return poly.length >= 3 ? [[...poly]] : [];
  const stats = polygonStats(poly);
  if (stats.area < minPieceAreaM2 * 2.2) return [[...poly]];

  // Find axis with maximum span across 4 candidate angles
  let bestAngle = 0;
  let bestSpan = 0;
  let bestLo = 0;
  let bestHi = 0;
  for (let k = 0; k < 4; k++) {
    const ang = (k * Math.PI) / 4;
    const ux = Math.cos(ang);
    const uy = Math.sin(ang);
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of poly) {
      const u = p[0] * ux + p[1] * uy;
      if (u < lo) lo = u;
      if (u > hi) hi = u;
    }
    if (hi - lo > bestSpan) {
      bestSpan = hi - lo;
      bestAngle = ang;
      bestLo = lo;
      bestHi = hi;
    }
  }
  if (bestSpan < gapM + minPieceWidthM * 2.2) return [[...poly]];

  const ux = Math.cos(bestAngle);
  const uy = Math.sin(bestAngle);
  const splitFrac = rng.range(0.42, 0.58);
  const mid = bestLo + bestSpan * splitFrac;
  const halfGap = gapM * 0.5;

  const left = clipPolygonHalfPlane(poly, ux * (mid - halfGap), uy * (mid - halfGap), -ux, -uy);
  const right = clipPolygonHalfPlane(poly, ux * (mid + halfGap), uy * (mid + halfGap), ux, uy);
  const isPieceValid = (p: readonly Pt[]): boolean => {
    if (p.length < 3) return false;
    const area = polygonStats(p).area;
    if (area < minPieceAreaM2) return false;
    const perim = convexPolyPerimeter(p);
    return perim > 0 && (2 * area) / perim >= minPieceWidthM * 0.65;
  };
  if (!isPieceValid(left) || !isPieceValid(right)) {
    return [[...poly]];
  }
  return [
    ...bisectConvexPoly(left, depth - 1, gapM, rng, minPieceAreaM2, minPieceWidthM),
    ...bisectConvexPoly(right, depth - 1, gapM, rng, minPieceAreaM2, minPieceWidthM),
  ];
}

export interface VoronoiParcelSeed {
  x: number;
  y: number;
  ringFrac: number; // 0 = inner edge, 1 = outer edge
  isGuard: boolean;
}

export interface OrganicVoronoiCell {
  seed: VoronoiParcelSeed;
  poly: Pt[];
}

/**
 * Generates an organic, contiguous Voronoi tessellation from parcel + guard seeds using
 * `d3-delaunay`. Only non-guard cells are returned, guaranteed convex and CCW.
 */
export function buildOrganicVoronoiCells(
  seeds: readonly VoronoiParcelSeed[],
  bounds: readonly [number, number, number, number],
): OrganicVoronoiCell[] {
  if (seeds.length < 4) return [];
  const coords = new Float64Array(seeds.length * 2);
  for (let i = 0; i < seeds.length; i++) {
    coords[i * 2] = seeds[i]!.x;
    coords[i * 2 + 1] = seeds[i]!.y;
  }
  const delaunay = new Delaunay(coords);
  const voronoi = delaunay.voronoi([bounds[0], bounds[1], bounds[2], bounds[3]]);
  const out: OrganicVoronoiCell[] = [];
  for (let i = 0; i < seeds.length; i++) {
    const seed = seeds[i]!;
    if (seed.isGuard) continue;
    const raw = voronoi.cellPolygon(i);
    if (!raw || raw.length < 4) continue;
    // cellPolygon closes the ring (last === first); strip duplicate closing point
    const pts: Pt[] = [];
    for (let k = 0; k < raw.length - 1; k++) {
      const p = raw[k]!;
      if (pts.length === 0 || Math.hypot(p[0] - pts[pts.length - 1]![0], p[1] - pts[pts.length - 1]![1]) > 0.5) {
        pts.push([p[0], p[1]]);
      }
    }
    if (pts.length >= 3) {
      out.push({ seed, poly: ensureWinding(pts, true) });
    }
  }
  return out;
}

export interface ParcelProduceInfo {
  label: string;
  form: string;
  good: TradeGood;
  isTrellis?: boolean;
}

export interface ParcelProduceContext {
  isInner?: boolean;
  nearRiver?: boolean;
  isDraftPaddock?: boolean;
}
