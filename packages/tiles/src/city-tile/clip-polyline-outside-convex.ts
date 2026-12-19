// `MacroTransitSource`, `IndexedMacroLineFeature`, `indexMacroLineCollection`, `clipPolylineOutsideConvex`, `clipPolylineOutsideCircle`, `minDistSqPolylineToPoint` and what goes with them.
import { lonLatToMercatorNormalized } from '@fantasy-maps/core';
import type { Pt2 } from './clip-polygon-to-rect.js';
import { flushKeptRun, type KeptRuns, pushKeptPoint } from './kept-runs.js';

export type MacroTransitSource =
  | 'routes'
  | 'rails'
  | 'rail-services'
  | 'airships'
  | 'teleportation';

export interface IndexedMacroLineFeature {
  id: number;
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
  coords: ReadonlyArray<readonly [number, number]>;
  mercator: Float64Array;
  chunks: Float64Array;
  tags: Record<string, unknown>;
}

const MACRO_CHUNK_SEGMENTS = 32;

/** The box `[minX, minY, maxX, maxY]` of each run of `MACRO_CHUNK_SEGMENTS` segments of a line of `n` Mercator points. */
function mercatorChunkBoxes(mercator: Float64Array, n: number): Float64Array {
  const chunkCount = Math.ceil((n - 1) / MACRO_CHUNK_SEGMENTS);
  const chunks = new Float64Array(chunkCount * 4);
  for (let c = 0; c < chunkCount; c++) {
    const iStart = c * MACRO_CHUNK_SEGMENTS;
    const iEnd = Math.min(n - 1, (c + 1) * MACRO_CHUNK_SEGMENTS);
    let cMinX = Infinity;
    let cMinY = Infinity;
    let cMaxX = -Infinity;
    let cMaxY = -Infinity;
    for (let i = iStart; i <= iEnd; i++) {
      const nx = mercator[i * 2]!;
      const ny = mercator[i * 2 + 1]!;
      if (nx < cMinX) cMinX = nx;
      if (ny < cMinY) cMinY = ny;
      if (nx > cMaxX) cMaxX = nx;
      if (ny > cMaxY) cMaxY = ny;
    }
    const b = c * 4;
    chunks[b] = cMinX;
    chunks[b + 1] = cMinY;
    chunks[b + 2] = cMaxX;
    chunks[b + 3] = cMaxY;
  }
  return chunks;
}

export function indexMacroLineCollection(
  collection: GeoJSON.FeatureCollection | undefined,
): IndexedMacroLineFeature[] {
  if (!collection) return [];
  const out: IndexedMacroLineFeature[] = [];
  for (const f of collection.features) {
    if (f.geometry?.type !== 'LineString') continue;
    const raw = f.geometry.coordinates;
    const n = raw.length;
    if (n < 2) continue;
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    const coords: Array<[number, number]> = new Array(n);
    const mercator = new Float64Array(n * 2);
    for (let i = 0; i < n; i++) {
      const lon = raw[i]![0]!;
      const lat = raw[i]![1]!;
      coords[i] = [lon, lat];
      const [nx, ny] = lonLatToMercatorNormalized(lon, lat);
      mercator[i * 2] = nx;
      mercator[i * 2 + 1] = ny;
      if (lon < minLon) minLon = lon;
      if (lat < minLat) minLat = lat;
      if (lon > maxLon) maxLon = lon;
      if (lat > maxLat) maxLat = lat;
    }
    const chunks = mercatorChunkBoxes(mercator, n);
    const id = typeof f.id === 'number' ? f.id : Number(f.id ?? 0) || 0;
    out.push({
      id,
      minLon,
      minLat,
      maxLon,
      maxLat,
      coords,
      mercator,
      chunks,
      tags: (f.properties ?? {}) as Record<string, unknown>,
    });
  }
  return out;
}

/**
 * The parts of a polyline outside a convex polygon (counter-clockwise or clockwise), each segment
 * cut where it enters and leaves it (Cyrus–Beck).
 */
export function clipPolylineOutsideConvex(pts: ReadonlyArray<Pt2>, poly: ReadonlyArray<Pt2>): Pt2[][] {
  if (pts.length < 2) return [];
  let area = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) area += poly[j]![0] * poly[i]![1] - poly[i]![0] * poly[j]![1];
  const sign = area >= 0 ? 1 : -1;
  const runs: Pt2[][] = [];
  let cur: Pt2[] = [];
  const pushPt = (p: Pt2): void => {
    const prev = cur[cur.length - 1];
    if (!prev || Math.abs(p[0] - prev[0]) + Math.abs(p[1] - prev[1]) > 1e-6) cur.push(p);
  };
  const flush = (): void => {
    if (cur.length >= 2) runs.push(cur);
    cur = [];
  };
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    // Inside where every edge's inward side function is >= 0: t in [t0, t1].
    let t0 = 0;
    let t1 = 1;
    for (let k = 0, j = poly.length - 1; k < poly.length && t0 <= t1; j = k++) {
      const p = poly[j]!;
      const q = poly[k]!;
      const ex = q[0] - p[0];
      const ey = q[1] - p[1];
      const f0 = sign * (ex * (a[1] - p[1]) - ey * (a[0] - p[0]));
      const df = sign * (ex * dy - ey * dx);
      if (Math.abs(df) < 1e-12) {
        if (f0 < 0) t1 = -1;
      } else if (df > 0) t0 = Math.max(t0, -f0 / df);
      else t1 = Math.min(t1, -f0 / df);
    }
    if (t0 >= t1) {
      if (cur.length === 0) pushPt([a[0], a[1]]);
      pushPt([b[0], b[1]]);
      continue;
    }
    if (t0 > 0) {
      if (cur.length === 0) pushPt([a[0], a[1]]);
      pushPt([a[0] + dx * t0, a[1] + dy * t0]);
    }
    flush();
    if (t1 < 1) pushPt([a[0] + dx * t1, a[1] + dy * t1]), pushPt([b[0], b[1]]);
  }
  flush();
  return runs;
}

