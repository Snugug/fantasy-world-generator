import type { Pt2 } from './clip-polygon-to-rect.js';
import { flushKeptRun, type KeptRuns, pushKeptPoint } from './kept-runs.js';

function pointInRing(px: number, py: number, ring: ReadonlyArray<Pt2>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Where along the segment from `a` by (`dx`, `dy`) the ring's edges cross it, sorted, with its two ends (0 and 1). */
function ringCrossingsAlongSegment(a: Pt2, dx: number, dy: number, ring: ReadonlyArray<Pt2>): number[] {
  const nRing = ring.length;
  const ts: number[] = [0, 1];
  for (let k = 0, j = nRing - 1; k < nRing; j = k++) {
    const p = ring[j]!;
    const q = ring[k]!;
    const ex = q[0] - p[0];
    const ey = q[1] - p[1];
    const denom = dx * ey - dy * ex;
    if (Math.abs(denom) < 1e-12) continue;
    const rx = p[0] - a[0];
    const ry = p[1] - a[1];
    const t = (rx * ey - ry * ex) / denom;
    const u = (rx * dy - ry * dx) / denom;
    if (t > 1e-6 && t < 1 - 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) {
      ts.push(t);
    }
  }
  ts.sort((x, y) => x - y);
  return ts;
}

/** Keeps the parts of segment `a`→`b` that lie outside the ring, joining them to the run being drawn where they continue it. */
function keepSegmentOutsideRing(kept: KeptRuns, a: Pt2, b: Pt2, ring: ReadonlyArray<Pt2>): void {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const ts = ringCrossingsAlongSegment(a, dx, dy, ring);
  for (let m = 0; m + 1 < ts.length; m++) {
    const t0 = ts[m]!;
    const t1 = ts[m + 1]!;
    if (t1 - t0 < 1e-6) continue;
    const tm = (t0 + t1) * 0.5;
    const mx = a[0] + dx * tm;
    const my = a[1] + dy * tm;
    if (!pointInRing(mx, my, ring)) {
      const p0: Pt2 = [a[0] + dx * t0, a[1] + dy * t0];
      const p1: Pt2 = [a[0] + dx * t1, a[1] + dy * t1];
      if (kept.cur.length > 0) {
        const last = kept.cur[kept.cur.length - 1]!;
        if (Math.hypot(last[0] - p0[0], last[1] - p0[1]) > 0.25) {
          flushKeptRun(kept);
        }
      }
      if (kept.cur.length === 0) pushKeptPoint(kept, p0);
      pushKeptPoint(kept, p1);
    } else {
      flushKeptRun(kept);
    }
  }
}

/**
 * Clips a polyline to keep ONLY portions strictly outside a simple closed polygon `ring`.
 * Works for concave/non-convex single-bank urban hulls (hugging rivers, meanders, and coastlines)
 * without slicing external highways across outer rivers or empty far-bank loops.
 */
export function clipPolylineOutsidePolygon(
  pts: ReadonlyArray<Pt2>,
  ring: ReadonlyArray<Pt2>,
  ringBox: readonly [number, number, number, number],
): Pt2[][] {
  if (pts.length < 2 || ring.length < 3) {
    return pts.length >= 2 ? [pts.map((p): Pt2 => [p[0], p[1]])] : [];
  }
  const [rMinX, rMinY, rMaxX, rMaxY] = ringBox;
  const kept: KeptRuns = { runs: [], cur: [] };
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    if (
      Math.max(a[0], b[0]) < rMinX ||
      Math.min(a[0], b[0]) > rMaxX ||
      Math.max(a[1], b[1]) < rMinY ||
      Math.min(a[1], b[1]) > rMaxY
    ) {
      if (kept.cur.length === 0) pushKeptPoint(kept, [a[0], a[1]]);
      pushKeptPoint(kept, [b[0], b[1]]);
      continue;
    }
    keepSegmentOutsideRing(kept, a, b, ring);
  }
  flushKeptRun(kept);
  return kept.runs;
}
