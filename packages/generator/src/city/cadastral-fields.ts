import { Delaunay } from 'd3-delaunay';
import type {
  AgrarianRegime,
  ArchitecturalStyle,
  Biome,
  CityGroundKind,
  Prng,
  TradeGood,
} from '@fantasy-maps/core';
import { distPointToSegmentSq, ensureWinding, type Pt } from './geom-helpers.js';

export interface PolyStats {
  area: number;
  cx: number;
  cy: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Computes unsigned area, centroid, and bounding box of a simple polygon. */
export function polygonStats(poly: readonly Pt[]): PolyStats {
  const n = poly.length;
  if (n < 3) {
    return { area: 0, cx: 0, cy: 0, minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  let doubleArea = 0;
  let cx = 0;
  let cy = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % n]!;
    const cross = a[0] * b[1] - b[0] * a[1];
    doubleArea += cross;
    cx += (a[0] + b[0]) * cross;
    cy += (a[1] + b[1]) * cross;
    if (a[0] < minX) minX = a[0];
    if (a[1] < minY) minY = a[1];
    if (a[0] > maxX) maxX = a[0];
    if (a[1] > maxY) maxY = a[1];
  }
  const area = Math.abs(doubleArea) * 0.5;
  if (Math.abs(doubleArea) < 1e-6) {
    let sx = 0;
    let sy = 0;
    for (const p of poly) {
      sx += p[0];
      sy += p[1];
    }
    return { area: 0, cx: sx / n, cy: sy / n, minX, minY, maxX, maxY };
  }
  return {
    area,
    cx: cx / (3 * doubleArea),
    cy: cy / (3 * doubleArea),
    minX,
    minY,
    maxX,
    maxY,
  };
}

/** Exact Sutherland–Hodgman half-plane clip: keeps `(x - px) * nx + (y - py) * ny >= 0`. */
export function clipPolygonHalfPlane(
  poly: readonly Pt[],
  px: number,
  py: number,
  nx: number,
  ny: number,
): Pt[] {
  const n = poly.length;
  if (n < 3) return [];
  const out: Pt[] = [];
  let prev = poly[n - 1]!;
  let prevDist = (prev[0] - px) * nx + (prev[1] - py) * ny;
  for (let i = 0; i < n; i++) {
    const cur = poly[i]!;
    const curDist = (cur[0] - px) * nx + (cur[1] - py) * ny;
    const prevIn = prevDist >= 0;
    const curIn = curDist >= 0;
    if (prevIn !== curIn) {
      const denom = prevDist - curDist;
      const t = Math.abs(denom) > 1e-12 ? prevDist / denom : 0.5;
      out.push([prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t]);
    }
    if (curIn) out.push(cur);
    prev = cur;
    prevDist = curDist;
  }
  return out.length >= 3 ? out : [];
}

/** Insets a CCW convex polygon by `dist` meters cleanly without self-intersections. */
export function insetConvexPoly(poly: readonly Pt[], dist: number): Pt[] {
  if (poly.length < 3 || dist <= 0) return [...poly];
  let cur: Pt[] = ensureWinding([...poly], true);
  const n = cur.length;
  const edges: Array<[Pt, Pt]> = [];
  for (let i = 0; i < n; i++) {
    edges.push([cur[i]!, cur[(i + 1) % n]!]);
  }
  for (const [a, b] of edges) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    // Inward normal for CCW polygon is (-dy / len, dx / len)
    const nx = -dy / len;
    const ny = dx / len;
    cur = clipPolygonHalfPlane(cur, a[0] + nx * dist, a[1] + ny * dist, nx, ny);
    if (cur.length < 3) return [];
  }
  return cur;
}

