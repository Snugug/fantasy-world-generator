import {
  computeRiverWidthMeters,
  degToRad,
  lonLatToLocalMeters,
  radToDeg,
  type RealizedSettlementGeometry,
  type River,
  type WorldState,
} from '@fantasy-maps/core';
import { buildCityLocalWaterIndex, type CityLocalWaterIndex } from './city-local-water-index.js';
import { clipFlatRingToBox, distSqPointToFlatRing, distSqPointToSegment, pointInFlatPoly } from './local-poly-geom.js';

export interface LocalRiverSegment {
  riverId: number;
  channelIdx: number;
  ax: number;
  ay: number;
  bx: number;
  by: number;
  halfW: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface LocalRiverPolygon {
  riverId: number;
  outer: Float64Array;
  holes: Float64Array[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface CityLocalRiverGuard {
  readonly isEmpty: boolean;
  readonly hasRivers: boolean;
  readonly riverMinX: number;
  readonly riverMinY: number;
  readonly riverMaxX: number;
  readonly riverMaxY: number;
  readonly segments: readonly LocalRiverSegment[];
  readonly polygons: readonly LocalRiverPolygon[];
  readonly mainEndpoints: ReadonlyMap<number, ReadonlyArray<readonly [number, number]>>;
  readonly water: CityLocalWaterIndex;
}

interface CachedCityGuardEntry {
  radiusM: number;
  hasGeom: boolean;
  guard: CityLocalRiverGuard;
}

interface RiverBBoxEntry {
  river: River;
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

const riverBBoxCache = new WeakMap<WorldState, RiverBBoxEntry[]>();
const riverGuardCache = new WeakMap<WorldState, Map<number, CachedCityGuardEntry>>();

function getWorldRiverBBoxes(state: WorldState): RiverBBoxEntry[] {
  let list = riverBBoxCache.get(state);
  if (list) return list;
  list = [];
  for (const river of state.rivers ?? []) {
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    const expand = (arr: Float32Array) => {
      for (let i = 0; i + 1 < arr.length; i += 2) {
        const x = arr[i]!;
        const y = arr[i + 1]!;
        if (x < minLon) minLon = x;
        if (y < minLat) minLat = y;
        if (x > maxLon) maxLon = x;
        if (y > maxLat) maxLat = y;
      }
    };
    expand(river.coordinates);
    for (const ch of river.channels ?? []) expand(ch.coordinates);
    for (const poly of river.waterPolygons ?? []) expand(poly.outerRing);
    if (minLon <= maxLon) list.push({ river, minLon, minLat, maxLon, maxLat });
  }
  riverBBoxCache.set(state, list);
  return list;
}

function buildCityLocalRiverGuard(
  state: WorldState,
  originLon: number,
  originLat: number,
  radiusM: number,
  geom?: RealizedSettlementGeometry | null,
): CityLocalRiverGuard {
  const planetR = state.meta.planetRadiusMeters;
  const segments: LocalRiverSegment[] = [];
  const polygons: LocalRiverPolygon[] = [];
  const mainEndpoints = new Map<number, Array<[number, number]>>();
  const limit = radiusM + 250;
  let riverMinX = Infinity;
  let riverMinY = Infinity;
  let riverMaxX = -Infinity;
  let riverMaxY = -Infinity;

  const expandRiverBox = (x0: number, y0: number, x1: number, y1: number) => {
    if (x0 < riverMinX) riverMinX = x0;
    if (y0 < riverMinY) riverMinY = y0;
    if (x1 > riverMaxX) riverMaxX = x1;
    if (y1 > riverMaxY) riverMaxY = y1;
  };

  const pushPolyline = (
    riverId: number,
    channelIdx: number,
    coords: Float32Array,
    widths: Float32Array | undefined,
    discharges: Float32Array | undefined,
  ): void => {
    const n = coords.length >>> 1;
    if (n < 2) return;
    let [ax, ay] = lonLatToLocalMeters(originLon, originLat, coords[0]!, coords[1]!, planetR);
    const startX = ax;
    const startY = ay;
    const widthAt = (idx: number): number => {
      if (widths && widths.length > 0) return widths[Math.min(idx, widths.length - 1)]!;
      if (discharges && discharges.length > 0) return computeRiverWidthMeters(discharges[Math.min(idx, discharges.length - 1)]!);
      return 12;
    };
    let addedAny = false;
    for (let i = 1; i < n; i++) {
      const [bx, by] = lonLatToLocalMeters(originLon, originLat, coords[i * 2]!, coords[i * 2 + 1]!, planetR);
      const minX = ax < bx ? ax : bx;
      const maxX = ax > bx ? ax : bx;
      const minY = ay < by ? ay : by;
      const maxY = ay > by ? ay : by;
      const halfW = Math.max(4, 0.25 * (widthAt(i - 1) + widthAt(i)));
      if (maxX + halfW >= -limit && minX - halfW <= limit && maxY + halfW >= -limit && minY - halfW <= limit) {
        segments.push({ riverId, channelIdx, ax, ay, bx, by, halfW, minX, minY, maxX, maxY });
        expandRiverBox(minX - halfW, minY - halfW, maxX + halfW, maxY + halfW);
        addedAny = true;
      }
      ax = bx;
      ay = by;
    }
    if (channelIdx === 0 && addedAny) {
      const eps: Array<[number, number]> = [];
      const innerLim = limit - 50;
      if (Math.abs(startX) < innerLim && Math.abs(startY) < innerLim) eps.push([startX, startY]);
      if (Math.abs(ax) < innerLim && Math.abs(ay) < innerLim) eps.push([ax, ay]);
      if (eps.length > 0) mainEndpoints.set(riverId, eps);
    }
  };

  const cosLat = Math.max(0.05, Math.cos(degToRad(originLat)));
  const padLat = radToDeg((limit + 300) / planetR);
  const padLon = radToDeg((limit + 300) / (planetR * cosLat));
  const minLonQ = originLon - padLon;
  const maxLonQ = originLon + padLon;
  const minLatQ = originLat - padLat;
  const maxLatQ = originLat + padLat;
  const riverEntries = getWorldRiverBBoxes(state);

  for (let ri = 0; ri < riverEntries.length; ri++) {
    const entry = riverEntries[ri]!;
    if (entry.maxLon < minLonQ || entry.minLon > maxLonQ || entry.maxLat < minLatQ || entry.minLat > maxLatQ) {
      continue;
    }
    const river = entry.river;
    pushPolyline(river.id, 0, river.coordinates, river.widthMetersAtVertex, river.dischargeAtVertex);
    const channels = river.channels ?? [];
    for (let ci = 0; ci < channels.length; ci++) {
      const ch = channels[ci]!;
      pushPolyline(river.id, ci + 1, ch.coordinates, ch.widthMetersAtVertex, ch.dischargeAtVertex);
    }
    for (const poly of river.waterPolygons ?? []) {
      const raw = poly.outerRing;
      const n = raw.length >>> 1;
      if (n < 3) continue;
      const rawPts: number[] = new Array(n * 2);
      for (let i = 0; i < n; i++) {
        const [xm, ym] = lonLatToLocalMeters(originLon, originLat, raw[i * 2]!, raw[i * 2 + 1]!, planetR);
        rawPts[i * 2] = xm;
        rawPts[i * 2 + 1] = ym;
      }
      const outer = clipFlatRingToBox(rawPts, limit + 200);
      if (!outer) continue;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let i = 0; i + 1 < outer.length; i += 2) {
        const xm = outer[i]!;
        const ym = outer[i + 1]!;
        if (xm < minX) minX = xm;
        if (ym < minY) minY = ym;
        if (xm > maxX) maxX = xm;
        if (ym > maxY) maxY = ym;
      }
      const holes: Float64Array[] = [];
      for (const hRaw of poly.islands ?? []) {
        const hn = hRaw.length >>> 1;
        if (hn < 3) continue;
        const hPts: number[] = new Array(hn * 2);
        for (let i = 0; i < hn; i++) {
          const [xm, ym] = lonLatToLocalMeters(originLon, originLat, hRaw[i * 2]!, hRaw[i * 2 + 1]!, planetR);
          hPts[i * 2] = xm;
          hPts[i * 2 + 1] = ym;
        }
        const hArr = clipFlatRingToBox(hPts, limit + 200);
        if (hArr) holes.push(hArr);
      }
      polygons.push({ riverId: river.id, outer, holes, minX, minY, maxX, maxY });
      expandRiverBox(minX, minY, maxX, maxY);
    }
  }

  const water = buildCityLocalWaterIndex(state, originLon, originLat, limit, geom);
  const hasRivers = segments.length > 0 || polygons.length > 0;
  return {
    isEmpty: !hasRivers && water.isEmpty,
    hasRivers,
    riverMinX,
    riverMinY,
    riverMaxX,
    riverMaxY,
    segments,
    polygons,
    mainEndpoints,
    water,
  };
}

/** Returns cached city-local river, ocean, lake, quay, and plaza guard (tile-boundary deterministic). */
export function getCityLocalRiverGuard(
  state: WorldState,
  settlementId: number,
  originLon: number,
  originLat: number,
  maxInfluenceM: number,
  geom?: RealizedSettlementGeometry | null,
): CityLocalRiverGuard {
  let byCity = riverGuardCache.get(state);
  if (!byCity) {
    byCity = new Map();
    riverGuardCache.set(state, byCity);
  }
  const reqR = Math.max(1_250, Math.ceil((maxInfluenceM + 150) / 250) * 250);
  const wantGeom = geom != null;
  const existing = byCity.get(settlementId);
  if (existing && existing.radiusM >= reqR && (existing.hasGeom || !wantGeom)) return existing.guard;
  const guard = buildCityLocalRiverGuard(state, originLon, originLat, reqR, geom);
  byCity.set(settlementId, { radiusM: reqR, hasGeom: wantGeom || (existing?.hasGeom ?? false), guard });
  return guard;
}

export function classifyPointInRiver(
  guard: CityLocalRiverGuard,
  xM: number,
  yM: number,
  padM: number = 5.0,
): { inWater: boolean; riverId: number } {
  if (!guard.hasRivers) return { inWater: false, riverId: -1 };
  if (xM < guard.riverMinX - padM || xM > guard.riverMaxX + padM || yM < guard.riverMinY - padM || yM > guard.riverMaxY + padM) {
    return { inWater: false, riverId: -1 };
  }
  const pad2 = padM * padM;
  for (let i = 0; i < guard.polygons.length; i++) {
    const p = guard.polygons[i]!;
    if (xM < p.minX - padM || xM > p.maxX + padM || yM < p.minY - padM || yM > p.maxY + padM) continue;
    if (pointInFlatPoly(xM, yM, p.outer)) {
      let inHole = false;
      for (let hi = 0; hi < p.holes.length; hi++) {
        if (pointInFlatPoly(xM, yM, p.holes[hi]!)) {
          inHole = true;
          break;
        }
      }
      if (!inHole) return { inWater: true, riverId: p.riverId };
    }
    if (padM > 0 && distSqPointToFlatRing(xM, yM, p.outer) < pad2) {
      return { inWater: true, riverId: p.riverId };
    }
  }
  for (let i = 0; i < guard.segments.length; i++) {
    const s = guard.segments[i]!;
    const r = s.halfW + padM;
    if (xM < s.minX - r || xM > s.maxX + r || yM < s.minY - r || yM > s.maxY + r) continue;
    if (distSqPointToSegment(xM, yM, s.ax, s.ay, s.bx, s.by) < r * r) {
      return { inWater: true, riverId: s.riverId };
    }
  }
  return { inWater: false, riverId: -1 };
}
