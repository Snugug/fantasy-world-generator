import {
  resolveSettlementScaleBand,
  VICTORIAN_RAIL_PARAMS,
  type RailEraParams,
  type RailService,
  type Route,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { BULK_EXPORT_GOODS } from './bulk-exporters.js';
import { addThroughPortions, deriveExpresses, foldShortWorkings } from './rail-service-patterns.js';
import {
  JUNCTION_RUN_ON_MAX_TURN_DEG,
  leavingDirection,
  THROUGH_RUNNING_MAX_TURN_DEG,
} from './rail-services.js';
import { haversineMeters } from './det-geo.js';
import { detAcos, detExp, detLog } from './det-math.js';

/**
 * How many trains a day each train service runs, each way (reports/Train frequency and platform
 * need.md; owner, 2026-11-25: Victorian all-day service, the same both ways, no rush hour).
 *
 * Everything here is computed from a service's stations and the era's values (`RailEraParams`), never
 * stored per line: when users edit lines, a line's trains a day follow from its stations alone.
 *
 * Passenger trains (the max-load rule): rail trips a day between every two stations of a service,
 * one way, are k x pop_a x pop_b / km^gamma, km along the service (no less than DEMAND_MIN_KM). Each
 * pair's trips load every section between them; the busiest section's load, divided by what a train
 * carries (seats a carriage x carriages x load factor), rounded up, is the demand. Trains a day are
 * the demand raised to the line's floor and held to the cap.
 *
 * Goods trains: a goods service carries the towns' goods between its stations (tonnes a year from the
 * settlements' economy), its busiest section's daily tonnes one way divided by a goods train's load,
 * rounded up, and at least the daily pick-up goods.
 */

/**
 * The calibration of the demand constant k: the Liverpool & Manchester in 1831 carried 445,047
 * passengers, about 610 a day each way (445,047 / 365 / 2), between Liverpool (about 165,000 people)
 * and Manchester (about 142,000), 50 km apart [S: UK, 1831].
 */
export const DEMAND_CALIBRATION = {
  populationA: 165_000,
  populationB: 142_000,
  km: 50,
  tripsPerDayEachWay: 610,
} as const;

/** Pairs nearer than this along the line count as this far apart (the gravity model's d_0) [E]. */
export const DEMAND_MIN_KM = 5;

/** Days in the year the yearly goods tonnes are spread over (the passenger calibration counts 365 too). */
const DAYS_PER_YEAR = 365;

/** k from the calibration (trips a day one way = k x pop_a x pop_b / km^gamma), for the era's gamma. */
export function calibratedDemandK(params: RailEraParams = VICTORIAN_RAIL_PARAMS): number {
  const c = DEMAND_CALIBRATION;
  return (c.tripsPerDayEachWay * powKm(c.km, params.demandGamma)) / (c.populationA * c.populationB);
}

/** The k in use: the era's `demandK` where one is set (above 0), else the calibrated one. */
export function demandK(params: RailEraParams = VICTORIAN_RAIL_PARAMS): number {
  return params.demandK > 0 ? params.demandK : calibratedDemandK(params);
}

/** Rail trips a day one way between towns of `popA` and `popB` people `km` apart along the line. */
export function gravityTripsPerDay(popA: number, popB: number, km: number, params: RailEraParams = VICTORIAN_RAIL_PARAMS): number {
  return (demandK(params) * popA * popB) / powKm(Math.max(DEMAND_MIN_KM, km), params.demandGamma);
}

/** Passengers one train carries over the day: seats a carriage x carriages x load factor. */
export function passengersPerTrain(params: RailEraParams = VICTORIAN_RAIL_PARAMS): number {
  return params.seatsPerCarriage * params.carriagesPerTrain * params.loadFactor;
}

/** What the service levels read from a world: its settlements and its rail stretches' lengths, looked up once. */
export interface ServiceLevelContext {
  settlement: (id: number) => Settlement | undefined;
  /** Length of rail route `id`, km (undefined for a route that is not rail). */
  routeKm: (id: number) => number | undefined;
  /** The two stations of rail route `id`. */
  routeEnds: (id: number) => readonly [number, number] | undefined;
  /** Stations that are water ports. */
  ports: ReadonlySet<number>;
}

const contexts = new WeakMap<WorldState, ServiceLevelContext>();

/**
 * The lookups for `state`. `railRoutes` defaults to the world's rail routes; the planner passes the
 * routes it has just laid (not yet in `state.routes`). Kept per world when built from the defaults.
 */
export function serviceLevelContext(state: WorldState, railRoutes?: readonly Route[], ports: ReadonlySet<number> = new Set()): ServiceLevelContext {
  const keep = railRoutes === undefined && ports.size === 0;
  if (keep) {
    const known = contexts.get(state);
    if (known) return known;
  }
  const R = state.meta?.planetRadiusMeters;
  const byId = new Map(state.settlements.map((s) => [s.id, s]));
  const km = new Map<number, number>();
  const ends = new Map<number, readonly [number, number]>();
  for (const r of railRoutes ?? state.routes) {
    if (r.medium !== 'rail') continue;
    km.set(r.id, (r.lengthMeters ?? lineMeters(r.coordinates, R)) / 1000);
    ends.set(r.id, [r.fromSettlementId, r.toSettlementId]);
  }
  const ctx: ServiceLevelContext = { settlement: (id) => byId.get(id), routeKm: (id) => km.get(id), routeEnds: (id) => ends.get(id), ports };
  if (keep) contexts.set(state, ctx);
  return ctx;
}

/**
 * Km from the service's first station to each of its stations (its calls), along its routes. An
 * all-stations service has one route between each two calls; an express runs over several, through
 * the stations it passes.
 */
export function kmAlong(service: Pick<RailService, 'stationIds' | 'routeIds'>, ctx: ServiceLevelContext): number[] {
  const n = service.stationIds.length;
  if (service.routeIds.length === n - 1) {
    const at = [0];
    for (let i = 1; i < n; i++) at.push(at[i - 1]! + (ctx.routeKm(service.routeIds[i - 1]!) ?? 0));
    return at;
  }
  const at = [0];
  let km = 0;
  let v = service.stationIds[0]!;
  for (const id of service.routeIds) {
    if (at.length >= n) break;
    const ends = ctx.routeEnds(id);
    km += ctx.routeKm(id) ?? 0;
    if (ends) v = ends[0] === v ? ends[1] : ends[0];
    if (v === service.stationIds[at.length]) at.push(km);
  }
  while (at.length < n) at.push(km);
  return at;
}

/**
 * Whether a service is a main line (the floor rule). It is, and gets `minPassengerTrainsMain`, when
 * it joins a city (a capital or provincial seat, or a place of city size: `resolveSettlementScaleBand`
 * gives city or metropolis) to at least one other town or city (band town or larger). Any other is a branch and
 * gets `minPassengerTrainsBranch`: a line among towns and villages, or a city's line out to villages
 * only. The anchors: Brighton (a city of some 55,000 in 1844) to the town of Shoreham ran 9 a day
 * each way, Brighton's Dyke branch out to a hamlet 4 [S: UK, Victorian]. Length plays no part: on
 * this map stations are towns some 100 km apart, so nearly every line is long, and a line's floor
 * rising with its length would give more trains to the same towns farther apart.
 */
export function isMainLine(service: Pick<RailService, 'stationIds' | 'routeIds'>, state: WorldState, ctx: ServiceLevelContext = serviceLevelContext(state)): boolean {
  let city = false;
  let towns = 0;
  for (const id of service.stationIds) {
    const s = ctx.settlement(id);
    if (!s) continue;
    const band = resolveSettlementScaleBand(s.population, s.administrativeTier);
    if (band === 'city' || band === 'metropolis') city = true;
    if (band !== 'village') towns++;
  }
  return city && towns >= 2;
}

/** Passengers a day one way over the service's busiest section (the larger of the two directions, which are equal). */
export function busiestSectionPassengers(
  service: Pick<RailService, 'stationIds' | 'routeIds'>,
  state: WorldState,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
  ctx: ServiceLevelContext = serviceLevelContext(state),
  /** Share of the trips between calls i and j (indices, i < j) this service carries; all of them when absent. */
  pairShare?: (i: number, j: number) => number,
): number {
  const n = service.stationIds.length;
  if (n < 2) return 0;
  const at = kmAlong(service, ctx);
  const pop = service.stationIds.map((id) => ctx.settlement(id)?.population ?? 0);
  // Section k lies between stations k and k+1; a pair i < j loads sections i..j-1 (difference array).
  const diff = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const t = gravityTripsPerDay(pop[i]!, pop[j]!, at[j]! - at[i]!, params) * (pairShare ? pairShare(i, j) : 1);
      diff[i]! += t;
      diff[j]! -= t;
    }
  }
  let load = 0;
  let max = 0;
  for (let k = 0; k < n - 1; k++) {
    load += diff[k]!;
    if (load > max) max = load;
  }
  return max;
}

