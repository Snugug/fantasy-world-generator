import {
  computeRiverWidthMeters,
  degToRad,
  lonLatToLocalMeters,
  radToDeg,
  type RealizedSettlementGeometry,
  type River,
  type WorldState,
} from '@fantasy-maps/core';
import type { CityLocalRiverGuard, LocalRiverPolygon, LocalRiverSegment } from './city-local-river-index.js';
import { buildCityLocalWaterIndex } from './build-city-local-water-index.js';
import { clipFlatRingToBox } from './local-poly-geom.js';

interface RiverBBoxEntry {
  river: River;
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

const riverBBoxCache = new WeakMap<WorldState, RiverBBoxEntry[]>();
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

/** The rivers of one city's guard as they are gathered, in metres from the city's origin. */
interface RiverGuardBuild {
  originLon: number;
  originLat: number;
  planetR: number;
  /** Rivers are kept out to this far (metres) either way from the origin. */
  limit: number;
  segments: LocalRiverSegment[];
  polygons: LocalRiverPolygon[];
  mainEndpoints: Map<number, Array<[number, number]>>;
  riverMinX: number;
  riverMinY: number;
  riverMaxX: number;
  riverMaxY: number;
}

/** Grows the box round every kept river to hold the given box. */
function expandRiverBox(build: RiverGuardBuild, x0: number, y0: number, x1: number, y1: number): void {
  if (x0 < build.riverMinX) build.riverMinX = x0;
  if (y0 < build.riverMinY) build.riverMinY = y0;
  if (x1 > build.riverMaxX) build.riverMaxX = x1;
  if (y1 > build.riverMaxY) build.riverMaxY = y1;
}

/** A river's width (metres) at vertex `idx`: its own, else from its discharge there, else 12 m. */
function riverWidthAt(widths: Float32Array | undefined, discharges: Float32Array | undefined, idx: number): number {
  if (widths && widths.length > 0) return widths[Math.min(idx, widths.length - 1)]!;
  if (discharges && discharges.length > 0) return computeRiverWidthMeters(discharges[Math.min(idx, discharges.length - 1)]!);
  return 12;
}

/**
 * Keeps the segments of a river centreline (channel 0) or side channel that come within the limit,
 * and for a centreline with any kept, its ends that lie well inside the limit.
 */
function pushRiverPolyline(
  build: RiverGuardBuild,
  riverId: number,
  channelIdx: number,
  coords: Float32Array,
  widths: Float32Array | undefined,
  discharges: Float32Array | undefined,
): void {
  const { limit, originLat, originLon, planetR } = build;
  const n = coords.length >>> 1;
  if (n < 2) return;
  let [ax, ay] = lonLatToLocalMeters(originLon, originLat, coords[0]!, coords[1]!, planetR);
  const startX = ax;
  const startY = ay;
  let addedAny = false;
  for (let i = 1; i < n; i++) {
    const [bx, by] = lonLatToLocalMeters(originLon, originLat, coords[i * 2]!, coords[i * 2 + 1]!, planetR);
    const minX = ax < bx ? ax : bx;
    const maxX = ax > bx ? ax : bx;
    const minY = ay < by ? ay : by;
    const maxY = ay > by ? ay : by;
    const halfW = Math.max(4, 0.25 * (riverWidthAt(widths, discharges, i - 1) + riverWidthAt(widths, discharges, i)));
    if (maxX + halfW >= -limit && minX - halfW <= limit && maxY + halfW >= -limit && minY - halfW <= limit) {
      build.segments.push({ riverId, channelIdx, ax, ay, bx, by, halfW, minX, minY, maxX, maxY });
      expandRiverBox(build, minX - halfW, minY - halfW, maxX + halfW, maxY + halfW);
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
    if (eps.length > 0) build.mainEndpoints.set(riverId, eps);
  }
}

/** A lon/lat ring in metres from the city's origin, clipped to a little beyond the limit; null when nothing is left. */
function clippedLocalRing(build: RiverGuardBuild, raw: Float32Array, n: number): Float64Array | null {
  const pts: number[] = new Array(n * 2);
  for (let i = 0; i < n; i++) {
    const [xm, ym] = lonLatToLocalMeters(build.originLon, build.originLat, raw[i * 2]!, raw[i * 2 + 1]!, build.planetR);
    pts[i * 2] = xm;
    pts[i * 2 + 1] = ym;
  }
  return clipFlatRingToBox(pts, build.limit + 200);
}

/** Keeps a river's water polygon (with its islands as holes) where it comes within the limit. */
function pushRiverWaterPolygon(build: RiverGuardBuild, riverId: number, poly: NonNullable<River['waterPolygons']>[number]): void {
  const raw = poly.outerRing;
  const n = raw.length >>> 1;
  if (n < 3) return;
  const outer = clippedLocalRing(build, raw, n);
  if (!outer) return;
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
    const hArr = clippedLocalRing(build, hRaw, hn);
    if (hArr) holes.push(hArr);
  }
  build.polygons.push({ riverId, outer, holes, minX, minY, maxX, maxY });
  expandRiverBox(build, minX, minY, maxX, maxY);
}

/** Gathers the rivers of the world that come near the city into `build`. */
function gatherRiversNearCity(build: RiverGuardBuild, state: WorldState): void {
  const { limit, originLat, originLon, planetR } = build;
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
    pushRiverPolyline(build, river.id, 0, river.coordinates, river.widthMetersAtVertex, river.dischargeAtVertex);
    const channels = river.channels ?? [];
    for (let ci = 0; ci < channels.length; ci++) {
      const ch = channels[ci]!;
      pushRiverPolyline(build, river.id, ci + 1, ch.coordinates, ch.widthMetersAtVertex, ch.dischargeAtVertex);
    }
    for (const poly of river.waterPolygons ?? []) pushRiverWaterPolygon(build, river.id, poly);
  }
}

/** A city's local guard: the rivers within `radiusM` (and a margin) of its origin, with its other water. */
export function buildCityLocalRiverGuard(
  state: WorldState,
  originLon: number,
  originLat: number,
  radiusM: number,
  geom?: RealizedSettlementGeometry | null,
): CityLocalRiverGuard {
  const build: RiverGuardBuild = {
    originLon,
    originLat,
    planetR: state.meta.planetRadiusMeters,
    limit: radiusM + 250,
    segments: [],
    polygons: [],
    mainEndpoints: new Map(),
    riverMinX: Infinity,
    riverMinY: Infinity,
    riverMaxX: -Infinity,
    riverMaxY: -Infinity,
  };
  gatherRiversNearCity(build, state);
  const water = buildCityLocalWaterIndex(state, originLon, originLat, build.limit, geom);
  const hasRivers = build.segments.length > 0 || build.polygons.length > 0;
  return {
    isEmpty: !hasRivers && water.isEmpty,
    hasRivers,
    riverMinX: build.riverMinX,
    riverMinY: build.riverMinY,
    riverMaxX: build.riverMaxX,
    riverMaxY: build.riverMaxY,
    segments: build.segments,
    polygons: build.polygons,
    mainEndpoints: build.mainEndpoints,
    water,
  };
}
