import type { CityAdjustedMacroLinesCandidates } from './candidates.js';
import { CLIP_MAX, CLIP_MIN, type Pt2 } from './clip-polygon-to-rect.js';
import type { CompileCityAdjustedMacroLinesArgs } from './compile-city-adjusted-macro-lines-args.js';
import type { CityAdjustedMacroLinesOverlappingFeatures } from './overlapping-features.js';
import { openLineEndBands, railStationsOf } from './push-station-service-pieces.js';
import { stationServicePaths, type StationThroat, THROAT_BEND_MIN_M, THROAT_LEAD_M, throatBetween } from './split-at-throat.js';
import { type CityRailServicePath, degToRad, lonLatToTileLocal, type RealizedSettlementGeometry } from '@fantasy-maps/core';

export interface ActiveCityHub {
  settlementId: number;
  originX: number;
  originY: number;
  scale: number;
  roadHandOffR: number;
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
      maxInfluence,
      hasHub: hubMeters !== null && deflectR > 0,
      throat,
      station,
      servicePaths,
      stationPathsShown,
      openEnds: servicePaths && stationPathsShown && hubs ? openLineEndBands(indexedFeatures, state, s, hubs) : new Map(),
      servicesOnTracks: new Set(servicePaths?.map((p) => p.serviceId) ?? []),
    };
    activeCities.push(entry);
    activeById.set(s.id, entry);
  }
  return { activeById, activeCities };
}

export type CityAdjustedMacroLinesActiveCityHub = ReturnType<typeof cityAdjustedMacroLinesActiveCityHub>;
