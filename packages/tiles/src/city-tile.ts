/// <reference path="./vendor-types.d.ts" />
import RBush from 'rbush';
import {
  CITY_LINE_KIND,
  CITY_METER_SCALE,
  CITY_POLY_ROLE,
  degToRad,
  isTripServiceId,
  lonLatToTileLocal,
  radToDeg,
  tileXYToBounds,
  type CityBuildingKind,
  type CityLandmarkPartRole,
  type CityRailServicePath,
  type RealizedRuralSiteGeometry,
  type RealizedSettlementGeometry,
  type RuralSite,
  type RuralSiteGeometryResolver,
  type Settlement,
  type SettlementGeometryResolver,
  type TileCoord,
  type WorldState,
} from '@fantasy-maps/core';
import { extrudeVtLines, type LineGpuBuffers } from './line-buffer.js';
import { triangulateVtPolygons, type PolygonGpuBuffers, type VtLikeFeature } from './polygon-buffer.js';
import type { SdfGlyphAtlas } from './sdf-atlas.js';
import { layoutTileSymbols, type SymbolGpuBuffers } from './symbol-buffer.js';
import { serviceStationCode } from './service-stripes.js';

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

export interface IndexedRuralSiteBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  site: RuralSite;
}

export class RuralSiteBBoxIndex {
  private readonly tree = new RBush<IndexedRuralSiteBox>();

  constructor(state: WorldState) {
    const sites = state.ruralSites ?? [];
    if (sites.length === 0) return;
    const radiusM = state.meta.planetRadiusMeters;
    const items: IndexedRuralSiteBox[] = sites.map((site) => {
      const cosLat = Math.max(0.05, Math.cos(degToRad(site.lat)));
      const padM = Math.max(600, site.radiusMeters * 1.65);
      const padLat = radToDeg(padM / radiusM);
      const padLon = radToDeg(padM / (radiusM * cosLat));
      return {
        minX: site.lon - padLon,
        minY: site.lat - padLat,
        maxX: site.lon + padLon,
        maxY: site.lat + padLat,
        site,
      };
    });
    this.tree.load(items);
  }

  searchBounds(minLon: number, minLat: number, maxLon: number, maxLat: number): RuralSite[] {
    return this.tree
      .search({ minX: minLon, minY: minLat, maxX: maxLon, maxY: maxLat })
      .map((item) => item.site);
  }
}