/** Ray-cast point-in-polygon test. */
export function pointInPoly(x: number, y: number, poly: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i]![0];
    const yi = poly[i]![1];
    const xj = poly[j]![0];
    const yj = poly[j]![1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Clips a convex parcel polygon cleanly along a linear corridor (road, river, or rail segment)
 * whenever the polygon touches or crosses the corridor's clearance envelope, keeping the side
 * on which `(seedX, seedY)` resides.
 */
export function clipPolyAgainstCorridorSegment(
  poly: readonly Pt[],
  seedX: number,
  seedY: number,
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

  // Fast AABB reject against segment + clearance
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

  // Check if any vertex or the centroid is within clearHalfW of the finite segment, or if polygon straddles it
  const nx0 = -dy / len;
  const ny0 = dx / len;
  const seedSide = (seedX - ax) * nx0 + (seedY - ay) * ny0;
  // Require the polygon's projection along the segment to overlap [0, len]
  let tMin = Infinity;
  let tMax = -Infinity;
  let minSigned = Infinity;
  let maxSigned = -Infinity;
  let nearSeg = false;
  const clearSq = clearHalfW * clearHalfW;
  for (const p of poly) {
    const t = ((p[0] - ax) * dx + (p[1] - ay) * dy) / lenSq;
    if (t < tMin) tMin = t;
    if (t > tMax) tMax = t;
    const sd = (p[0] - ax) * nx0 + (p[1] - ay) * ny0;
    if (sd < minSigned) minSigned = sd;
    if (sd > maxSigned) maxSigned = sd;
    if (distPointToSegmentSq(p[0], p[1], ax, ay, bx, by) < clearSq) {
      nearSeg = true;
    }
  }
  if (tMax < -0.05 || tMin > 1.05) return [...poly];
  const straddles = minSigned < clearHalfW && maxSigned > -clearHalfW;
  if (!nearSeg && !straddles) return [...poly];

  const sign = seedSide >= 0 ? 1 : -1;
  const nx = nx0 * sign;
  const ny = ny0 * sign;
  return clipPolygonHalfPlane(poly, ax + nx * clearHalfW, ay + ny * clearHalfW, nx, ny);
}

/**
 * Splits a convex polygon on BOTH sides of a corridor segment (road, river, rail, street, or wall)
 * with a clearance margin `clearHalfW`, preserving both abutting halves instead of dropping the
 * non-seed side into an empty void!
 */
export function splitPolyAgainstCorridorSegment(
  poly: readonly Pt[],
  ax: number,
  ay: number,
  bx: number,
  by: number,
  clearHalfW: number,
  minArea = 550,
): Pt[][] {
  if (poly.length < 3) return [];
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-4) return [[...poly]];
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
    return [[...poly]];
  }

  const nx0 = -dy / len;
  const ny0 = dx / len;
  let tMin = Infinity;
  let tMax = -Infinity;
  let minSigned = Infinity;
  let maxSigned = -Infinity;
  let nearSeg = false;
  const clearSq = clearHalfW * clearHalfW;
  for (const p of poly) {
    const t = ((p[0] - ax) * dx + (p[1] - ay) * dy) / lenSq;
    if (t < tMin) tMin = t;
    if (t > tMax) tMax = t;
    const sd = (p[0] - ax) * nx0 + (p[1] - ay) * ny0;
    if (sd < minSigned) minSigned = sd;
    if (sd > maxSigned) maxSigned = sd;
    if (distPointToSegmentSq(p[0], p[1], ax, ay, bx, by) < clearSq) {
      nearSeg = true;
    }
  }
  if (tMax < -0.02 || tMin > 1.02) return [[...poly]];
  const straddles = minSigned < clearHalfW && maxSigned > -clearHalfW;
  if (!nearSeg && !straddles) return [[...poly]];

  const out: Pt[][] = [];
  if (maxSigned > clearHalfW) {
    const pos = clipPolygonHalfPlane(poly, ax + nx0 * clearHalfW, ay + ny0 * clearHalfW, nx0, ny0);
    if (pos.length >= 3 && polygonStats(pos).area >= minArea) out.push(pos);
  }
  if (minSigned < -clearHalfW) {
    const neg = clipPolygonHalfPlane(poly, ax - nx0 * clearHalfW, ay - ny0 * clearHalfW, -nx0, -ny0);
    if (neg.length >= 3 && polygonStats(neg).area >= minArea) out.push(neg);
  }
  return out;
}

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

