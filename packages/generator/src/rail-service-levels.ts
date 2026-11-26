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
import { haversineMeters } from './det-geo.js';
import { detExp, detLog } from './det-math.js';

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

/** Km from the service's first station to each of its stations, along its routes. */
function kmAlong(service: Pick<RailService, 'stationIds' | 'routeIds'>, ctx: ServiceLevelContext): number[] {
  const at = [0];
  for (let i = 1; i < service.stationIds.length; i++) at.push(at[i - 1]! + (ctx.routeKm(service.routeIds[i - 1]!) ?? 0));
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
): number {
  const n = service.stationIds.length;
  if (n < 2) return 0;
  const at = kmAlong(service, ctx);
  const pop = service.stationIds.map((id) => ctx.settlement(id)?.population ?? 0);
  // Section k lies between stations k and k+1; a pair i < j loads sections i..j-1 (difference array).
  const diff = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const t = gravityTripsPerDay(pop[i]!, pop[j]!, at[j]! - at[i]!, params);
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
 * Passenger trains a day each way: ceil(busiest section's passengers / passengers a train), raised
 * to the floor (main or branch, `isMainLine`) and held to `maxPassengerTrains`.
 */
export function passengerTrainsPerDay(
  service: Pick<RailService, 'stationIds' | 'routeIds'>,
  state: WorldState,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
  ctx: ServiceLevelContext = serviceLevelContext(state),
): number {
  const demand = Math.ceil(busiestSectionPassengers(service, state, params, ctx) / passengersPerTrain(params));
  const floor = isMainLine(service, state, ctx) ? params.minPassengerTrainsMain : params.minPassengerTrainsBranch;
  return Math.min(params.maxPassengerTrains, Math.max(floor, demand));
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

/** Goods trains a day each way: ceil(busiest section's tonnes a day / a goods train's load), at least the pick-up goods. */
export function goodsTrainsPerDay(
  service: Pick<RailService, 'stationIds' | 'routeIds'>,
  state: WorldState,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
  ctx: ServiceLevelContext = serviceLevelContext(state),
): number {
  return Math.max(params.minGoodsTrains, Math.ceil(busiestSectionGoodsTonnes(service, state, params, ctx) / params.goodsTonnesPerTrain));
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

  // ---- Bulk goods, exporter to market.
  const adj = new Map<number, Array<{ to: number; route: number; km: number }>>();
  for (const r of usable) {
    const km = ctx.routeKm(r.id)!;
    (adj.get(r.fromSettlementId) ?? adj.set(r.fromSettlementId, []).get(r.fromSettlementId)!).push({ to: r.toSettlementId, route: r.id, km });
    (adj.get(r.toSettlementId) ?? adj.set(r.toSettlementId, []).get(r.toSettlementId)!).push({ to: r.fromSettlementId, route: r.id, km });
  }
  for (const e of [...exporters].sort((a, b) => a - b)) {
    if (!adj.has(e) || ctx.ports.has(e)) continue;
    const from = ctx.settlement(e)!;
    if (bulkSpare(from) <= 0) continue;
    const { dist, via } = shortestByRail(e, adj);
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
    const stations = [market];
    const routes: number[] = [];
    for (let v = market; v !== e; ) {
      const step = via.get(v)!;
      routes.push(step.route);
      v = step.from;
      stations.push(v);
    }
    stations.reverse();
    routes.reverse();
    push(stations, routes);
  }
  return out;
}

/** Shortest km by rail from `start` to every station it reaches, and the step into each. */
function shortestByRail(
  start: number,
  adj: ReadonlyMap<number, ReadonlyArray<{ to: number; route: number; km: number }>>,
): { dist: Map<number, number>; via: Map<number, { from: number; route: number }> } {
  const dist = new Map<number, number>([[start, 0]]);
  const via = new Map<number, { from: number; route: number }>();
  const done = new Set<number>();
  // The network is small (a few hundred stations): a plain scan for the nearest open station.
  for (;;) {
    let u = -1;
    let du = Infinity;
    for (const [v, d] of dist) if (!done.has(v) && (d < du || (d === du && v < u))) [u, du] = [v, d];
    if (u < 0) break;
    done.add(u);
    for (const e of adj.get(u) ?? []) {
      const nd = du + e.km;
      const old = dist.get(e.to);
      if (old === undefined || nd < old || (nd === old && u < via.get(e.to)!.from)) {
        dist.set(e.to, nd);
        via.set(e.to, { from: u, route: e.route });
      }
    }
  }
  return { dist, via };
}

/**
 * The train services with their trains a day: the passenger services given theirs, and the goods
 * services over the same track (`deriveGoodsServices`) after them.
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
  const out = passenger.map((sv) => ({ ...sv, kind: 'passenger' as const, trainsPerDay: passengerTrainsPerDay(sv, state, params, ctx) }));
  return [...out, ...deriveGoodsServices(out, railRoutes, exporters, state, params, ctx)];
}

function powKm(km: number, gamma: number): number {
  return detExp(gamma * detLog(km));
}

function lineMeters(coords: Float32Array, R: number | undefined): number {
  let m = 0;
  for (let i = 2; i + 1 < coords.length; i += 2) m += haversineMeters(coords[i - 2]!, coords[i - 1]!, coords[i]!, coords[i + 1]!, R);
  return m;
}
