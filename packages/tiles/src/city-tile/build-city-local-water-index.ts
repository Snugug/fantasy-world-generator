import { degToRad, radToDeg, type RealizedSettlementGeometry, type WorldState } from '@fantasy-maps/core';
import { groupRingsIntoPolygons, type Point2D } from '../world-geojson/group-rings-into-polygons.js';
import type { CityLocalWaterIndex } from './city-local-water-index.js';
import {
  dequantizeRing,
  flatRingAbsArea,
  isClipBoundaryEdge,
  type LocalWaterPoly,
  makeLocalPoly,
  projectAndClipRing,
} from './local-poly-geom.js';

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

/** The square window round a city's origin that its local water is clipped to, and its lon/lat bounds (padded). */
interface LocalWaterWindow {
  originLon: number;
  originLat: number;
  planetR: number;
  clipR: number;
  minLonQ: number;
  maxLonQ: number;
  minLatQ: number;
  maxLatQ: number;
}

/** A world polygon in metres from the origin, clipped to the window; null when it misses the window. */
function projectPolyIntoWindow(poly: IndexedGeoPoly, win: LocalWaterWindow): { outer: Float64Array; holes: Float64Array[] } | null {
  const { clipR, originLat, originLon, planetR } = win;
  if (poly.maxLon < win.minLonQ || poly.minLon > win.maxLonQ || poly.maxLat < win.minLatQ || poly.minLat > win.maxLatQ) return null;
  const outer = projectAndClipRing(poly.outer, originLon, originLat, planetR, clipR);
  if (!outer) return null;
  const holes: Float64Array[] = [];
  for (const h of poly.holes) {
    const ch = projectAndClipRing(h, originLon, originLat, planetR, clipR);
    if (ch) holes.push(ch);
  }
  return { outer, holes };
}

/** The land within the window; null when land covers the whole window (no sea in it). */
function localLandPolys(landmasses: readonly IndexedGeoPoly[], win: LocalWaterWindow): LocalWaterPoly[] | null {
  const landPolys: LocalWaterPoly[] = [];
  const fullClipArea = 4 * win.clipR * win.clipR;
  for (const poly of landmasses) {
    const local = projectPolyIntoWindow(poly, win);
    if (!local) continue;
    if (local.holes.length === 0 && flatRingAbsArea(local.outer) >= fullClipArea - 1.0) return null;
    landPolys.push(makeLocalPoly(local.outer, local.holes));
  }
  return landPolys;
}

/** The lakes within the window. */
function localLakePolys(lakes: readonly IndexedGeoPoly[], win: LocalWaterWindow): LocalWaterPoly[] {
  const lakePolys: LocalWaterPoly[] = [];
  for (const poly of lakes) {
    const local = projectPolyIntoWindow(poly, win);
    if (local) lakePolys.push(makeLocalPoly(local.outer, local.holes));
  }
  return lakePolys;
}

/** The box round the points of a flat list of shore edges. */
function shoreEdgeBounds(shoreEdges: Float64Array) {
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
  return { shoreMinX, shoreMinY, shoreMaxX, shoreMaxY };
}

/** A city's own quays, plazas and station outline, in metres from its origin. */
function cityQuaysPlazasAndStation(geom: RealizedSettlementGeometry | null | undefined) {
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
  return { quayPolys, plazaPolys, stationOutline };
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
  const win: LocalWaterWindow = {
    originLon,
    originLat,
    planetR,
    clipR,
    minLonQ: originLon - padLon,
    maxLonQ: originLon + padLon,
    minLatQ: originLat - padLat,
    maxLatQ: originLat + padLat,
  };

  const worldIdx = getWorldLandLakeIndex(state);
  const land = worldIdx.hasLandmassPolygons ? localLandPolys(worldIdx.landmasses, win) : null;
  const hasLocalOcean = land !== null;
  const landPolys = land ?? [];
  const lakePolys = localLakePolys(worldIdx.lakes, win);

  const rawShore: number[] = [];
  if (hasLocalOcean) collectShoreEdges(landPolys, clipR, rawShore);
  if (lakePolys.length > 0) collectShoreEdges(lakePolys, clipR, rawShore);
  const shoreEdges = Float64Array.from(rawShore);
  const { shoreMinX, shoreMinY, shoreMaxX, shoreMaxY } = shoreEdgeBounds(shoreEdges);
  const { quayPolys, plazaPolys, stationOutline } = cityQuaysPlazasAndStation(geom);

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
