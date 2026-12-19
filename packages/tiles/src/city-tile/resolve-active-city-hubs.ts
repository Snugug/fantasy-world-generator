import type { ActiveCityHub } from './active-city-hub.js';
import { CLIP_MAX, CLIP_MIN, type Pt2 } from './clip-polygon-to-rect.js';
import type { MacroTransitSource } from './clip-polyline-outside-convex.js';
import type { CompileCityAdjustedMacroLinesArgs } from './compile-city-adjusted-macro-lines-args.js';
import { openLineEndBands, type RailStations, railStationsOf } from './push-station-service-pieces.js';
import { stationServicePaths, type StationThroat, THROAT_BEND_MIN_M, THROAT_LEAD_M, throatBetween } from './split-at-throat.js';
import {
  type CityRailApproach,
  type CityRailServicePath,
  degToRad,
  dequantizeCityMeters,
  lonLatToTileLocal,
  type RealizedSettlementGeometry,
  type Settlement,
} from '@fantasy-maps/core';

type CityTransitHubs = NonNullable<RealizedSettlementGeometry['transitHubs']>;

/** A city placed in the tile, with the hub of the source being drawn (all lengths in tile units). */
interface CityInTile {
  s: Settlement;
  geom: RealizedSettlementGeometry;
  hubs: CityTransitHubs;
  originX: number;
  originY: number;
  /** Tile units per metre. */
  scale: number;
  hubMeters: [number, number] | null;
  hubShiftX: number;
  hubShiftY: number;
  deflectR: number;
  roadHandOffR: number;
}

/** The hub a source's lines are drawn to in a city, and the radius (metres) within which they bend to it. */
function transitHubOf(source: MacroTransitSource, hubs: CityTransitHubs): { hubMeters: [number, number] | null; deflectMeters: number } {
  if (source === 'routes') return { hubMeters: hubs.harborHubMeters, deflectMeters: hubs.harborDeflectRadiusM };
  if (source === 'rails' || source === 'rail-services') return { hubMeters: hubs.railHubMeters, deflectMeters: hubs.railDeflectRadiusM };
  if (source === 'airships') return { hubMeters: hubs.skyportHubMeters, deflectMeters: hubs.skyportDeflectRadiusM };
  if (source === 'teleportation') return { hubMeters: hubs.teleportHubMeters, deflectMeters: hubs.teleportDeflectRadiusM };
  return { hubMeters: null, deflectMeters: 0 };
}

/** The city's inhabited dry-bank hull (`urban-pad`) in tile units, its box, and its reach from the city's origin. */
function urbanHullInTile(at: CityInTile): { hull: Pt2[]; box: [number, number, number, number]; reach: number } | null {
  const { originX, originY, scale } = at;
  const pad = at.geom.groundAreas.find((g) => g.kind === 'urban-pad' && g.ring.length >= 6);
  if (!pad) return null;
  const n = pad.ring.length >> 1;
  const hull: Pt2[] = new Array(n);
  let hMinX = Infinity;
  let hMinY = Infinity;
  let hMaxX = -Infinity;
  let hMaxY = -Infinity;
  let reach = 0;
  for (let i = 0; i < n; i++) {
    const xm = dequantizeCityMeters(pad.ring[i * 2]!);
    const ym = dequantizeCityMeters(pad.ring[i * 2 + 1]!);
    const tx = originX + xm * scale;
    const ty = originY - ym * scale;
    hull[i] = [tx, ty];
    if (tx < hMinX) hMinX = tx;
    if (ty < hMinY) hMinY = ty;
    if (tx > hMaxX) hMaxX = tx;
    if (ty > hMaxY) hMaxY = ty;
    const r = Math.hypot(tx - originX, ty - originY);
    if (r > reach) reach = r;
  }
  return { hull, box: [hMinX, hMinY, hMaxX, hMaxY], reach };
}

