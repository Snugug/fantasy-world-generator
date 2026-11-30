// `TransportNetwork`, `CityMetrics`, `TransportContext`, `pairKey`, `pairsOf`, `endpointsOf` and what goes with them.
import { lonLatToMercatorNormalized, mercatorNormalizedToLonLat } from '../det-geo.js';
import { computeSettlementCommodityProfiles, generateEngineeredRailRoutes, refreshRailTraffic } from '../rail.js';
import { riverThresholdFor } from '../road-graph.js';
import { paveForRail, upgradeStationFeeders } from './upgrade-station-feeders.js';
import type { GeoBounds, Polity, Route, Settlement, TransportTechParams, WorldState } from '@fantasy-maps/core';

/** The networks above the roads, in dependency order (design §6.9). */
export type TransportNetwork = 'rail' | 'airship' | 'teleportation';

export const TRANSPORT_NETWORK_ORDER: readonly TransportNetwork[] = ['rail', 'airship', 'teleportation'];

export interface CityMetrics {
  estPop: number;
  estWealth: number;
  mass: number;
}

/** Everything the three network stages read, derived from the state and the land/water routes. */
export interface TransportContext {
  tech: TransportTechParams;
  orderedSettlements: Settlement[];
  landComp: Int32Array;
  /** Settlement id → road component over unpaved-or-better land routes (rail-off skyport rule only). */
  roadComponentOf: Map<number, number>;
  diagMeters: number;
  cityMetrics: Map<number, CityMetrics>;
  nextRouteId: number;
}

export const pairKey = (idA: number, idB: number): string =>
  `${Math.min(idA, idB)}-${Math.max(idA, idB)}`;

export function pairsOf(routes: readonly Route[], medium: Route['medium']): Set<string> {
  const out = new Set<string>();
  for (const r of routes) if (r.medium === medium) out.add(pairKey(r.fromSettlementId, r.toSettlementId));
  return out;
}

export function endpointsOf(routes: readonly Route[], medium: Route['medium']): Set<number> {
  const out = new Set<number>();
  for (const r of routes) {
    if (r.medium !== medium) continue;
    out.add(r.fromSettlementId);
    out.add(r.toSettlementId);
  }
  return out;
}

/**
 * Metropolitan size used in skyport and teleportation ranking: the settlement's real population
 * times this. 0.75 maps the median final capital population (about 70,000) onto the 52,000 the
 * ranking used per capital when population was a placeholder, so the size term and the 15,000
 * threshold for provincial skyports keep their old range.
 */
export const SKYPORT_POPULATION_SCALE = 0.75;

/**
 * Deterministic metropolitan size, affluence and gravity mass for skyport and teleportation
 * ranking. Size is the real population (rescaled, see SKYPORT_POPULATION_SCALE). Trade flux is the
 * settlement's economy throughput divided by the world's largest (land routes are split into
 * single-surface pieces, so a per-route sum would double-count).
 */
export function computeCityMetrics(
  state: WorldState,
  orderedSettlements: readonly Settlement[],
  landComp: Int32Array,
): Map<number, CityMetrics> {
  const polityMap = new Map<number, Polity>(state.polities.map((p) => [p.id, p]));
  const commodityProfiles = computeSettlementCommodityProfiles(state, landComp);
  // Throughput is in tonnes; normalise by the world maximum so the flux terms keep a 0..1 range.
  let maxThroughput = 0;
  for (const s of orderedSettlements) maxThroughput = Math.max(maxThroughput, s.economy.tradeThroughput);
  const out = new Map<number, CityMetrics>();
  for (const s of orderedSettlements) {
    const flux = maxThroughput > 0 ? s.economy.tradeThroughput / maxThroughput : 0;
    const prof = commodityProfiles.get(s.id);
    const polity = polityMap.get(s.polityId);
    // Real population already includes growth from trade, so throughput enters only the wealth term.
    const estPop = s.population * SKYPORT_POPULATION_SCALE;
    const regimeCommercialBonus =
      polity?.regime === 'oligarchy' || polity?.regime === 'republic' || polity?.regime === 'magocracy'
        ? 0.12
        : 0;
    const commodityWealth =
      (prof?.miningScore ?? 0) * 0.12 +
      (prof?.maritimeScore ?? 0) * 0.14 +
      (prof?.isStrategicCommodityTown ? 0.08 : 0);
    const estWealth = Math.min(
      1.0,
      0.30 +
        (s.administrativeTier === 'capital' ? 0.28 : s.administrativeTier === 'provincial' ? 0.12 : 0) +
        Math.min(0.32, flux * 0.09) +
        regimeCommercialBonus +
        commodityWealth,
    );
    // Gravity mass heavily weights affluence (propensity of wealthy elites to fly) × metropolitan size
    const mass = Math.pow(estPop / 20_000, 0.78) * Math.pow(estWealth / 0.55, 1.65);
    out.set(s.id, { estPop, estWealth, mass });
  }
  return out;
}