/**
 * Passenger trains a day each way.
 *
 * All-stations service: ceil(busiest section's passengers / passengers a train), raised to the floor
 * (main or branch, `isMainLine`, and never under the 1844 Act's `minStoppingTrains`) and held to
 * `maxPassengerTrains`. Trips between two of its stations that an express among `services` calls at
 * both of, over the same track, ride the express at `expressDemandShare` (rule 2 of
 * rail-service-patterns.ts), so only the rest load the all-stations trains. A line runs at least the
 * trains each of its short workings would (rule 1: their trains are trains of the line).
 *
 * Express: `expressTrainsPerDay`.
 *
 * `services` are the world's services (the expresses are read from them); the world's own by default.
 */
export function passengerTrainsPerDay(
  service: Pick<RailService, 'stationIds' | 'routeIds' | 'pattern' | 'shortWorkings'>,
  state: WorldState,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
  ctx: ServiceLevelContext = serviceLevelContext(state),
  services: readonly RailService[] = state.railServices ?? [],
): number {
  if (service.pattern === 'express') return expressTrainsPerDay(service, state, params, ctx);
  const expresses = services.filter((sv) => sv.pattern === 'express');
  const own = (sv: Pick<RailService, 'stationIds' | 'routeIds'>): number => {
    const share = expresses.length > 0 ? expressRidersShare(sv, expresses, params) : undefined;
    const demand = Math.ceil(busiestSectionPassengers(sv, state, params, ctx, share) / passengersPerTrain(params));
    const floor = Math.max(params.minStoppingTrains, isMainLine(sv, state, ctx) ? params.minPassengerTrainsMain : params.minPassengerTrainsBranch);
    return Math.min(params.maxPassengerTrains, Math.max(floor, demand));
  };
  let trains = own(service);
  for (const sw of service.shortWorkings ?? []) trains = Math.max(trains, own(sw));
  return trains;
}

