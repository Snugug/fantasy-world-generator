// `Point2D`, `clamp`, `flatCoordsToLine`, `signedLonLatArea`, `pointInRing`, `normalizeClosedRing` and what goes with them.
import type { GeoBounds } from '@fantasy-maps/core';

/** scalarB tag on open-line passing loop / intermediate refuge features in the `rails` source (mirrored in renderer default-shaders.ts). */
export const PASSING_LOOP_SCALAR_B = -2;
/** scalarB tag on single-track open running rail lines (2.7 m physical single track; mirrored in renderer default-shaders.ts). */
export const SINGLE_TRACK_RAIL_SCALAR_B = -3;
/** scalarB tag on single-track railway river bridges (2.7 m single track inside stone parapets; mirrored in renderer default-shaders.ts). */
export const SINGLE_TRACK_BRIDGE_SCALAR_B = 6;

export type Point2D = [number, number];

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function flatCoordsToLine(coords: Float32Array): Array<Point2D> {
  const pts: Array<Point2D> = [];
  for (let i = 0; i < coords.length; i += 2) {
    pts.push([coords[i]!, coords[i + 1]!]);
  }
  return pts;
}

function signedLonLatArea(ring: ReadonlyArray<Point2D>): number {
  let area = 0;
  for (let i = 0, len = ring.length, j = len - 1; i < len; j = i++) {
    area += ring[j]![0] * ring[i]![1] - ring[i]![0] * ring[j]![1];
  }
  return area * 0.5;
}

function pointInRing(px: number, py: number, ring: ReadonlyArray<Point2D>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function normalizeClosedRing(raw: ReadonlyArray<Point2D>, wantCcw: boolean): Array<Point2D> {
  const ring: Array<Point2D> = raw.map((p) => [p[0], p[1]]);
  if (ring.length >= 2) {
    const first = ring[0]!;
    const last = ring[ring.length - 1]!;
    if (first[0] !== last[0] || first[1] !== last[1]) {
      ring.push([first[0], first[1]]);
    }
  }
  const area = signedLonLatArea(ring);
  if ((area > 0) !== wantCcw) {
    ring.reverse();
  }
  return ring;
}

const groupedRingsCache = new WeakMap<
  ReadonlyArray<ReadonlyArray<Point2D>>,
  Array<Array<Array<Point2D>>>
>();

export function groupRingsIntoPolygons(
  rings: ReadonlyArray<ReadonlyArray<Point2D>>,
): Array<Array<Array<Point2D>>> {
  const cached = groupedRingsCache.get(rings);
  if (cached) return cached;
  interface RingInfo {
    ring: ReadonlyArray<Point2D>;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    absArea: number;
  }

  const infos: RingInfo[] = [];
  for (const ring of rings) {
    if (ring.length < 4) continue;
    const absArea = Math.abs(signedLonLatArea(ring));
    if (absArea < 1e-14) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of ring) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    infos.push({ ring, minX, minY, maxX, maxY, absArea });
  }

  if (infos.length === 0) {
    const empty: Array<Array<Array<Point2D>>> = [];
    groupedRingsCache.set(rings, empty);
    return empty;
  }
  if (infos.length === 1) {
    const single = [[normalizeClosedRing(infos[0]!.ring, true)]];
    groupedRingsCache.set(rings, single);
    return single;
  }

  // Sort by absArea descending: any container of `i` MUST have index `j < i`.
  infos.sort((a, b) => b.absArea - a.absArea);

  const contains = (outerIdx: number, innerIdx: number): boolean => {
    const outer = infos[outerIdx]!;
    const inner = infos[innerIdx]!;
    if (outer.absArea <= inner.absArea) return false;
    if (
      inner.minX < outer.minX ||
      inner.maxX > outer.maxX ||
      inner.minY < outer.minY ||
      inner.maxY > outer.maxY
    ) {
      return false;
    }
    const openLen = Math.max(1, inner.ring.length - 1);
    const i0 = 0;
    const i1 = Math.floor(openLen / 3);
    const i2 = Math.floor((2 * openLen) / 3);
    let votes = 0;
    if (pointInRing(inner.ring[i0]![0], inner.ring[i0]![1], outer.ring)) votes++;
    if (pointInRing(inner.ring[i1]![0], inner.ring[i1]![1], outer.ring)) votes++;
    if (pointInRing(inner.ring[i2]![0], inner.ring[i2]![1], outer.ring)) votes++;
    return votes >= 2;
  };

  // Single pass: because `infos` is sorted descending by area, the last container `j < i`
  // with even depth is automatically the smallest-area containing outer ring!
  const depths = new Int32Array(infos.length);
  const smallestEvenContainer = new Int32Array(infos.length);
  smallestEvenContainer.fill(-1);
  for (let i = 0; i < infos.length; i++) {
    let d = 0;
    let bestOuter = -1;
    for (let j = 0; j < i; j++) {
      if (contains(j, i)) {
        d++;
        if ((depths[j]! & 1) === 0) bestOuter = j;
      }
    }
    depths[i] = d;
    smallestEvenContainer[i] = bestOuter;
  }

  const outerPolyByIdx = new Map<number, Array<Array<Point2D>>>();
  const polygons: Array<Array<Array<Point2D>>> = [];

  for (let i = 0; i < infos.length; i++) {
    if ((depths[i]! & 1) === 0) {
      const poly: Array<Array<Point2D>> = [normalizeClosedRing(infos[i]!.ring, true)];
      outerPolyByIdx.set(i, poly);
      polygons.push(poly);
    } else {
      const bestOuter = smallestEvenContainer[i]!;
      if (bestOuter >= 0) {
        outerPolyByIdx.get(bestOuter)!.push(normalizeClosedRing(infos[i]!.ring, false));
      } else {
        polygons.push([normalizeClosedRing(infos[i]!.ring, true)]);
      }
    }
  }

  groupedRingsCache.set(rings, polygons);
  return polygons;
}

