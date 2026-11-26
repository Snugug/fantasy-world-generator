/// <reference path="./vendor-types.d.ts" />
import RBush from 'rbush';
import {
  CITY_LINE_KIND,
  CITY_METER_SCALE,
  CITY_POLY_ROLE,
  degToRad,
  lonLatToTileLocal,
  radToDeg,
  tileXYToBounds,
  type CityBuildingKind,
  type CityLandmarkPartRole,
  type RealizedSettlementGeometry,
  type Settlement,
  type SettlementGeometryResolver,
  type TileCoord,
  type WorldState,
} from '@fantasy-maps/core';
import { extrudeVtLines, type LineGpuBuffers } from './line-buffer.js';
import { triangulateVtPolygons, type PolygonGpuBuffers, type VtLikeFeature } from './polygon-buffer.js';
import type { SdfGlyphAtlas } from './sdf-atlas.js';
import { layoutTileSymbols, type SymbolGpuBuffers } from './symbol-buffer.js';

export const CITY_POLYGON_SOURCES = ['city-ground', 'city-water', 'city-buildings'] as const;
export const CITY_LINE_SOURCES = ['city-streets', 'city-walls', 'city-details'] as const;
export const CITY_SYMBOL_SOURCES = ['city-micro-labels'] as const;

const CLIP_MIN = -128;
const CLIP_MAX = 4224;

type Pt2 = [number, number];

export interface IndexedSettlementBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  settlement: Settlement;
}

export class SettlementBBoxIndex {
  private readonly tree = new RBush<IndexedSettlementBox>();

  constructor(state: WorldState) {
    const radiusM = state.meta.planetRadiusMeters;
    const items: IndexedSettlementBox[] = state.settlements.map((s) => {
      let maxLonR = 0;
      let maxLatR = 0;
      for (const [lon, lat] of s.boundaryPolygon) {
        const dl = Math.abs(lon - s.lon);
        const dt = Math.abs(lat - s.lat);
        if (dl > maxLonR) maxLonR = dl;
        if (dt > maxLatR) maxLatR = dt;
      }
      const cosLat = Math.max(0.05, Math.cos(degToRad(s.lat)));
      const minPadLat = radToDeg(10_500 / radiusM);
      const minPadLon = radToDeg(10_500 / (radiusM * cosLat));
      const padLon = Math.max(maxLonR * 5.0, minPadLon);
      const padLat = Math.max(maxLatR * 5.0, minPadLat);
      return {
        minX: s.lon - padLon,
        minY: s.lat - padLat,
        maxX: s.lon + padLon,
        maxY: s.lat + padLat,
        settlement: s,
      };
    });
    this.tree.load(items);
  }

  searchBounds(minLon: number, minLat: number, maxLon: number, maxLat: number): Settlement[] {
    return this.tree
      .search({ minX: minLon, minY: minLat, maxX: maxLon, maxY: maxLat })
      .map((item) => item.settlement);
  }
}

export function buildSettlementBBoxIndex(state: WorldState): SettlementBBoxIndex {
  return new SettlementBBoxIndex(state);
}

function signedArea2D(pts: ReadonlyArray<Pt2>): number {
  let area = 0;
  for (let i = 0, n = pts.length, j = n - 1; i < n; j = i++) {
    area += (pts[j]![0] - pts[i]![0]) * (pts[i]![1] + pts[j]![1]);
  }
  return area * 0.5;
}

function ensureClosedWinding(ring: Pt2[], wantPositiveArea: boolean): Pt2[] | null {
  if (ring.length < 3) return null;
  const dedup: Pt2[] = [];
  for (const p of ring) {
    const prev = dedup[dedup.length - 1];
    if (!prev || Math.abs(p[0] - prev[0]) > 1e-3 || Math.abs(p[1] - prev[1]) > 1e-3) {
      dedup.push([p[0], p[1]]);
    }
  }
  if (
    dedup.length >= 2 &&
    Math.abs(dedup[0]![0] - dedup[dedup.length - 1]![0]) <= 1e-3 &&
    Math.abs(dedup[0]![1] - dedup[dedup.length - 1]![1]) <= 1e-3
  ) {
    dedup.pop();
  }
  if (dedup.length < 3) return null;
  const area = signedArea2D(dedup);
  if (Math.abs(area) < 0.25) return null;
  if ((area > 0) !== wantPositiveArea) {
    dedup.reverse();
  }
  dedup.push([dedup[0]![0], dedup[0]![1]]);
  return dedup;
}

