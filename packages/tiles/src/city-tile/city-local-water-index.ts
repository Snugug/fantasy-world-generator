import { degToRad, radToDeg, type RealizedSettlementGeometry, type WorldState } from '@fantasy-maps/core';
import { groupRingsIntoPolygons, type Point2D } from '../world-geojson/group-rings-into-polygons.js';
import {
  dequantizeRing,
  distSqPointToInteriorEdges,
  distSqPointToSegment,
  flatRingAbsArea,
  isClipBoundaryEdge,
  type LocalWaterPoly,
  makeLocalPoly,
  pointInFlatPoly,
  projectAndClipRing,
  segSegDistSq,
  segmentNearRingEdges,
} from './local-poly-geom.js';

export type { LocalWaterPoly };

export interface CityLocalWaterIndex {
  readonly isEmpty: boolean;
  readonly hasLocalOcean: boolean;
  readonly clipR: number;
  readonly landPolys: readonly LocalWaterPoly[];
  readonly lakePolys: readonly LocalWaterPoly[];
  /** Flat `[ax, ay, bx, by, ...]` array of all non-clip shoreline edges (ocean + lakes) for fast chord rejection. */
  readonly shoreEdges: Float64Array;
  readonly shoreMinX: number;
  readonly shoreMinY: number;
  readonly shoreMaxX: number;
  readonly shoreMaxY: number;
  readonly quayPolys: readonly LocalWaterPoly[];
  readonly plazaPolys: readonly LocalWaterPoly[];
  readonly stationOutline: LocalWaterPoly | null;
}

interface IndexedGeoPoly {
  outer: ReadonlyArray<Point2D>;
  holes: ReadonlyArray<ReadonlyArray<Point2D>>;
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

interface WorldLandLakeIndex {
  hasLandmassPolygons: boolean;
  landmasses: IndexedGeoPoly[];
  lakes: IndexedGeoPoly[];
}

const worldLandLakeCache = new WeakMap<WorldState, WorldLandLakeIndex>();

function indexGroupedPolygons(grouped: ReadonlyArray<ReadonlyArray<ReadonlyArray<Point2D>>>): IndexedGeoPoly[] {
  const out: IndexedGeoPoly[] = [];
  for (const poly of grouped) {
    const outer = poly[0];
    if (!outer || outer.length < 3) continue;
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    for (let i = 0; i < outer.length; i++) {
      const p = outer[i]!;
      if (p[0] < minLon) minLon = p[0];
      if (p[1] < minLat) minLat = p[1];
      if (p[0] > maxLon) maxLon = p[0];
      if (p[1] > maxLat) maxLat = p[1];
    }
    if (minLon <= maxLon) out.push({ outer, holes: poly.slice(1), minLon, minLat, maxLon, maxLat });
  }
  return out;
}

function getWorldLandLakeIndex(state: WorldState): WorldLandLakeIndex {
  let idx = worldLandLakeCache.get(state);
  if (idx) return idx;
  const groupedLand = state.landmassPolygons?.length ? groupRingsIntoPolygons(state.landmassPolygons) : [];
  const landmasses = indexGroupedPolygons(groupedLand);
  const lakes: IndexedGeoPoly[] = [];
  for (const wb of state.waterbodies ?? []) {
    if (wb.id < 1 || wb.kind === 'ocean' || !wb.polygonRings?.length) continue;
    for (const p of indexGroupedPolygons(groupRingsIntoPolygons(wb.polygonRings))) lakes.push(p);
  }
  idx = { hasLandmassPolygons: landmasses.length > 0, landmasses, lakes };
  worldLandLakeCache.set(state, idx);
  return idx;
}

function collectShoreEdges(
  polys: ReadonlyArray<LocalWaterPoly>,
  clipR: number,
  out: number[],
): void {
  const pushRing = (ring: Float64Array) => {
    const n = ring.length >>> 1;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const ax = ring[j * 2]!;
      const ay = ring[j * 2 + 1]!;
      const bx = ring[i * 2]!;
      const by = ring[i * 2 + 1]!;
      if (isClipBoundaryEdge(ax, ay, bx, by, clipR)) continue;
      out.push(ax, ay, bx, by);
    }
  };
  for (let i = 0; i < polys.length; i++) {
    const p = polys[i]!;
    pushRing(p.outer);
    for (let hi = 0; hi < p.holes.length; hi++) pushRing(p.holes[hi]!);
  }
}

