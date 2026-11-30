import {
  DEFAULT_TRANSPORT_TECH,
  DEFAULT_TRAVEL_SPEEDS_KMH,
  isSharedSegment,
  type GeoBounds,
  type Polity,
  type Route,
  type Settlement,
  type TransportTechParams,
  type WorldState,
} from '@fantasy-maps/core';
import { MinHeap } from './min-heap.js';
import { haversineMeters, lonLatToMercatorNormalized, mercatorNormalizedToLonLat } from './det-geo.js';
import { roadComponents } from './land-routes.js';
import { computeSettlementCommodityProfiles, generateEngineeredRailRoutes, railFeederTonnesFor, refreshRailTraffic } from './rail.js';
import { decideCartUpgrades, MODE_COST_PER_TONNE_KM } from './economy-trade.js';
import { buildCost } from './land-network.js';
import { computeDryLandComponents, riverThresholdFor } from './road-graph.js';

/** The networks above the roads, in dependency order (design §6.9). */
export type TransportNetwork = 'rail' | 'airship' | 'teleportation';

export const TRANSPORT_NETWORK_ORDER: readonly TransportNetwork[] = ['rail', 'airship', 'teleportation'];

interface CityMetrics {
  estPop: number;
  estWealth: number;
  mass: number;
}

/** Everything the three network stages read, derived from the state and the land/water routes. */
interface TransportContext {
  tech: TransportTechParams;
  orderedSettlements: Settlement[];
  landComp: Int32Array;
  /** Settlement id → road component over unpaved-or-better land routes (rail-off skyport rule only). */
  roadComponentOf: Map<number, number>;
  diagMeters: number;
  cityMetrics: Map<number, CityMetrics>;
  nextRouteId: number;
}

const pairKey = (idA: number, idB: number): string =>
  `${Math.min(idA, idB)}-${Math.max(idA, idB)}`;

function pairsOf(routes: readonly Route[], medium: Route['medium']): Set<string> {
  const out = new Set<string>();
  for (const r of routes) if (r.medium === medium) out.add(pairKey(r.fromSettlementId, r.toSettlementId));
  return out;
}

