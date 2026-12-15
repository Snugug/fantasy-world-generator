import type { Pt2 } from './clip-polygon-to-rect.js';

export interface RawStationTrack {
  id: number;
  freight: boolean;
  widthMeters: number;
  minZoom: number;
  pts: ReadonlyArray<Pt2>;
}

export interface StationThroatSpec {
  hub: Pt2;
  axisUx: number;
  axisUy: number;
  throatA: number;
  throatB: number;
}

export interface IndexedTrack {
  id: number;
  freight: boolean;
  widthMeters: number;
  minZoom: number;
  pts: Pt2[];
  cum: number[];
  bbox: [number, number, number, number];
  isStraight: boolean;
  arcLen: number;
}

const THROAT_EXTEND_M = 0.65;

export function computeBBox(pts: ReadonlyArray<Pt2>): [number, number, number, number] {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    if (p[0] < x0) x0 = p[0];
    if (p[0] > x1) x1 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[1] > y1) y1 = p[1];
  }
  return [x0, y0, x1, y1];
}

export function boxesNear(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
  pad: number,
): boolean {
  return !(a[2] + pad < b[0] || a[0] - pad > b[2] || a[3] + pad < b[1] || a[1] - pad > b[3]);
}

export function cumArc(pts: ReadonlyArray<Pt2>): number[] {
  const c = new Array<number>(pts.length);
  c[0] = 0;
  for (let i = 1; i < pts.length; i++) {
    c[i] = c[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
  }
  return c;
}

/** Smooths 0.25 m Int16 quantization staircase jitter on curved turnout polylines (clamped <= 0.14 m). */
export function smoothQuantizedCurve(raw: ReadonlyArray<Pt2>): Pt2[] {
  const pts: Pt2[] = raw.map((p) => [p[0], p[1]]);
  if (pts.length < 4) return pts;
  for (let pass = 0; pass < 2; pass++) {
    const next: Pt2[] = pts.map((p) => [p[0], p[1]]);
    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const c = pts[i + 1]!;
      const sx = 0.25 * a[0] + 0.5 * b[0] + 0.25 * c[0];
      const sy = 0.25 * a[1] + 0.5 * b[1] + 0.25 * c[1];
      const dx = sx - raw[i]![0];
      const dy = sy - raw[i]![1];
      const d = Math.hypot(dx, dy);
      if (d > 0.14) {
        next[i] = [raw[i]![0] + (dx * 0.14) / d, raw[i]![1] + (dy * 0.14) / d];
      } else {
        next[i] = [sx, sy];
      }
    }
    for (let i = 1; i < pts.length - 1; i++) pts[i] = next[i]!;
  }
  return pts;
}

/** Extends station-throat running-track endpoints outward by 0.65 m to eliminate 0.25 m quantization slits. */
export function extendThroatEnds(pts: Pt2[], throat?: StationThroatSpec): void {
  if (!throat || pts.length < 2) return;
  const { hub, axisUx, axisUy, throatA, throatB } = throat;
  const checkEnd = (endIdx: number, adjIdx: number) => {
    const p = pts[endIdx]!;
    const adj = pts[adjIdx]!;
    const dx = p[0] - adj[0];
    const dy = p[1] - adj[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) return;
    const ux = dx / len;
    const uy = dy / len;
    const align = ux * axisUx + uy * axisUy;
    if (Math.abs(align) < 0.96) return;
    const rx = p[0] - hub[0];
    const ry = p[1] - hub[1];
    const along = rx * axisUx + ry * axisUy;
    const across = Math.abs(-rx * axisUy + ry * axisUx);
    if (across > 3.8) return;
    if (throatA > 0 && align > 0 && Math.abs(along - throatA) <= 1.2) {
      pts[endIdx] = [p[0] + axisUx * THROAT_EXTEND_M, p[1] + axisUy * THROAT_EXTEND_M];
    } else if (throatB > 0 && align < 0 && Math.abs(along + throatB) <= 1.2) {
      pts[endIdx] = [p[0] - axisUx * THROAT_EXTEND_M, p[1] - axisUy * THROAT_EXTEND_M];
    }
  };
  checkEnd(0, 1);
  checkEnd(pts.length - 1, pts.length - 2);
}

export function signedProjOnTrack(
  px: number,
  py: number,
  t: IndexedTrack,
): { dist: number; signedLat: number; pt: Pt2; tx: number; ty: number } {
  let bestD2 = Infinity;
  let bestLat = 0;
  let bestPt: Pt2 = t.pts[0]!;
  let bestTx = 1;
  let bestTy = 0;
  for (let i = 0; i + 1 < t.pts.length; i++) {
    const a = t.pts[i]!;
    const b = t.pts[i + 1]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-10) continue;
    const u = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2));
    const qx = a[0] + dx * u;
    const qy = a[1] + dy * u;
    const ex = px - qx;
    const ey = py - qy;
    const d2 = ex * ex + ey * ey;
    if (d2 < bestD2) {
      bestD2 = d2;
      const l = Math.sqrt(l2);
      const tx = dx / l;
      const ty = dy / l;
      bestTx = tx;
      bestTy = ty;
      bestLat = ex * -ty + ey * tx;
      bestPt = [qx, qy];
    }
  }
  return { dist: Math.sqrt(bestD2), signedLat: bestLat, pt: bestPt, tx: bestTx, ty: bestTy };
}

export function sampleTrackAt(t: IndexedTrack, s: number): { pt: Pt2; tx: number; ty: number } {
  const pts = t.pts;
  const cum = t.cum;
  let lo = 0;
  let hi = pts.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid]! <= s) lo = mid;
    else hi = mid - 1;
  }
  const a = pts[lo]!;
  const b = pts[lo + 1]!;
  const segLen = Math.max(1e-6, cum[lo + 1]! - cum[lo]!);
  const u = Math.max(0, Math.min(1, (s - cum[lo]!) / segLen));
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.max(1e-6, Math.hypot(dx, dy));
  return { pt: [a[0] + dx * u, a[1] + dy * u], tx: dx / len, ty: dy / len };
}