/** Builds a clipped city-local ocean, lake, harbor-quay, and civic-plaza spatial index. */
export function buildCityLocalWaterIndex(
  state: WorldState,
  originLon: number,
  originLat: number,
  limit: number,
  geom?: RealizedSettlementGeometry | null,
): CityLocalWaterIndex {
  const planetR = state.meta.planetRadiusMeters;
  const clipR = limit + 600;
  const cosLat = Math.max(0.05, Math.cos(degToRad(originLat)));
  const padLat = radToDeg((clipR + 200) / planetR);
  const padLon = radToDeg((clipR + 200) / (planetR * cosLat));
  const minLonQ = originLon - padLon;
  const maxLonQ = originLon + padLon;
  const minLatQ = originLat - padLat;
  const maxLatQ = originLat + padLat;

  const worldIdx = getWorldLandLakeIndex(state);
  const landPolys: LocalWaterPoly[] = [];
  let coversAllLand = false;
  const fullClipArea = 4 * clipR * clipR;

  if (worldIdx.hasLandmassPolygons) {
    for (const poly of worldIdx.landmasses) {
      if (poly.maxLon < minLonQ || poly.minLon > maxLonQ || poly.maxLat < minLatQ || poly.minLat > maxLatQ) continue;
      const outer = projectAndClipRing(poly.outer, originLon, originLat, planetR, clipR);
      if (!outer) continue;
      const holes: Float64Array[] = [];
      for (const h of poly.holes) {
        const ch = projectAndClipRing(h, originLon, originLat, planetR, clipR);
        if (ch) holes.push(ch);
      }
      if (holes.length === 0 && flatRingAbsArea(outer) >= fullClipArea - 1.0) {
        coversAllLand = true;
        break;
      }
      landPolys.push(makeLocalPoly(outer, holes));
    }
  }
  const hasLocalOcean = worldIdx.hasLandmassPolygons && !coversAllLand;
  if (!hasLocalOcean) landPolys.length = 0;

  const lakePolys: LocalWaterPoly[] = [];
  for (const poly of worldIdx.lakes) {
    if (poly.maxLon < minLonQ || poly.minLon > maxLonQ || poly.maxLat < minLatQ || poly.minLat > maxLatQ) continue;
    const outer = projectAndClipRing(poly.outer, originLon, originLat, planetR, clipR);
    if (!outer) continue;
    const holes: Float64Array[] = [];
    for (const h of poly.holes) {
      const ch = projectAndClipRing(h, originLon, originLat, planetR, clipR);
      if (ch) holes.push(ch);
    }
    lakePolys.push(makeLocalPoly(outer, holes));
  }

  const rawShore: number[] = [];
  if (hasLocalOcean) collectShoreEdges(landPolys, clipR, rawShore);
  if (lakePolys.length > 0) collectShoreEdges(lakePolys, clipR, rawShore);
  const shoreEdges = Float64Array.from(rawShore);
  let shoreMinX = Infinity;
  let shoreMinY = Infinity;
  let shoreMaxX = -Infinity;
  let shoreMaxY = -Infinity;
  for (let i = 0; i < shoreEdges.length; i += 2) {
    const x = shoreEdges[i]!;
    const y = shoreEdges[i + 1]!;
    if (x < shoreMinX) shoreMinX = x;
    if (y < shoreMinY) shoreMinY = y;
    if (x > shoreMaxX) shoreMaxX = x;
    if (y > shoreMaxY) shoreMaxY = y;
  }

  const quayPolys: LocalWaterPoly[] = [];
  const plazaPolys: LocalWaterPoly[] = [];
  let stationOutline: LocalWaterPoly | null = null;
  if (geom) {
    for (const wa of geom.waterAreas ?? []) {
      if (wa.kind !== 'quay') continue;
      const lp = dequantizeRing(wa.ring);
      if (lp) quayPolys.push(lp);
    }
    for (const ga of geom.groundAreas ?? []) {
      if (ga.kind !== 'plaza') continue;
      const lp = dequantizeRing(ga.ring);
      if (lp) plazaPolys.push(lp);
    }
    const outline = geom.transitHubs?.railStationOutlineM;
    if (outline && outline.length >= 3) {
      const arr = new Float64Array(outline.length * 2);
      for (let i = 0; i < outline.length; i++) {
        arr[i * 2] = outline[i]![0];
        arr[i * 2 + 1] = outline[i]![1];
      }
      stationOutline = makeLocalPoly(arr);
    }
  }

  const isEmpty = !hasLocalOcean && lakePolys.length === 0 && quayPolys.length === 0 && plazaPolys.length === 0;
  return {
    isEmpty,
    hasLocalOcean,
    clipR,
    landPolys,
    lakePolys,
    shoreEdges,
    shoreMinX,
    shoreMinY,
    shoreMaxX,
    shoreMaxY,
    quayPolys,
    plazaPolys,
    stationOutline,
  };
}

