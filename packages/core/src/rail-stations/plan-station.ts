// `planStation`, `RailStretchCapacity`, `RailCapacityState`, `mainLineServiceMemo`, `railMainLineServiceIds`, `stretchCapacityMemo` and what goes with them.
import { resolveSettlementScaleBand } from '../ontology.js';
import type { WorldState } from '../world-state.js';
import type { StationCall, StationPlan, StationSite } from './max-goods-sidings.js';
import { type RailEraParams, VICTORIAN_RAIL_PARAMS } from './rail-era-params.js';
import {
  planGoods,
  platformLengthFor,
  stationLoads,
  stretchCapacity,
  type StretchCapacity,
  stretchIsSingleTrack,
  tracksForLoad,
} from './stretch-capacity.js';

/** What a station is built with, from the trains that use it and the goods it handles. O(calls). */
export function planStation(
  calls: readonly StationCall[],
  goodsTonnesPerDay: number,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
  site: StationSite = {},
): StationPlan {
  const loads = stationLoads(calls, params);
  const goods = planGoods(goodsTonnesPerDay, loads.goodsStops, params, site.quayDistanceM ?? null);
  const refugeLoops = {
    aToB: Math.max(0, Math.round(site.refugeLoops?.aToB ?? 0)),
    bToA: Math.max(0, Math.round(site.refugeLoops?.bToA ?? 0)),
  };
  const platformLengthM = platformLengthFor(
    params,
    calls.some((c) => c.kind === 'passenger' && c.stops && c.trainsPerDay > 0 && c.mainLine === true),
  );
  const cap = params.utilisationCap;
  // Rule 6: goods trains run round at a station whose goods go to a separate goods station.
  const branchRunRound = goods.kind === 'separate';

  if (!loads.throughRunning && !loads.anyTurnback) {
    // Rule 10: a halt.
    return {
      platformTracks: { aToB: 1, bToA: 1 },
      bays: { a: 0, b: 0 },
      throughTracks: 0,
      runRound: branchRunRound,
      runRoundFor: { turnback: false, branch: branchRunRound },
      platformLengthM,
      island: false,
      goods,
      refugeLoops,
    };
  }

  const floor = loads.throughRunning ? 1 : 0;
  const aToB = tracksForLoad(loads.stopping.aToB, cap, floor);
  const bToA = tracksForLoad(loads.stopping.bToA, cap, floor);
  const bays = {
    a: tracksForLoad(loads.turnback.a, cap, 0),
    b: tracksForLoad(loads.turnback.b, cap, 0),
  };

  // Rule 5: one through track a direction where passing trains would find the platform roads full.
  const needsBypass = (stopping: number, passing: number, tracks: number) =>
    stopping > 0 && passing > 0 && tracks > 0 && (stopping + passing) / tracks > cap;
  const throughTracks =
    needsBypass(loads.stopping.aToB, loads.passing.aToB, aToB) ||
    needsBypass(loads.stopping.bToA, loads.passing.bToA, bToA)
      ? 1
      : 0;

  const island =
    Math.max(aToB, bToA) >= 2 || (!loads.throughRunning && Math.max(bays.a, bays.b) >= 2);

  return {
    platformTracks: { aToB, bToA },
    bays,
    throughTracks,
    runRound: loads.anyTurnback || branchRunRound,
    runRoundFor: { turnback: loads.anyTurnback, branch: branchRunRound },
    platformLengthM,
    island,
    goods,
    refugeLoops,
  };
}

export interface RailStretchCapacity extends StretchCapacity {
  routeId: number;
  fromId: number;
  toId: number;
  lengthM: number;
  passengerTrainsPerDay: number;
  goodsTrainsPerDay: number;
  singleTrack: boolean;
}

export type RailCapacityState = Pick<WorldState, 'routes' | 'railServices' | 'settlements'>;

const mainLineServiceMemo = new WeakMap<object, { settlements: unknown; result: ReadonlySet<number> }>();

/**
 * Ids of the passenger services whose trains are main-line trains: expresses and passenger services
 * calling at a city/metropolis and at least two towns/cities. Memoized per services array.
 */