export function clipPolygonToRect(
  ring: ReadonlyArray<Pt2>,
  minX: number = CLIP_MIN,
  minY: number = CLIP_MIN,
  maxX: number = CLIP_MAX,
  maxY: number = CLIP_MAX,
  wantPositiveArea: boolean = true,
): Pt2[] | null {
  if (ring.length < 3) return null;
  let rMinX = Infinity;
  let rMinY = Infinity;
  let rMaxX = -Infinity;
  let rMaxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < rMinX) rMinX = x;
    if (y < rMinY) rMinY = y;
    if (x > rMaxX) rMaxX = x;
    if (y > rMaxY) rMaxY = y;
  }
  if (rMaxX < minX || rMinX > maxX || rMaxY < minY || rMinY > maxY) return null;
  if (rMinX >= minX && rMaxX <= maxX && rMinY >= minY && rMaxY <= maxY) {
    return ensureClosedWinding(ring as Pt2[], wantPositiveArea);
  }

  const clipEdge = (
    poly: Pt2[],
    inside: (p: Pt2) => boolean,
    intersect: (a: Pt2, b: Pt2) => Pt2,
  ): Pt2[] => {
    if (poly.length === 0) return [];
    const out: Pt2[] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      const aIn = inside(a);
      const bIn = inside(b);
      if (aIn && bIn) {
        out.push(b);
      } else if (aIn && !bIn) {
        out.push(intersect(a, b));
      } else if (!aIn && bIn) {
        out.push(intersect(a, b), b);
      }
    }
    return out;
  };

  let pts: Pt2[] = ring.map((p) => [p[0], p[1]]);
  pts = clipEdge(
    pts,
    (p) => p[0] >= minX,
    (a, b) => {
      const t = (minX - a[0]) / (b[0] - a[0] || 1e-9);
      return [minX, a[1] + t * (b[1] - a[1])];
    },
  );
  pts = clipEdge(
    pts,
    (p) => p[0] <= maxX,
    (a, b) => {
      const t = (maxX - a[0]) / (b[0] - a[0] || 1e-9);
      return [maxX, a[1] + t * (b[1] - a[1])];
    },
  );
  pts = clipEdge(
    pts,
    (p) => p[1] >= minY,
    (a, b) => {
      const t = (minY - a[1]) / (b[1] - a[1] || 1e-9);
      return [a[0] + t * (b[0] - a[0]), minY];
    },
  );
  pts = clipEdge(
    pts,
    (p) => p[1] <= maxY,
    (a, b) => {
      const t = (maxY - a[1]) / (b[1] - a[1] || 1e-9);
      return [a[0] + t * (b[0] - a[0]), maxY];
    },
  );

  return ensureClosedWinding(pts, wantPositiveArea);
}

function clipSegmentLiangBarsky(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): [Pt2, Pt2, boolean, boolean] | null {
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
  ];
}

export function clipPolylineToRect(
  pts: ReadonlyArray<Pt2>,
  minX: number = CLIP_MIN,
  minY: number = CLIP_MIN,
  maxX: number = CLIP_MAX,
  maxY: number = CLIP_MAX,
): Pt2[][] {
  const runs: Pt2[][] = [];
  let current: Pt2[] = [];

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const clipped = clipSegmentLiangBarsky(a[0], a[1], b[0], b[1], minX, minY, maxX, maxY);
    if (!clipped) {
      if (current.length >= 2) runs.push(current);
      current = [];
      continue;
    }
    const [p0, p1, clippedStart, clippedEnd] = clipped;
    if (clippedStart || current.length === 0) {
      if (current.length >= 2) runs.push(current);
      current = [p0, p1];
    } else {
      current.push(p1);
    }
    if (clippedEnd) {
      if (current.length >= 2) runs.push(current);
      current = [];
    }
  }
  if (current.length >= 2) runs.push(current);
  return runs;
}

