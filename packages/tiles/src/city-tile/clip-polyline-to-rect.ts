// `clipSegmentLiangBarsky`, `clipPolylineToRect`, `projectQuantizedPairs`, `buildingRoleCode`, `landmarkRoleCode`, `CityCompiledTileLayers` and what goes with them.
import type { LineGpuBuffers } from '../line-buffer.js';
import type { PolygonGpuBuffers } from '../polygon-buffer.js';
import type { SymbolGpuBuffers } from '../symbol-buffer.js';
import { CITY_LINE_SOURCES, CITY_POLYGON_SOURCES, CITY_SYMBOL_SOURCES, CLIP_MAX, CLIP_MIN, type Pt2 } from './clip-polygon-to-rect.js';
import {
  CITY_METER_SCALE,
  CITY_POLY_ROLE,
  type CityBuildingKind,
  type CityLandmarkPartRole,
  type RealizedSettlementGeometry,
} from '@fantasy-maps/core';

function clipSegmentLiangBarsky(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): [Pt2, Pt2, boolean, boolean, number] | null {
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;

  // Check -dx, ax - minX
  if (Math.abs(dx) < 1e-12) {
    if (ax - minX < 0 || maxX - ax < 0) return null;
  } else {
    const r0 = (ax - minX) / -dx;
    if (-dx < 0) {
      if (r0 > t1) return null;
      if (r0 > t0) t0 = r0;
    } else {
      if (r0 < t0) return null;
      if (r0 < t1) t1 = r0;
    }
    const r1 = (maxX - ax) / dx;
    if (dx < 0) {
      if (r1 > t1) return null;
      if (r1 > t0) t0 = r1;
    } else {
      if (r1 < t0) return null;
      if (r1 < t1) t1 = r1;
    }
  }

  // Check -dy, ay - minY and dy, maxY - ay
  if (Math.abs(dy) < 1e-12) {
    if (ay - minY < 0 || maxY - ay < 0) return null;
  } else {
    const r2 = (ay - minY) / -dy;
    if (-dy < 0) {
      if (r2 > t1) return null;
      if (r2 > t0) t0 = r2;
    } else {
      if (r2 < t0) return null;
      if (r2 < t1) t1 = r2;
    }
    const r3 = (maxY - ay) / dy;
    if (dy < 0) {
      if (r3 > t1) return null;
      if (r3 > t0) t0 = r3;
    } else {
      if (r3 < t0) return null;
      if (r3 < t1) t1 = r3;
    }
  }

  return [
    [ax + t0 * dx, ay + t0 * dy],
    [ax + t1 * dx, ay + t1 * dy],
    t0 > 1e-6,
    t1 < 1 - 1e-6,
    t0,
  ];
}

export interface ClippedPolylineRun {
  pts: Pt2[];
  /** Cumulative arc-length in tile units from `pts[0]` of the unclipped polyline to the start of this run. */
  startDist: number;
}

export function clipPolylineToRectWithDistances(
  pts: ReadonlyArray<Pt2>,
  minX: number = CLIP_MIN,
  minY: number = CLIP_MIN,
  maxX: number = CLIP_MAX,
  maxY: number = CLIP_MAX,
): ClippedPolylineRun[] {
  const runs: ClippedPolylineRun[] = [];
  let current: Pt2[] = [];
  let currentStartDist = 0;
  let cumDist = 0;

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const clipped = clipSegmentLiangBarsky(a[0], a[1], b[0], b[1], minX, minY, maxX, maxY);
    if (!clipped) {
      if (current.length >= 2) runs.push({ pts: current, startDist: currentStartDist });
      current = [];
      cumDist += segLen;
      continue;
    }
    const [p0, p1, clippedStart, clippedEnd, t0] = clipped;
    if (clippedStart || current.length === 0) {
      if (current.length >= 2) runs.push({ pts: current, startDist: currentStartDist });
      currentStartDist = cumDist + t0 * segLen;
      current = [p0, p1];
    } else {
      current.push(p1);
    }
    if (clippedEnd) {
      if (current.length >= 2) runs.push({ pts: current, startDist: currentStartDist });
      current = [];
    }
    cumDist += segLen;
  }
  if (current.length >= 2) runs.push({ pts: current, startDist: currentStartDist });
  return runs;
}

export function clipPolylineToRect(
  pts: ReadonlyArray<Pt2>,
  minX: number = CLIP_MIN,
  minY: number = CLIP_MIN,
  maxX: number = CLIP_MAX,
  maxY: number = CLIP_MAX,
): Pt2[][] {
  return clipPolylineToRectWithDistances(pts, minX, minY, maxX, maxY).map((r) => r.pts);
}

export function projectQuantizedPairs(
  coords: Int16Array,
  originX: number,
  originY: number,
  scale: number,
): Pt2[] {
  const count = coords.length >>> 1;
  const out: Pt2[] = new Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = [
      originX + (coords[i * 2]! / CITY_METER_SCALE) * scale,
      originY - (coords[i * 2 + 1]! / CITY_METER_SCALE) * scale,
    ];
  }
  return out;
}