export function buildRuralSiteBBoxIndex(state: WorldState): RuralSiteBBoxIndex {
  return new RuralSiteBBoxIndex(state);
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
    kind === 'warehouse' ||
    kind === 'barn'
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
  ruralSiteBboxIndex?: RuralSiteBBoxIndex,
  resolveRuralSiteGeometry?: RuralSiteGeometryResolver,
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
  const ruralCandidates =
    coord.z >= 9 && ruralSiteBboxIndex && resolveRuralSiteGeometry
      ? ruralSiteBboxIndex.searchBounds(
          bounds.minLon - padLon,
          bounds.minLat - padLat,
          bounds.maxLon + padLon,
          bounds.maxLat + padLat,
        )
      : [];
  if (candidates.length === 0 && ruralCandidates.length === 0) return emptyCityLayers();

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
    target: VtLikeFeature[] = detailFeats,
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
    target.push({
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

    // Quick tile rejection using union of realized urban + peri-urban boundsMeters
    let [bMinX, bMinY, bMaxX, bMaxY] = geom.boundsMeters;
    if (geom.periUrban) {
      const pb = geom.periUrban.boundsMeters;
      if (pb[0] < bMinX) bMinX = pb[0];
      if (pb[1] < bMinY) bMinY = pb[1];
      if (pb[2] > bMaxX) bMaxX = pb[2];
      if (pb[3] > bMaxY) bMaxY = pb[3];
    }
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
    const streetStyleIdx = geom.streetStyleIndex ?? styleIndex;
    const wallStyleIdx = geom.wallStyleIndex ?? styleIndex;
    const wardStyleIndexById = new Map<string, number>();
    for (let wi = 0; wi < geom.wards.length; wi++) {
      const w = geom.wards[wi]!;
      wardStyleIndexById.set(w.wardId, w.styleIndex ?? styleIndex);
    }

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
      const gStyleIdx = g.styleIndex ?? wardStyleIndexById.get(g.wardId) ?? styleIndex;
      const projOuter = pushClippedPoly(
        groundFeats,
        g.id,
        g.ring,
        g.holes,
        originX,
        originY,
        tileUnitsPerMeter,
        gStyleIdx,
        CITY_POLY_ROLE[g.kind],
        g.minZoom * 10 + (g.tone & 3),
      );
      // A platform's edge: its coping, drawn with the station's tracks (city-streets).
      if (projOuter && g.kind === 'platform') {
        pushClosedOutline(g.id, projOuter, gStyleIdx, PLATFORM_EDGE_WIDTH_M * tileUnitsPerMeter, PLATFORM_EDGE_LINE_KIND, streetFeats);
      }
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
        wallStyleIdx,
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
            category: wallStyleIdx,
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
      if (runs.length > 0 && st.railCrossing && coord.z >= 10) {
        // Over the railway: drawn above the rail layers (city-details), the street running on beneath.
        const tierKey = st.tier === 'secondary' || st.tier === 'alley' || st.tier === 'canopy-walk' ? st.tier : 'arterial';
        const bridge = st.railCrossing === 'bridge';
        detailFeats.push({
          id: st.id,
          type: 2,
          tags: {
            category: streetStyleIdx,
            scalarA: st.widthMeters * tileUnitsPerMeter * (bridge ? RAIL_BRIDGE_SHADOW_SCALE : 1),
            scalarB: bridge
              ? RAIL_BRIDGE_LINE_KIND[tierKey]
              : st.railCrossing === 'level'
                ? LEVEL_CROSSING_LINE_KIND[tierKey]
                : CROSSING_RAILS_LINE_KIND,
          },
          geometry: runs,
        });
      } else if (runs.length > 0) {
        streetFeats.push({
          id: st.id,
          type: 2,
          tags: {
            category: streetStyleIdx,
            scalarA: st.widthMeters * tileUnitsPerMeter,
            scalarB: st.railBridge ? RAIL_BRIDGE_DECK_LINE_KIND : st.freight ? FREIGHT_TRACK_LINE_KIND : CITY_LINE_KIND[st.tier],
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
        const lineKind = wall.ruined
          ? CITY_LINE_KIND['ruined-wall']
          : wall.material === 'none'
            ? CITY_LINE_KIND['ashlar-masonry']
            : CITY_LINE_KIND[wall.material];
        wallFeats.push({
          id: wall.id,
          type: 2,
          tags: {
            category: wall.styleIndex ?? wallStyleIdx,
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
      const role = fn.ruined
        ? CITY_POLY_ROLE['ruin-masonry']
        : fn.kind === 'gatehouse'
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
        fn.styleIndex ?? wallStyleIdx,
        role,
        fn.minZoom * 10 + (fn.ruined ? 3 : 0),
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

      const bStyleIdx = b.styleIndex ?? wardStyleIndexById.get(b.wardId) ?? styleIndex;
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
        bStyleIdx,
        CITY_POLY_ROLE.shadow,
        b.minZoom * 10 + b.heightClass,
      );

      const emittedBuilding = pushClippedProjectedPoly(
        buildingFeats,
        b.id,
        projOuter,
        projHoles,
        bStyleIdx,
        buildingRoleCode(b.kind),
        b.minZoom * 10 + (b.roofTone & 3),
      );
      if (emittedBuilding && coord.z >= 10) {
        const strictlyInside =
          bx0 >= qStrictMinX && bx1 <= qStrictMaxX && by0 >= qStrictMinY && by1 <= qStrictMaxY;
        pushClosedOutline(
          b.id,
          projOuter,
          bStyleIdx,
          outlineWidth,
          CITY_LINE_KIND['building-outline'],
          detailFeats,
          strictlyInside,
        );
        if (projHoles) {
          for (let hi = 0; hi < projHoles.length; hi++) {
            pushClosedOutline(
              b.id,
              projHoles[hi]!,
              bStyleIdx,
              outlineWidth * 0.85,
              CITY_LINE_KIND['courtyard-outline'],
              detailFeats,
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
      const lmStyleIdx = lm.styleIndex ?? wardStyleIndexById.get(lm.wardId) ?? styleIndex;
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
            lmStyleIdx,
            CITY_POLY_ROLE.shadow,
            lm.minZoom * 10 + part.heightClass,
          );
        }

        const partRoleCode = lm.ruined
          ? CITY_POLY_ROLE['ruin-masonry']
          : landmarkRoleCode(part.role);
        const partTone = lm.ruined
          ? part.role === 'precinct' || part.role === 'plinth'
            ? 0
            : part.role === 'courtyard'
              ? 1
              : part.role === 'tower' || part.role === 'dome'
                ? 3
                : 2
          : part.roofTone & 3;
        const emittedPart = pushClippedProjectedPoly(
          buildingFeats,
          fid,
          projOuter,
          projHoles,
          lmStyleIdx,
          partRoleCode,
          lm.minZoom * 10 + partTone,
        );

        if (emittedPart && coord.z >= 10) {
          pushClosedOutline(
            fid,
            projOuter,
            lmStyleIdx,
            lmOutlineWidth,
            lm.ruined || part.role === 'subterranean'
              ? CITY_LINE_KIND['subterranean-outline']
              : CITY_LINE_KIND['landmark-outline'],
          );
        }
      }
    }

    // 6b. Peri-urban fields, orchards, pastures, enclosures, canals & rural craft buildings
    if (geom.periUrban) {
      const pu = geom.periUrban;
      const [pMinX, pMinY, pMaxX, pMaxY] = pu.boundsMeters;
      const ptMinX = originX + pMinX * tileUnitsPerMeter;
      const ptMaxX = originX + pMaxX * tileUnitsPerMeter;
      const ptMinY = originY - pMaxY * tileUnitsPerMeter;
      const ptMaxY = originY - pMinY * tileUnitsPerMeter;
      if (!(ptMaxX < CLIP_MIN || ptMinX > CLIP_MAX || ptMaxY < CLIP_MIN || ptMinY > CLIP_MAX)) {
        for (const g of pu.groundAreas) {
          if (g.minZoom > zoomMax) continue;
          pushClippedPoly(
            groundFeats,
            g.id,
            g.ring,
            g.holes,
            originX,
            originY,
            tileUnitsPerMeter,
            g.styleIndex ?? styleIndex,
            CITY_POLY_ROLE[g.kind],
            g.minZoom * 10 + (g.tone & 3),
          );
        }
        for (const wl of pu.waterLines) {
          if (wl.minZoom > zoomMax) continue;
          const proj = projectQuantizedPairs(wl.coords, originX, originY, tileUnitsPerMeter);
          const runs = clipPolylineToRect(proj);
          if (runs.length === 0) continue;
          streetFeats.push({
            id: wl.id,
            type: 2,
            tags: {
              category: styleIndex,
              scalarA: Math.max(1.2, wl.widthMeters * tileUnitsPerMeter),
              scalarB: CITY_LINE_KIND['water-line'],
            },
            geometry: runs,
          });
        }
        for (const enc of pu.enclosures) {
          if (enc.minZoom > zoomMax) continue;
          const proj = projectQuantizedPairs(enc.coords, originX, originY, tileUnitsPerMeter);
          const runs = clipPolylineToRect(proj);
          if (runs.length === 0) continue;
          // Field enclosures (enclosureRank 0) use dedicated physical-width line kinds (36 hedgerow,
          // 37 dry-stone field wall, 38 timber/earthen fence) so they scale smoothly like a real map.
          const matKind =
            enc.enclosureRank === 0
              ? enc.material === 'living-thorn'
                ? 36
                : enc.material === 'dry-stone' || enc.material === 'ashlar-masonry'
                  ? 37
                  : 38
              : enc.material === 'none'
                ? CITY_LINE_KIND['earthwork']
                : CITY_LINE_KIND[enc.material];
          wallFeats.push({
            id: enc.id,
            type: 2,
            tags: {
              category: enc.styleIndex ?? styleIndex,
              scalarA: enc.thicknessMeters * tileUnitsPerMeter,
              scalarB: matKind,
            },
            geometry: runs,
          });
        }
        for (const b of pu.buildings) {
          if (b.minZoom > zoomMax) continue;
          const bStyleIdx = b.styleIndex ?? styleIndex;
          const shOff = 1.8 * b.heightClass * tileUnitsPerMeter;
          const projOuter = projectQuantizedPairs(b.ring, originX, originY, tileUnitsPerMeter);
          pushClippedProjectedPoly(
            shadowFeats,
            b.id,
            shiftProjectedRing(projOuter, shOff, shOff),
            null,
            bStyleIdx,
            CITY_POLY_ROLE.shadow,
            b.minZoom * 10 + b.heightClass,
          );
          const emitted = pushClippedProjectedPoly(
            buildingFeats,
            b.id,
            projOuter,
            null,
            bStyleIdx,
            buildingRoleCode(b.kind),
            b.minZoom * 10 + (b.roofTone & 3),
          );
          if (emitted && coord.z >= 10) {
            pushClosedOutline(
              b.id,
              projOuter,
              bStyleIdx,
              outlineWidth,
              CITY_LINE_KIND['building-outline'],
            );
          }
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

  // Countryside RuralSite complexes (farms, orchards, pastures, mines, quarries, saltworks, mills, kilns, smelters, tanneries)
  for (const site of ruralCandidates) {
    const rGeom: RealizedRuralSiteGeometry | null = resolveRuralSiteGeometry?.(state, site) ?? null;
    if (!rGeom) continue;

    const [originX, originY] = lonLatToTileLocal(site.lon, site.lat, coord, 4096);
    const cosLat = Math.max(1e-4, Math.cos(degToRad(site.lat)));
    const tileUnitsPerMeter = (4096 * 2 ** coord.z) / (2 * Math.PI * radiusM * cosLat);
    const [rMinX, rMinY, rMaxX, rMaxY] = rGeom.boundsMeters;
    const rtMinX = originX + rMinX * tileUnitsPerMeter;
    const rtMaxX = originX + rMaxX * tileUnitsPerMeter;
    const rtMinY = originY - rMaxY * tileUnitsPerMeter;
    const rtMaxY = originY - rMinY * tileUnitsPerMeter;
    if (rtMaxX < CLIP_MIN || rtMinX > CLIP_MAX || rtMaxY < CLIP_MIN || rtMinY > CLIP_MAX) {
      continue;
    }

    const rStyleIdx = rGeom.styleIndex;
    const rOutlineW = Math.max(0.6, 0.7 * tileUnitsPerMeter);

    for (const g of rGeom.groundAreas) {
      if (g.minZoom > zoomMax) continue;
      pushClippedPoly(
        groundFeats,
        2_000_000 + g.id,
        g.ring,
        g.holes,
        originX,
        originY,
        tileUnitsPerMeter,
        g.styleIndex ?? rStyleIdx,
        CITY_POLY_ROLE[g.kind],
        g.minZoom * 10 + (g.tone & 3),
      );
    }
    for (const wa of rGeom.waterAreas) {
      if (wa.minZoom > zoomMax) continue;
      pushClippedPoly(
        waterFeats,
        2_100_000 + wa.id,
        wa.ring,
        wa.holes,
        originX,
        originY,
        tileUnitsPerMeter,
        rStyleIdx,
        CITY_POLY_ROLE[wa.kind],
        wa.minZoom * 10,
      );
    }
    for (const wl of rGeom.waterLines) {
      if (wl.minZoom > zoomMax) continue;
      const proj = projectQuantizedPairs(wl.coords, originX, originY, tileUnitsPerMeter);
      const runs = clipPolylineToRect(proj);
      if (runs.length === 0) continue;
      streetFeats.push({
        id: 2_200_000 + wl.id,
        type: 2,
        tags: {
          category: rStyleIdx,
          scalarA: Math.max(1.2, wl.widthMeters * tileUnitsPerMeter),
          scalarB: CITY_LINE_KIND['water-line'],
        },
        geometry: runs,
      });
    }
    for (const st of rGeom.streets) {
      if (st.minZoom > zoomMax) continue;
      const proj = projectQuantizedPairs(st.coords, originX, originY, tileUnitsPerMeter);
      const runs = clipPolylineToRect(proj);
      if (runs.length === 0) continue;
      streetFeats.push({
        id: 2_300_000 + st.id,
        type: 2,
        tags: {
          category: rStyleIdx,
          scalarA: Math.max(0.8, st.widthMeters * tileUnitsPerMeter),
          // Render countryside internal farm/mine/ranch lanes as unpaved dirt tracks (lineKind 39)
          // matching incoming trails & cart roads instead of bright paved urban streets!
          scalarB: 39,
        },
        geometry: runs,
      });
    }
    for (const w of rGeom.walls) {
      if (w.minZoom > zoomMax) continue;
      const proj = projectQuantizedPairs(w.coords, originX, originY, tileUnitsPerMeter);
      const runs = clipPolylineToRect(proj);
      if (runs.length === 0) continue;
      const matKind =
        w.enclosureRank === 0
          ? w.material === 'living-thorn'
            ? 36
            : w.material === 'dry-stone' || w.material === 'ashlar-masonry'
              ? 37
              : 38
          : w.material === 'none'
            ? CITY_LINE_KIND['earthwork']
            : CITY_LINE_KIND[w.material];
      wallFeats.push({
        id: 2_400_000 + w.id,
        type: 2,
        tags: {
          category: w.styleIndex ?? rStyleIdx,
          scalarA: w.thicknessMeters * tileUnitsPerMeter,
          scalarB: matKind,
        },
        geometry: runs,
      });
    }
    for (const b of rGeom.buildings) {
      if (b.minZoom > zoomMax) continue;
      const bStyleIdx = b.styleIndex ?? rStyleIdx;
      const shOff = 1.8 * b.heightClass * tileUnitsPerMeter;
      const projOuter = projectQuantizedPairs(b.ring, originX, originY, tileUnitsPerMeter);
      const projHoles = b.holes
        ? b.holes.map((h) => projectQuantizedPairs(h, originX, originY, tileUnitsPerMeter))
        : null;
      pushClippedProjectedPoly(
        shadowFeats,
        2_500_000 + b.id,
        shiftProjectedRing(projOuter, shOff, shOff),
        projHoles ? projHoles.map((h) => shiftProjectedRing(h, shOff, shOff)) : null,
        bStyleIdx,
        CITY_POLY_ROLE.shadow,
        b.minZoom * 10 + b.heightClass,
      );
      const emitted = pushClippedProjectedPoly(
        buildingFeats,
        2_500_000 + b.id,
        projOuter,
        projHoles,
        bStyleIdx,
        buildingRoleCode(b.kind),
        b.minZoom * 10 + (b.roofTone & 3),
      );
      if (emitted && coord.z >= 10) {
        pushClosedOutline(
          2_500_000 + b.id,
          projOuter,
          bStyleIdx,
          rOutlineW,
          CITY_LINE_KIND['building-outline'],
        );
      }
    }
    for (const lbl of rGeom.labels) {
      if (lbl.minZoom > coord.z) continue;
      const lx = originX + lbl.xMeters * tileUnitsPerMeter;
      const ly = originY - lbl.yMeters * tileUnitsPerMeter;
      if (lx < CLIP_MIN || lx > CLIP_MAX || ly < CLIP_MIN || ly > CLIP_MAX) continue;
      microLabelFeats.push({
        id: 2_600_000 + lbl.id,
        type: 1,
        tags: {
          name: lbl.text,
          category: 20,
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
 * How the line drawn for a station runs into it (owner, 2026-11-25: realistic stations and their
 * lines). The station's tracks lie along its axis and gather into the running line(s) at its throat
 * ends, `a` metres out along the axis and `b` metres back (a terminus has one of them 0). Bent to the
 * station's hub, the line keeps its own heading there; this then swings it onto the axis, so it
 * reaches each throat end heading along the axis and runs on from there as the station's running
 * line. Junctions sit just outside the throat (reports/Railway station layout and freight.md): lines
 * from one end of the station join on the axis a short straight (`lead`) beyond it and part along a
 * gentle curve (`bend`).
 *
 * The swing is a function of position alone (as the bend to the hub is), so track drawn in pieces
 * (shared track is drawn once, world-geojson.ts) stays joined: about the hub, a point `r` out at
 * angle `phi` from the axis towards the throat end on its side is turned to `phi * (1 - g(r))`, with
 * `g` 1 out to the throat end plus the lead and falling to 0 over the bend on a cosine (C1). A
 * through station sends the half of the plane ahead along the axis to `a` and the half behind to
 * `b`; a terminus sends everything to its one throat end.
 */
interface StationThroat {
  /**
   * The bend that brings the line to the hub: a cosine bell about the station's rail node (cx, cy)
   * moving it by (sx, sy) onto the hub, within bellR (all tile units). About the node rather than the
   * town centre, so the line reaches the hub wherever in the town it runs.
   */
  cx: number;
  cy: number;
  sx: number;
  sy: number;
  bellR: number;
  /** Hub in tile units. */
  hx: number;
  hy: number;
  /** Axis (towards the `a` end) in tile space, y down. */
  ux: number;
  uy: number;
  /** Throat ends, lead and bend in tile units. */
  la: number;
  lb: number;
  lead: number;
  bend: number;
  /** Beyond this distance from the hub nothing moves. */
  reach: number;
  /**
   * Between the throat ends: 'cut' leaves the line out (the station's own tracks are told apart at
   * every zoom this tile is drawn at), 'fade' draws it as a separate piece the renderer fades out as
   * the station's tracks fade in (STATION_THROUGH_SCALAR_B), 'keep' draws it whole.
   */
  between: 'cut' | 'fade' | 'keep';
}

/**
 * Station tracks lie this far apart, centre to centre (core VICTORIAN_RAIL_PARAMS.trackSpacingM).
 * Mirrored in renderer city-shaders.ts and default-shaders.ts.
 */
export const STATION_TRACK_SPACING_M = 3.4;
/** Narrowest a station track is drawn on screen, px (renderer city-shaders.ts lineKind 7). */
export const STATION_TRACK_MIN_PX = 1;
/**
 * The station's own tracks replace the running line through it as soon as the town approaches
 * street view (3.4 m reaches 0.125 px, z ~11 at 40°N on an Earth-sized world), with no zoom
 * fade-in: the station's tracks and platforms are already solid as you zoom in like a real map.
 */
export const STATION_TRACKS_APART_PX = 0.125;
/** No fade band: crisp handoff at STATION_TRACKS_APART_PX. */
export const STATION_TRACKS_FADE_FROM = 1;
/** scalarB of a running-line piece between a station's throat ends, faded out by the renderer. */
export const STATION_THROUGH_SCALAR_B = -1;
/** City line kind of a platform's edge (renderer city-shaders.ts; not one of core's CITY_LINE_KIND). */
export const PLATFORM_EDGE_LINE_KIND = 24;
/**
 * City line kind of a freight branch or goods depot track (renderer city-shaders.ts): drawn as a
 * station track at every city zoom, never faded (no overworld line runs there in its place).
 */
export const FREIGHT_TRACK_LINE_KIND = 25;
/**
 * City line kind of a railway bridge's deck (core CityStreetSegment.railBridge: a freight branch's
 * river crossing), drawn beneath the track it carries (renderer city-shaders.ts): a stone deck with
 * dark parapets, at every city zoom like the branch.
 */
export const RAIL_BRIDGE_DECK_LINE_KIND = 35;
/**
 * City line kinds of a street's crossing of a railway (core CityStreetSegment.railCrossing), drawn in
 * city-details above the rail layers (renderer city-shaders.ts): a road bridge's deck with parapets
 * and the shadow it casts on the tracks beneath, one kind per street tier carried (arterial or
 * causeway, secondary, alley, canopy walk); a level crossing's road surface, the same; and the
 * rails laid through a level crossing.
 */
export const RAIL_BRIDGE_LINE_KIND = { arterial: 26, secondary: 27, alley: 28, 'canopy-walk': 29 } as const;
export const LEVEL_CROSSING_LINE_KIND = { arterial: 30, secondary: 31, alley: 32, 'canopy-walk': 33 } as const;
export const CROSSING_RAILS_LINE_KIND = 34;
/** A bridge's line is this much wider than its deck: the shadow it casts beside it. */
export const RAIL_BRIDGE_SHADOW_SCALE = 1.25;
/** Width of a platform's edge (its coping stones), metres. */
const PLATFORM_EDGE_WIDTH_M = 0.6;

/**
 * The (fractional, 512 px tile) zoom at which a station's tracks are told apart at latitude `latDeg`:
 * where STATION_TRACK_SPACING_M on screen reaches STATION_TRACKS_APART_PX (z ~16 at 40°N on an
 * Earth-sized world), the same pixel geometry the renderer fades on.
 */
export function stationTracksApartZoom(latDeg: number, planetRadiusM: number): number {
  const cosLat = Math.max(0.15, Math.cos(degToRad(latDeg)));
  const pxPerMetreNeeded = STATION_TRACKS_APART_PX / STATION_TRACK_SPACING_M;
  return Math.log2((pxPerMetreNeeded * 2 * Math.PI * planetRadiusM * cosLat) / 512);
}

/** Straight running line beyond a throat end before lines part (metres). */
const THROAT_LEAD_M = 60;
/** Shortest curve over which a line swings from the station axis to its own heading (metres). */
const THROAT_BEND_MIN_M = 320;

/** Which throat end a point is drawn to: +1 the `a` end, -1 the `b` end. */
function throatSideOf(st: StationThroat, dx: number, dy: number): 1 | -1 {
  if (st.la > 0 && st.lb > 0) return dx * st.ux + dy * st.uy >= 0 ? 1 : -1;
  return st.la > 0 ? 1 : -1;
}

function mapOntoStationAxis(st: StationThroat, x: number, y: number): Pt2 {
  const dx = x - st.hx;
  const dy = y - st.hy;
  const r = Math.hypot(dx, dy);
  if (r >= st.reach || r === 0) return [x, y];
  const side = throatSideOf(st, dx, dy);
  const ex = st.ux * side;
  const ey = st.uy * side;
  const inner = (side > 0 ? st.la : st.lb) + st.lead;
  if (r <= inner) return [st.hx + ex * r, st.hy + ey * r];
  if (r >= inner + st.bend) return [x, y];
  const g = 0.5 * (1 + Math.cos((Math.PI * (r - inner)) / st.bend));
  const phi = Math.atan2(ex * dy - ey * dx, ex * dx + ey * dy) * (1 - g);
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  return [st.hx + r * (c * ex - s * ey), st.hy + r * (c * ey + s * ex)];
}

/** Between the throat ends: where the station's own tracks are drawn. */
function insideThroat(st: StationThroat, p: Pt2): boolean {
  const dx = p[0] - st.hx;
  const dy = p[1] - st.hy;
  const len = throatSideOf(st, dx, dy) > 0 ? st.la : st.lb;
  return dx * dx + dy * dy < len * len;
}

/**
 * Subdivides a run finely about the station (so its swing stays smooth) with a point exactly where
 * it crosses each throat end's and lead's circle (so it meets the throat ends and reaches them along
 * the axis).
 */
function subdivideAboutStation(pts: ReadonlyArray<Pt2>, st: StationThroat, step: number): Pt2[] {
  const radii = [st.la, st.la + st.lead, st.lb, st.lb + st.lead].filter((r, i, all) => r > 0 && all.indexOf(r) === i);
  const out: Pt2[] = [[pts[0]![0], pts[0]![1]]];
  const ts: number[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const ax = a[0] - st.hx;
    const ay = a[1] - st.hy;
    const u = l2 > 1e-12 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
    if (l2 <= 1e-12 || Math.hypot(ax + u * dx, ay + u * dy) >= st.reach) {
      out.push([b[0], b[1]]);
      continue;
    }
    ts.length = 0;
    const n = Math.max(1, Math.min(400, Math.ceil(Math.sqrt(l2) / step)));
    for (let k = 1; k < n; k++) ts.push(k / n);
    const B = 2 * (ax * dx + ay * dy);
    const C0 = ax * ax + ay * ay;
    for (const r of radii) {
      const disc = B * B - 4 * l2 * (C0 - r * r);
      if (disc <= 0) continue;
      const sq = Math.sqrt(disc);
      for (const t of [(-B - sq) / (2 * l2), (-B + sq) / (2 * l2)]) if (t > 1e-9 && t < 1 - 1e-9) ts.push(t);
    }
    ts.sort((x, y) => x - y);
    for (const t of ts) out.push([a[0] + dx * t, a[1] + dy * t]);
    out.push([b[0], b[1]]);
  }
  return out;
}

/**
 * A run split at the station's throat edge: the parts outside it and (when `inside` is given) the
 * parts between the throat ends, each ending exactly at the edge, so the two join end to end.
 */
function splitAtThroat(pts: ReadonlyArray<Pt2>, st: StationThroat, outside: Pt2[][], inside: Pt2[][] | null): void {
  let cur: Pt2[] = [];
  const push = (p: Pt2): void => {
    const prev = cur[cur.length - 1];
    if (!prev || Math.abs(p[0] - prev[0]) + Math.abs(p[1] - prev[1]) > 1e-6) cur.push(p);
  };
  let prevIn = insideThroat(st, pts[0]!);
  const flush = (): void => {
    const into = prevIn ? inside : outside;
    if (into && cur.length >= 2) into.push(cur);
    cur = [];
  };
  if (!prevIn || inside) push(pts[0]!);
  for (let i = 1; i < pts.length; i++) {
    const q = pts[i]!;
    const qIn = insideThroat(st, q);
    if (qIn !== prevIn) {
      // The edge, bisected; the end of the bracket outside the throat.
      let lo: Pt2 = pts[i - 1]!;
      let hi: Pt2 = q;
      for (let k = 0; k < 40; k++) {
        const mid: Pt2 = [(lo[0] + hi[0]) * 0.5, (lo[1] + hi[1]) * 0.5];
        if (insideThroat(st, mid) === prevIn) lo = mid;
        else hi = mid;
      }
      const edge = prevIn ? hi : lo;
      push(edge);
      flush();
      prevIn = qIn;
      if (!qIn || inside) {
        push(edge);
        push(q);
      }
    } else if (!qIn || inside) {
      push(q);
    }
    prevIn = qIn;
  }
  flush();
}

/** The zoom from which a town's station tracks are drawn (its rail-spur streets), or Infinity. */
const stationTracksZoomByGeom = new WeakMap<RealizedSettlementGeometry, number>();
function stationTracksMinZoom(geom: RealizedSettlementGeometry): number {
  let z = stationTracksZoomByGeom.get(geom);
  if (z === undefined) {
    z = Infinity;
    for (const st of geom.streets) if (st.tier === 'rail-spur' && !st.freight && st.minZoom < z) z = st.minZoom;
    stationTracksZoomByGeom.set(geom, z);
  }
  return z;
}

/**
 * What becomes of a line between a station's throat ends in a tile at zoom `z` (tiles are drawn from
 * their own zoom to the next). Train services are always drawn through: they are the trains calling
 * there. Only the bare running track gives way to the station's own tracks: left out where those are
 * told apart at every zoom the tile is drawn at, a piece of its own (faded out by the renderer as
 * they fade in) where they may be, and whole below that, so the line never has a gap.
 */
function throatBetween(
  source: MacroTransitSource,
  z: number,
  geom: RealizedSettlementGeometry,
  latDeg: number,
  radiusM: number,
): StationThroat['between'] {
  // Train services give way to their stripes along the station's own tracks where it has them.
  const drawnOnTracks = source === 'rails' || (source === 'rail-services' && stationServicePaths(geom) !== null);
  if (!drawnOnTracks || z + 1 <= stationTracksMinZoom(geom)) return 'keep';
  const apart = stationTracksApartZoom(latDeg, radiusM);
  if (z >= apart && z >= stationTracksMinZoom(geom)) return 'cut';
  return 'keep';
}

/**
 * A station's train services along its own tracks (core CityTransitHubs.railServices), where they
 * were laid to the throat ends the line is drawn to; null otherwise (then its services are drawn
 * through on the axis, never cut).
 */
function stationServicePaths(geom: RealizedSettlementGeometry): CityRailServicePath[] | null {
  const hubs = geom.transitHubs;
  const rs = hubs?.railServices;
  if (!rs || rs.paths.length === 0) return null;
  const ends = hubs.railThroatEndsM ?? { a: 0, b: 0 };
  if (Math.abs(rs.throatEndsM.a - ends.a) > 1e-6 || Math.abs(rs.throatEndsM.b - ends.b) > 1e-6) return null;
  return rs.paths;
}

/**
 * A polyline with values per point (after x, y) kept where it touches a rectangle: the runs of whole
 * segments that cross it, never cut. A station path's band changes along it (its offset is not
 * linear in the values), so a cut would put a point in one tile that its neighbour does not have and
 * the two would draw it apart at their edge; whole segments are drawn alike by both tiles (the
 * renderer crops each tile to its own square).
 */
function keepSegmentsInRect(
  pts: ReadonlyArray<readonly number[]>,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number[][][] {
  const out: number[][][] = [];
  let cur: number[][] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const dx = b[0]! - a[0]!;
    const dy = b[1]! - a[1]!;
    let t0 = 0;
    let t1 = 1;
    let ok = true;
    for (const [pp, qq] of [
      [-dx, a[0]! - x0],
      [dx, x1 - a[0]!],
      [-dy, a[1]! - y0],
      [dy, y1 - a[1]!],
    ] as const) {
      if (Math.abs(pp) < 1e-12) {
        if (qq < 0) ok = false;
        continue;
      }
      const r = qq / pp;
      if (pp < 0) t0 = Math.max(t0, r);
      else t1 = Math.min(t1, r);
    }
    if (!ok || t0 > t1) {
      if (cur.length >= 2) out.push(cur);
      cur = [];
      continue;
    }
    if (cur.length === 0) cur.push([...a]);
    cur.push([...b]);
  }
  if (cur.length >= 2) out.push(cur);
  return out;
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
interface RailStations {
  rails: Map<number, number[]>;
  services: Map<number, number[]>;
  /**
   * Each station's rail node (lon, lat): where its stretches of track end. A line runs through a
   * town where it runs straightest, so the node can lie a way off the town's centre.
   */
  nodes: Map<number, readonly [number, number]>;
}
const railStationsByState = new WeakMap<WorldState, RailStations>();
function railStationsOf(state: WorldState): RailStations {
  let entry = railStationsByState.get(state);
  if (!entry) {
    const rails = new Map<number, number[]>();
    const nodes = new Map<number, readonly [number, number]>();
    for (const r of state.routes) {
      if (r.medium !== 'rail') continue;
      rails.set(r.id, [r.fromSettlementId, r.toSettlementId]);
      const c = r.coordinates;
      if (c.length < 4) continue;
      if (!nodes.has(r.fromSettlementId)) nodes.set(r.fromSettlementId, [c[0]!, c[1]!]);
      if (!nodes.has(r.toSettlementId)) nodes.set(r.toSettlementId, [c[c.length - 2]!, c[c.length - 1]!]);
    }
    const services = new Map<number, number[]>();
    // Every station a service's drawn line runs through: its calls, the stations an express passes,
    // and those of the short workings drawn as part of it.
    for (const sv of state.railServices ?? []) {
      const at = new Set(sv.stationIds);
      for (const p of [sv, ...(sv.shortWorkings ?? [])]) {
        for (const id of p.stationIds) at.add(id);
        for (const id of p.routeIds) for (const v of rails.get(id) ?? []) at.add(v);
      }
      services.set(sv.id, [...at]);
    }
    entry = { rails, services, nodes };
    railStationsByState.set(state, entry);
  }
  return entry;
}

/**
 * Each service's band on the open line at a station's throat ends: by `${serviceId}|${end}`, the
 * [band, lanes] of every open-line piece of it drawn along a stretch of track that comes in to the
 * station by that end (world-geojson.ts tags each piece with its stretch, `route`; the station layout
 * knows the end each stretch comes in by, CityTransitHubs.railServices.routeEnds), so a station path
 * meets the open line's band there. From the tags alone, never from the pieces a tile holds, so every
 * tile draws a path alike; worked out once per station.
 */
const openEndBandsCache = new WeakMap<ReadonlyArray<IndexedMacroLineFeature>, Map<number, Map<string, Array<[number, number]>>>>();
function openLineEndBands(
  indexed: ReadonlyArray<IndexedMacroLineFeature>,
  s: Settlement,
  hubs: NonNullable<RealizedSettlementGeometry['transitHubs']>,
): Map<string, Array<[number, number]>> {
  let bySettlement = openEndBandsCache.get(indexed);
  if (!bySettlement) openEndBandsCache.set(indexed, (bySettlement = new Map()));
  let out = bySettlement.get(s.id);
  if (out) return out;
  out = new Map();
  bySettlement.set(s.id, out);
  const routeEnds = hubs.railServices?.routeEnds;
  if (!routeEnds) return out;
  const services = new Set((hubs.railServices?.paths ?? []).map((p) => p.serviceId));
  for (const f of indexed) {
    if (!services.has(f.id) || !(Number(f.tags.lanes ?? 0) > 0)) continue;
    const end = routeEnds[Number(f.tags.route ?? -1)];
    if (!end) continue;
    const band: [number, number] = [Number(f.tags.band ?? 0), Number(f.tags.lanes ?? 1)];
    const key = `${f.id}|${end}`;
    const list = out.get(key);
    if (!list) out.set(key, [band]);
    else if (!list.some((x) => x[0] === band[0] && x[1] === band[1])) list.push(band);
  }
  return out;
}

/**
 * A station's train services along its own tracks (service-stripes.ts): each path in tile units, its
 * band [k, n] per point (its band on its track, blended at each throat end into the open line's band
 * there, `openLineEndBands`, or the station's running line's where the open line has none) carried
 * through the clip and coded per point, in the service's colour and look. Where a line runs into an
 * end on more than one open-line piece with different bands, the path is drawn to meet each. Nothing
 * here depends on the other pieces in the tile, so a path is drawn the same in every tile it crosses.
 */
function pushStationServicePieces(
  city: { originX: number; originY: number; scale: number },
  paths: readonly CityRailServicePath[],
  openEnds: ReadonlyMap<string, Array<[number, number]>>,
  serviceTags: ReadonlyMap<number, Record<string, unknown>>,
  stationShown: boolean,
  out: VtLikeFeature[],
): void {
  // A station's trip train (generator station-layout.ts `tripServiceIdFor`: the train working its
  // goods branch between its exchange sidings and its depot) is no world service: it is drawn as a
  // goods line (a chain of wagons) in the palette colour (of ten, world-geojson.ts) least used by the
  // other trains drawn at the station, the first such where several tie, so it is told from them.
  const tagsOf = new Map<number, Record<string, unknown>>();
  const used = new Array<number>(10).fill(0);
  for (const path of paths) {
    const t = serviceTags.get(path.serviceId);
    if (t && !tagsOf.has(path.serviceId)) {
      tagsOf.set(path.serviceId, t);
      const c = Number(t.scalarA);
      if (Number.isInteger(c) && c >= 0 && c < used.length) used[c]!++;
    }
  }
  for (const path of paths) {
    if (tagsOf.has(path.serviceId) || !isTripServiceId(path.serviceId)) continue;
    let colour = 0;
    for (let c = 1; c < used.length; c++) if (used[c]! < used[colour]!) colour = c;
    used[colour]!++;
    tagsOf.set(path.serviceId, { category: 9, scalarA: colour, scalarB: 0, serviceId: path.serviceId, goods: 1, trip: 1 });
  }
  const byService = new Map<number, Array<Array<[number, number, number]>>>();
  for (const path of paths) {
    if (!tagsOf.has(path.serviceId)) continue;
    // A path on the goods branch or depot is drawn from the zoom the branch is (with the rest of the
    // town's tracks); one on the station's own tracks once those are told apart (owner 2026-11-26).
    if (!stationShown && !path.freight) continue;
    let list = byService.get(path.serviceId);
    if (!list) byService.set(path.serviceId, (list = []));
    const at = (end: 'a' | 'b' | null, own: [number, number] | null): Array<[number, number]> =>
      end ? (openEnds.get(`${path.serviceId}|${end}`) ?? [own ?? path.trackBand]) : [path.trackBand];
    const [kT, nT] = path.trackBand;
    for (const [kF, nF] of at(path.from, path.endBands.from)) {
      for (const [kE, nE] of at(path.to, path.endBands.to)) {
        const pts = path.pts.map(([x, y], i) => {
          const q = path.endWeights[i] ?? 0;
          const w = Math.abs(q);
          const [k1, n1] = q < 0 ? [kF, nF] : [kE, nE];
          return [city.originX + x * city.scale, city.originY - y * city.scale, kT + (k1 - kT) * w, nT + (n1 - nT) * w];
        });
        for (const run of keepSegmentsInRect(pts, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX)) {
          list.push(run.map((p): [number, number, number] => [p[0]!, p[1]!, serviceStationCode(p[2]!, p[3]!, path.freight === true)]));
        }
      }
    }
  }
  for (const [sv, runs] of byService) {
    if (runs.length === 0) continue;
    // Not an open-line piece: no copies (line-buffer.ts), its code per point.
    const { lanes: _lanes, band: _band, ...tags } = tagsOf.get(sv)!;
    void _lanes;
    void _band;
    out.push({ id: sv, type: 2, tags: { ...tags, scalarB: 0, stationService: 1 }, geometry: runs as unknown as Pt2[][] });
  }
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
    /** The station's throat, for rail drawn for it; null where it has none (or for other sources). */
    throat: StationThroat | null;
    /** The station proper in tile units, for regional roads (routes), which are never drawn across it; null where there is none. */
    station: Pt2[] | null;
    /** Train services' ways along the station's own tracks (rail-services), and the services they hold. */
    servicePaths: CityRailServicePath[] | null;
    /** Whether the station's own tracks may be told apart in this tile (its paths on them drawn); its paths on the goods branch and depot are drawn regardless. */
    stationPathsShown: boolean;
    /** Each service's band on the open line at the station's throat ends (openLineEndBands). */
    openEnds: ReadonlyMap<string, Array<[number, number]>>;
    servicesOnTracks: Set<number>;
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
    if (source !== 'routes' && !hubMeters) continue;

    const hubShiftX = hubMeters ? hubMeters[0] * scale : 0;
    const hubShiftY = hubMeters ? -hubMeters[1] * scale : 0;
    let throat: StationThroat | null = null;
    const throatA = Math.max(0, hubs.railThroatEndsM?.a ?? 0);
    const throatB = Math.max(0, hubs.railThroatEndsM?.b ?? 0);
    const node = source === 'rails' || source === 'rail-services' ? railStationsOf(state).nodes.get(s.id) : undefined;
    if (node && hubMeters && deflectR > 0 && (throatA > 0 || throatB > 0)) {
      const axis = hubs.railAxisRad ?? 0;
      const lead = THROAT_LEAD_M * scale;
      const bend = Math.max(THROAT_BEND_MIN_M, 1.5 * Math.max(throatA, throatB)) * scale;
      const [cx, cy] = lonLatToTileLocal(node[0], node[1], coord, 4096);
      const sx = originX + hubShiftX - cx;
      const sy = originY + hubShiftY - cy;
      throat = {
        cx,
        cy,
        sx,
        sy,
        // A cosine bell stays one-to-one while its radius is at least 2.2 times its shift.
        bellR: Math.max(deflectR, 2.5 * Math.hypot(sx, sy)),
        hx: originX + hubShiftX,
        hy: originY + hubShiftY,
        ux: Math.cos(axis),
        uy: -Math.sin(axis),
        la: throatA * scale,
        lb: throatB * scale,
        lead,
        bend,
        reach: Math.max(throatA, throatB) * scale + lead + bend,
        between: throatBetween(source, coord.z, geom!, s.lat, radiusM),
      };
    }
    // A station's outline, a little larger (its fence), in tile units.
    const STATION_ROUTE_PAD_M = 4;
    let station: Pt2[] | null = null;
    const outline = source === 'routes' ? hubs.railStationOutlineM : null;
    if (outline && outline.length >= 3) {
      let mx = 0;
      let my = 0;
      for (const p of outline) {
        mx += p[0] / outline.length;
        my += p[1] / outline.length;
      }
      station = outline.map(([x, y]): Pt2 => {
        const d = Math.hypot(x - mx, y - my);
        const k = d > 1e-9 ? (d + STATION_ROUTE_PAD_M * Math.SQRT2) / d : 1;
        return [originX + (mx + (x - mx) * k) * scale, originY - (my + (y - my) * k) * scale];
      });
    }
    const servicePaths = source === 'rail-services' && throat ? stationServicePaths(geom!) : null;
    let serviceReach = 0;
    if (servicePaths) {
      for (const path of servicePaths) {
        for (const p of path.pts) {
          const r = Math.hypot(p[0], p[1]) * scale;
          if (r > serviceReach) serviceReach = r;
        }
      }
    }
    const stationReach = station
      ? station.reduce((best, p) => Math.max(best, Math.hypot(p[0] - originX, p[1] - originY)), 0)
      : 0;
    const maxInfluence = Math.max(
      roadHandOffR,
      deflectR,
      serviceReach,
      stationReach,
      throat ? Math.hypot(throat.cx - originX, throat.cy - originY) + Math.max(throat.bellR, Math.hypot(throat.sx, throat.sy) + throat.reach) : 0,
    );

    // Quick reject if city's influence disk cannot touch this tile
    if (
      originX + maxInfluence < CLIP_MIN ||
      originX - maxInfluence > CLIP_MAX ||
      originY + maxInfluence < CLIP_MIN ||
      originY - maxInfluence > CLIP_MAX
    ) {
      continue;
    }

    const stationPathsShown = throat !== null && throat.between !== 'keep';
    const entry: ActiveCityHub = {
      settlementId: s.id,
      originX,
      originY,
      scale,
      roadHandOffR,
      hubShiftX,
      hubShiftY,
      deflectR,
      hasHub: hubMeters !== null && deflectR > 0,
      throat,
      station,
      servicePaths,
      stationPathsShown,
      openEnds: servicePaths && stationPathsShown && hubs ? openLineEndBands(indexedFeatures, s, hubs) : new Map(),
      servicesOnTracks: new Set(servicePaths?.map((p) => p.serviceId) ?? []),
    };
    activeCities.push(entry);
    activeById.set(s.id, entry);
  }

  if (activeCities.length === 0 && source !== 'teleportation') return null;

  const out: VtLikeFeature[] = [];
  const drawnFor =
    source === 'rails' ? railStationsOf(state).rails : source === 'rail-services' ? railStationsOf(state).services : null;
  /** Each service's tags (colour, look), for its pieces along station tracks. */
  const serviceTags = new Map<number, Record<string, unknown>>();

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
    /** Running track between a station's throat ends, drawn to be faded out (throatBetween). */
    const throughRuns: Pt2[][] = [];
    const isTunnel = Number(f.tags.tunnel ?? 0) === 1;

    const isWaterRoute = source === 'routes' && cat > 3.5;

    if (isWaterRoute) {
      // Sea and river routes already follow water channels and offshore harbor approaches —
      // NEVER deflect them laterally onto dry land!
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
        const throat = city.throat;
        const nextRuns: Pt2[][] = [];
        for (let ri = 0; ri < runs.length; ri++) {
          const run = runs[ri]!;
          if (throat) {
            // A station with a throat: rail drawn for it (or through its rail node) is brought to the
            // hub about the node, then onto the axis.
            if (!forThisStation && minDistSqPolylineToPoint(run, throat.cx, throat.cy) > visitThreshSq) {
              nextRuns.push(run);
              continue;
            }
            const bent = deflectPolylineToHub(run, throat.cx, throat.cy, throat.sx, throat.sy, throat.bellR, maxStep);
            if (minDistSqPolylineToPoint(bent, throat.hx, throat.hy) >= throat.reach * throat.reach) {
              nextRuns.push(bent);
              continue;
            }
            // Onto the station's axis, out to its throat ends (and, for bare track, left out or faded
            // out between them where the station's own tracks are drawn: throatBetween).
            const fine = subdivideAboutStation(bent, throat, Math.max(6, Math.min(maxStep, 12 * city.scale)));
            const onAxis = (piece: Pt2[]): Pt2[] => piece.map((p) => mapOntoStationAxis(throat, p[0], p[1]));
            // A service gives way to its stripes along the station's tracks only where it has them there.
            const between = source === 'rail-services' && !city.servicesOnTracks.has(f.id) ? 'keep' : throat.between;
            if (between === 'keep' || (between === 'fade' && isTunnel)) {
              nextRuns.push(onAxis(fine));
            } else {
              const outside: Pt2[][] = [];
              const inside: Pt2[][] | null = between === 'fade' ? [] : null;
              splitAtThroat(fine, throat, outside, inside);
              for (const piece of outside) nextRuns.push(onAxis(piece));
              for (const piece of inside ?? []) throughRuns.push(onAxis(piece));
            }
          } else if (forThisStation || minDistSqPolylineToPoint(run, city.originX, city.originY) <= visitThreshSq) {
            nextRuns.push(
              deflectPolylineToHub(run, city.originX, city.originY, city.hubShiftX, city.hubShiftY, city.deflectR, maxStep),
            );
          } else {
            nextRuns.push(run);
          }
        }
        runs = nextRuns;
        if (runs.length === 0) break;
      }
    }

    // No regional road, river or sea route is drawn across a station: cut where the station is (its
    // streets meet the road beyond it).
    if (source === 'routes') {
      for (const city of activeCities) {
        const quad = city.station;
        if (!quad) continue;
        let x0 = Infinity;
        let y0 = Infinity;
        let x1 = -Infinity;
        let y1 = -Infinity;
        for (const p of quad) {
          x0 = Math.min(x0, p[0]);
          y0 = Math.min(y0, p[1]);
          x1 = Math.max(x1, p[0]);
          y1 = Math.max(y1, p[1]);
        }
        const nextRuns: Pt2[][] = [];
        for (const run of runs) {
          let near = false;
          for (let i = 0; i + 1 < run.length && !near; i++) {
            const a = run[i]!;
            const b = run[i + 1]!;
            near = Math.max(a[0], b[0]) >= x0 && Math.min(a[0], b[0]) <= x1 && Math.max(a[1], b[1]) >= y0 && Math.min(a[1], b[1]) <= y1;
          }
          if (near) for (const piece of clipPolylineOutsideConvex(run, quad)) nextRuns.push(piece);
          else nextRuns.push(run);
        }
        runs = nextRuns;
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
    if (throughRuns.length > 0) {
      const clippedThrough: Pt2[][] = [];
      for (const run of throughRuns) for (const p of clipPolylineToRect(run, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX)) clippedThrough.push(p);
      if (clippedThrough.length > 0) {
        out.push({
          id: f.id,
          type: 2,
          // A service keeps its slot (line-buffer.ts codes it with the fade); bare track is marked by scalarB.
          tags:
            source === 'rail-services'
              ? { ...f.tags, stationThrough: 1 }
              : { ...f.tags, scalarB: STATION_THROUGH_SCALAR_B, stationThrough: 1 },
          geometry: clippedThrough,
        });
      }
    }
    if (source === 'rail-services' && !serviceTags.has(f.id)) serviceTags.set(f.id, f.tags);
  }

  if (source === 'rail-services') {
    for (const city of activeCities) if (city.servicePaths) pushStationServicePieces(city, city.servicePaths, city.openEnds, serviceTags, city.stationPathsShown, out);
  }

  return out;
}
