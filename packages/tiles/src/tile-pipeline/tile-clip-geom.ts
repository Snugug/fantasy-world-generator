/**
 * Tile-space geometry helpers for `TileFeatureIndex`: Mercator projection,
 * iterative Douglas-Peucker importance scoring, Liang-Barsky polyline clipping
 * with arc-length fractions, and Sutherland-Hodgman ring clipping.
 */
import { lonLatToMercatorNormalized } from '@fantasy-maps/core';

export type TilePt = [number, number];

export interface ProjectedLine {
  /** Interleaved normalized Mercator `[nx0, ny0, nx1, ny1, ...]`. */
  coords: Float64Array;
  /** Per-vertex squared Douglas-Peucker deviation (endpoints = `Infinity`). */
  sqDist: Float64Array;
  /** Cumulative normalized arc length per vertex (`null` when `lineMetrics` is false). */
  cumDist: Float64Array | null;
  totalLen: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface ClippedLineRun {
  pts: TilePt[];
  clipStart: number;
  clipEnd: number;
}

function pointToSegDistSq(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  let x = ax;
  let y = ay;
  const dx = bx - ax;
  const dy = by - ay;
  if (dx !== 0 || dy !== 0) {
    const t = ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy);
    if (t > 1) {
      x = bx;
      y = by;
    } else if (t > 0) {
      x += dx * t;
      y += dy * t;
    }
  }
  const ex = px - x;
  const ey = py - y;
  return ex * ex + ey * ey;
}

/** Computes per-vertex squared Douglas-Peucker importance so tiles can filter vertices in O(1). */
export function computeSimplifySq(coords: Float64Array, isRing: boolean): Float64Array {
  const n = coords.length >>> 1;
  const out = new Float64Array(n);
  if (n === 0) return out;
  out[0] = Infinity;
  out[n - 1] = Infinity;
  if (n <= 2) return out;
  const stack: number[] = [0, n - 1];
  while (stack.length > 0) {
    const last = stack.pop()!;
    const first = stack.pop()!;
    const ax = coords[first * 2]!;
    const ay = coords[first * 2 + 1]!;
    const bx = coords[last * 2]!;
    const by = coords[last * 2 + 1]!;
    let maxSq = -1;
    let index = -1;
    for (let i = first + 1; i < last; i++) {
      const sq = pointToSegDistSq(coords[i * 2]!, coords[i * 2 + 1]!, ax, ay, bx, by);
      if (sq > maxSq) {
        maxSq = sq;
        index = i;
      }
    }
    if (index > first && maxSq > 0) {
      out[index] = maxSq;
      if (index - first > 1) stack.push(first, index);
      if (last - index > 1) stack.push(index, last);
    }
  }
  if (isRing && n >= 4) out[1] = Math.max(out[1]!, 1e-18);
  return out;
}

/** Projects a lon/lat coordinate list to normalized Mercator with bounds, simplify scores, and arc lengths. */
export function projectMercatorPath(
  ring: ReadonlyArray<GeoJSON.Position>,
  isRing: boolean,
  withMetrics: boolean,
): ProjectedLine | null {
  const n = ring.length;
  if (n < (isRing ? 3 : 2)) return null;
  const coords = new Float64Array(n * 2);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const pos = ring[i]!;
    const [nx, ny] = lonLatToMercatorNormalized(pos[0]!, pos[1]!);
    coords[i * 2] = nx;
    coords[i * 2 + 1] = ny;
    if (nx < minX) minX = nx;
    if (ny < minY) minY = ny;
    if (nx > maxX) maxX = nx;
    if (ny > maxY) maxY = ny;
  }
  const sqDist = computeSimplifySq(coords, isRing);
  let cumDist: Float64Array | null = null;
  let totalLen = 0;
  if (withMetrics) {
    cumDist = new Float64Array(n);
    for (let i = 1; i < n; i++) {
      const dx = coords[i * 2]! - coords[(i - 1) * 2]!;
      const dy = coords[i * 2 + 1]! - coords[(i - 1) * 2 + 1]!;
      totalLen += Math.hypot(dx, dy);
      cumDist[i] = totalLen;
    }
  }
  return { coords, sqDist, cumDist, totalLen, minX, minY, maxX, maxY };
}

