/**
 * Line capacity per stretch of track and the holding points it needs (owner 2026-11-25: "holding
 * points where many lines share a stretch"). The rule and its reasons are rule 11 in core
 * rail-stations.ts (`stretchCapacity`); this module gathers each stretch's traffic from the world's
 * services and says which stretches are single track.
 *
 * - Trains a day each way over a stretch: every service whose routes run over it (all-stations,
 *   expresses, goods) plus the short workings folded into them over their own stretches. A service
 *   with no trains a day set counts at the era's minimum for its kind (as station-layout does).
 * - Single or double track (rule 13, core `stretchIsSingleTrack`): a stretch any main-line service
 *   runs over (an express, or a passenger service `isMainLine` calls a main line) is double; a branch
 *   stretch (branch services only) is single unless, laid single, its trains would need more than
 *   `maxPassingLoopsPerStretch` passing loops, when it is doubled (Victorian main lines double,
 *   branches single; L, "branch termini were single track"). station-layout.ts lays each station end
 *   to the stretch it meets there.
 * - Refuge loops a station gets: for each stretch out of it, `refugeLoopsAtEnds` for the direction
 *   leaving into that stretch (station-layout maps the stretch to the station end it leaves by).
 *
 * Computed once per world (memo on the services and routes arrays): O(services × stretches).
 */
import {
  stretchCapacity,
  stretchIsSingleTrack,
  VICTORIAN_RAIL_PARAMS,
  type RailEraParams,
  type StretchCapacity,
  type WorldState,
} from '@fantasy-maps/core';
import { isMainLine, type ServiceLevelContext } from './rail-service-levels.js';

export interface RailStretchCapacity extends StretchCapacity {
  routeId: number;
  fromId: number;
  toId: number;
  lengthM: number;
  passengerTrainsPerDay: number;
  goodsTrainsPerDay: number;
  singleTrack: boolean;
}

type CapacityState = Pick<WorldState, 'routes' | 'railServices' | 'settlements'>;

const mainMemo = new WeakMap<object, { settlements: unknown; result: ReadonlySet<number> }>();

/**
 * Ids of the passenger services whose trains are main-line trains: expresses and the services the
 * service-level floor rule calls main lines (`isMainLine`). Their stretches are double track (rule
 * 13) and their trains `carriagesPerMainTrain` long (rule 8). Memo per services array.
 */
export function railMainLineServiceIds(state: CapacityState): ReadonlySet<number> {
  const services = state.railServices ?? [];
  const hit = mainMemo.get(services as object);
  if (hit && hit.settlements === state.settlements) return hit.result;
  const byId = new Map(state.settlements.map((s) => [s.id, s]));
  // isMainLine reads only the stations' settlements.
  const ctx: ServiceLevelContext = {
    settlement: (id) => byId.get(id),
    routeKm: () => undefined,
    routeEnds: () => undefined,
    ports: new Set(),
  };
  const result = new Set<number>();
  for (const sv of services) {
    if (sv.kind === 'goods') continue;
    if (sv.pattern === 'express' || isMainLine(sv, state as WorldState, ctx)) result.add(sv.id);
  }
  mainMemo.set(services as object, { settlements: state.settlements, result });
  return result;
}

const memo = new WeakMap<object, { routes: unknown; params: RailEraParams; result: Map<number, RailStretchCapacity> }>();

function routeLengthM(coords: ArrayLike<number>): number {
  let m = 0;
  for (let i = 2; i + 1 < coords.length; i += 2) {
    const lat = ((coords[i + 1]! + coords[i - 1]!) / 2) * (Math.PI / 180);
    const dx = (coords[i]! - coords[i - 2]!) * 111_320 * Math.cos(lat);
    const dy = (coords[i + 1]! - coords[i - 1]!) * 110_540;
    m += Math.hypot(dx, dy);
  }
  return m;
}

/** Every rail stretch's traffic, capacity and holding points, by route id. */
export function railStretchCapacities(
  state: CapacityState,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
): Map<number, RailStretchCapacity> {
  const services = state.railServices ?? [];
  const key = services as object;
  const hit = memo.get(key);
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
    const lengthM = r.lengthMeters && r.lengthMeters > 0 ? r.lengthMeters : routeLengthM(r.coordinates);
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
  memo.set(key, { routes: state.routes, params, result });
  return result;
}
