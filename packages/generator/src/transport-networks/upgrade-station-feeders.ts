// `upgradeStationFeeders`, `paveForRail`, `restoreStationFeeders`, `sharesRoadComponentWithAnother`, `RAIL_SHARE_OF_PAVED`.
import { haversineMeters } from '../det-geo.js';
import { decideCartUpgrades, MODE_COST_PER_TONNE_KM } from '../economy-trade.js';
import { buildCost } from '../land-network.js';
import { MinHeap } from '../min-heap.js';
import { railFeederTonnesFor } from '../rail.js';
import { computeDryLandComponents, riverThresholdFor } from '../road-graph.js';
import { endpointsOf } from './compute-city-metrics.js';
import { DEFAULT_TRAVEL_SPEEDS_KMH, isSharedSegment, type Route, type WorldState } from '@fantasy-maps/core';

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
