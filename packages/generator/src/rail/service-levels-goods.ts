// Goods trains a day, and the goods services a network needs.
import { BULK_EXPORT_GOODS } from '../bulk-exporters.js';
import { detAcos } from '../det-math.js';
import { JUNCTION_RUN_ON_MAX_TURN_DEG, leavingDirection, THROUGH_RUNNING_MAX_TURN_DEG } from '../rail-services.js';
import { DAYS_PER_YEAR, DEMAND_MIN_KM, kmAlong, serviceLevelContext, type ServiceLevelContext } from './service-levels-passengers.js';
import { powKm, shortestByRail } from './service-levels.js';
import {
  type RailEraParams,
  type RailService,
  type Route,
  type Settlement,
  VICTORIAN_RAIL_PARAMS,
  type WorldState,
} from '@fantasy-maps/core';

/**
 * Goods tonnes a day one way over the service's busiest section. The flows, from the settlements'
 * tonnes a year (`economy.surplusDeficit`), among the service's stations only:
 *  - a bulk good (BULK_EXPORT_GOODS) a station has to spare goes to the nearest water port on the
 *    service, where there is one (exports by sea);
 *  - every other surplus is shared among the service's stations short of that good, by gravity (their
 *    shortfall / km^gamma); of each good the line carries the smaller of what its stations spare and
 *    what they lack.
 * The two directions differ; the busier one sets the trains (the others run back, partly empty).
 */
export function busiestSectionGoodsTonnes(
  service: Pick<RailService, 'stationIds' | 'routeIds'>,
  state: WorldState,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
  ctx: ServiceLevelContext = serviceLevelContext(state),
): number {
  const n = service.stationIds.length;
  if (n < 2) return 0;
  const at = kmAlong(service, ctx);
  const towns = service.stationIds.map((id) => ctx.settlement(id));
  const portIdx: number[] = [];
  service.stationIds.forEach((id, i) => {
    if (ctx.ports.has(id)) portIdx.push(i);
  });
  const bulk = new Set<string>(BULK_EXPORT_GOODS);
  const goods = new Set<string>();
  for (const s of towns) for (const g of Object.keys(s?.economy.surplusDeficit ?? {})) goods.add(g);
  // Forward (towards the last station) and back, tonnes a year, as difference arrays over sections.
  const fwd = new Float64Array(n);
  const back = new Float64Array(n);
  const carry = (i: number, j: number, t: number): void => {
    if (t <= 0 || i === j) return;
    const [arr, lo, hi] = i < j ? [fwd, i, j] : [back, j, i];
    arr[lo]! += t;
    arr[hi]! -= t;
  };
  const decayM = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) decayM[i * n + j] = decayM[j * n + i] = 1 / powKm(Math.max(DEMAND_MIN_KM, at[j]! - at[i]!), params.demandGamma);
  const decay = (i: number, j: number): number => decayM[i * n + j]!;
  for (const g of [...goods].sort()) {
    const net = towns.map((s) => (s?.economy.surplusDeficit as Record<string, number | undefined> | undefined)?.[g] ?? 0);
    const spare = net.map((v) => Math.max(0, v));
    if (bulk.has(g) && portIdx.length > 0) {
      for (let i = 0; i < n; i++) {
        if (spare[i]! <= 0 || ctx.ports.has(service.stationIds[i]!)) continue;
        let p = portIdx[0]!;
        for (const q of portIdx) if (Math.abs(at[q]! - at[i]!) < Math.abs(at[p]! - at[i]!)) p = q;
        carry(i, p, spare[i]!);
        spare[i] = 0;
      }
    }
    const short = net.map((v) => Math.max(0, -v));
    const totalSpare = spare.reduce((a, b) => a + b, 0);
    const totalShort = short.reduce((a, b) => a + b, 0);
    const moved = Math.min(totalSpare, totalShort);
    if (moved <= 0) continue;
    for (let i = 0; i < n; i++) {
      if (spare[i]! <= 0) continue;
      let pull = 0;
      for (let j = 0; j < n; j++) if (j !== i && short[j]! > 0) pull += short[j]! * decay(i, j);
      if (pull <= 0) continue;
      const out = (moved * spare[i]!) / totalSpare;
      for (let j = 0; j < n; j++) if (j !== i && short[j]! > 0) carry(i, j, (out * short[j]! * decay(i, j)) / pull);
    }
  }
  let f = 0;
  let b = 0;
  let max = 0;
  for (let k = 0; k < n - 1; k++) {
    f += fwd[k]!;
    b += back[k]!;
    max = Math.max(max, f, b);
  }
  return max / DAYS_PER_YEAR;
}