function projectQuantizedPairs(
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

function buildingRoleCode(kind: CityBuildingKind): number {
  if (kind === 'dock') return CITY_POLY_ROLE['building-waterfront'];
  if (
    kind === 'residential' ||
    kind === 'commercial' ||
    kind === 'workshop' ||
    kind === 'warehouse'
  ) {
    return CITY_POLY_ROLE['building-standard'];
  }
  return CITY_POLY_ROLE['building-specialty'];
}

function landmarkRoleCode(role: CityLandmarkPartRole): number {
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

function emptyCityLayers(): CityCompiledTileLayers {
  return {
    polygons: {
      'city-ground': { vertices: new Float32Array(0), indices: new Uint32Array(0) },
      'city-water': { vertices: new Float32Array(0), indices: new Uint32Array(0) },
      'city-buildings': { vertices: new Float32Array(0), indices: new Uint32Array(0) },
    },
    lines: {
      'city-streets': { vertices: new Float32Array(0), indices: new Uint32Array(0) },
      'city-walls': { vertices: new Float32Array(0), indices: new Uint32Array(0) },
      'city-details': { vertices: new Float32Array(0), indices: new Uint32Array(0) },
    },
    symbols: {
      'city-micro-labels': { vertices: new Float32Array(0), indices: new Uint32Array(0) },
    },
  };
}

function shiftProjectedRing(ring: ReadonlyArray<Pt2>, dx: number, dy: number): Pt2[] {
  const n = ring.length;
  const out: Pt2[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const p = ring[i]!;
    out[i] = [p[0] + dx, p[1] + dy];
  }
  return out;
}

interface CityQuantizedBBoxes {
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

function getCityQuantizedBBoxes(geom: RealizedSettlementGeometry): CityQuantizedBBoxes {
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

export function compileCityTileLayers(
  state: WorldState,
  coord: TileCoord,
  bboxIndex: SettlementBBoxIndex,
  atlas: SdfGlyphAtlas,
  resolveSettlementGeometry?: SettlementGeometryResolver,
): CityCompiledTileLayers {
  if (coord.z < 7) return emptyCityLayers();

  const bounds = tileXYToBounds(coord);
  const padLon = (bounds.maxLon - bounds.minLon) * 0.04;
  const padLat = (bounds.maxLat - bounds.minLat) * 0.04;
  const candidates = bboxIndex.searchBounds(
    bounds.minLon - padLon,
    bounds.minLat - padLat,
    bounds.maxLon + padLon,
    bounds.maxLat + padLat,
  );
  if (candidates.length === 0) return emptyCityLayers();

  const groundFeats: VtLikeFeature[] = [];
  const waterFeats: VtLikeFeature[] = [];
  const shadowFeats: VtLikeFeature[] = [];
  const buildingFeats: VtLikeFeature[] = [];
  const streetFeats: VtLikeFeature[] = [];
  const wallFeats: VtLikeFeature[] = [];
  const detailFeats: VtLikeFeature[] = [];
  const microLabelFeats: VtLikeFeature[] = [];

  const radiusM = state.meta.planetRadiusMeters;
  const zoomMax = coord.z + 1;

  const pushClippedPoly = (
    target: VtLikeFeature[],
    id: number,
    outerCoords: Int16Array,
    holes: readonly Int16Array[] | undefined,
    originX: number,
    originY: number,
    scale: number,
    category: number,
    scalarA: number,
    scalarB: number,
    offsetX = 0,
    offsetY = 0,
  ): Pt2[] | null => {
    const projOuter = projectQuantizedPairs(outerCoords, originX + offsetX, originY + offsetY, scale);
    const clippedOuter = clipPolygonToRect(projOuter, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX, true);
    if (!clippedOuter) return null;

    const rings: Pt2[][] = [clippedOuter];
    if (holes) {
      for (const h of holes) {
        const projHole = projectQuantizedPairs(h, originX + offsetX, originY + offsetY, scale);
        const clippedHole = clipPolygonToRect(projHole, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX, false);
        if (clippedHole) rings.push(clippedHole);
      }
    }
    target.push({
      id,
      type: 3,
      tags: { category, scalarA, scalarB },
      geometry: rings,
    });
    return projOuter;
  };

  const pushClippedProjectedPoly = (
    target: VtLikeFeature[],
    id: number,
    projOuter: Pt2[],
    projHoles: ReadonlyArray<Pt2[]> | null,
    category: number,
    scalarA: number,
    scalarB: number,
  ): boolean => {
    const clippedOuter = clipPolygonToRect(projOuter, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX, true);
    if (!clippedOuter) return false;
    const rings: Pt2[][] = [clippedOuter];
    if (projHoles) {
      for (let hi = 0; hi < projHoles.length; hi++) {
        const clippedHole = clipPolygonToRect(projHoles[hi]!, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX, false);
        if (clippedHole) rings.push(clippedHole);
      }
    }
    target.push({
      id,
      type: 3,
      tags: { category, scalarA, scalarB },
      geometry: rings,
    });
    return true;
  };

  const pushClosedOutline = (
    id: number,
    rawRing: ReadonlyArray<Pt2>,
    styleIndex: number,
    widthTileUnits: number,
    lineKind: number,
    strictlyInside = false,
  ): void => {
    if (rawRing.length < 3) return;
    if (strictlyInside) {
      const closed: Pt2[] = new Array(rawRing.length + 1);
      for (let i = 0; i < rawRing.length; i++) closed[i] = rawRing[i]!;
      closed[rawRing.length] = rawRing[0]!;
      detailFeats.push({
        id,
        type: 2,
        tags: { category: styleIndex, scalarA: widthTileUnits, scalarB: lineKind },
        geometry: [closed],
      });
      return;
    }
    const closed = [...rawRing, rawRing[0]!];
    const runs = clipPolylineToRect(closed, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX);
    if (runs.length === 0) return;
    detailFeats.push({
      id,
      type: 2,
      tags: { category: styleIndex, scalarA: widthTileUnits, scalarB: lineKind },
      geometry: runs,
    });
  };

  for (const s of candidates) {
    const geom: RealizedSettlementGeometry | null =
      s.realizedGeometry ?? resolveSettlementGeometry?.(state, s) ?? null;
    if (!geom) continue;

    const [originX, originY] = lonLatToTileLocal(s.lon, s.lat, coord, 4096);
    const cosLat = Math.max(1e-4, Math.cos(degToRad(s.lat)));
    const tileUnitsPerMeter = (4096 * 2 ** coord.z) / (2 * Math.PI * radiusM * cosLat);

    // Quick tile rejection using realized boundsMeters
    const [bMinX, bMinY, bMaxX, bMaxY] = geom.boundsMeters;
    const tMinX = originX + bMinX * tileUnitsPerMeter;
    const tMaxX = originX + bMaxX * tileUnitsPerMeter;
    const tMinY = originY - bMaxY * tileUnitsPerMeter;
    const tMaxY = originY - bMinY * tileUnitsPerMeter;
    if (tMaxX < CLIP_MIN || tMinX > CLIP_MAX || tMaxY < CLIP_MIN || tMinY > CLIP_MAX) {
      continue;
    }

    // Tile clip rect in quantized city coordinates (with 1-unit rounding slack for exactness)
    const invScaleQ = CITY_METER_SCALE / tileUnitsPerMeter;
    const qTileMinX = (CLIP_MIN - originX) * invScaleQ - 1;
    const qTileMaxX = (CLIP_MAX - originX) * invScaleQ + 1;
    const qTileMinY = (originY - CLIP_MAX) * invScaleQ - 1;
    const qTileMaxY = (originY - CLIP_MIN) * invScaleQ + 1;
    // Strict interior bounds (no clipping needed when inside)
    const qStrictMinX = (CLIP_MIN - originX) * invScaleQ + 1;
    const qStrictMaxX = (CLIP_MAX - originX) * invScaleQ - 1;
    const qStrictMinY = (originY - CLIP_MAX) * invScaleQ + 1;
    const qStrictMaxY = (originY - CLIP_MIN) * invScaleQ - 1;

    const qBoxes = getCityQuantizedBBoxes(geom);
    const styleIndex = geom.styleIndex;

    // 1. Ground areas
    for (let gi = 0; gi < geom.groundAreas.length; gi++) {
      const g = geom.groundAreas[gi]!;
      if (g.minZoom > zoomMax) continue;
      const bb = gi * 4;
      if (
        qBoxes.groundAreas[bb + 2]! < qTileMinX ||
        qBoxes.groundAreas[bb]! > qTileMaxX ||
        qBoxes.groundAreas[bb + 3]! < qTileMinY ||
        qBoxes.groundAreas[bb + 1]! > qTileMaxY
      ) {
        continue;
      }
      pushClippedPoly(
        groundFeats,
        g.id,
        g.ring,
        g.holes,
        originX,
        originY,
        tileUnitsPerMeter,
        styleIndex,
        CITY_POLY_ROLE[g.kind],
        g.minZoom * 10 + (g.tone & 3),
      );
    }

    // 2. Water areas
    for (let wi = 0; wi < geom.waterAreas.length; wi++) {
      const w = geom.waterAreas[wi]!;
      if (w.minZoom > zoomMax) continue;
      const bb = wi * 4;
      if (
        qBoxes.waterAreas[bb + 2]! < qTileMinX ||
        qBoxes.waterAreas[bb]! > qTileMaxX ||
        qBoxes.waterAreas[bb + 3]! < qTileMinY ||
        qBoxes.waterAreas[bb + 1]! > qTileMaxY
      ) {
        continue;
      }
      pushClippedPoly(
        waterFeats,
        w.id,
        w.ring,
        w.holes,
        originX,
        originY,
        tileUnitsPerMeter,
        styleIndex,
        CITY_POLY_ROLE[w.kind],
        w.minZoom * 10,
      );
    }

    // 3. Water lines & Streets
    for (let wli = 0; wli < geom.waterLines.length; wli++) {
      const wl = geom.waterLines[wli]!;
      if (wl.minZoom > zoomMax) continue;
      const bb = wli * 4;
      if (
        qBoxes.waterLines[bb + 2]! < qTileMinX ||
        qBoxes.waterLines[bb]! > qTileMaxX ||
        qBoxes.waterLines[bb + 3]! < qTileMinY ||
        qBoxes.waterLines[bb + 1]! > qTileMaxY
      ) {
        continue;
      }
      const proj = projectQuantizedPairs(wl.coords, originX, originY, tileUnitsPerMeter);
      const runs = clipPolylineToRect(proj, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX);
      if (runs.length > 0) {
        streetFeats.push({
          id: wl.id,
          type: 2,
          tags: {
            category: styleIndex,
            scalarA: wl.widthMeters * tileUnitsPerMeter,
            scalarB: CITY_LINE_KIND['water-line'],
          },
          geometry: runs,
        });
      }
    }

    for (let sti = 0; sti < geom.streets.length; sti++) {
      const st = geom.streets[sti]!;
      if (st.minZoom > zoomMax) continue;
      const bb = sti * 4;
      if (
        qBoxes.streets[bb + 2]! < qTileMinX ||
        qBoxes.streets[bb]! > qTileMaxX ||
        qBoxes.streets[bb + 3]! < qTileMinY ||
        qBoxes.streets[bb + 1]! > qTileMaxY
      ) {
        continue;
      }
      const proj = projectQuantizedPairs(st.coords, originX, originY, tileUnitsPerMeter);
      const runs = clipPolylineToRect(proj, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX);
      if (runs.length > 0) {
        streetFeats.push({
          id: st.id,
          type: 2,
          tags: {
            category: styleIndex,
            scalarA: st.widthMeters * tileUnitsPerMeter,
            scalarB: CITY_LINE_KIND[st.tier],
          },
          geometry: runs,
        });
      }
    }

    // 4. Walls & Fort nodes
    for (let wi = 0; wi < geom.walls.length; wi++) {
      const wall = geom.walls[wi]!;
      if (wall.minZoom > zoomMax) continue;
      const bb = wi * 4;
      if (
        qBoxes.walls[bb + 2]! < qTileMinX ||
        qBoxes.walls[bb]! > qTileMaxX ||
        qBoxes.walls[bb + 3]! < qTileMinY ||
        qBoxes.walls[bb + 1]! > qTileMaxY
      ) {
        continue;
      }
      const proj = projectQuantizedPairs(wall.coords, originX, originY, tileUnitsPerMeter);
      const runs = clipPolylineToRect(proj, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX);
      if (runs.length > 0) {
        const lineKind =
          wall.material === 'none' ? CITY_LINE_KIND['ashlar-masonry'] : CITY_LINE_KIND[wall.material];
        wallFeats.push({
          id: wall.id,
          type: 2,
          tags: {
            category: styleIndex,
            scalarA: wall.thicknessMeters * tileUnitsPerMeter,
            scalarB: lineKind,
          },
          geometry: runs,
        });
      }
    }

    for (let fi = 0; fi < geom.fortNodes.length; fi++) {
      const fn = geom.fortNodes[fi]!;
      if (fn.minZoom > zoomMax) continue;
      const bb = fi * 4;
      if (
        qBoxes.fortNodes[bb + 2]! < qTileMinX ||
        qBoxes.fortNodes[bb]! > qTileMaxX ||
        qBoxes.fortNodes[bb + 3]! < qTileMinY ||
        qBoxes.fortNodes[bb + 1]! > qTileMaxY
      ) {
        continue;
      }
      const role =
        fn.kind === 'gatehouse'
          ? CITY_POLY_ROLE['fort-gatehouse']
          : fn.kind === 'bastion'
            ? CITY_POLY_ROLE['fort-bastion']
            : CITY_POLY_ROLE['fort-tower'];
      pushClippedPoly(
        buildingFeats,
        100_000 + fn.id,
        fn.ring,
        undefined,
        originX,
        originY,
        tileUnitsPerMeter,
        styleIndex,
        role,
        fn.minZoom * 10,
      );
    }

    // 5. Buildings + shadows + crisp outlines
    const outlineWidth = Math.max(0.6, 0.7 * tileUnitsPerMeter);
    const lmOutlineWidth = Math.max(0.8, 0.95 * tileUnitsPerMeter);
    // Max shadow shift in quantized city meters: 1.8 * heightClass(<=3) * CITY_METER_SCALE + 2
    const maxShQ = 1.8 * 3 * CITY_METER_SCALE + 2;

    for (let bi = 0; bi < geom.buildings.length; bi++) {
      const b = geom.buildings[bi]!;
      if (b.minZoom > zoomMax) continue;
      const bb = bi * 4;
      const bx0 = qBoxes.buildings[bb]!;
      const by0 = qBoxes.buildings[bb + 1]!;
      const bx1 = qBoxes.buildings[bb + 2]!;
      const by1 = qBoxes.buildings[bb + 3]!;
      // Shadow shifts +shOff in tile X (+qX) and +shOff in tile Y (-qY)
      if (
        bx1 + maxShQ < qTileMinX ||
        bx0 > qTileMaxX ||
        by1 < qTileMinY ||
        by0 - maxShQ > qTileMaxY
      ) {
        continue;
      }

      const shOff = 1.8 * b.heightClass * tileUnitsPerMeter;
      const projOuter = projectQuantizedPairs(b.ring, originX, originY, tileUnitsPerMeter);
      const projHoles = b.holes
        ? b.holes.map((h) => projectQuantizedPairs(h, originX, originY, tileUnitsPerMeter))
        : null;

      // Shadow reuses projected coordinates shifted by (+shOff, +shOff)
      pushClippedProjectedPoly(
        shadowFeats,
        b.id,
        shiftProjectedRing(projOuter, shOff, shOff),
        projHoles ? projHoles.map((h) => shiftProjectedRing(h, shOff, shOff)) : null,
        styleIndex,
        CITY_POLY_ROLE.shadow,
        b.minZoom * 10 + b.heightClass,
      );

      const emittedBuilding = pushClippedProjectedPoly(
        buildingFeats,
        b.id,
        projOuter,
        projHoles,
        styleIndex,
        buildingRoleCode(b.kind),
        b.minZoom * 10 + (b.roofTone & 3),
      );
      if (emittedBuilding && coord.z >= 11) {
        const strictlyInside =
          bx0 >= qStrictMinX && bx1 <= qStrictMaxX && by0 >= qStrictMinY && by1 <= qStrictMaxY;
        pushClosedOutline(
          b.id,
          projOuter,
          styleIndex,
          outlineWidth,
          CITY_LINE_KIND['building-outline'],
          strictlyInside,
        );
        if (projHoles) {
          for (let hi = 0; hi < projHoles.length; hi++) {
            pushClosedOutline(
              b.id,
              projHoles[hi]!,
              styleIndex,
              outlineWidth * 0.85,
              CITY_LINE_KIND['courtyard-outline'],
              strictlyInside,
            );
          }
        }
      }
    }

    // 6. Landmarks + shadows + outlines
    for (let li = 0; li < geom.landmarks.length; li++) {
      const lm = geom.landmarks[li]!;
      if (lm.minZoom > zoomMax) continue;
      const [lMinX, lMinY, lMaxX, lMaxY] = lm.boundsMeters;
      const ltMinX = originX + lMinX * tileUnitsPerMeter;
      const ltMaxX = originX + lMaxX * tileUnitsPerMeter + 8 * tileUnitsPerMeter;
      const ltMinY = originY - lMaxY * tileUnitsPerMeter;
      const ltMaxY = originY - lMinY * tileUnitsPerMeter + 8 * tileUnitsPerMeter;
      if (ltMaxX < CLIP_MIN || ltMinX > CLIP_MAX || ltMaxY < CLIP_MIN || ltMinY > CLIP_MAX) {
        continue;
      }
      for (let pi = 0; pi < lm.parts.length; pi++) {
        const part = lm.parts[pi]!;
        const fid = 50_000 + lm.id * 16 + pi;
        const castsShadow =
          part.role !== 'courtyard' &&
          part.role !== 'water' &&
          part.role !== 'track' &&
          part.role !== 'subterranean' &&
          part.role !== 'precinct';

        const projOuter = projectQuantizedPairs(part.ring, originX, originY, tileUnitsPerMeter);
        const projHoles = part.holes
          ? part.holes.map((h) => projectQuantizedPairs(h, originX, originY, tileUnitsPerMeter))
          : null;

        if (castsShadow) {
          const shOff = 1.8 * part.heightClass * tileUnitsPerMeter;
          pushClippedProjectedPoly(
            shadowFeats,
            fid,
            shiftProjectedRing(projOuter, shOff, shOff),
            projHoles ? projHoles.map((h) => shiftProjectedRing(h, shOff, shOff)) : null,
            styleIndex,
            CITY_POLY_ROLE.shadow,
            lm.minZoom * 10 + part.heightClass,
          );
        }

        const emittedPart = pushClippedProjectedPoly(
          buildingFeats,
          fid,
          projOuter,
          projHoles,
          styleIndex,
          landmarkRoleCode(part.role),
          lm.minZoom * 10 + (part.roofTone & 3),
        );

        if (emittedPart && coord.z >= 11) {
          pushClosedOutline(
            fid,
            projOuter,
            styleIndex,
            lmOutlineWidth,
            part.role === 'subterranean'
              ? CITY_LINE_KIND['subterranean-outline']
              : CITY_LINE_KIND['landmark-outline'],
          );
        }
      }
    }

    // 7. Micro-labels
    for (const lbl of geom.labels) {
      if (lbl.minZoom > coord.z) continue;
      const lx = originX + lbl.xMeters * tileUnitsPerMeter;
      const ly = originY - lbl.yMeters * tileUnitsPerMeter;
      if (lx < CLIP_MIN || lx > CLIP_MAX || ly < CLIP_MIN || ly > CLIP_MAX) continue;
      microLabelFeats.push({
        id: s.id * 1000 + lbl.id,
        type: 1,
        tags: {
          name: lbl.text,
          category: lbl.kind === 'ward' ? 20 : 21,
          minZoom: lbl.minZoom,
          priority: lbl.priority,
        },
        geometry: [[lx, ly]],
      });
    }
  }

  // Sort city streets by visual hierarchy so multi-pass casing/deck rendering fuses arterials
  // cleanly over secondary streets and alleys, with bridges and rail spurs on top.
  if (streetFeats.length > 1) {
    const lineKindPriority = (kind: number): number => {
      switch (kind) {
        case CITY_LINE_KIND['water-line']:
          return 0;
        case CITY_LINE_KIND.subterranean:
          return 1;
        case CITY_LINE_KIND.alley:
          return 2;
        case CITY_LINE_KIND.secondary:
          return 3;
        case CITY_LINE_KIND['canopy-walk']:
          return 4;
        case CITY_LINE_KIND.causeway:
          return 5;
        case CITY_LINE_KIND.arterial:
          return 6;
        case CITY_LINE_KIND.bridge:
          return 7;
        case CITY_LINE_KIND['rail-spur']:
          return 8;
        default:
          return 3;
      }
    };
    streetFeats.sort(
      (a, b) =>
        lineKindPriority(Number(a.tags?.scalarB ?? 0)) -
        lineKindPriority(Number(b.tags?.scalarB ?? 0)),
    );
  }

  return {
    polygons: {
      'city-ground': triangulateVtPolygons(groundFeats),
      'city-water': triangulateVtPolygons(waterFeats),
      'city-buildings': triangulateVtPolygons([...shadowFeats, ...buildingFeats]),
    },
    lines: {
      'city-streets': extrudeVtLines(streetFeats),
      'city-walls': extrudeVtLines(wallFeats),
      'city-details': extrudeVtLines(detailFeats),
    },
    symbols: {
      'city-micro-labels': layoutTileSymbols(microLabelFeats, atlas, coord.z),
    },
  };
}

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
  tags: Record<string, unknown>;
}

export function indexMacroLineCollection(
  collection: GeoJSON.FeatureCollection | undefined,
): IndexedMacroLineFeature[] {
  if (!collection) return [];
  const out: IndexedMacroLineFeature[] = [];
  for (const f of collection.features) {
    if (f.geometry?.type !== 'LineString') continue;
    const raw = f.geometry.coordinates;
    if (raw.length < 2) continue;
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    const coords: Array<[number, number]> = new Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      const lon = raw[i]![0]!;
      const lat = raw[i]![1]!;
      coords[i] = [lon, lat];
      if (lon < minLon) minLon = lon;
      if (lat < minLat) minLat = lat;
      if (lon > maxLon) maxLon = lon;
      if (lat > maxLat) maxLat = lat;
    }
    const id = typeof f.id === 'number' ? f.id : Number(f.id ?? 0) || 0;
    out.push({
      id,
      minLon,
      minLat,
      maxLon,
      maxLat,
      coords,
      tags: (f.properties ?? {}) as Record<string, unknown>,
    });
  }
  return out;
}

/** Clips a polyline to keep ONLY portions strictly outside the circle `(cx, cy, r)`. */
function clipPolylineOutsideCircle(
  pts: ReadonlyArray<Pt2>,
  cx: number,
  cy: number,
  r: number,
): Pt2[][] {
  if (pts.length < 2 || r <= 0) return pts.length >= 2 ? [pts.map((p): Pt2 => [p[0], p[1]])] : [];
  const r2 = r * r;
  const runs: Pt2[][] = [];
  let cur: Pt2[] = [];

  const pushPt = (p: Pt2) => {
    const prev = cur[cur.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-3) {
      cur.push(p);
    }
  };
  const flush = () => {
    if (cur.length >= 2) runs.push(cur);
    cur = [];
  };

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
        if (cur.length === 0) pushPt([a[0], a[1]]);
        pushPt([b[0], b[1]]);
      } else {
        flush();
      }
      continue;
    }

    const sqrtD = Math.sqrt(disc);
    const t0 = (-B - sqrtD) / (2 * A);
    const t1 = (-B + sqrtD) / (2 * A);

    // Keep intervals in [0, 1] strictly outside (t0, t1)
    if (t1 <= 0 || t0 >= 1) {
      if (aOut && bOut) {
        if (cur.length === 0) pushPt([a[0], a[1]]);
        pushPt([b[0], b[1]]);
      } else {
        flush();
      }
    } else if (t0 <= 0 && t1 >= 1) {
      flush();
    } else if (t0 > 0 && t1 < 1) {
      // Chord pierces circle: keep [0, t0] and [t1, 1] as two separate runs
      if (cur.length === 0) pushPt([a[0], a[1]]);
      pushPt([a[0] + dx * t0, a[1] + dy * t0]);
      flush();
      pushPt([a[0] + dx * t1, a[1] + dy * t1]);
      pushPt([b[0], b[1]]);
    } else if (t0 > 0) {
      // Enters circle at t0: keep [0, t0] then flush
      if (cur.length === 0) pushPt([a[0], a[1]]);
      pushPt([a[0] + dx * t0, a[1] + dy * t0]);
      flush();
    } else {
      // Exits circle at t1: start fresh run [t1, 1]
      flush();
      pushPt([a[0] + dx * t1, a[1] + dy * t1]);
      pushPt([b[0], b[1]]);
    }
  }
  flush();
  return runs;
}