/**
 * Resolves a historically, climatically, and culturally grounded single-crop, orchard,
 * vineyard, livestock, or market-garden label, parcel form, and primary `TradeGood`.
 * Polyculture is preserved only where historically accurate (e.g., Mesoamerican Three Sisters milpa).
 */
export function resolveParcelProduce(
  kind: CityGroundKind,
  regime: AgrarianRegime,
  style: ArchitecturalStyle,
  biome: Biome,
  tempC: number,
  precipMm: number,
  roll: number,
  ctx?: ParcelProduceContext,
): ParcelProduceInfo {
  const isMedOrOliveClimate =
    biome === 'mediterranean-scrub' ||
    ((style === 'greco-roman' || style === 'islamic-persianate') && tempC >= 11.5) ||
    (tempC >= 14.5 && precipMm <= 920 && biome !== 'desert' && biome !== 'tundra');
  const isWineClimate =
    isMedOrOliveClimate ||
    (tempC >= 10.5 &&
      tempC <= 24.5 &&
      precipMm <= 1250 &&
      biome !== 'desert' &&
      biome !== 'tundra' &&
      biome !== 'alpine' &&
      biome !== 'boreal-forest');

  if (kind === 'orchard') {
    if (biome === 'desert') {
      if (roll < 0.56) return { label: 'Date Palm Grove', form: 'Oasis orchard', good: 'fruit' };
      if (roll < 0.80) return { label: 'Pomegranate Grove', form: 'Oasis orchard', good: 'fruit' };
      return { label: 'Fig Orchard', form: 'Oasis orchard', good: 'fruit' };
    }
    if (biome === 'tropical-rainforest' || biome === 'tropical-seasonal-forest') {
      if (style === 'maya' || style === 'central-mexican') {
        if (roll < 0.50) return { label: 'Cacao Grove', form: 'Shade grove', good: 'spices' };
        if (roll < 0.78) return { label: 'Avocado Orchard', form: 'Orchard', good: 'fruit' };
        return { label: 'Sapote Orchard', form: 'Orchard', good: 'fruit' };
      }
      if (roll < 0.34) return { label: 'Citrus Orchard', form: 'Orchard', good: 'fruit' };
      if (roll < 0.62) return { label: 'Mango Orchard', form: 'Orchard', good: 'fruit' };
      if (roll < 0.84) return { label: 'Pepper Grove', form: 'Spice grove', good: 'spices' };
      return { label: 'Banana Grove', form: 'Orchard', good: 'fruit' };
    }
    if (style === 'east-asian' || style === 'south-asian' || style === 'xianxia-celestial') {
      if (roll < 0.34) return { label: 'Tea Plantation', form: 'Tea terraces', good: 'spices', isTrellis: true };
      if (roll < 0.64) return { label: 'Mulberry Grove', form: 'Silk grove', good: 'textiles' };
      if (roll < 0.84) return { label: 'Peach Orchard', form: 'Orchard', good: 'fruit' };
      return { label: 'Persimmon Orchard', form: 'Orchard', good: 'fruit' };
    }
    if (isMedOrOliveClimate) {
      if (roll < 0.40) return { label: 'Wine Vineyard', form: 'Vineyard', good: 'wine', isTrellis: true };
      if (roll < 0.78) return { label: 'Olive Grove', form: 'Olive orchard', good: 'olive-oil' };
      if (roll < 0.90) return { label: 'Fig Orchard', form: 'Orchard', good: 'fruit' };
      return { label: 'Almond Orchard', form: 'Orchard', good: 'fruit' };
    }
    if (isWineClimate) {
      if (roll < 0.34) return { label: 'Wine Vineyard', form: 'Vineyard', good: 'wine', isTrellis: true };
      if (roll < 0.60) return { label: 'Apple Orchard', form: 'Orchard', good: 'cider' };
      if (roll < 0.76) return { label: 'Pear Orchard', form: 'Orchard', good: 'cider' };
      if (roll < 0.88) return { label: 'Plum Orchard', form: 'Orchard', good: 'fruit' };
      return { label: 'Hop Yard', form: 'Hop yard', good: 'spirits', isTrellis: true };
    }
    // Cool northern / boreal / high-latitude orchards (apple, sour-cherry, plum, hops)
    if (roll < 0.38) return { label: 'Apple Orchard', form: 'Orchard', good: 'cider' };
    if (roll < 0.64) return { label: 'Sour-Cherry Orchard', form: 'Orchard', good: 'fruit' };
    if (roll < 0.82) return { label: 'Plum Orchard', form: 'Orchard', good: 'fruit' };
    return { label: 'Hop Yard', form: 'Hop yard', good: 'spirits', isTrellis: true };
  }

  if (kind === 'pasture') {
    if (ctx?.isDraftPaddock) {
      return roll < 0.55
        ? { label: 'Oxen Paddock', form: 'Draft paddock', good: 'livestock' }
        : { label: 'Horse Paddock', form: 'Draft paddock', good: 'livestock' };
    }
    if (biome === 'tundra') {
      return { label: 'Reindeer Range', form: 'Pasture', good: 'livestock' };
    }
    if (biome === 'alpine' || style === 'andean') {
      if (style === 'andean') {
        return roll < 0.55
          ? { label: 'Alpaca Pasture', form: 'Highland pasture', good: 'wool' }
          : { label: 'Llama Pasture', form: 'Highland pasture', good: 'livestock' };
      }
      return roll < 0.58
        ? { label: 'Mountain Sheep Pasture', form: 'Upland pasture', good: 'wool' }
        : { label: 'Goat Pasture', form: 'Upland pasture', good: 'dairy' };
    }
    if (biome === 'savanna' || style === 'east-southern-african' || style === 'west-african') {
      return roll < 0.62
        ? { label: 'Cattle Range', form: 'Grazing range', good: 'livestock' }
        : { label: 'Goat Pasture', form: 'Pasture', good: 'dairy' };
    }
    if (biome === 'desert') {
      return roll < 0.60
        ? { label: 'Camel Pasture', form: 'Scrub pasture', good: 'livestock' }
        : { label: 'Goat Pasture', form: 'Scrub pasture', good: 'dairy' };
    }
    if (style === 'nomadic' || biome === 'temperate-grassland') {
      if (roll < 0.34) return { label: 'Horse Pasture', form: 'Steppe pasture', good: 'livestock' };
      if (roll < 0.68) return { label: 'Sheep Pasture', form: 'Steppe pasture', good: 'wool' };
      return { label: 'Cattle Pasture', form: 'Steppe pasture', good: 'livestock' };
    }
    if (ctx?.nearRiver) {
      return roll < 0.58
        ? { label: 'Dairy Pasture', form: 'Water-meadow', good: 'dairy' }
        : { label: 'Hay Meadow', form: 'Water-meadow', good: 'livestock' };
    }
    if (roll < 0.40) return { label: 'Dairy Pasture', form: 'Pasture', good: 'dairy' };
    if (roll < 0.74) return { label: 'Sheep Pasture', form: 'Pasture', good: 'wool' };
    if (roll < 0.90) return { label: 'Cattle Pasture', form: 'Pasture', good: 'livestock' };
    return { label: 'Hay Meadow', form: 'Meadow', good: 'livestock' };
  }

  if (kind === 'garden') {
    if (biome === 'tropical-rainforest' || biome === 'tropical-seasonal-forest' || style === 'maya' || style === 'central-mexican') {
      if (roll < 0.45) return { label: 'Chili Plots', form: 'Vegetable garden', good: 'spices' };
      if (roll < 0.78) return { label: 'Squash Plots', form: 'Vegetable garden', good: 'fruit' };
      return { label: 'Herb Beds', form: 'Herb garden', good: 'spices' };
    }
    if (style === 'east-asian' || style === 'southeast-asian') {
      if (roll < 0.45) return { label: 'Cabbage Beds', form: 'Vegetable garden', good: 'grain' };
      if (roll < 0.78) return { label: 'Ginger Beds', form: 'Herb garden', good: 'spices' };
      return { label: 'Lotus Plots', form: 'Garden plot', good: 'spices' };
    }
    if (roll < 0.36) return { label: 'Vegetable Plots', form: 'Vegetable garden', good: 'grain' };
    if (roll < 0.64) return { label: 'Cabbage Plots', form: 'Vegetable garden', good: 'grain' };
    if (roll < 0.84) return { label: 'Root Crops', form: 'Vegetable garden', good: 'grain' };
    return { label: 'Herb Beds', form: 'Herb garden', good: 'spices' };
  }

  if (kind === 'paddy') {
    if (regime === 'chinampa-beds') {
      if (roll < 0.50) return { label: 'Maize', form: 'Raised canal bed', good: 'grain' };
      if (roll < 0.78) return { label: 'Amaranth', form: 'Raised canal bed', good: 'grain' };
      return { label: 'Squash', form: 'Raised canal bed', good: 'fruit' };
    }
    if (roll < 0.62) return { label: 'Wet Rice', form: 'Flooded paddy', good: 'grain' };
    if (roll < 0.85) return { label: 'Glutinous Rice', form: 'Flooded paddy', good: 'grain' };
    return { label: 'Taro', form: 'Flooded paddy', good: 'grain' };
  }

  if (kind === 'terrace') {
    if (style === 'andean') {
      if (roll < 0.48) return { label: 'Potatoes', form: 'Stone terrace', good: 'grain' };
      if (roll < 0.78) return { label: 'Quinoa', form: 'Stone terrace', good: 'grain' };
      return { label: 'Maize', form: 'Stone terrace', good: 'grain' };
    }
    if (style === 'east-asian' || style === 'southeast-asian' || style === 'south-asian') {
      if (roll < 0.50) return { label: 'Terraced Rice', form: 'Hillside terrace', good: 'grain' };
      if (roll < 0.76) return { label: 'Millet', form: 'Hillside terrace', good: 'grain' };
      if (roll < 0.90) return { label: 'Tea', form: 'Hillside terrace', good: 'spices' };
      return { label: 'Buckwheat', form: 'Hillside terrace', good: 'grain' };
    }
    if (isMedOrOliveClimate) {
      if (roll < 0.36) return { label: 'Durum Wheat', form: 'Stone terrace', good: 'grain' };
      if (roll < 0.64) return { label: 'Wine Grapes', form: 'Terraced vineyard', good: 'wine', isTrellis: true };
      if (roll < 0.86) return { label: 'Olives', form: 'Olive terrace', good: 'olive-oil' };
      return { label: 'Barley', form: 'Stone terrace', good: 'grain' };
    }
    if (roll < 0.34) return { label: 'Rye', form: 'Hillside terrace', good: 'grain' };
    if (roll < 0.62) return { label: 'Oats', form: 'Hillside terrace', good: 'grain' };
    if (roll < 0.84) return { label: 'Barley', form: 'Hillside terrace', good: 'grain' };
    return { label: 'Fallow', form: 'Hillside terrace', good: 'livestock' };
  }

  if (kind === 'quarry-pit') return { label: 'Stone Quarry', form: 'Quarry', good: 'stone' };
  if (kind === 'salt-pan') return { label: 'Salt Pans', form: 'Saltworks', good: 'salt' };
  if (kind === 'industrial-yard') return { label: 'Craft Yard', form: 'Industrial yard', good: 'metalware' };

  // Arable fields ('field')
  const fieldForm =
    regime === 'centuriated-grid'
      ? 'Surveyed field'
      : regime === 'bocage-paddocks'
        ? 'Hedged field'
        : regime === 'irrigated-basin'
          ? 'Irrigated basin'
          : regime === 'agroforestry-milpa'
            ? 'Forest clearing'
            : 'Open-field strip';

  if (regime === 'agroforestry-milpa') {
    if (style === 'west-african' || style === 'east-southern-african') {
      if (roll < 0.42) return { label: 'Millet', form: 'Field clearing', good: 'grain' };
      if (roll < 0.74) return { label: 'Sorghum', form: 'Field clearing', good: 'grain' };
      return { label: 'Yams', form: 'Field clearing', good: 'grain' };
    }
    if (style === 'polynesian') {
      return roll < 0.55
        ? { label: 'Taro', form: 'Garden clearing', good: 'grain' }
        : { label: 'Sweet Potato', form: 'Garden clearing', good: 'grain' };
    }
    // Mesoamerican Three Sisters milpa is historically genuine intercropping
    if (roll < 0.62) return { label: 'Maize, Beans & Squash', form: fieldForm, good: 'grain' };
    if (roll < 0.84) return { label: 'Cassava', form: fieldForm, good: 'grain' };
    return { label: 'Cotton', form: fieldForm, good: 'textiles' };
  }
  if (regime === 'irrigated-basin') {
    if (roll < 0.46) return { label: 'Emmer Wheat', form: fieldForm, good: 'grain' };
    if (roll < 0.74) return { label: 'Barley', form: fieldForm, good: 'grain' };
    if (roll < 0.88) return { label: 'Sesame', form: fieldForm, good: 'spices' };
    return { label: 'Cotton', form: fieldForm, good: 'textiles' };
  }
  if (isMedOrOliveClimate) {
    if (roll < 0.46) return { label: 'Durum Wheat', form: fieldForm, good: 'grain' };
    if (roll < 0.72) return { label: 'Barley', form: fieldForm, good: 'grain' };
    if (roll < 0.86) return { label: 'Lentils', form: fieldForm, good: 'grain' };
    return { label: 'Fallow', form: fieldForm, good: 'livestock' };
  }
  if (style === 'eastern-slavic' || style === 'norse-scandinavian' || tempC < 9.5) {
    if (roll < 0.34) return { label: 'Rye', form: fieldForm, good: 'grain' };
    if (roll < 0.58) return { label: 'Barley', form: fieldForm, good: 'grain' };
    if (roll < 0.74) return { label: 'Oats', form: fieldForm, good: 'grain' };
    if (roll < 0.84) return { label: 'Flax', form: fieldForm, good: 'textiles' };
    if (roll < 0.92) return { label: 'Buckwheat', form: fieldForm, good: 'grain' };
    return { label: 'Fallow', form: fieldForm, good: 'livestock' };
  }
  if (precipMm >= 1000 && roll > 0.78 && roll < 0.90) {
    return { label: 'Flax', form: fieldForm, good: 'textiles' };
  }
  if (roll < 0.34) return { label: 'Winter Wheat', form: fieldForm, good: 'grain' };
  if (roll < 0.56) return { label: 'Barley', form: fieldForm, good: 'grain' };
  if (roll < 0.70) return { label: 'Oats', form: fieldForm, good: 'grain' };
  if (roll < 0.80) return { label: 'Field Peas', form: fieldForm, good: 'grain' };
  if (roll < 0.90) return { label: 'Flax', form: fieldForm, good: 'textiles' };
  return { label: 'Fallow', form: fieldForm, good: 'livestock' };
}