/** Clips a polyline to keep ONLY portions strictly outside the circle `(cx, cy, r)`. */
export function clipPolylineOutsideCircle(
  pts: ReadonlyArray<Pt2>,
  cx: number,
  cy: number,
  r: number,
): Pt2[][] {
  if (pts.length < 2 || r <= 0) return pts.length >= 2 ? [pts.map((p): Pt2 => [p[0], p[1]])] : [];
  const r2 = r * r;
  const kept: KeptRuns = { runs: [], cur: [] };

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const ax = a[0] - cx;
    const ay = a[1] - cy;
    const bx = b[0] - cx;
    const by = b[1] - cy;
    const aOut = ax * ax + ay * ay >= r2;
    const bOut = bx * bx + by * by >= r2;
    const dx = bx - ax;
    const dy = by - ay;
    const A = dx * dx + dy * dy;

    if (A < 1e-9) continue;
    const B = 2 * (ax * dx + ay * dy);
    const C = ax * ax + ay * ay - r2;
    const disc = B * B - 4 * A * C;

    if (disc <= 0) {
      if (aOut && bOut) {
        if (kept.cur.length === 0) pushKeptPoint(kept, [a[0], a[1]]);
        pushKeptPoint(kept, [b[0], b[1]]);
      } else {
        flushKeptRun(kept);
      }
      continue;
    }

    const sqrtD = Math.sqrt(disc);
    const t0 = (-B - sqrtD) / (2 * A);
    const t1 = (-B + sqrtD) / (2 * A);

    // Keep intervals in [0, 1] strictly outside (t0, t1)
    if (t1 <= 0 || t0 >= 1) {
      if (aOut && bOut) {
        if (kept.cur.length === 0) pushKeptPoint(kept, [a[0], a[1]]);
        pushKeptPoint(kept, [b[0], b[1]]);
      } else {
        flushKeptRun(kept);
      }
    } else if (t0 <= 0 && t1 >= 1) {
      flushKeptRun(kept);
    } else if (t0 > 0 && t1 < 1) {
      // Chord pierces circle: keep [0, t0] and [t1, 1] as two separate runs
      if (kept.cur.length === 0) pushKeptPoint(kept, [a[0], a[1]]);
      pushKeptPoint(kept, [a[0] + dx * t0, a[1] + dy * t0]);
      flushKeptRun(kept);
      pushKeptPoint(kept, [a[0] + dx * t1, a[1] + dy * t1]);
      pushKeptPoint(kept, [b[0], b[1]]);
    } else if (t0 > 0) {
      // Enters circle at t0: keep [0, t0] then flush
      if (kept.cur.length === 0) pushKeptPoint(kept, [a[0], a[1]]);
      pushKeptPoint(kept, [a[0] + dx * t0, a[1] + dy * t0]);
      flushKeptRun(kept);
    } else {
      // Exits circle at t1: start fresh run [t1, 1]
      flushKeptRun(kept);
      pushKeptPoint(kept, [a[0] + dx * t1, a[1] + dy * t1]);
      pushKeptPoint(kept, [b[0], b[1]]);
    }
  }
  flushKeptRun(kept);
  return kept.runs;
}

export function minDistSqPolylineToPoint(pts: ReadonlyArray<Pt2>, px: number, py: number): number {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const u = l2 > 1e-9 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2)) : 0;
    const d2 = (px - (a[0] + u * dx)) ** 2 + (py - (a[1] + u * dy)) ** 2;
    if (d2 < best) best = d2;
  }
  return best;
}

/**
 * Smooth C1 cosine-bell diffeomorphism `p' = p + 0.5*(1 + cos(pi*r/R))*H` (valid whenever R >= 2.2*|H|).
 * Subdivides only segments passing through `r < R` so deflected rail/airship/sea/ley curves stay silky smooth.
 */
export function deflectPolylineToHub(
  pts: ReadonlyArray<Pt2>,
  originX: number,
  originY: number,
  shiftX: number,
  shiftY: number,
  deflectR: number,
  maxStepTileUnits: number,
): Pt2[] {
  if (pts.length < 2 || deflectR <= 0) return pts.map((p): Pt2 => [p[0], p[1]]);
  const sub: Pt2[] = [[pts[0]![0], pts[0]![1]]];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const sMinX = a[0] < b[0] ? a[0] : b[0];
    const sMaxX = a[0] > b[0] ? a[0] : b[0];
    const sMinY = a[1] < b[1] ? a[1] : b[1];
    const sMaxY = a[1] > b[1] ? a[1] : b[1];
    if (
      sMaxX >= originX - deflectR &&
      sMinX <= originX + deflectR &&
      sMaxY >= originY - deflectR &&
      sMinY <= originY + deflectR
    ) {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.max(1, Math.min(48, Math.ceil(len / maxStepTileUnits)));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        sub.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    } else {
      sub.push([b[0], b[1]]);
    }
  }

  for (let i = 0; i < sub.length; i++) {
    const p = sub[i]!;
    const dx = p[0] - originX;
    const dy = p[1] - originY;
    const r = Math.hypot(dx, dy);
    if (r < deflectR) {
      const w = 0.5 * (1 + Math.cos((Math.PI * r) / deflectR));
      p[0] += w * shiftX;
      p[1] += w * shiftY;
    }
  }
  return sub;
}
