import type { CityAdjustedMacroLinesCandidates } from './candidates.js';
import { CLIP_MAX, CLIP_MIN, type Pt2 } from './clip-polygon-to-rect.js';
import type { CompileCityAdjustedMacroLinesArgs } from './compile-city-adjusted-macro-lines-args.js';
import type { CityAdjustedMacroLinesOverlappingFeatures } from './overlapping-features.js';
import { openLineEndBands, railStationsOf } from './push-station-service-pieces.js';
import { stationServicePaths, type StationThroat, THROAT_BEND_MIN_M, THROAT_LEAD_M, throatBetween } from './split-at-throat.js';
import {
  type CityRailApproach,
  type CityRailServicePath,
  degToRad,
  dequantizeCityMeters,
  lonLatToTileLocal,
  type RealizedSettlementGeometry,
} from '@fantasy-maps/core';

export interface ActiveCityHub {
  settlementId: number;
  lon: number;
  lat: number;
  originX: number;
  originY: number;
  scale: number;
  roadHandOffR: number;
  /** Realized dry-bank inhabited urban hull polygon in tile space (from `urban-pad`), or null if absent. */
  urbanHull: Pt2[] | null;
  urbanHullBox: [number, number, number, number] | null;
  /** Optional secondary handoff disk centered on realized urban bounds when asymmetric/single-banked. */
  realizedCenterX: number;
  realizedCenterY: number;
  realizedCoreR: number;
  hubShiftX: number;
  hubShiftY: number;
  deflectR: number;
  maxInfluence: number;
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
  /** Authoritative throat end ('a' | 'b') per incoming rail route id from Rust station layout. */
  routeEnds: Readonly<Record<number, 'a' | 'b'>> | null;
  /** Authoritative Rust-solved dry minimum-radius approach curves keyed by route id, when matching throat ends. */
  railApproaches: ReadonlyMap<number, CityRailApproach> | null;
  /** Realized settlement geometry for local quay/plaza/station-outline rail guard indexing. */
  geom: RealizedSettlementGeometry | null;
}
/** Part of `compileCityAdjustedMacroLines`: `ActiveCityHub`, `activeCities`, `activeById`. */
export function cityAdjustedMacroLinesActiveCityHub(
  args: CompileCityAdjustedMacroLinesArgs, overlappingFeaturesPart: CityAdjustedMacroLinesOverlappingFeatures,
  candidatesPart: CityAdjustedMacroLinesCandidates,
) {
  const { coord, indexedFeatures, resolveSettlementGeometry, source, state } = args;
  const { radiusM } = overlappingFeaturesPart;
  const { candidates } = candidatesPart;
  const activeCities: ActiveCityHub[] = [];
  const activeById = new Map<number, ActiveCityHub>();
  const railInfo = source === 'rails' || source === 'rail-services' ? railStationsOf(state) : null;
  for (const s of candidates) {
    if (
      railInfo &&
      !s.realizedGeometry &&
      !railInfo.nodes.has(s.id) &&
      !s.institutions.some((inst) => inst.kind === 'rail-station')
    ) {
      continue;
    }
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
    let urbanHull: Pt2[] | null = null;
    let urbanHullBox: [number, number, number, number] | null = null;
    let hullReach = 0;
    if (source === 'routes' && geom) {
      const pad = geom.groundAreas.find((g) => g.kind === 'urban-pad' && g.ring.length >= 6);
      if (pad) {
        const n = pad.ring.length >> 1;
        const hull: Pt2[] = new Array(n);
        let hMinX = Infinity;
        let hMinY = Infinity;
        let hMaxX = -Infinity;
        let hMaxY = -Infinity;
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
          if (r > hullReach) hullReach = r;
        }
        urbanHull = hull;
        urbanHullBox = [hMinX, hMinY, hMaxX, hMaxY];
      }
    }
    const [bMinX, bMinY, bMaxX, bMaxY] = geom!.boundsMeters;
    const cxM = (bMinX + bMaxX) * 0.5;
    const cyM = (bMinY + bMaxY) * 0.5;
    const centerShiftM = Math.hypot(cxM, cyM);
    const realizedCenterX = originX + cxM * scale;
    const realizedCenterY = originY - cyM * scale;
    const realizedCoreR =
      source === 'routes' && centerShiftM > 25
        ? Math.min(roadHandOffR, Math.max(bMaxX - bMinX, bMaxY - bMinY) * 0.46 * scale)
        : 0;
    const deflectR = deflectMeters * scale;
    if (source !== 'routes' && !hubMeters) continue;

    const hubShiftX = hubMeters ? hubMeters[0] * scale : 0;
    const hubShiftY = hubMeters ? -hubMeters[1] * scale : 0;
    let throat: StationThroat | null = null;
    const throatA = Math.max(0, hubs.railThroatEndsM?.a ?? 0);
    const throatB = Math.max(0, hubs.railThroatEndsM?.b ?? 0);
    const node = railInfo ? railInfo.nodes.get(s.id) : undefined;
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
    let railApproaches: Map<number, CityRailApproach> | null = null;
    let approachReach = 0;
    const rawApproaches = (source === 'rails' || source === 'rail-services') && throat ? hubs.railApproaches : null;
    if (
      rawApproaches &&
      rawApproaches.approaches.length > 0 &&
      Math.abs(rawApproaches.throatEndsM.a - throatA) <= 1e-6 &&
      Math.abs(rawApproaches.throatEndsM.b - throatB) <= 1e-6
    ) {
      railApproaches = new Map();
      for (const app of rawApproaches.approaches) {
        railApproaches.set(app.routeId, app);
        for (const p of app.pts) {
          const r = Math.hypot(p[0], p[1]) * scale;
          if (r > approachReach) approachReach = r;
        }
        const sr = Math.hypot(app.spliceMeters[0], app.spliceMeters[1]) * scale;
        if (sr > approachReach) approachReach = sr;
      }
    }
    const stationReach = station
      ? station.reduce((best, p) => Math.max(best, Math.hypot(p[0] - originX, p[1] - originY)), 0)
      : 0;
    const hubShiftMag = Math.hypot(hubShiftX, hubShiftY);
    const bellMargin = Math.max(48, 60 * scale);
    const maxInfluence = Math.max(
      roadHandOffR,
      hullReach,
      realizedCoreR > 0 ? centerShiftM * scale + realizedCoreR : 0,
      deflectR > 0 ? deflectR + hubShiftMag + bellMargin : 0,
      serviceReach,
      approachReach > 0 ? approachReach + Math.max(bellMargin, 320) : 0,
      stationReach,
      throat
        ? Math.hypot(throat.cx - originX, throat.cy - originY) +
            Math.max(throat.bellR, throat.reach) +
            Math.hypot(throat.sx, throat.sy) +
            bellMargin
        : 0,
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
      lon: s.lon,
      lat: s.lat,
      originX,
      originY,
      scale,
      roadHandOffR,
      urbanHull,
      urbanHullBox,
      realizedCenterX,
      realizedCenterY,
      realizedCoreR,
      hubShiftX,
      hubShiftY,
      deflectR,
      maxInfluence,
      hasHub: hubMeters !== null && deflectR > 0,
      throat,
      station,
      servicePaths,
      stationPathsShown,
      openEnds: servicePaths && stationPathsShown && hubs ? openLineEndBands(indexedFeatures, state, s, hubs) : new Map(),
      servicesOnTracks: new Set(servicePaths?.map((p) => p.serviceId) ?? []),
      routeEnds: hubs.railServices?.routeEnds ?? null,
      railApproaches,
      geom,
    };
    activeCities.push(entry);
    activeById.set(s.id, entry);
  }
  return { activeById, activeCities };
}

export type CityAdjustedMacroLinesActiveCityHub = ReturnType<typeof cityAdjustedMacroLinesActiveCityHub>;