function endpointsOf(routes: readonly Route[], medium: Route['medium']): Set<number> {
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

function buildBowedArcCoordinates(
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

function buildStraightLineCoordinates(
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
function generateRailNetwork(state: WorldState, routes: Route[], ctx: TransportContext): void {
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

/**
 * Roads answer the railway (design §10, rail round 5 fix 1): a station adds traffic to the roads
 * to its neighbouring settlements in the road graph (every land route with the station at one end):
 * the goods the neighbour would send or receive by rail through the station
 * (`railFeederTonnesFor`). The road economy's cart rule then decides (`decideCartUpgrades`): a
 * trail becomes a cart road when that traffic's yearly saving, trail against cart haulage over the
 * route, pays the yearly cost of building it. Nothing is paved for a station.
 *
 * An upgraded route keeps its id and moves to the end of `routes`, after the rail routes: a land
 * route that comes after a rail, airship or teleportation route is a station feeder, which is how
 * `restoreStationFeeders` finds them again when rail is rebuilt or switched off.
 */
export function upgradeStationFeeders(state: WorldState, routes: Route[]): void {
  const stationIds = endpointsOf(routes, 'rail');
  if (stationIds.size === 0) return;
  const tonnesThrough = railFeederTonnesFor(state);
  const riverThreshold = riverThresholdFor(state);
  const { mesh, meta } = state;
  const upgraded = new Set<Route>();
  // The cart-or-better road graph, to keep station feeders from making a road redundant or closing
  // a small loop (the road network's own rules, land-network invariants 7 and the loop rule).
  const stepKm = (u: number, v: number): number =>
    haversineMeters(mesh.cellLon[u]!, mesh.cellLat[u]!, mesh.cellLon[v]!, mesh.cellLat[v]!, meta.planetRadiusMeters) / 1000;
  const steps: number[] = [];
  for (const r of routes) if (r.medium === 'land' && r.toRuralSiteId === undefined) for (let i = 0; i + 1 < r.cellPath.length; i++) steps.push(stepKm(r.cellPath[i]!, r.cellPath[i + 1]!));
  steps.sort((x, y) => x - y);
  const perimeter = steps.length > 0 ? 7 * 1.15 * steps[steps.length >> 1]! : 0;
  const cartAdj = new Map<number, Array<{ to: number; km: number; route: number }>>();
  const addToCart = (r: Route): void => {
    for (let k = 0; k + 1 < r.cellPath.length; k++) {
      const u = r.cellPath[k]!;
      const v = r.cellPath[k + 1]!;
      const km = stepKm(u, v);
      (cartAdj.get(u) ?? cartAdj.set(u, []).get(u)!).push({ to: v, km, route: r.id });
      (cartAdj.get(v) ?? cartAdj.set(v, []).get(v)!).push({ to: u, km, route: r.id });
    }
  };
  for (const r of routes) if (r.medium === 'land' && r.toRuralSiteId === undefined && r.surface !== 'trail') addToCart(r);
  const routeKm = (r: Route): number => {
    let km = 0;
    for (let k = 0; k + 1 < r.cellPath.length; k++) km += stepKm(r.cellPath[k]!, r.cellPath[k + 1]!);
    return km;
  };
  /** Shortest cart-or-better way from a to b avoiding route `skip` (and using `extra`), up to `limit` km; with the routes on it. */
  const cartWay = (a: number, b: number, skip: number, limit: number, extra: Route | null): { km: number; routes: number[] } => {
    const d = new Map<number, number>([[a, 0]]);
    const via = new Map<number, { from: number; route: number }>();
    const heap = new MinHeap();
    heap.push(a, 0);
    const extraAdj = new Map<number, Array<{ to: number; km: number; route: number }>>();
    if (extra) {
      for (let k = 0; k + 1 < extra.cellPath.length; k++) {
        const u = extra.cellPath[k]!;
        const v = extra.cellPath[k + 1]!;
        const km = stepKm(u, v);
        (extraAdj.get(u) ?? extraAdj.set(u, []).get(u)!).push({ to: v, km, route: extra.id });
        (extraAdj.get(v) ?? extraAdj.set(v, []).get(v)!).push({ to: u, km, route: extra.id });
      }
    }
    while (heap.size > 0) {
      const { id: c, key } = heap.pop()!;
      if (key > d.get(c)! || key > limit) continue;
      if (c === b) {
        const rs: number[] = [];
        for (let x = b; x !== a; x = via.get(x)!.from) rs.push(via.get(x)!.route);
        return { km: key, routes: [...new Set(rs)] };
      }
      for (const e of [...(cartAdj.get(c) ?? []), ...(extraAdj.get(c) ?? [])]) {
        if (e.route === skip) continue;
        const nd = key + e.km;
        if (nd < (d.get(e.to) ?? Infinity) && nd <= limit) {
          d.set(e.to, nd);
          via.set(e.to, { from: c, route: e.route });
          heap.push(e.to, nd);
        }
      }
    }
    return { km: Infinity, routes: [] };
  };
  const byId = new Map(routes.map((r) => [r.id, r]));
  /** Whether making `r` a cart road keeps every cart-or-better road needed and closes no small loop. */
  const feederFits = (r: Route): boolean => {
    const a = r.cellPath[0]!;
    const b = r.cellPath[r.cellPath.length - 1]!;
    const len = routeKm(r);
    const way = cartWay(a, b, r.id, Math.max(1.25 * len, perimeter), null);
    if (way.km <= 1.25 * len || way.km + len < perimeter) return false;
    // Nor may it make a road on the way it parallels redundant.
    const wide = cartWay(a, b, r.id, 4 * len + perimeter, null);
    for (const id of wide.routes) {
      const e = byId.get(id)!;
      const elen = routeKm(e);
      const alt = cartWay(e.cellPath[0]!, e.cellPath[e.cellPath.length - 1]!, e.id, 1.25 * elen, r);
      if (alt.km <= 1.25 * elen) return false;
    }
    return true;
  };
  // Station feeders stay a small part of the cart roads: at most a twelfth more than without rail.
  let cartKm = 0;
  for (const r of routes) if (r.medium === 'land' && r.surface === 'unpaved-road') cartKm += routeKm(r);
  let feederBudget = cartKm / 12;
  const candidates: Array<{ r: Route; tonnes: number }> = [];
  for (const r of routes) {
    if (r.medium !== 'land' || r.surface !== 'trail' || r.pinned) continue;
    const ends: Array<[number, number]> = [];
    if (stationIds.has(r.fromSettlementId)) ends.push([r.fromSettlementId, r.toSettlementId]);
    if (stationIds.has(r.toSettlementId)) ends.push([r.toSettlementId, r.fromSettlementId]);
    if (ends.length === 0) continue;
    let km = 0;
    let build = 0;
    for (let i = 0; i + 1 < r.cellPath.length; i++) {
      const u = r.cellPath[i]!;
      const v = r.cellPath[i + 1]!;
      km += haversineMeters(mesh.cellLon[u]!, mesh.cellLat[u]!, mesh.cellLon[v]!, mesh.cellLat[v]!, meta.planetRadiusMeters) / 1000;
      let he = -1;
      for (let k = mesh.cellNeighborOffsets[u]!; k < mesh.cellNeighborOffsets[u + 1]!; k++) if (mesh.cellNeighborIds[k] === v) he = k;
      build += he >= 0 ? buildCost(state, u, v, he, 'unpaved-road', riverThreshold) : Infinity;
    }
    // The goods pay the trail to the station before they go by rail.
    let tonnes = 0;
    for (const [station, other] of ends) tonnes += tonnesThrough(station, other, km * MODE_COST_PER_TONNE_KM.trail);
    if (!(tonnes > 0)) continue;
    const [decision] = decideCartUpgrades([
      {
        linkId: r.id,
        tier: 'unpaved-road',
        statusQuoCost: tonnes * km * MODE_COST_PER_TONNE_KM.trail,
        newTravelCost: tonnes * km * MODE_COST_PER_TONNE_KM['unpaved-road'],
        buildCostByPolity: new Map([[0, build]]),
      },
    ]);
    if (!decision!.built) continue;
    candidates.push({ r, tonnes });
  }
  // Busiest first, while they fit the road network's rules and the budget.
  candidates.sort((x, y) => y.tonnes - x.tonnes || x.r.id - y.r.id);
  for (const { r } of candidates) {
    const km = routeKm(r);
    if (km > feederBudget || !feederFits(r)) continue;
    feederBudget -= km;
    r.surfaceBeforeRail = 'trail';
    r.surface = 'unpaved-road';
    addToCart(r);
    upgraded.add(r);
  }
}

/** Rail a landmass has, as a share of its paved road (owner ruling 2026-11-19: about half). */
export const RAIL_SHARE_OF_PAVED = 0.5;

/**
 * Roads keep up with the railway (owner ruling 2026-11-19): where a landmass has more rail than
 * half its paved road, more of its roads are paved until rail is half the paved road again, rather
 * than less rail laid. Roads between two stations go first, then roads out of a station, then the
 * rest, each busiest first. Every road paved without rail stays paved. A paved road remembers its
 * surface before rail in `surfaceBeforeRail`.
 */
export function paveForRail(state: WorldState, routes: Route[]): void {
  const { mesh, meta } = state;
  const land = computeDryLandComponents(state);
  const stepKm = (u: number, v: number): number =>
    haversineMeters(mesh.cellLon[u]!, mesh.cellLat[u]!, mesh.cellLon[v]!, mesh.cellLat[v]!, meta.planetRadiusMeters) / 1000;
  const kmByLand = (keep: (r: Route) => boolean): Map<number, number> => {
    const out = new Map<number, number>();
    for (const r of routes) {
      if (!keep(r)) continue;
      if (r.sharedSpans && r.sharedSpans.length > 0) {
        // A chord stretch: only its own track counts (the rest is another stretch's, counted there).
        let m = 0;
        for (let i = 0; i + 3 < r.coordinates.length; i += 2) {
          if (isSharedSegment(r, i / 2)) continue;
          m += haversineMeters(r.coordinates[i]!, r.coordinates[i + 1]!, r.coordinates[i + 2]!, r.coordinates[i + 3]!, meta.planetRadiusMeters);
        }
        const l = land[r.cellPath[0]!]!;
        out.set(l, (out.get(l) ?? 0) + m / 1000);
        continue;
      }
      for (let i = 0; i + 1 < r.cellPath.length; i++) {
        const l = land[r.cellPath[i]!]!;
        out.set(l, (out.get(l) ?? 0) + stepKm(r.cellPath[i]!, r.cellPath[i + 1]!));
      }
    }
    return out;
  };
  const rail = kmByLand((r) => r.medium === 'rail');
  if (rail.size === 0) return;
  const paved = kmByLand((r) => r.medium === 'land' && r.surface === 'paved-road');
  const stations = endpointsOf(routes, 'rail');
  const routeKm = (r: Route): number => {
    let km = 0;
    for (let i = 0; i + 1 < r.cellPath.length; i++) km += stepKm(r.cellPath[i]!, r.cellPath[i + 1]!);
    return km;
  };
  const railPairKm = new Map<string, number>();
  for (const r of routes) {
    if (r.medium !== 'rail') continue;
    const key = `${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`;
    const km = routeKm(r);
    if (km < (railPairKm.get(key) ?? Infinity)) railPairKm.set(key, km);
  }
  const rank = (r: Route): number => (stations.has(r.fromSettlementId) ? 1 : 0) + (stations.has(r.toSettlementId) ? 1 : 0);
  const busy = (r: Route): number => r.traffic.trade + r.traffic.administrative;
  const candidates = routes
    .filter((r) => r.medium === 'land' && r.toRuralSiteId === undefined && !r.pinned && (r.surface === 'trail' || r.surface === 'unpaved-road') && r.cellPath.length >= 2)
    .sort((x, y) => rank(y) - rank(x) || busy(y) - busy(x) || x.id - y.id);
  for (const r of candidates) {
    const l = land[r.cellPath[0]!]!;
    const need = (rail.get(l) ?? 0) / RAIL_SHARE_OF_PAVED;
    if ((paved.get(l) ?? 0) >= need) continue;
    // Never pave a truncated road segment between two stations if paving it would make that segment's
    // travel time beat a direct rail stretch between the same two settlements.
    const rKey = `${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`;
    const directRailKm = railPairKm.get(rKey);
    const km = routeKm(r);
    if (directRailKm !== undefined && km / DEFAULT_TRAVEL_SPEEDS_KMH['paved-road'] <= directRailKm / DEFAULT_TRAVEL_SPEEDS_KMH.rail) continue;
    r.surfaceBeforeRail ??= r.surface as 'trail' | 'unpaved-road';
    r.surface = 'paved-road';
    paved.set(l, (paved.get(l) ?? 0) + km);
  }
}

/**
 * Undoes `upgradeStationFeeders` and `paveForRail`: every land route the railway upgraded gets back
 * the surface it had without rail. Call before rail is rebuilt.
 */
export function restoreStationFeeders(routes: Route[]): void {
  for (const r of routes) {
    if (r.medium !== 'land' || r.surfaceBeforeRail === undefined) continue;
    r.surface = r.surfaceBeforeRail;
    delete r.surfaceBeforeRail;
  }
}

/**
 * The rail-off skyport rule (§6.9): a settlement qualifies when it shares a road component (cart or
 * better, `roadComponents`) with at least one other settlement.
 */
export function sharesRoadComponentWithAnother(
  roadComponentOf: ReadonlyMap<number, number>,
): (settlementId: number) => boolean {
  const size = new Map<number, number>();
  for (const comp of roadComponentOf.values()) size.set(comp, (size.get(comp) ?? 0) + 1);
  return (id) => {
    const comp = roadComponentOf.get(id);
    return comp !== undefined && (size.get(comp) ?? 0) >= 2;
  };
}

/**
 * Airship skyways (`'airship'`, surface: null, 20-vertex bowed arcs ~8% of chord).
 * - Skyports (owner's rule, §6.9): only at a settlement with a rail station; with rail switched
 *   off, only at a settlement sharing a road component with at least one other settlement. No
 *   fallback hands skyports out otherwise.
 * - Routing: pure point-to-point luxury gravity model across vast distances.
 */
function generateAirshipNetwork(state: WorldState, routes: Route[], ctx: TransportContext): void {
  const { meta, settlements, polities } = state;
  if (settlements.length < 4) return;
  const { orderedSettlements, landComp, diagMeters, cityMetrics } = ctx;
  const railConnectedSet = endpointsOf(routes, 'rail');
  const connectedPairs = pairsOf(routes, 'airship');

  const minCatchmentSpacing = diagMeters * 0.085;
  const onSharedRoad = sharesRoadComponentWithAnother(ctx.roadComponentOf);
  const meetsSkyportHierarchy = (s: Settlement): boolean =>
    ctx.tech.rail ? railConnectedSet.has(s.id) : onSharedRoad(s.id);

  const majorSkyportCandidates = orderedSettlements
    .filter((s) => {
      if (s.administrativeTier !== 'capital' && s.administrativeTier !== 'provincial') {
        return false;
      }
      if (!meetsSkyportHierarchy(s)) return false;
      const m = cityMetrics.get(s.id)!;
      return s.administrativeTier === 'capital' || (m.estPop >= 15_000 && m.estWealth >= 0.52);
    })
    .sort((a, b) => cityMetrics.get(b.id)!.mass - cityMetrics.get(a.id)!.mass || a.id - b.id);

  const majorSkyports: Settlement[] = [];
  const maxSkyports = Math.max(4, Math.min(9, Math.ceil(polities.length * 1.05)));
  for (const cand of majorSkyportCandidates) {
    if (majorSkyports.length >= maxSkyports) break;
    const cannibalized = majorSkyports.some(
      (existing) =>
        haversineMeters(cand.lon, cand.lat, existing.lon, existing.lat, meta.planetRadiusMeters) <
        minCatchmentSpacing,
    );
    if (!cannibalized) {
      majorSkyports.push(cand);
    }
  }

  interface SkywayGravityPair {
    a: Settlement;
    b: Settlement;
    gravity: number;
  }
  const gravityPairs: SkywayGravityPair[] = [];
  for (let i = 0; i < majorSkyports.length; i++) {
    const a = majorSkyports[i]!;
    const ma = cityMetrics.get(a.id)!;
    const compA = landComp[a.cellId]!;
    for (let j = i + 1; j < majorSkyports.length; j++) {
      const b = majorSkyports[j]!;
      const mb = cityMetrics.get(b.id)!;
      const compB = landComp[b.cellId]!;
      const dist = haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters);
      const crossesSeaOrUnrailed =
        compA !== compB || !(railConnectedSet.has(a.id) && railConnectedSet.has(b.id));

      // Minimum stage-length threshold: airships cross vast distances, not short carriage/train hops!
      const minStageDist = crossesSeaOrUnrailed ? diagMeters * 0.11 : diagMeters * 0.18;
      if (dist < minStageDist && majorSkyports.length >= 5) continue;

      const normD = Math.max(0.12, dist / Math.max(1, diagMeters));
      // Long-haul utility peaks across 25%..85% of map diagonal, with gentle d^-0.30 distance friction
      const stageFactor =
        normD < 0.22 ? 0.55 + (normD / 0.22) * 0.45 : Math.pow(normD / 0.35, -0.30);
      const barrierBonus = compA !== compB ? 1.38 : crossesSeaOrUnrailed ? 1.18 : 1.0;

      const gravity = ma.mass * mb.mass * stageFactor * barrierBonus;
      gravityPairs.push({ a, b, gravity });
    }
  }

  // Fallback if all skyports clustered on a tiny island < minStageDist
  if (gravityPairs.length < 3) {
    for (let i = 0; i < majorSkyports.length; i++) {
      for (let j = i + 1; j < majorSkyports.length; j++) {
        const a = majorSkyports[i]!;
        const b = majorSkyports[j]!;
        if (!gravityPairs.some((p) => p.a.id === a.id && p.b.id === b.id)) {
          const d = haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters);
          gravityPairs.push({
            a,
            b,
            gravity: cityMetrics.get(a.id)!.mass * cityMetrics.get(b.id)!.mass * (d / Math.max(1, diagMeters)),
          });
        }
      }
    }
  }

  gravityPairs.sort((x, y) => y.gravity - x.gravity || x.a.id - y.a.id || x.b.id - y.b.id);

  // Select all pairs whose bilateral wealth×size×distance gravity meets the viability threshold
  const topGravity = gravityPairs[0]?.gravity ?? 1;
  const viabilityThreshold = topGravity * 0.34;
  const minRoutes = Math.min(gravityPairs.length, 3);
  const maxRoutes = Math.max(6, Math.min(18, majorSkyports.length * 2));

  let airCount = 0;
  for (let idx = 0; idx < gravityPairs.length; idx++) {
    const { a, b, gravity } = gravityPairs[idx]!;
    if (airCount >= maxRoutes) break;
    if (idx >= minRoutes && gravity < viabilityThreshold) break;

    const airKey = pairKey(a.id, b.id);
    if (connectedPairs.has(airKey)) continue;

    const coords = buildBowedArcCoordinates(a, b, 0.08, meta.bounds, 20);
    routes.push({
      id: ctx.nextRouteId++,
      medium: 'airship',
      surface: null,
      cellPath: new Uint32Array([a.cellId, b.cellId]),
      coordinates: coords,
      fromSettlementId: a.id,
      toSettlementId: b.id,
      traffic: { trade: 0.2, administrative: 0.75, pilgrimage: 0.3, military: 0.45 },
      pinned: false,
    });
    connectedPairs.add(airKey);
    airCount++;
  }
}

/**
 * Arcane teleportation (`'teleportation'`, surface: null, straight Mercator ley lines).
 * - Every polity capital receives a circle connected directly to every other capital (K_n).
 * - Non-capital additions (only on tiny <3-polity worlds) come from skyport / rail cities first.
 * - Explicitly NOT trade routes (`trade: 0`).
 */
function generateTeleportationNetwork(
  state: WorldState,
  routes: Route[],
  ctx: TransportContext,
): void {
  if (state.settlements.length < 3) return;
  const { orderedSettlements, cityMetrics } = ctx;
  const railConnectedSet = endpointsOf(routes, 'rail');
  const skyportConnectedSet = endpointsOf(routes, 'airship');
  const connectedPairs = pairsOf(routes, 'teleportation');

  const arcaneSeats: Settlement[] = orderedSettlements.filter(
    (s) => s.administrativeTier === 'capital',
  );
  // On tiny <3-polity worlds, supplement strictly from top Major Skyport / rail cities
  if (arcaneSeats.length < Math.min(3, orderedSettlements.length)) {
    const skyportRanked = orderedSettlements
      .filter((s) => skyportConnectedSet.has(s.id) || railConnectedSet.has(s.id))
      .sort((a, b) => cityMetrics.get(b.id)!.mass - cityMetrics.get(a.id)!.mass || a.id - b.id);
    for (const s of [...skyportRanked, ...orderedSettlements]) {
      if (arcaneSeats.length >= Math.min(3, orderedSettlements.length)) break;
      if (!arcaneSeats.some((x) => x.id === s.id)) {
        arcaneSeats.push(s);
      }
    }
  }

  // Every circle connects directly via straight Mercator ley line to every other circle
  for (let i = 0; i < arcaneSeats.length; i++) {
    for (let j = i + 1; j < arcaneSeats.length; j++) {
      const a = arcaneSeats[i]!;
      const b = arcaneSeats[j]!;
      const teleKey = pairKey(a.id, b.id);
      if (connectedPairs.has(teleKey)) continue;

      const coords = buildStraightLineCoordinates(a, b, 16);
      routes.push({
        id: ctx.nextRouteId++,
        medium: 'teleportation',
        surface: null,
        cellPath: new Uint32Array([a.cellId, b.cellId]),
        coordinates: coords,
        fromSettlementId: a.id,
        toSettlementId: b.id,
        traffic: { trade: 0, administrative: 0.9, pilgrimage: 0.55, military: 0.65 },
        pinned: false,
      });
      connectedPairs.add(teleKey);
    }
  }
}

const STAGES: Record<
  TransportNetwork,
  (state: WorldState, routes: Route[], ctx: TransportContext) => void
> = {
  rail: generateRailNetwork,
  airship: generateAirshipNetwork,
  teleportation: generateTeleportationNetwork,
};

/**
 * Appends to `routes` the unpinned routes of `from` and of every network downstream of it whose
 * `transportTech` toggle is on. `routes` must already hold the land, sea and river routes and
 * every pinned route, and no unpinned route of `from` or later. Ids continue from the largest id
 * in `routes`; everything is derived from the state and `routes`, so a fresh generation and a
 * rebuild over the same settlements produce the same routes.
 */
export function generateTransportNetworks(
  state: WorldState,
  routes: Route[],
  from: TransportNetwork,
): void {
  const tierRank = (t: Settlement['administrativeTier']): number =>
    t === 'capital' ? 3 : t === 'provincial' ? 2 : t === 'municipal' ? 1 : 0;
  const orderedSettlements = [...state.settlements].sort(
    (a, b) => tierRank(b.administrativeTier) - tierRank(a.administrativeTier) || a.id - b.id,
  );
  const landComp = computeDryLandComponents(state);
  const { bounds, planetRadiusMeters } = state.meta;
  const ctx: TransportContext = {
    // A world saved before a setting existed takes its default.
    tech: { ...DEFAULT_TRANSPORT_TECH, ...state.meta.params.transportTech },
    orderedSettlements,
    landComp,
    roadComponentOf: roadComponents(state, routes),
    diagMeters: haversineMeters(
      bounds.minLon,
      bounds.minLat,
      bounds.maxLon,
      bounds.maxLat,
      planetRadiusMeters,
    ),
    cityMetrics: computeCityMetrics(state, orderedSettlements, landComp),
    nextRouteId: routes.reduce((m, r) => Math.max(m, r.id), 0) + 1,
  };
  for (const network of TRANSPORT_NETWORK_ORDER.slice(TRANSPORT_NETWORK_ORDER.indexOf(from))) {
    // Train services are made with the rail; none when rail is off.
    if (network === 'rail') state.railServices = [];
    if (ctx.tech[network]) STAGES[network](state, routes, ctx);
  }
}
