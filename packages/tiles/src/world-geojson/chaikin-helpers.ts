import type { Point2D } from './group-rings-into-polygons.js';

export function vertexPairHash(va: number, vb: number, subIdx: number, seed: number): number {
  const lo = va < vb ? va : vb;
  const hi = va < vb ? vb : va;
  let h =
    (seed ^
      Math.imul(lo + 1, 0x9e3779b1) ^
      Math.imul(hi + 1, 0x85ebca77) ^
      Math.imul(subIdx + 17, 0xc2b2ae35)) >>>
    0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return (h >>> 0) / 4294967296 - 0.5;
}

export function chaikinOpenKeepEndpoints(
  points: ReadonlyArray<Point2D>,
  passes: number,
): Array<Point2D> {
  if (points.length <= 2 || passes <= 0) {
    return points.map((p) => [p[0], p[1]]);
  }
  let cur: Array<Point2D> = points.map((p) => [p[0], p[1]]);
  for (let pass = 0; pass < passes; pass++) {
    const next: Array<Point2D> = [[cur[0]![0], cur[0]![1]]];
    for (let i = 0; i < cur.length - 1; i++) {
      const p0 = cur[i]!;
      const p1 = cur[i + 1]!;
      if (i > 0) {
        next.push([0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]]);
      }
      if (i < cur.length - 2) {
        next.push([0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]]);
      }
    }
    next.push([cur[cur.length - 1]![0], cur[cur.length - 1]![1]]);
    cur = next;
  }
  return cur;
}

export function chaikinClosedLoop(
  points: ReadonlyArray<Point2D>,
  passes: number,
): Array<Point2D> {
  let m = points.length;
  if (
    m >= 2 &&
    Math.abs(points[0]![0] - points[m - 1]![0]) <= 1e-12 &&
    Math.abs(points[0]![1] - points[m - 1]![1]) <= 1e-12
  ) {
    m -= 1;
  }
  if (m < 3 || passes <= 0) {
    const copy: Array<Point2D> = points.slice(0, m).map((p) => [p[0], p[1]]);
    if (copy.length > 0) copy.push([copy[0]![0], copy[0]![1]]);
    return copy;
  }

  let cur: Array<Point2D> = points.slice(0, m).map((p) => [p[0], p[1]]);
  for (let pass = 0; pass < passes; pass++) {
    const next: Array<Point2D> = [];
    const len = cur.length;
    for (let i = 0; i < len; i++) {
      const p0 = cur[i]!;
      const p1 = cur[(i + 1) % len]!;
      next.push([0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]]);
      next.push([0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]]);
    }
    cur = next;
  }
  cur.push([cur[0]![0], cur[0]![1]]);
  return cur;
}