export function buildBowedArcCoordinates(
  fromSettlement: Settlement,
  toSettlement: Settlement,
  bowFraction: number,
  bounds: GeoBounds,
  vertexCount: number = 20,
): Float32Array {
  const x0 = fromSettlement.lon;
  const y0 = fromSettlement.lat;
  const x1 = toSettlement.lon;
  const y1 = toSettlement.lat;

  // Canonicalize chord orientation by settlement ID so reverse direction traces identical arc
  const canonDx =
    fromSettlement.id < toSettlement.id ? x1 - x0 : x0 - x1;
  const canonDy =
    fromSettlement.id < toSettlement.id ? y1 - y0 : y0 - y1;

  const mx = (x0 + x1) * 0.5;
  const my = (y0 + y1) * 0.5;

  let offX = 2 * bowFraction * -canonDy;
  let offY = 2 * bowFraction * canonDx;

  // Keep quadratic Bezier midpoint (`mx + 0.5 * offX`, `my + 0.5 * offY`) strictly inside map bounds
  const marginLon = (bounds.maxLon - bounds.minLon) * 0.015;
  const marginLat = (bounds.maxLat - bounds.minLat) * 0.015;
  const apexX = mx + offX * 0.5;
  const apexY = my + offY * 0.5;
  if (
    apexX < bounds.minLon + marginLon ||
    apexX > bounds.maxLon - marginLon ||
    apexY < bounds.minLat + marginLat ||
    apexY > bounds.maxLat - marginLat
  ) {
    offX = -offX;
    offY = -offY;
  }

  const cx = mx + offX;
  const cy = my + offY;
  const count = Math.max(4, vertexCount);
  const out = new Float32Array(count * 2);

  for (let i = 0; i < count; i++) {
    if (i === 0) {
      out[0] = Math.fround(x0);
      out[1] = Math.fround(y0);
    } else if (i === count - 1) {
      out[i * 2] = Math.fround(x1);
      out[i * 2 + 1] = Math.fround(y1);
    } else {
      const t = i / (count - 1);
      const u = 1 - t;
      const px = u * u * x0 + 2 * u * t * cx + t * t * x1;
      const py = u * u * y0 + 2 * u * t * cy + t * t * y1;
      out[i * 2] = Math.fround(Math.max(bounds.minLon, Math.min(bounds.maxLon, px)));
      out[i * 2 + 1] = Math.fround(Math.max(bounds.minLat, Math.min(bounds.maxLat, py)));
    }
  }
  return out;
}

export function buildStraightLineCoordinates(
  fromSettlement: Settlement,
  toSettlement: Settlement,
  vertexCount: number = 16,
): Float32Array {
  const x0 = Math.fround(fromSettlement.lon);
  const y0 = Math.fround(fromSettlement.lat);
  const x1 = Math.fround(toSettlement.lon);
  const y1 = Math.fround(toSettlement.lat);
  const [nx0, ny0] = lonLatToMercatorNormalized(x0, y0);
  const [nx1, ny1] = lonLatToMercatorNormalized(x1, y1);

  const count = Math.max(2, vertexCount);
  const out = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    if (i === 0) {
      out[0] = x0;
      out[1] = y0;
    } else if (i === count - 1) {
      out[i * 2] = x1;
      out[i * 2 + 1] = y1;
    } else {
      const t = i / (count - 1);
      const nx = nx0 + (nx1 - nx0) * t;
      const ny = ny0 + (ny1 - ny0) * t;
      const [lon, lat] = mercatorNormalizedToLonLat(nx, ny);
      out[i * 2] = Math.fround(lon);
      out[i * 2 + 1] = Math.fround(lat);
    }
  }
  return out;
}

/** Civil-engineered mainland rail (`'rail'`, surface: null): lines through stations, independent of roads (§6.9). */
export function generateRailNetwork(state: WorldState, routes: Route[], ctx: TransportContext): void {
  const pinnedRailRoutes = routes.filter((r) => r.medium === 'rail');
  const waterPorts = new Set<number>([...endpointsOf(routes, 'sea'), ...endpointsOf(routes, 'river')]);
  const synthesizedRails = generateEngineeredRailRoutes(
    state,
    ctx.orderedSettlements,
    riverThresholdFor(state),
    ctx.nextRouteId,
    pinnedRailRoutes,
    waterPorts,
    routes.filter((r) => r.toRuralSiteId === undefined && (r.medium === 'land' || r.medium === 'sea' || r.medium === 'river')),
    ctx.tech,
    (base, rail) => {
      const sim: Route[] = [...base.map((r) => ({ ...r })), ...rail];
      upgradeStationFeeders(state, sim);
      paveForRail(state, sim);
      return sim.filter((r) => r.medium !== 'rail');
    },
  );
  for (const railRoute of synthesizedRails) {
    routes.push(railRoute);
    ctx.nextRouteId = Math.max(ctx.nextRouteId, railRoute.id + 1);
  }
  upgradeStationFeeders(state, routes);
  paveForRail(state, routes);
  refreshRailTraffic(state, routes);
}

const isBaseMedium = (r: Route): boolean =>
  r.toRuralSiteId === undefined && (r.medium === 'land' || r.medium === 'sea' || r.medium === 'river');