/**
 * The centre of the city's realized bounds and, for regional roads into a city built off its
 * centre (asymmetric or single-banked), the radius of the second hand-off disk about it.
 */
function realizedCoreOf(at: CityInTile, source: MacroTransitSource) {
  const [bMinX, bMinY, bMaxX, bMaxY] = at.geom.boundsMeters;
  const cxM = (bMinX + bMaxX) * 0.5;
  const cyM = (bMinY + bMaxY) * 0.5;
  const centerShiftM = Math.hypot(cxM, cyM);
  const realizedCenterX = at.originX + cxM * at.scale;
  const realizedCenterY = at.originY - cyM * at.scale;
  const realizedCoreR =
    source === 'routes' && centerShiftM > 25
      ? Math.min(at.roadHandOffR, Math.max(bMaxX - bMinX, bMaxY - bMinY) * 0.46 * at.scale)
      : 0;
  return { centerShiftM, realizedCenterX, realizedCenterY, realizedCoreR };
}

/** The station's throat for rail drawn to rail node `node`; null where the station has no throat ends. */
function stationThroatInTile(
  args: CompileCityAdjustedMacroLinesArgs, radiusM: number, at: CityInTile, node: readonly [number, number] | undefined,
): StationThroat | null {
  const { hubs, hubShiftX, hubShiftY, originX, originY, scale } = at;
  const throatA = Math.max(0, hubs.railThroatEndsM?.a ?? 0);
  const throatB = Math.max(0, hubs.railThroatEndsM?.b ?? 0);
  if (!(node && at.hubMeters && at.deflectR > 0 && (throatA > 0 || throatB > 0))) return null;
  const axis = hubs.railAxisRad ?? 0;
  const lead = THROAT_LEAD_M * scale;
  const bend = Math.max(THROAT_BEND_MIN_M, 1.5 * Math.max(throatA, throatB)) * scale;
  const [cx, cy] = lonLatToTileLocal(node[0], node[1], args.coord, 4096);
  const sx = originX + hubShiftX - cx;
  const sy = originY + hubShiftY - cy;
  return {
    cx,
    cy,
    sx,
    sy,
    // A cosine bell stays one-to-one while its radius is at least 2.2 times its shift.
    bellR: Math.max(at.deflectR, 2.5 * Math.hypot(sx, sy)),
    hx: originX + hubShiftX,
    hy: originY + hubShiftY,
    ux: Math.cos(axis),
    uy: -Math.sin(axis),
    la: throatA * scale,
    lb: throatB * scale,
    lead,
    bend,
    reach: Math.max(throatA, throatB) * scale + lead + bend,
    between: throatBetween(args.source, args.coord.z, at.geom, at.s.lat, radiusM),
  };
}

/** A station's outline, a little larger (its fence), in tile units; null where it has none. */
function fencedStationOutlineInTile(at: CityInTile): Pt2[] | null {
  const STATION_ROUTE_PAD_M = 4;
  const { originX, originY, scale } = at;
  const outline = at.hubs.railStationOutlineM;
  if (!(outline && outline.length >= 3)) return null;
  let mx = 0;
  let my = 0;
  for (const p of outline) {
    mx += p[0] / outline.length;
    my += p[1] / outline.length;
  }
  return outline.map(([x, y]): Pt2 => {
    const d = Math.hypot(x - mx, y - my);
    const k = d > 1e-9 ? (d + STATION_ROUTE_PAD_M * Math.SQRT2) / d : 1;
    return [originX + (mx + (x - mx) * k) * scale, originY - (my + (y - my) * k) * scale];
  });
}

/** How far from the city's origin its service paths along station tracks reach, in tile units. */
function servicePathsReach(servicePaths: readonly CityRailServicePath[] | null, scale: number): number {
  let serviceReach = 0;
  if (servicePaths) {
    for (const path of servicePaths) {
      for (const p of path.pts) {
        const r = Math.hypot(p[0], p[1]) * scale;
        if (r > serviceReach) serviceReach = r;
      }
    }
  }
  return serviceReach;
}