function minDistSqPolylineToPoint(pts: ReadonlyArray<Pt2>, px: number, py: number): number {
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
function deflectPolylineToHub(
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

/**
 * The stations each piece of rail is drawn for: a track piece's stretch (its feature id is the
 * route id) runs between its two stations, a service line (its id is the service id) calls at its
 * stations. A piece is bent to a station's rail hub when it is drawn for that station.
 *
 * Track shared by two stretches is drawn once (world-geojson.ts), so a stretch's drawn piece can
 * stop short of its station where its last segments are another stretch's; found by nearness alone
 * (within 260 m of the town) that piece was left unbent while the track it meets was bent to the
 * hub, and the track stopped in the open at street zoom (owner, 2026-11-25: the Ryasladogdal line
 * into Yanovgorskol).
 */
const railStationsByState = new WeakMap<WorldState, { rails: Map<number, number[]>; services: Map<number, number[]> }>();
function railStationsOf(state: WorldState): { rails: Map<number, number[]>; services: Map<number, number[]> } {
  let entry = railStationsByState.get(state);
  if (!entry) {
    const rails = new Map<number, number[]>();
    for (const r of state.routes) if (r.medium === 'rail') rails.set(r.id, [r.fromSettlementId, r.toSettlementId]);
    const services = new Map<number, number[]>();
    for (const sv of state.railServices ?? []) services.set(sv.id, sv.stationIds);
    entry = { rails, services };
    railStationsByState.set(state, entry);
  }
  return entry;
}

/**
 * Adjusts macro regional transit polylines (`routes`, `rails`, `rail-services`, `airships`,
 * `teleportation`) at city-emergence zooms (`z >= 7`) so they integrate seamlessly with each city's
 * physical gates & distinct transit hubs instead of converging on `(0, 0)`.
 * Returns `null` when `coord.z < 7` or no city affects this tile (fast fallback to `geojson-vt`).
 */
export function compileCityAdjustedMacroLines(
  source: MacroTransitSource,
  indexedFeatures: ReadonlyArray<IndexedMacroLineFeature>,
  coord: TileCoord,
  state: WorldState,
  bboxIndex: SettlementBBoxIndex,
  resolveSettlementGeometry?: SettlementGeometryResolver,
): VtLikeFeature[] | null {
  if (coord.z < 7 || indexedFeatures.length === 0) return null;

  const bounds = tileXYToBounds(coord);
  const radiusM = state.meta.planetRadiusMeters;
  const midLat = (bounds.minLat + bounds.maxLat) * 0.5;
  const cosMid = Math.max(0.05, Math.cos(degToRad(midLat)));
  const searchPadLat = radToDeg(10_500 / radiusM);
  const searchPadLon = radToDeg(10_500 / (radiusM * cosMid));

  const qMinLon = bounds.minLon - searchPadLon;
  const qMaxLon = bounds.maxLon + searchPadLon;
  const qMinLat = bounds.minLat - searchPadLat;
  const qMaxLat = bounds.maxLat + searchPadLat;

  // Check if any feature of this macro transit source overlaps this tile BEFORE resolving cities.
  const overlappingFeatures: IndexedMacroLineFeature[] = [];
  for (let fi = 0; fi < indexedFeatures.length; fi++) {
    const f = indexedFeatures[fi]!;
    if (f.maxLon < qMinLon || f.minLon > qMaxLon || f.maxLat < qMinLat || f.minLat > qMaxLat) {
      continue;
    }
    overlappingFeatures.push(f);
  }
  if (overlappingFeatures.length === 0) return [];

  const candidates = bboxIndex.searchBounds(qMinLon, qMinLat, qMaxLon, qMaxLat);
  if (candidates.length === 0 && source !== 'teleportation') return null;

  interface ActiveCityHub {
    settlementId: number;
    originX: number;
    originY: number;
    scale: number;
    roadHandOffR: number;
    hubShiftX: number;
    hubShiftY: number;
    deflectR: number;
    hasHub: boolean;
  }

  const activeCities: ActiveCityHub[] = [];
  const activeById = new Map<number, ActiveCityHub>();

  for (const s of candidates) {
    const geom: RealizedSettlementGeometry | null =
      s.realizedGeometry ?? resolveSettlementGeometry?.(state, s) ?? null;
    const hubs = geom?.transitHubs;
    if (!hubs) continue;

    const [originX, originY] = lonLatToTileLocal(s.lon, s.lat, coord, 4096);
    const cosLat = Math.max(1e-4, Math.cos(degToRad(s.lat)));
    const scale = (4096 * 2 ** coord.z) / (2 * Math.PI * radiusM * cosLat);

    let hubMeters: [number, number] | null = null;
    let deflectMeters = 0;
    if (source === 'routes') {
      hubMeters = hubs.harborHubMeters;
      deflectMeters = hubs.harborDeflectRadiusM;
    } else if (source === 'rails' || source === 'rail-services') {
      hubMeters = hubs.railHubMeters;
      deflectMeters = hubs.railDeflectRadiusM;
    } else if (source === 'airships') {
      hubMeters = hubs.skyportHubMeters;
      deflectMeters = hubs.skyportDeflectRadiusM;
    } else if (source === 'teleportation') {
      hubMeters = hubs.teleportHubMeters;
      deflectMeters = hubs.teleportDeflectRadiusM;
    }

    const roadHandOffR = hubs.roadHandOffRadiusM * scale;
    const deflectR = deflectMeters * scale;
    const maxInfluence = Math.max(roadHandOffR, deflectR);
    if (source !== 'routes' && !hubMeters) continue;

    // Quick reject if city's influence disk cannot touch this tile
    if (
      originX + maxInfluence < CLIP_MIN ||
      originX - maxInfluence > CLIP_MAX ||
      originY + maxInfluence < CLIP_MIN ||
      originY - maxInfluence > CLIP_MAX
    ) {
      continue;
    }

    const entry: ActiveCityHub = {
      settlementId: s.id,
      originX,
      originY,
      scale,
      roadHandOffR,
      hubShiftX: hubMeters ? hubMeters[0] * scale : 0,
      hubShiftY: hubMeters ? -hubMeters[1] * scale : 0,
      deflectR,
      hasHub: hubMeters !== null && deflectR > 0,
    };
    activeCities.push(entry);
    activeById.set(s.id, entry);
  }

  if (activeCities.length === 0 && source !== 'teleportation') return null;

  const out: VtLikeFeature[] = [];
  const drawnFor =
    source === 'rails' ? railStationsOf(state).rails : source === 'rail-services' ? railStationsOf(state).services : null;

  for (let fi = 0; fi < overlappingFeatures.length; fi++) {
    const f = overlappingFeatures[fi]!;

    const cat = Number(f.tags.category ?? 0);

    // Teleportation hub sigil rings (cat > 7.5, id = 200_000 + settlement.id):
    // At z >= 7, suppress the ~15km macro ring in ALL tiles (even adjacent ocean tiles!) and
    // render a crisp physical 68m arcane ring centered right at teleportHubMeters.
    if (source === 'teleportation' && cat > 7.5) {
      const sid = f.id - 200_000;
      const city = activeById.get(sid);
      if (city && city.hasHub) {
        const cx = city.originX + city.hubShiftX;
        const cy = city.originY + city.hubShiftY;
        const sigilR = 68 * city.scale;
        const ring: Pt2[] = [];
        const segs = 28;
        for (let k = 0; k <= segs; k++) {
          const theta = (k / segs) * Math.PI * 2;
          ring.push([cx + Math.cos(theta) * sigilR, cy + Math.sin(theta) * sigilR]);
        }
        const clipped = clipPolylineToRect(ring, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX);
        if (clipped.length > 0) {
          out.push({ id: f.id, type: 2, tags: f.tags, geometry: clipped });
        }
      }
      continue;
    }

    // Project feature vertices directly to tile space
    const projected: Pt2[] = new Array(f.coords.length);
    for (let i = 0; i < f.coords.length; i++) {
      projected[i] = lonLatToTileLocal(f.coords[i]![0], f.coords[i]![1], coord, 4096);
    }

    let runs: Pt2[][] = [projected];

    const isRiverRoute = source === 'routes' && cat > 3.5 && Number(f.tags.scalarB ?? 0) > 1.5;

    if (isRiverRoute) {
      // River routes naturally follow the river centerline — NEVER deflect them laterally onto dry land!
    } else if (source === 'routes' && cat <= 3.5) {
      // Regional land highways hand off cleanly at roadHandOffRadiusM into city gate avenues
      for (let ci = 0; ci < activeCities.length; ci++) {
        const city = activeCities[ci]!;
        const nextRuns: Pt2[][] = [];
        for (const run of runs) {
          const rCheck = city.roadHandOffR;
          if (minDistSqPolylineToPoint(run, city.originX, city.originY) < rCheck * rCheck) {
            const clipped = clipPolylineOutsideCircle(run, city.originX, city.originY, rCheck);
            for (const c of clipped) nextRuns.push(c);
          } else {
            nextRuns.push(run);
          }
        }
        runs = nextRuns;
        if (runs.length === 0) break;
      }
    } else {
      // Sea lanes, rails, rail services, airships, and teleportation ley-lines deflect smoothly to their hub
      for (let ci = 0; ci < activeCities.length; ci++) {
        const city = activeCities[ci]!;
        if (!city.hasHub) continue;
        // Only deflect routes that actually visit/enter this city's origin (within 260m in world meters)
        const visitThresh = Math.min(260 * city.scale, city.deflectR * 0.28);
        const visitThreshSq = visitThresh * visitThresh;
        const maxStep = Math.max(18, Math.min(45 * city.scale, city.deflectR / 24));
        // Rail drawn for this station is bent to its hub however far short of the town it stops.
        const forThisStation = drawnFor?.get(f.id)?.includes(city.settlementId) ?? false;
        for (let ri = 0; ri < runs.length; ri++) {
          const run = runs[ri]!;
          if (forThisStation || minDistSqPolylineToPoint(run, city.originX, city.originY) <= visitThreshSq) {
            runs[ri] = deflectPolylineToHub(
              run,
              city.originX,
              city.originY,
              city.hubShiftX,
              city.hubShiftY,
              city.deflectR,
              maxStep,
            );
          }
        }
      }
    }

    // Clip final runs cleanly to the tile buffer [CLIP_MIN, CLIP_MAX]
    const clippedAll: Pt2[][] = [];
    for (const run of runs) {
      const pieces = clipPolylineToRect(run, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX);
      for (const p of pieces) clippedAll.push(p);
    }
    if (clippedAll.length > 0) {
      out.push({
        id: f.id,
        type: 2,
        tags: f.tags,
        geometry: clippedAll,
      });
    }
  }

  return out;
}