export function railMainLineServiceIds(state: RailCapacityState): ReadonlySet<number> {
  const services = state.railServices ?? [];
  const hit = mainLineServiceMemo.get(services as object);
  if (hit && hit.settlements === state.settlements) return hit.result;
  const byId = new Map(state.settlements.map((s) => [s.id, s]));
  const result = new Set<number>();
  for (const sv of services) {
    if (sv.kind === 'goods') continue;
    if (sv.pattern === 'express') {
      result.add(sv.id);
      continue;
    }
    let city = false;
    let towns = 0;
    for (const id of sv.stationIds) {
      const s = byId.get(id);
      if (!s) continue;
      const band = resolveSettlementScaleBand(s.population, s.administrativeTier);
      if (band === 'city' || band === 'metropolis') city = true;
      if (band !== 'village') towns++;
    }
    if (city && towns >= 2) result.add(sv.id);
  }
  mainLineServiceMemo.set(services as object, { settlements: state.settlements, result });
  return result;
}

const stretchCapacityMemo = new WeakMap<
  object,
  { routes: unknown; params: RailEraParams; result: Map<number, RailStretchCapacity> }
>();

function approxRouteLengthM(coords: ArrayLike<number>): number {
  let m = 0;
  for (let i = 2; i + 1 < coords.length; i += 2) {
    const lat = ((coords[i + 1]! + coords[i - 1]!) / 2) * (Math.PI / 180);
    const dx = (coords[i]! - coords[i - 2]!) * 111_320 * Math.cos(lat);
    const dy = (coords[i + 1]! - coords[i - 1]!) * 110_540;
    m += Math.hypot(dx, dy);
  }
  return m;
}

/** Every rail stretch's traffic, capacity, single/double track status, and open-line holding points, by route id. */
export function railStretchCapacities(
  state: RailCapacityState,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
): Map<number, RailStretchCapacity> {
  const services = state.railServices ?? [];
  const key = services as object;
  const hit = stretchCapacityMemo.get(key);
  if (hit && hit.routes === state.routes && hit.params === params) return hit.result;

  const rail = state.routes.filter((r) => r.medium === 'rail');
  const main = railMainLineServiceIds(state);
  const mainStretch = new Set<number>();
  const traffic = new Map<number, { p: number; g: number }>();
  const add = (rid: number, kind: 'passenger' | 'goods', n: number): void => {
    if (!(n > 0)) return;
    const t = traffic.get(rid) ?? { p: 0, g: 0 };
    if (kind === 'goods') t.g += n;
    else t.p += n;
    traffic.set(rid, t);
  };
  for (const sv of services) {
    const n = sv.trainsPerDay > 0 ? sv.trainsPerDay : sv.kind === 'goods' ? params.minGoodsTrains : params.minPassengerTrainsBranch;
    for (const rid of sv.routeIds) {
      add(rid, sv.kind, n);
      if (main.has(sv.id)) mainStretch.add(rid);
    }
    for (const sw of sv.shortWorkings ?? []) for (const rid of sw.routeIds) add(rid, sv.kind, sw.trainsPerDay);
  }

  const result = new Map<number, RailStretchCapacity>();
  for (const r of rail) {
    const t = traffic.get(r.id) ?? { p: 0, g: 0 };
    const lengthM = r.lengthMeters && r.lengthMeters > 0 ? r.lengthMeters : approxRouteLengthM(r.coordinates);
    const singleTrack = stretchIsSingleTrack(
      { lengthM, passengerTrainsPerDay: t.p, goodsTrainsPerDay: t.g },
      mainStretch.has(r.id),
      params,
    );
    const cap = stretchCapacity(
      { lengthM, passengerTrainsPerDay: t.p, goodsTrainsPerDay: t.g, singleTrack },
      params,
    );
    result.set(r.id, {
      ...cap,
      routeId: r.id,
      fromId: r.fromSettlementId,
      toId: r.toSettlementId,
      lengthM,
      passengerTrainsPerDay: t.p,
      goodsTrainsPerDay: t.g,
      singleTrack,
    });
  }
  stretchCapacityMemo.set(key, { routes: state.routes, params, result });
  return result;
}