/**
 * The solved approach curves into the station by route id, when they were solved for the station's
 * present throat ends, and how far from the city's origin they reach (tile units).
 */
function solvedRailApproaches(at: CityInTile): { byRoute: Map<number, CityRailApproach> | null; reach: number } {
  const { hubs, scale } = at;
  const throatA = Math.max(0, hubs.railThroatEndsM?.a ?? 0);
  const throatB = Math.max(0, hubs.railThroatEndsM?.b ?? 0);
  const rawApproaches = hubs.railApproaches;
  if (
    !(
      rawApproaches &&
      rawApproaches.approaches.length > 0 &&
      Math.abs(rawApproaches.throatEndsM.a - throatA) <= 1e-6 &&
      Math.abs(rawApproaches.throatEndsM.b - throatB) <= 1e-6
    )
  ) {
    return { byRoute: null, reach: 0 };
  }
  const byRoute = new Map<number, CityRailApproach>();
  let reach = 0;
  for (const app of rawApproaches.approaches) {
    byRoute.set(app.routeId, app);
    for (const p of app.pts) {
      const r = Math.hypot(p[0], p[1]) * scale;
      if (r > reach) reach = r;
    }
    const sr = Math.hypot(app.spliceMeters[0], app.spliceMeters[1]) * scale;
    if (sr > reach) reach = sr;
  }
  return { byRoute, reach };
}

/** The settlement placed in the tile with its hub for the source; null when it has no geometry or no hub to draw to. */
function placeCityInTile(args: CompileCityAdjustedMacroLinesArgs, radiusM: number, s: Settlement): CityInTile | null {
  const { coord, resolveSettlementGeometry, source, state } = args;
  const geom: RealizedSettlementGeometry | null =
    s.realizedGeometry ?? resolveSettlementGeometry?.(state, s) ?? null;
  const hubs = geom?.transitHubs;
  if (!geom || !hubs) return null;

  const [originX, originY] = lonLatToTileLocal(s.lon, s.lat, coord, 4096);
  const cosLat = Math.max(1e-4, Math.cos(degToRad(s.lat)));
  const scale = (4096 * 2 ** coord.z) / (2 * Math.PI * radiusM * cosLat);
  const { hubMeters, deflectMeters } = transitHubOf(source, hubs);
  if (source !== 'routes' && !hubMeters) return null;
  return {
    s,
    geom,
    hubs,
    originX,
    originY,
    scale,
    hubMeters,
    hubShiftX: hubMeters ? hubMeters[0] * scale : 0,
    hubShiftY: hubMeters ? -hubMeters[1] * scale : 0,
    deflectR: deflectMeters * scale,
    roadHandOffR: hubs.roadHandOffRadiusM * scale,
  };
}

/** How far from its origin (tile units) a city can move or cut the source's lines. */
function cityInfluenceRadius(
  at: CityInTile, hullReach: number, core: ReturnType<typeof realizedCoreOf>, servicePaths: readonly CityRailServicePath[] | null,
  approachReach: number, station: Pt2[] | null, throat: StationThroat | null,
): number {
  const { deflectR, hubShiftX, hubShiftY, originX, originY, scale } = at;
  const stationReach = station
    ? station.reduce((best, p) => Math.max(best, Math.hypot(p[0] - originX, p[1] - originY)), 0)
    : 0;
  const hubShiftMag = Math.hypot(hubShiftX, hubShiftY);
  const bellMargin = Math.max(48, 60 * scale);
  return Math.max(
    at.roadHandOffR,
    hullReach,
    core.realizedCoreR > 0 ? core.centerShiftM * scale + core.realizedCoreR : 0,
    deflectR > 0 ? deflectR + hubShiftMag + bellMargin : 0,
    servicePathsReach(servicePaths, scale),
    approachReach > 0 ? approachReach + Math.max(bellMargin, 320) : 0,
    stationReach,
    throat
      ? Math.hypot(throat.cx - originX, throat.cy - originY) +
          Math.max(throat.bellR, throat.reach) +
          Math.hypot(throat.sx, throat.sy) +
          bellMargin
      : 0,
  );
}

