// `clipWorldRingToLocalBox`, `pointInRingWithBbox`, `RingBands`, `buildRingBands`, `pointInBandedRing`, `clipSegmentToBox` and what goes with them.
import { clipRingToSquareBox, pointInPoly, type Pt } from '../geom-helpers.js';
import {
  collapseRunsOutsideBox,
  type LonLatRingEntry,
  type MeterRingWithBbox,
  projectPolyRingToMetersFast,
} from './get-world-water-index.js';
import { lonLatToLocalMeters } from '@fantasy-maps/core';

export function clipWorldRingToLocalBox(
  entry: LonLatRingEntry,
  originLon: number,
  originLat: number,
  qMinLon: number,
  qMaxLon: number,
  qMinLat: number,
  qMaxLat: number,
  mPerDegLon: number,
  mPerDegLat: number,
  clipBoundM: number,
): Pt[] | null {
  if (
    entry.maxLon < qMinLon ||
    entry.minLon > qMaxLon ||
    entry.maxLat < qMinLat ||
    entry.minLat > qMaxLat
  ) {
    return null;
  }

  const ring = entry.ring;
  const n = ring.length;
  if (n < 3) return null;

  let touchesBox = false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const pi = ring[i]!;
    const pj = ring[j]!;
    const xi = pi[0];
    const yi = pi[1];
    const xj = pj[0];
    const yj = pj[1];

    const segMinX = xi < xj ? xi : xj;
    const segMaxX = xi > xj ? xi : xj;
    const segMinY = yi < yj ? yi : yj;
    const segMaxY = yi > yj ? yi : yj;
    if (segMaxX >= qMinLon && segMinX <= qMaxLon && segMaxY >= qMinLat && segMinY <= qMaxLat) {
      touchesBox = true;
      break;
    }

    const intersect = yi > originLat !== yj > originLat && originLon < ((xj - xi) * (originLat - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }

  if (!touchesBox) {
    if (!inside) return null;
    return [
      [-clipBoundM, -clipBoundM],
      [clipBoundM, -clipBoundM],
      [clipBoundM, clipBoundM],
      [-clipBoundM, clipBoundM],
    ];
  }

  const proj = projectPolyRingToMetersFast(
    collapseRunsOutsideBox(ring, qMinLon, qMaxLon, qMinLat, qMaxLat),
    originLon,
    originLat,
    mPerDegLon,
    mPerDegLat,
  );
  const clipped = clipRingToSquareBox(proj, clipBoundM);
  return clipped.length >= 3 ? clipped : null;
}

export function pointInRingWithBbox(x: number, y: number, item: MeterRingWithBbox): boolean {
  const [minX, minY, maxX, maxY] = item.bbox;
  if (x < minX || x > maxX || y < minY || y > maxY) return false;
  return pointInPoly(x, y, item.ring);
}

/** A ring's edges filed under the horizontal bands they pass through (edge `i` runs from vertex `i - 1` to vertex `i`). */
export interface RingBands {
  minY: number;
  bandsPerMeter: number;
  lastBand: number;
  /** Band `b` holds `edges[start[b] .. start[b + 1])`. */
  start: Int32Array;
  edges: Int32Array;
}

/** Bands for a long ring, or null for one short enough to test edge by edge (or with no usable height). */
export function buildRingBands(item: MeterRingWithBbox): RingBands | null {
  const ring = item.ring;
  const n = ring.length;
  if (n < 24) return null;
  const minY = item.bbox[1];
  const span = item.bbox[3] - minY;
  if (!(span > 0) || !Number.isFinite(span)) return null;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(ring[i]![0]) || !Number.isFinite(ring[i]![1])) return null;
  }
  const bandCount = Math.min(256, n >> 1);
  const lastBand = bandCount - 1;
  const bandsPerMeter = bandCount / span;
  const bandOf = (y: number): number => Math.max(0, Math.min(lastBand, Math.floor((y - minY) * bandsPerMeter)));
  const start = new Int32Array(bandCount + 1);
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const yi = ring[i]![1];
    const yj = ring[j]![1];
    const lo = bandOf(yi < yj ? yi : yj);
    const hi = bandOf(yi < yj ? yj : yi);
    for (let b = lo; b <= hi; b++) start[b + 1]!++;
  }
  for (let b = 0; b < bandCount; b++) start[b + 1]! += start[b]!;
  const edges = new Int32Array(start[bandCount]!);
  const fill = start.slice(0, bandCount);
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const yi = ring[i]![1];
    const yj = ring[j]![1];
    const lo = bandOf(yi < yj ? yi : yj);
    const hi = bandOf(yi < yj ? yj : yi);
    for (let b = lo; b <= hi; b++) edges[fill[b]!++] = i;
  }
  return { minY, bandsPerMeter, lastBand, start, edges };
}