export function buildingRoleCode(kind: CityBuildingKind): number {
  if (kind === 'dock') return CITY_POLY_ROLE['building-waterfront'];
  if (
    kind === 'residential' ||
    kind === 'commercial' ||
    kind === 'workshop' ||
    kind === 'warehouse' ||
    kind === 'barn'
  ) {
    return CITY_POLY_ROLE['building-standard'];
  }
  return CITY_POLY_ROLE['building-specialty'];
}

export function landmarkRoleCode(role: CityLandmarkPartRole): number {
  switch (role) {
    case 'plinth':
    case 'precinct':
    case 'track':
      return CITY_POLY_ROLE['landmark-plinth'];
    case 'main':
    case 'wing':
      return CITY_POLY_ROLE['landmark-main'];
    case 'tower':
    case 'dome':
      return CITY_POLY_ROLE['landmark-crown'];
    case 'courtyard':
      return CITY_POLY_ROLE['landmark-court'];
    case 'water':
      return CITY_POLY_ROLE['landmark-water'];
    case 'subterranean':
      return CITY_POLY_ROLE['landmark-subterranean'];
  }
}

export interface CityCompiledTileLayers {
  polygons: Record<(typeof CITY_POLYGON_SOURCES)[number], PolygonGpuBuffers>;
  lines: Record<(typeof CITY_LINE_SOURCES)[number], LineGpuBuffers>;
  symbols: Record<(typeof CITY_SYMBOL_SOURCES)[number], SymbolGpuBuffers>;
}

export function emptyCityLayers(): CityCompiledTileLayers {
  return {
    polygons: {
      'city-ground': { vertices: new Float32Array(0), indices: new Uint32Array(0) },
      'city-rail-ground': { vertices: new Float32Array(0), indices: new Uint32Array(0) },
      'city-water': { vertices: new Float32Array(0), indices: new Uint32Array(0) },
      'city-buildings': { vertices: new Float32Array(0), indices: new Uint32Array(0) },
    },
    lines: {
      'city-streets': { vertices: new Float32Array(0), indices: new Uint32Array(0) },
      'city-rail-tracks': { vertices: new Float32Array(0), indices: new Uint32Array(0) },
      'city-walls': { vertices: new Float32Array(0), indices: new Uint32Array(0) },
      'city-details': { vertices: new Float32Array(0), indices: new Uint32Array(0) },
      'city-rail-details': { vertices: new Float32Array(0), indices: new Uint32Array(0) },
    },
    symbols: {
      'city-micro-labels': { vertices: new Float32Array(0), indices: new Uint32Array(0) },
    },
  };
}

export function shiftProjectedRing(ring: ReadonlyArray<Pt2>, dx: number, dy: number): Pt2[] {
  const n = ring.length;
  const out: Pt2[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const p = ring[i]!;
    out[i] = [p[0] + dx, p[1] + dy];
  }
  return out;
}

export interface CityQuantizedBBoxes {
  groundAreas: Int16Array;
  waterAreas: Int16Array;
  waterLines: Int16Array;
  streets: Int16Array;
  walls: Int16Array;
  fortNodes: Int16Array;
  buildings: Int16Array;
}

const cityBBoxCache = new WeakMap<RealizedSettlementGeometry, CityQuantizedBBoxes>();

function computeQuantizedArrayBBoxes(items: ReadonlyArray<{ ring?: Int16Array; coords?: Int16Array }>): Int16Array {
  const out = new Int16Array(items.length * 4);
  for (let i = 0; i < items.length; i++) {
    const buf = items[i]!.ring ?? items[i]!.coords!;
    let minX = 32767;
    let minY = 32767;
    let maxX = -32768;
    let maxY = -32768;
    for (let k = 0; k + 1 < buf.length; k += 2) {
      const x = buf[k]!;
      const y = buf[k + 1]!;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    const base = i * 4;
    out[base] = minX;
    out[base + 1] = minY;
    out[base + 2] = maxX;
    out[base + 3] = maxY;
  }
  return out;
}

export function getCityQuantizedBBoxes(geom: RealizedSettlementGeometry): CityQuantizedBBoxes {
  let cached = cityBBoxCache.get(geom);
  if (cached) return cached;
  cached = {
    groundAreas: computeQuantizedArrayBBoxes(geom.groundAreas),
    waterAreas: computeQuantizedArrayBBoxes(geom.waterAreas),
    waterLines: computeQuantizedArrayBBoxes(geom.waterLines),
    streets: computeQuantizedArrayBBoxes(geom.streets),
    walls: computeQuantizedArrayBBoxes(geom.walls),
    fortNodes: computeQuantizedArrayBBoxes(geom.fortNodes),
    buildings: computeQuantizedArrayBBoxes(geom.buildings),
  };
  cityBBoxCache.set(geom, cached);
  return cached;
}