/** How a city bears on the source's lines in the tile; null when it has no say or its influence cannot reach the tile. */
function activeCityHub(
  args: CompileCityAdjustedMacroLinesArgs, radiusM: number, railInfo: RailStations | null, s: Settlement,
): ActiveCityHub | null {
  const { indexedFeatures, source, state } = args;
  if (railInfo && !s.realizedGeometry && !railInfo.nodes.has(s.id) && !s.institutions.some((inst) => inst.kind === 'rail-station')) {
    return null;
  }
  const at = placeCityInTile(args, radiusM, s);
  if (!at) return null;
  const { deflectR, geom, hubs, hubShiftX, hubShiftY, originX, originY, roadHandOffR, scale } = at;
  const isRail = source === 'rails' || source === 'rail-services';
  const hull = source === 'routes' ? urbanHullInTile(at) : null;
  const core = realizedCoreOf(at, source);
  const throat = stationThroatInTile(args, radiusM, at, railInfo ? railInfo.nodes.get(s.id) : undefined);
  const station = source === 'routes' ? fencedStationOutlineInTile(at) : null;
  const servicePaths = source === 'rail-services' && throat ? stationServicePaths(geom) : null;
  const approaches = isRail && throat ? solvedRailApproaches(at) : { byRoute: null, reach: 0 };
  const maxInfluence = cityInfluenceRadius(at, hull ? hull.reach : 0, core, servicePaths, approaches.reach, station, throat);
  // Quick reject if city's influence disk cannot touch this tile
  if (
    originX + maxInfluence < CLIP_MIN ||
    originX - maxInfluence > CLIP_MAX ||
    originY + maxInfluence < CLIP_MIN ||
    originY - maxInfluence > CLIP_MAX
  ) {
    return null;
  }
  const stationPathsShown = throat !== null && throat.between !== 'keep';
  return {
    settlementId: s.id,
    lon: s.lon,
    lat: s.lat,
    originX,
    originY,
    scale,
    roadHandOffR,
    urbanHull: hull ? hull.hull : null,
    urbanHullBox: hull ? hull.box : null,
    realizedCenterX: core.realizedCenterX,
    realizedCenterY: core.realizedCenterY,
    realizedCoreR: core.realizedCoreR,
    hubShiftX,
    hubShiftY,
    deflectR,
    maxInfluence,
    hasHub: at.hubMeters !== null && deflectR > 0,
    throat,
    station,
    servicePaths,
    stationPathsShown,
    openEnds: servicePaths && stationPathsShown && hubs ? openLineEndBands(indexedFeatures, state, s, hubs) : new Map(),
    servicesOnTracks: new Set(servicePaths?.map((p) => p.serviceId) ?? []),
    routeEnds: hubs.railServices?.routeEnds ?? null,
    railApproaches: approaches.byRoute,
    geom,
  };
}

/** The cities among `candidates` that bear on the source's lines in the tile, in order and by settlement id. */
export function resolveActiveCityHubs(
  args: CompileCityAdjustedMacroLinesArgs, radiusM: number, candidates: readonly Settlement[],
): { activeCities: ActiveCityHub[]; activeById: Map<number, ActiveCityHub> } {
  const activeCities: ActiveCityHub[] = [];
  const activeById = new Map<number, ActiveCityHub>();
  const railInfo = args.source === 'rails' || args.source === 'rail-services' ? railStationsOf(args.state) : null;
  for (const s of candidates) {
    const entry = activeCityHub(args, radiusM, railInfo, s);
    if (!entry) continue;
    activeCities.push(entry);
    activeById.set(s.id, entry);
  }
  return { activeById, activeCities };
}
