import { degToRad, dequantizeCityMeters } from '@fantasy-maps/core';
import type { Point2D } from '../world-geojson/group-rings-into-polygons.js';
import type { Pt2 } from './clip-polygon-to-rect.js';

export interface LocalWaterPoly {
  outer: Float64Array;
  holes: Float64Array[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function pointInFlatPoly(x: number, y: number, ring: Float64Array): boolean {
  const n = ring.length >>> 1;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2]!;
    const yi = ring[i * 2 + 1]!;
    const xj = ring[j * 2]!;
    const yj = ring[j * 2 + 1]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

export function distSqPointToSegment(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const u = l2 > 1e-9 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
  const px = ax + u * dx - x;
  const py = ay + u * dy - y;
  return px * px + py * py;
}

export function distSqPointToFlatRing(x: number, y: number, ring: Float64Array): number {
  const n = ring.length >>> 1;
  let best = Infinity;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const d2 = distSqPointToSegment(x, y, ring[j * 2]!, ring[j * 2 + 1]!, ring[i * 2]!, ring[i * 2 + 1]!);
    if (d2 < best) best = d2;
  }
  return best;
}

export function segSegDistSq(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): number {
  const d1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  if ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) {
    const d3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
    const d4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
    if ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0)) return 0;
  }
  let best = distSqPointToSegment(ax, ay, cx, cy, dx, dy);
  let d = distSqPointToSegment(bx, by, cx, cy, dx, dy);
  if (d < best) best = d;
  d = distSqPointToSegment(cx, cy, ax, ay, bx, by);
  if (d < best) best = d;
  d = distSqPointToSegment(dx, dy, ax, ay, bx, by);
  if (d < best) best = d;
  return best;
}

function clipRingHalfPlane(pts: number[], axis: 0 | 1, bound: number, keepGreater: boolean): number[] {
  const n = pts.length >>> 1;
  if (n < 3) return [];
  const out: number[] = [];
  const inside = (x: number, y: number): boolean => (keepGreater ? (axis === 0 ? x : y) >= bound : (axis === 0 ? x : y) <= bound);
  let px = pts[(n - 1) * 2]!;
  let py = pts[(n - 1) * 2 + 1]!;
  let pIn = inside(px, py);
  for (let i = 0; i < n; i++) {
    const cx = pts[i * 2]!;
    const cy = pts[i * 2 + 1]!;
    const cIn = inside(cx, cy);
    if (cIn !== pIn) {
      const pv = axis === 0 ? px : py;
      const cv = axis === 0 ? cx : cy;
      const t = (bound - pv) / (cv - pv);
      out.push(px + (cx - px) * t, py + (cy - py) * t);
    }
    if (cIn) out.push(cx, cy);
    px = cx;
    py = cy;
    pIn = cIn;
  }
  return out;
}

export function clipFlatRingToBox(pts: number[], clipR: number): Float64Array | null {
  let cur = clipRingHalfPlane(pts, 0, -clipR, true);
  cur = clipRingHalfPlane(cur, 0, clipR, false);
  cur = clipRingHalfPlane(cur, 1, -clipR, true);
  cur = clipRingHalfPlane(cur, 1, clipR, false);
  return cur.length >= 6 ? Float64Array.from(cur) : null;
}

export function projectAndClipRing(
  ring: ReadonlyArray<Point2D>,
  originLon: number,
  originLat: number,
  planetR: number,
  clipR: number,
): Float64Array | null {
  let openLen = ring.length;
  if (openLen >= 2) {
    const f = ring[0]!;
    const l = ring[openLen - 1]!;
    if (f[0] === l[0] && f[1] === l[1]) openLen--;
  }
  if (openLen < 3) return null;
  const mPerDegLat = (planetR * Math.PI) / 180;
  const mPerDegLon = mPerDegLat * Math.max(1e-4, Math.cos(degToRad(originLat)));
  const pts: number[] = new Array(openLen * 2);
  for (let i = 0; i < openLen; i++) {
    const p = ring[i]!;
    pts[i * 2] = (p[0] - originLon) * mPerDegLon;
    pts[i * 2 + 1] = (p[1] - originLat) * mPerDegLat;
  }
  return clipFlatRingToBox(pts, clipR);
}

export function makeLocalPoly(outer: Float64Array, holes: Float64Array[] = []): LocalWaterPoly {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i + 1 < outer.length; i += 2) {
    const x = outer[i]!;
    const y = outer[i + 1]!;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { outer, holes, minX, minY, maxX, maxY };
}

export function flatRingAbsArea(ring: Float64Array): number {
  const n = ring.length >>> 1;
  let area = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    area += ring[j * 2]! * ring[i * 2 + 1]! - ring[i * 2]! * ring[j * 2 + 1]!;
  }
  return Math.abs(area) * 0.5;
}

export function dequantizeRing(raw: Int16Array): LocalWaterPoly | null {
  const n = raw.length >>> 1;
  if (n < 3) return null;
  const outer = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    outer[i * 2] = dequantizeCityMeters(raw[i * 2]!);
    outer[i * 2 + 1] = dequantizeCityMeters(raw[i * 2 + 1]!);
  }
  return makeLocalPoly(outer);
}

