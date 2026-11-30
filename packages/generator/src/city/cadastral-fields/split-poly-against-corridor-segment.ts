// `PolyStats`, `polygonStats`, `clipPolygonHalfPlane`, `insetConvexPoly`, `pointInPoly`, `clipPolyAgainstCorridorSegment` and what goes with them.
import { distPointToSegmentSq, ensureWinding, type Pt } from '../geom-helpers.js';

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