/**
 * Goods trains a day each way: ceil(busiest section's tonnes a day / a goods train's load), at least
 * the pick-up goods; at least what each of its short workings would run (rule 1 of
 * rail-service-patterns.ts).
 */
export function goodsTrainsPerDay(
  service: Pick<RailService, 'stationIds' | 'routeIds' | 'shortWorkings'>,
  state: WorldState,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
  ctx: ServiceLevelContext = serviceLevelContext(state),
): number {
  const own = (sv: Pick<RailService, 'stationIds' | 'routeIds'>): number =>
    Math.max(params.minGoodsTrains, Math.ceil(busiestSectionGoodsTonnes(sv, state, params, ctx) / params.goodsTonnesPerTrain));
  let trains = own(service);
  for (const sw of service.shortWorkings ?? []) trains = Math.max(trains, own(sw));
  return trains;
}

/** Bulk goods tonnes a year a settlement has to spare (BULK_EXPORT_GOODS). */
function bulkSpare(s: Settlement): number {
  let t = 0;
  for (const g of BULK_EXPORT_GOODS) t += Math.max(0, s.economy.surplusDeficit[g] ?? 0);
  return t;
}

/**
 * The goods services over the track the passenger services run on:
 *  - Pick-up goods: each stretch of track has one. The passenger services are taken in order and each
 *    gives a pick-up goods over the stretches no earlier one has, a run of consecutive stretches each
 *    (one goods train working a stretch of line, calling at every station on it); a rail stretch on no
 *    passenger service gets one of its own.
 *  - Bulk goods: each bulk exporter on the rail (`exporters`) that is not itself a water port runs
 *    a goods service to its market: the nearest port by rail, or where none can be reached, the
 *    station that takes most of its bulk goods by gravity (its shortfall in them / km^gamma). It runs
 *    along the shortest way by rail and calls at every station on it.
 * Ids follow on from the highest passenger service id.
 */