export function classifyPointInPoly(poly: LocalWaterPoly, xM: number, yM: number, padM: number, clipR: number = 0): boolean {
  if (xM < poly.minX - padM || xM > poly.maxX + padM || yM < poly.minY - padM || yM > poly.maxY + padM) return false;
  if (pointInFlatPoly(xM, yM, poly.outer)) {
    for (let hi = 0; hi < poly.holes.length; hi++) {
      const h = poly.holes[hi]!;
      if (pointInFlatPoly(xM, yM, h)) {
        return padM > 0 && distSqPointToInteriorEdges(xM, yM, h, clipR) < padM * padM;
      }
    }
    return true;
  }
  return padM > 0 && distSqPointToInteriorEdges(xM, yM, poly.outer, clipR) < padM * padM;
}

export function classifyPointInOceanOrLake(water: CityLocalWaterIndex, xM: number, yM: number, padM: number): boolean {
  if (water.hasLocalOcean) {
    let onLand = false;
    for (let i = 0; i < water.landPolys.length; i++) {
      const lp = water.landPolys[i]!;
      if (xM < lp.minX || xM > lp.maxX || yM < lp.minY || yM > lp.maxY) continue;
      if (!pointInFlatPoly(xM, yM, lp.outer)) continue;
      let inHole = false;
      for (let hi = 0; hi < lp.holes.length; hi++) {
        if (pointInFlatPoly(xM, yM, lp.holes[hi]!)) {
          inHole = true;
          break;
        }
      }
      if (!inHole) {
        onLand = true;
        break;
      }
    }
    if (!onLand) return true;
  }
  for (let i = 0; i < water.lakePolys.length; i++) {
    if (classifyPointInPoly(water.lakePolys[i]!, xM, yM, 0, water.clipR)) return true;
  }
  if (padM > 0 && water.shoreEdges.length > 0) {
    if (
      xM >= water.shoreMinX - padM &&
      xM <= water.shoreMaxX + padM &&
      yM >= water.shoreMinY - padM &&
      yM <= water.shoreMaxY + padM
    ) {
      const pad2 = padM * padM;
      const e = water.shoreEdges;
      for (let i = 0; i < e.length; i += 4) {
        if (distSqPointToSegment(xM, yM, e[i]!, e[i + 1]!, e[i + 2]!, e[i + 3]!) < pad2) return true;
      }
    }
  }
  return false;
}

export function segmentHitsOceanOrLake(
  water: CityLocalWaterIndex,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  padM: number,
): boolean {
  const sMinX = (ax < bx ? ax : bx) - padM;
  const sMaxX = (ax > bx ? ax : bx) + padM;
  const sMinY = (ay < by ? ay : by) - padM;
  const sMaxY = (ay > by ? ay : by) + padM;
  const e = water.shoreEdges;
  if (e.length > 0 && water.shoreMaxX >= sMinX && water.shoreMinX <= sMaxX && water.shoreMaxY >= sMinY && water.shoreMinY <= sMaxY) {
    const pad2 = padM * padM;
    for (let i = 0; i < e.length; i += 4) {
      const ex0 = e[i]!;
      const ey0 = e[i + 1]!;
      const ex1 = e[i + 2]!;
      const ey1 = e[i + 3]!;
      if ((ex0 > ex1 ? ex0 : ex1) < sMinX || (ex0 < ex1 ? ex0 : ex1) > sMaxX) continue;
      if ((ey0 > ey1 ? ey0 : ey1) < sMinY || (ey0 < ey1 ? ey0 : ey1) > sMaxY) continue;
      const d2 = segSegDistSq(ax, ay, bx, by, ex0, ey0, ex1, ey1);
      if (padM > 0 ? d2 < pad2 : d2 <= 1e-12) return true;
    }
  }
  return classifyPointInOceanOrLake(water, bx, by, padM);
}

export function classifyPointInPolyList(polys: readonly LocalWaterPoly[], xM: number, yM: number, padM: number): boolean {
  for (let i = 0; i < polys.length; i++) {
    if (classifyPointInPoly(polys[i]!, xM, yM, padM)) return true;
  }
  return false;
}

export function segmentHitsPolyList(
  polys: readonly LocalWaterPoly[],
  ax: number,
  ay: number,
  bx: number,
  by: number,
  padM: number,
): boolean {
  for (let i = 0; i < polys.length; i++) {
    const p = polys[i]!;
    if (classifyPointInPoly(p, bx, by, padM)) return true;
    if (segmentNearRingEdges(ax, ay, bx, by, p.outer, padM, 0)) return true;
  }
  return false;
}