/**
 * `pointInRingWithBbox` for a ring with bands: the same crossing test edge for edge, run only on the
 * edges filed under the point's band. An edge counts only when the point's height lies within the
 * edge's own, and every such edge is in that band, so the crossings counted are the same ones.
 */
export function pointInBandedRing(x: number, y: number, item: MeterRingWithBbox, bands: RingBands): boolean {
  const [minX, minY, maxX, maxY] = item.bbox;
  if (x < minX || x > maxX || y < minY || y > maxY) return false;
  const ring = item.ring;
  const n = ring.length;
  let band = Math.floor((y - bands.minY) * bands.bandsPerMeter);
  if (band > bands.lastBand) band = bands.lastBand;
  const edges = bands.edges;
  let inside = false;
  for (let k = bands.start[band]!, end = bands.start[band + 1]!; k < end; k++) {
    const i = edges[k]!;
    const pi = ring[i]!;
    const pj = ring[i === 0 ? n - 1 : i - 1]!;
    const xi = pi[0];
    const yi = pi[1];
    const xj = pj[0];
    const yj = pj[1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function clipSegmentToBox(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  bound: number,
): [Pt, Pt] | null {
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  const check = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (
    !check(-dx, ax + bound) ||
    !check(dx, bound - ax) ||
    !check(-dy, ay + bound) ||
    !check(dy, bound - ay)
  ) {
    return null;
  }
  return [
    [ax + t0 * dx, ay + t0 * dy],
    [ax + t1 * dx, ay + t1 * dy],
  ];
}

export function clipCoordsToLocalRuns(
  coords: Float32Array,
  originLon: number,
  originLat: number,
  mPerDegLon: number,
  mPerDegLat: number,
  boundM: number,
): Pt[][] {
  const runs: Pt[][] = [];
  const count = coords.length >>> 1;
  if (count < 2) return runs;

  let cur: Pt[] = [];
  for (let i = 0; i < count - 1; i++) {
    const ax = (coords[i * 2]! - originLon) * mPerDegLon;
    const ay = (coords[i * 2 + 1]! - originLat) * mPerDegLat;
    const bx = (coords[(i + 1) * 2]! - originLon) * mPerDegLon;
    const by = (coords[(i + 1) * 2 + 1]! - originLat) * mPerDegLat;
    if (
      Math.max(ax, bx) < -boundM ||
      Math.min(ax, bx) > boundM ||
      Math.max(ay, by) < -boundM ||
      Math.min(ay, by) > boundM
    ) {
      if (cur.length >= 2) runs.push(cur);
      cur = [];
      continue;
    }
    const seg = clipSegmentToBox(ax, ay, bx, by, boundM);
    if (!seg) {
      if (cur.length >= 2) runs.push(cur);
      cur = [];
      continue;
    }
    const [p0, p1] = seg;
    if (cur.length === 0) {
      cur.push(p0, p1);
    } else {
      const prev = cur[cur.length - 1]!;
      if (Math.hypot(prev[0] - p0[0], prev[1] - p0[1]) < 0.5) {
        if (Math.hypot(prev[0] - p1[0], prev[1] - p1[1]) >= 0.25) cur.push(p1);
      } else {
        if (cur.length >= 2) runs.push(cur);
        cur = [p0, p1];
      }
    }
  }
  if (cur.length >= 2) runs.push(cur);
  return runs;
}

export function computeRiverHalfWidthM(discharge: number): number {
  const q = Math.max(0.05, discharge);
  return Math.max(8, Math.min(80, (14 + 14 * Math.pow(q, 0.42)) * 0.5));
}

export function extractRouteBearing(
  coords: Float32Array,
  fromStart: boolean,
  originLon: number,
  originLat: number,
  radiusMeters: number,
  minDistM: number,
): number | null {
  const count = coords.length >>> 1;
  if (count < 2) return null;

  const readPt = (idx: number): Pt =>
    lonLatToLocalMeters(originLon, originLat, coords[idx * 2]!, coords[idx * 2 + 1]!, radiusMeters);

  const p0 = readPt(fromStart ? 0 : count - 1);
  for (let step = 1; step < count; step++) {
    const idx = fromStart ? step : count - 1 - step;
    const p = readPt(idx);
    const dx = p[0] - p0[0];
    const dy = p[1] - p0[1];
    const d = Math.hypot(dx, dy);
    if (d >= minDistM || step === count - 1) {
      if (d > 1e-3) return Math.atan2(dy, dx);
    }
  }
  return null;
}