export function isClipBoundaryEdge(ax: number, ay: number, bx: number, by: number, clipR: number): boolean {
  const tol = 0.5;
  return (
    (Math.abs(ax - clipR) < tol && Math.abs(bx - clipR) < tol) ||
    (Math.abs(ax + clipR) < tol && Math.abs(bx + clipR) < tol) ||
    (Math.abs(ay - clipR) < tol && Math.abs(by - clipR) < tol) ||
    (Math.abs(ay + clipR) < tol && Math.abs(by + clipR) < tol)
  );
}

export function distSqPointToInteriorEdges(x: number, y: number, ring: Float64Array, clipR: number): number {
  const n = ring.length >>> 1;
  let best = Infinity;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = ring[j * 2]!;
    const ay = ring[j * 2 + 1]!;
    const bx = ring[i * 2]!;
    const by = ring[i * 2 + 1]!;
    if (clipR > 0 && isClipBoundaryEdge(ax, ay, bx, by, clipR)) continue;
    const d2 = distSqPointToSegment(x, y, ax, ay, bx, by);
    if (d2 < best) best = d2;
  }
  return best;
}

export function segmentNearRingEdges(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  ring: Float64Array,
  padM: number,
  clipR: number,
): boolean {
  const pad2 = padM * padM;
  const sMinX = (ax < bx ? ax : bx) - padM;
  const sMaxX = (ax > bx ? ax : bx) + padM;
  const sMinY = (ay < by ? ay : by) - padM;
  const sMaxY = (ay > by ? ay : by) + padM;
  const n = ring.length >>> 1;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ex0 = ring[j * 2]!;
    const ey0 = ring[j * 2 + 1]!;
    const ex1 = ring[i * 2]!;
    const ey1 = ring[i * 2 + 1]!;
    if (clipR > 0 && isClipBoundaryEdge(ex0, ey0, ex1, ey1, clipR)) continue;
    if ((ex0 > ex1 ? ex0 : ex1) < sMinX || (ex0 < ex1 ? ex0 : ex1) > sMaxX) continue;
    if ((ey0 > ey1 ? ey0 : ey1) < sMinY || (ey0 < ey1 ? ey0 : ey1) > sMaxY) continue;
    const d2 = segSegDistSq(ax, ay, bx, by, ex0, ey0, ex1, ey1);
    if (padM > 0 ? d2 < pad2 : d2 <= 1e-12) return true;
  }
  return false;
}

export function pointAtArcLength(run: ReadonlyArray<Pt2>, cum: Float64Array, s: number): Pt2 {
  const n = run.length;
  if (s <= 0) return [run[0]![0], run[0]![1]];
  if (s >= cum[n - 1]!) return [run[n - 1]![0], run[n - 1]![1]];
  let lo = 0;
  let hi = n - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid]! <= s) lo = mid;
    else hi = mid - 1;
  }
  const segLen = Math.max(1e-9, cum[lo + 1]! - cum[lo]!);
  const t = Math.max(0, Math.min(1, (s - cum[lo]!) / segLen));
  const a = run[lo]!;
  const b = run[lo + 1]!;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

export function slicePolylineByArc(run: ReadonlyArray<Pt2>, cum: Float64Array, s0: number, s1: number): Pt2[] {
  if (s1 - s0 <= 1e-5) return [];
  const out: Pt2[] = [pointAtArcLength(run, cum, s0)];
  for (let i = 1; i < run.length - 1; i++) {
    const si = cum[i]!;
    if (si > s0 + 1e-5 && si < s1 - 1e-5) out.push([run[i]![0], run[i]![1]]);
  }
  const end = pointAtArcLength(run, cum, s1);
  const prev = out[out.length - 1]!;
  if (Math.abs(end[0] - prev[0]) + Math.abs(end[1] - prev[1]) > 1e-5) out.push(end);
  return out.length >= 2 ? out : [];
}

export function mergeIntervals(raw: Array<[number, number]>, gapTol: number): Array<[number, number]> {
  if (raw.length <= 1) return raw;
  raw.sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [raw[0]!];
  for (let i = 1; i < raw.length; i++) {
    const cur = raw[i]!;
    const last = out[out.length - 1]!;
    if (cur[0] <= last[1] + gapTol) {
      if (cur[1] > last[1]) last[1] = cur[1];
    } else {
      out.push([cur[0], cur[1]]);
    }
  }
  return out;
}

export function clampArcOutside(
  run: ReadonlyArray<Pt2>,
  cum: Float64Array,
  outerS: number,
  innerS: number,
  isBlocked: (tx: number, ty: number) => boolean,
): number {
  const p = pointAtArcLength(run, cum, outerS);
  if (!isBlocked(p[0], p[1])) return outerS;
  let bad = outerS;
  let good = innerS;
  for (let k = 0; k < 10; k++) {
    const m = (bad + good) * 0.5;
    const pm = pointAtArcLength(run, cum, m);
    if (isBlocked(pm[0], pm[1])) bad = m;
    else good = m;
  }
  return good;
}
