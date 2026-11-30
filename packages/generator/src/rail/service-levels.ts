// The services of a network with their trains a day.
import { haversineMeters } from '../det-geo.js';
import { detExp, detLog } from '../det-math.js';
import { addThroughPortions, deriveExpresses, foldShortWorkings } from '../rail-service-patterns.js';
import { deriveGoodsServices, goodsTrainsPerDay } from './service-levels-goods.js';
import { passengerTrainsPerDay, serviceLevelContext } from './service-levels-passengers.js';
import { type RailEraParams, type RailService, type Route, VICTORIAN_RAIL_PARAMS, type WorldState } from '@fantasy-maps/core';

/**
 * Shortest non-reversing km by rail from `start` to every station it reaches,
 * running over `(station, arrivingRoute)` states so trains never reverse in their middle.
 */
export function shortestByRail(
  start: number,
  adj: ReadonlyMap<number, ReadonlyArray<{ to: number; route: number; km: number }>>,
  canContinue: (v: number, prevRoute: number, nextRoute: number) => boolean,
): {
  dist: Map<number, number>;
  pathTo: (target: number) => { stations: number[]; routes: number[] } | null;
} {
  interface StateNode {
    v: number;
    prevRoute: number;
    d: number;
    prevKey: string | null;
  }
  const states = new Map<string, StateNode>([
    [`${start}:-1`, { v: start, prevRoute: -1, d: 0, prevKey: null }],
  ]);
  const done = new Set<string>();
  const bestAtStation = new Map<number, { d: number; key: string }>();
  bestAtStation.set(start, { d: 0, key: `${start}:-1` });

  for (;;) {
    let bestKey: string | null = null;
    let bestD = Infinity;
    for (const [k, st] of states) {
      if (done.has(k)) continue;
      if (st.d < bestD || (st.d === bestD && (bestKey === null || k < bestKey))) {
        bestKey = k;
        bestD = st.d;
      }
    }
    if (bestKey === null) break;
    done.add(bestKey);
    const cur = states.get(bestKey)!;
    for (const e of adj.get(cur.v) ?? []) {
      if (cur.prevRoute >= 0 && !canContinue(cur.v, cur.prevRoute, e.route)) continue;
      const nd = cur.d + e.km;
      const nk = `${e.to}:${e.route}`;
      const old = states.get(nk);
      if (!old || nd < old.d - 1e-9 || (Math.abs(nd - old.d) <= 1e-9 && bestKey < (old.prevKey ?? ''))) {
        states.set(nk, { v: e.to, prevRoute: e.route, d: nd, prevKey: bestKey });
      }
      const prevBest = bestAtStation.get(e.to);
      if (!prevBest || nd < prevBest.d - 1e-9 || (Math.abs(nd - prevBest.d) <= 1e-9 && nk < prevBest.key)) {
        bestAtStation.set(e.to, { d: nd, key: nk });
      }
    }
  }

  const dist = new Map<number, number>();
  for (const [v, b] of bestAtStation) dist.set(v, b.d);

  const pathTo = (target: number): { stations: number[]; routes: number[] } | null => {
    const end = bestAtStation.get(target);
    if (!end) return null;
    const stations: number[] = [];
    const routes: number[] = [];
    let k: string | null = end.key;
    for (let guard = 0; k !== null && guard < 10_000; guard++) {
      const node = states.get(k);
      if (!node) break;
      stations.push(node.v);
      if (node.prevRoute >= 0) routes.push(node.prevRoute);
      k = node.prevKey;
    }
    stations.reverse();
    routes.reverse();
    if (stations.length < 2 || stations[0] !== start || stations[stations.length - 1] !== target) return null;
    // Guard against revisiting a station in a non-simple loop
    if (new Set(stations).size !== stations.length) return null;
    return { stations, routes };
  };

  return { dist, pathTo };
}

/**
 * The train services with their trains a day (rules in rail-service-patterns.ts):
 *  1. the passenger lines read off the track, with lines that are a run of another's stations (or
 *     that and one station beyond its end) folded into it as short workings;
 *  2. expresses over them where the time saved and the demand are worth it;
 *  3. trains a day for each (the all-stations trains less the riders who take the express);
 *  4. through carriages recorded on branches;
 *  5. the goods services over the same track (`deriveGoodsServices`), folded the same way.
 * Ids: the passenger lines keep theirs, expresses follow, goods after them.
 */
export function withServiceLevels(
  state: WorldState,
  passenger: readonly RailService[],
  railRoutes: readonly Route[],
  ports: ReadonlySet<number>,
  exporters: ReadonlySet<number>,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
): RailService[] {
  const ctx = serviceLevelContext(state, railRoutes, ports);
  const stopping = foldShortWorkings(passenger.map((sv) => ({ ...sv, kind: 'passenger' as const, trainsPerDay: 0 })));
  const expresses = deriveExpresses(stopping, railRoutes, state, params, ctx);
  const out: RailService[] = [...stopping, ...expresses];
  for (const sv of stopping) {
    sv.trainsPerDay = passengerTrainsPerDay(sv, state, params, ctx, out);
    for (const sw of sv.shortWorkings ?? []) sw.trainsPerDay = passengerTrainsPerDay(sw, state, params, ctx, out);
  }
  addThroughPortions(stopping, expresses, state, params, ctx);
  const goods = foldShortWorkings(deriveGoodsServices(out, railRoutes, exporters, state, params, ctx));
  // Rule 1 can fold a pick-up goods service that overhangs a bulk service by one stretch into its
  // `shortWorkings`, leaving that overhanging stretch without a top-level drawn goods service.
  // Restore a 1-stretch pick-up goods service for any passenger stretch left uncovered.
  const goodsCovered = new Set(goods.flatMap((sv) => sv.routeIds));
  const railById = new Map(railRoutes.filter((r) => r.medium === 'rail').map((r) => [r.id, r]));
  let nextGoodsId = [...out, ...goods].reduce((m, s) => Math.max(m, s.id), -1) + 1;
  for (const sv of out) {
    if (sv.kind !== 'passenger') continue;
    for (const rid of sv.routeIds) {
      if (goodsCovered.has(rid)) continue;
      const r = railById.get(rid);
      if (!r || r.fromSettlementId === r.toSettlementId) continue;
      goodsCovered.add(rid);
      const extra: RailService = {
        id: nextGoodsId++,
        stationIds: [r.fromSettlementId, r.toSettlementId],
        routeIds: [rid],
        kind: 'goods',
        trainsPerDay: 0,
      };
      extra.trainsPerDay = goodsTrainsPerDay(extra, state, params, ctx);
      goods.push(extra);
    }
  }
  for (const sv of goods) {
    if (!sv.shortWorkings) continue;
    for (const sw of sv.shortWorkings) sw.trainsPerDay = goodsTrainsPerDay(sw, state, params, ctx);
    sv.trainsPerDay = goodsTrainsPerDay(sv, state, params, ctx);
  }
  return [...out, ...goods];
}

export function powKm(km: number, gamma: number): number {
  return detExp(gamma * detLog(km));
}

export function lineMeters(coords: Float32Array, R: number | undefined): number {
  let m = 0;
  for (let i = 2; i + 1 < coords.length; i += 2) m += haversineMeters(coords[i - 2]!, coords[i - 1]!, coords[i]!, coords[i + 1]!, R);
  return m;
}