/** Liang-Barsky clip of segment `(ax, ay) -> (bx, by)` against `[minC, maxC]^2`. */
function clipSegmentRange(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  minC: number,
  maxC: number,
): [number, number] | null {
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  const tests: ReadonlyArray<[number, number]> = [
    [-dx, ax - minC],
    [dx, maxC - ax],
    [-dy, ay - minC],
    [dy, maxC - ay],
  ];
  for (let i = 0; i < 4; i++) {
    const p = tests[i]![0];
    const q = tests[i]![1];
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  return [t0, t1];
}

/** Clips a projected polyline to tile coordinates `[minC, maxC]^2`, splitting into contiguous runs. */
export function clipLineToTile(
  line: ProjectedLine,
  sqTol: number,
  scale: number,
  ox: number,
  oy: number,
  minC: number,
  maxC: number,
): ClippedLineRun[] {
  const { coords, sqDist, cumDist, totalLen } = line;
  const n = coords.length >>> 1;
  const runs: ClippedLineRun[] = [];
  let curPts: TilePt[] | null = null;
  let curStart = 0;
  let curEnd = 1;
  let prevIdx = 0;
  let ax = coords[0]! * scale - ox;
  let ay = coords[1]! * scale - oy;
  const invTotal = totalLen > 0 ? 1 / totalLen : 0;

  for (let i = 1; i < n; i++) {
    if (i < n - 1 && sqDist[i]! < sqTol) continue;
    const bx = coords[i * 2]! * scale - ox;
    const by = coords[i * 2 + 1]! * scale - oy;
    const clipped = clipSegmentRange(ax, ay, bx, by, minC, maxC);
    if (clipped && clipped[1] > clipped[0]) {
      const [t0, t1] = clipped;
      const sx = ax + t0 * (bx - ax);
      const sy = ay + t0 * (by - ay);
      const ex = ax + t1 * (bx - ax);
      const ey = ay + t1 * (by - ay);
      const dA = cumDist ? cumDist[prevIdx]! : 0;
      const dB = cumDist ? cumDist[i]! : 0;
      const sFrac = cumDist && invTotal > 0 ? (dA + t0 * (dB - dA)) * invTotal : 0;
      const eFrac = cumDist && invTotal > 0 ? (dA + t1 * (dB - dA)) * invTotal : 1;
      if (!curPts || t0 > 0) {
        if (curPts && curPts.length >= 2) runs.push({ pts: curPts, clipStart: curStart, clipEnd: curEnd });
        curPts = [[sx, sy], [ex, ey]];
        curStart = sFrac;
        curEnd = eFrac;
      } else {
        curPts.push([ex, ey]);
        curEnd = eFrac;
      }
      if (t1 < 1) {
        if (curPts.length >= 2) runs.push({ pts: curPts, clipStart: curStart, clipEnd: curEnd });
        curPts = null;
      }
    } else if (curPts) {
      if (curPts.length >= 2) runs.push({ pts: curPts, clipStart: curStart, clipEnd: curEnd });
      curPts = null;
    }
    prevIdx = i;
    ax = bx;
    ay = by;
  }
  if (curPts && curPts.length >= 2) runs.push({ pts: curPts, clipStart: curStart, clipEnd: curEnd });
  return runs;
}

function signedArea(pts: readonly TilePt[]): number {
  let area = 0;
  for (let i = 0, n = pts.length, j = n - 1; i < n; j = i++) {
    area += (pts[j]![0] - pts[i]![0]) * (pts[i]![1] + pts[j]![1]);
  }
  return area * 0.5;
}

function clipRingAxis(pts: TilePt[], axis: 0 | 1, bound: number, keepGreater: boolean): TilePt[] {
  const n = pts.length;
  if (n === 0) return [];
  const out: TilePt[] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % n]!;
    const aIn = keepGreater ? a[axis] >= bound : a[axis] <= bound;
    const bIn = keepGreater ? b[axis] >= bound : b[axis] <= bound;
    if (aIn && bIn) {
      out.push(b);
    } else if (aIn !== bIn) {
      const denom = b[axis] - a[axis];
      const t = denom !== 0 ? (bound - a[axis]) / denom : 0;
      const ix = axis === 0 ? bound : a[0] + t * (b[0] - a[0]);
      const iy = axis === 1 ? bound : a[1] + t * (b[1] - a[1]);
      out.push([ix, iy]);
      if (bIn) out.push(b);
    }
  }
  return out;
}

/** Clips one projected polygon ring to `[minC, maxC]^2`, normalizes winding, and returns a closed ring. */
export function clipRingToTile(
  ring: ProjectedLine,
  sqTol: number,
  scale: number,
  ox: number,
  oy: number,
  minC: number,
  maxC: number,
  wantPositiveArea: boolean,
): TilePt[] | null {
  const { coords, sqDist } = ring;
  const n = coords.length >>> 1;
  let pts: TilePt[] = [];
  let rMinX = Infinity;
  let rMinY = Infinity;
  let rMaxX = -Infinity;
  let rMaxY = -Infinity;
  for (let i = 0; i < n; i++) {
    if (i > 0 && i < n - 1 && sqDist[i]! < sqTol) continue;
    const x = coords[i * 2]! * scale - ox;
    const y = coords[i * 2 + 1]! * scale - oy;
    if (pts.length > 0) {
      const prev = pts[pts.length - 1]!;
      if (Math.abs(x - prev[0]) < 1e-6 && Math.abs(y - prev[1]) < 1e-6) continue;
    }
    pts.push([x, y]);
    if (x < rMinX) rMinX = x;
    if (y < rMinY) rMinY = y;
    if (x > rMaxX) rMaxX = x;
    if (y > rMaxY) rMaxY = y;
  }
  if (pts.length >= 2) {
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    if (Math.abs(first[0] - last[0]) < 1e-6 && Math.abs(first[1] - last[1]) < 1e-6) pts.pop();
  }
  if (pts.length < 3 || rMaxX < minC || rMinX > maxC || rMaxY < minC || rMinY > maxC) return null;
  if (rMinX < minC) pts = clipRingAxis(pts, 0, minC, true);
  if (rMaxX > maxC) pts = clipRingAxis(pts, 0, maxC, false);
  if (rMinY < minC) pts = clipRingAxis(pts, 1, minC, true);
  if (rMaxY > maxC) pts = clipRingAxis(pts, 1, maxC, false);
  if (pts.length < 3) return null;
  const area = signedArea(pts);
  if (Math.abs(area) < 1e-4) return null;
  if ((area > 0) !== wantPositiveArea) pts.reverse();
  pts.push([pts[0]![0], pts[0]![1]]);
  return pts;
}