export function isPointOnBounds(
  lon: number,
  lat: number,
  bounds: GeoBounds,
  epsLon: number,
  epsLat: number,
): boolean {
  return (
    Math.abs(lon - bounds.minLon) <= epsLon ||
    Math.abs(lon - bounds.maxLon) <= epsLon ||
    Math.abs(lat - bounds.minLat) <= epsLat ||
    Math.abs(lat - bounds.maxLat) <= epsLat
  );
}

function onSameBoundEdge(
  p0: Readonly<Point2D>,
  p1: Readonly<Point2D>,
  bounds: GeoBounds,
  epsLon: number,
  epsLat: number,
): boolean {
  return (
    (Math.abs(p0[0] - bounds.minLon) <= epsLon && Math.abs(p1[0] - bounds.minLon) <= epsLon) ||
    (Math.abs(p0[0] - bounds.maxLon) <= epsLon && Math.abs(p1[0] - bounds.maxLon) <= epsLon) ||
    (Math.abs(p0[1] - bounds.minLat) <= epsLat && Math.abs(p1[1] - bounds.minLat) <= epsLat) ||
    (Math.abs(p0[1] - bounds.maxLat) <= epsLat && Math.abs(p1[1] - bounds.maxLat) <= epsLat)
  );
}

export function appendInteriorCoastlineArcs(
  ring: ReadonlyArray<Point2D>,
  bounds: GeoBounds,
  epsLon: number,
  epsLat: number,
  category: number,
  outFeatures: GeoJSON.Feature[],
  scalarB: number = 0,
): void {
  if (ring.length < 2) return;
  let m = ring.length;
  if (
    m >= 2 &&
    Math.abs(ring[0]![0] - ring[m - 1]![0]) <= 1e-12 &&
    Math.abs(ring[0]![1] - ring[m - 1]![1]) <= 1e-12
  ) {
    m -= 1;
  }
  if (m < 2) return;

  const isBoundEdge = new Uint8Array(m);
  let hasBound = false;
  let hasInterior = false;
  for (let i = 0; i < m; i++) {
    const p0 = ring[i]!;
    const p1 = ring[(i + 1) % m]!;
    if (onSameBoundEdge(p0, p1, bounds, epsLon, epsLat)) {
      isBoundEdge[i] = 1;
      hasBound = true;
    } else {
      hasInterior = true;
    }
  }

  if (!hasInterior) return;

  if (!hasBound) {
    const closedCoords: Array<Point2D> = new Array(m + 1);
    for (let i = 0; i < m; i++) {
      closedCoords[i] = [ring[i]![0], ring[i]![1]];
    }
    closedCoords[m] = [ring[0]![0], ring[0]![1]];
    outFeatures.push({
      type: 'Feature',
      id: outFeatures.length + 1,
      properties: { category, scalarA: 1, scalarB },
      geometry: { type: 'LineString', coordinates: closedCoords },
    });
    return;
  }

  // Rotate start to a boundary edge so no interior shoreline arc wraps across the start index
  let startIdx = 0;
  for (let i = 0; i < m; i++) {
    if (isBoundEdge[i] === 1) {
      startIdx = i;
      break;
    }
  }

  let offset = 0;
  while (offset < m) {
    const idx = (startIdx + offset) % m;
    if (isBoundEdge[idx] === 1) {
      offset++;
      continue;
    }

    const arc: Array<Point2D> = [[ring[idx]![0], ring[idx]![1]]];
    while (offset < m && isBoundEdge[(startIdx + offset) % m] === 0) {
      const nextPt = ring[(startIdx + offset + 1) % m]!;
      arc.push([nextPt[0], nextPt[1]]);
      offset++;
    }

    if (arc.length >= 2) {
      outFeatures.push({
        type: 'Feature',
        id: outFeatures.length + 1,
        properties: { category, scalarA: 1, scalarB },
        geometry: { type: 'LineString', coordinates: arc },
      });
    }
  }
}

export interface VoronoiTopology {
  vStride: number;
  edgeCount: number;
  edgeU: Int32Array;
  edgeV: Int32Array;
  edgeLeft: Int32Array;
  edgeRight: Int32Array;
  dispLon: Float64Array;
  dispLat: Float64Array;
  onMapBound: Uint8Array;
}

/** Zero-allocation numeric undirected-segment deduplication (`lo -> hi | hi[]`). */
export function markSegmentSeen(seen: Map<number, number | number[]>, ka: number, kb: number): boolean {
  const lo = ka < kb ? ka : kb;
  const hi = ka < kb ? kb : ka;
  const cur = seen.get(lo);
  if (cur === undefined) {
    seen.set(lo, hi);
    return false;
  }
  if (typeof cur === 'number') {
    if (cur === hi) return true;
    seen.set(lo, [cur, hi]);
    return false;
  }
  if (cur.includes(hi)) return true;
  cur.push(hi);
  return false;
}
