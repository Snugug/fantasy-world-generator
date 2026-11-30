// Passenger trains a day: riders on the busiest section of a service.
import { lineMeters, powKm } from './service-levels.js';
import {
  type RailEraParams,
  type RailService,
  resolveSettlementScaleBand,
  type Route,
  type Settlement,
  VICTORIAN_RAIL_PARAMS,
  type WorldState,
} from '@fantasy-maps/core';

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
export const DAYS_PER_YEAR = 365;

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