export function deriveGoodsServices(
  passenger: readonly RailService[],
  railRoutes: readonly Route[],
  exporters: ReadonlySet<number>,
  state: WorldState,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
  ctx: ServiceLevelContext = serviceLevelContext(state, railRoutes),
): RailService[] {
  const out: RailService[] = [];
  let nextId = passenger.reduce((m, s) => Math.max(m, s.id), -1) + 1;
  const push = (stationIds: number[], routeIds: number[]): void => {
    const sv: RailService = { id: nextId++, stationIds, routeIds, kind: 'goods', trainsPerDay: 0 };
    sv.trainsPerDay = goodsTrainsPerDay(sv, state, params, ctx);
    out.push(sv);
  };

  // ---- Pick-up goods.
  const claimed = new Set<number>();
  for (const sv of passenger) {
    // Along the all-stations services (an express runs over their track, calling at few of its stations).
    if (sv.pattern === 'express') continue;
    let stations: number[] = [];
    let routes: number[] = [];
    const flush = (): void => {
      if (routes.length > 0) push(stations, routes);
      stations = [];
      routes = [];
    };
    for (let k = 0; k < sv.routeIds.length; k++) {
      const r = sv.routeIds[k]!;
      if (claimed.has(r) || ctx.routeKm(r) === undefined) {
        flush();
        continue;
      }
      claimed.add(r);
      if (routes.length === 0) stations.push(sv.stationIds[k]!);
      routes.push(r);
      stations.push(sv.stationIds[k + 1]!);
    }
    flush();
  }
  const usable = railRoutes.filter((r) => r.medium === 'rail' && r.fromSettlementId !== r.toSettlementId && ctx.settlement(r.fromSettlementId) && ctx.settlement(r.toSettlementId));
  for (const r of usable) {
    if (claimed.has(r.id)) continue;
    claimed.add(r.id);
    push([r.fromSettlementId, r.toSettlementId], [r.id]);
  }

  // ---- Bulk goods, exporter to market (without reversing in the middle of a run).
  const adj = new Map<number, Array<{ to: number; route: number; km: number }>>();
  const trackDir = new Map<string, [number, number]>();
  const facingDir = new Map<string, [number, number]>();
  for (const r of usable) {
    const km = ctx.routeKm(r.id)!;
    (adj.get(r.fromSettlementId) ?? adj.set(r.fromSettlementId, []).get(r.fromSettlementId)!).push({ to: r.toSettlementId, route: r.id, km });
    (adj.get(r.toSettlementId) ?? adj.set(r.toSettlementId, []).get(r.toSettlementId)!).push({ to: r.fromSettlementId, route: r.id, km });
    for (const sid of [r.fromSettlementId, r.toSettlementId]) {
      const s = ctx.settlement(sid);
      if (!s) continue;
      const k = `${sid}:${r.id}`;
      trackDir.set(k, leavingDirection(r.coordinates, s.lon, s.lat, 0.5));
      facingDir.set(k, leavingDirection(r.coordinates, s.lon, s.lat, 1.5));
    }
  }
  const dirTurnDeg = (a: [number, number], b: [number, number]): number =>
    180 - detAcos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]))) * (180 / Math.PI);
  const canContinue = (v: number, prevRoute: number, nextRoute: number): boolean => {
    if (prevRoute === nextRoute) return false;
    const da = trackDir.get(`${v}:${prevRoute}`);
    const db = trackDir.get(`${v}:${nextRoute}`);
    if (!da || !db) return true;
    if (dirTurnDeg(da, db) > THROUGH_RUNNING_MAX_TURN_DEG) return false;
    if ((adj.get(v)?.length ?? 0) >= 3) {
      const fa = facingDir.get(`${v}:${prevRoute}`);
      const fb = facingDir.get(`${v}:${nextRoute}`);
      if (fa && fb && dirTurnDeg(fa, fb) > JUNCTION_RUN_ON_MAX_TURN_DEG) return false;
    }
    return true;
  };
  for (const e of [...exporters].sort((a, b) => a - b)) {
    if (!adj.has(e) || ctx.ports.has(e)) continue;
    const from = ctx.settlement(e)!;
    if (bulkSpare(from) <= 0) continue;
    const { dist, pathTo } = shortestByRail(e, adj, canContinue);
    let market = -1;
    let ports = false;
    let best = -Infinity;
    for (const [v, d] of [...dist].sort((x, y) => x[0] - y[0])) {
      if (v === e) continue;
      if (ctx.ports.has(v)) {
        if (!ports || -d > best) {
          ports = true;
          best = -d;
          market = v;
        }
        continue;
      }
      if (ports) continue;
      const s = ctx.settlement(v);
      if (!s) continue;
      let take = 0;
      for (const g of BULK_EXPORT_GOODS) take += Math.min(Math.max(0, from.economy.surplusDeficit[g] ?? 0), Math.max(0, -(s.economy.surplusDeficit[g] ?? 0)));
      const score = take / powKm(Math.max(DEMAND_MIN_KM, d), params.demandGamma);
      if (take > 0 && score > best) {
        best = score;
        market = v;
      }
    }
    if (market < 0) continue;
    const path = pathTo(market);
    if (!path || path.routes.length === 0) continue;
    push(path.stations, path.routes);
  }
  return out;
}