/**
 * Express trains a day each way (rule 2 of rail-service-patterns.ts): `expressDemandShare` of the
 * trips among its calls, over its busiest section, in trains (ceil), at least 1 and at most
 * `maxExpressTrains`.
 */
export function expressTrainsPerDay(
  service: Pick<RailService, 'stationIds' | 'routeIds'>,
  state: WorldState,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
  ctx: ServiceLevelContext = serviceLevelContext(state),
): number {
  const riders = params.expressDemandShare * busiestSectionPassengers(service, state, params, ctx);
  return Math.min(params.maxExpressTrains, Math.max(1, Math.ceil(riders / passengersPerTrain(params))));
}

/**
 * For an all-stations service, the share of the trips between its stations i and j that its own
 * trains carry: 1 - expressDemandShare where an express calls at both and runs over every stretch
 * of the service between them (those riders take the express), 1 otherwise.
 */
function expressRidersShare(
  service: Pick<RailService, 'stationIds' | 'routeIds'>,
  expresses: readonly RailService[],
  params: RailEraParams,
): ((i: number, j: number) => number) | undefined {
  const mine = expresses.filter((x) => service.routeIds.some((r) => x.routeIds.includes(r)));
  if (mine.length === 0 || service.routeIds.length !== service.stationIds.length - 1) return undefined;
  const covers = mine.map((x) => ({ calls: new Set(x.stationIds), routes: new Set(x.routeIds) }));
  const rest = 1 - params.expressDemandShare;
  return (i, j) => {
    const a = service.stationIds[i]!;
    const b = service.stationIds[j]!;
    for (const c of covers) {
      if (!c.calls.has(a) || !c.calls.has(b)) continue;
      let all = true;
      for (let k = i; k < j && all; k++) all = c.routes.has(service.routeIds[k]!);
      if (all) return rest;
    }
    return 1;
  };
}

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

/**
 * Shortest non-reversing km by rail from `start` to every station it reaches,
 * running over `(station, arrivingRoute)` states so trains never reverse in their middle.
 */
function shortestByRail(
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

function powKm(km: number, gamma: number): number {
  return detExp(gamma * detLog(km));
}

function lineMeters(coords: Float32Array, R: number | undefined): number {
  let m = 0;
  for (let i = 2; i + 1 < coords.length; i += 2) m += haversineMeters(coords[i - 2]!, coords[i - 1]!, coords[i]!, coords[i + 1]!, R);
  return m;
}
