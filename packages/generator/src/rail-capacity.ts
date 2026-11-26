/**
 * Line capacity per stretch of track and the holding points it needs (owner 2026-11-25: "holding
 * points where many lines share a stretch"). The rule and its reasons are rule 11 in core
 * rail-stations.ts (`stretchCapacity`); this module gathers each stretch's traffic from the world's
 * services and says which stretches are single track.
 *
 * - Trains a day each way over a stretch: every service whose routes run over it (all-stations,
 *   expresses, goods) plus the short workings folded into them over their own stretches. A service
 *   with no trains a day set counts at the era's minimum for its kind (as station-layout does).
 * - Single track: the last stretch into a terminus (a station at the end of one stretch only) whose
 *   plan has one or two faces, as station-layout.ts lays such a branch end single (L, "branch
 *   termini were single track"). Every other stretch is double.
 * - Refuge loops a station gets: for each stretch out of it, `refugeLoopsAtEnds` for the direction
 *   leaving into that stretch (station-layout maps the stretch to the station end it leaves by).
 *
 * Computed once per world (memo on the services and routes arrays): O(services × stretches).
 */
import {
  planStation,
  platformFaces,
  stretchCapacity,
  VICTORIAN_RAIL_PARAMS,
  type RailEraParams,
  type StretchCapacity,
  type WorldState,
} from '@fantasy-maps/core';
import { stationCalls, stationGoodsTonnesPerDay } from './city/station-layout.js';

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
  const ends = new Map<number, readonly [number, number]>();
  const degree = new Map<number, number>();
  for (const r of rail) {
    ends.set(r.id, [r.fromSettlementId, r.toSettlementId]);
    degree.set(r.fromSettlementId, (degree.get(r.fromSettlementId) ?? 0) + 1);
    degree.set(r.toSettlementId, (degree.get(r.toSettlementId) ?? 0) + 1);
  }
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
    for (const rid of sv.routeIds) add(rid, sv.kind, n);
    for (const sw of sv.shortWorkings ?? []) for (const rid of sw.routeIds) add(rid, sv.kind, sw.trainsPerDay);
  }

  // Termini laid single (one or two faces).
  const byId = new Map(state.settlements.map((s) => [s.id, s]));
  const singleTerminus = new Map<number, boolean>();
  const isSingleTerminus = (id: number): boolean => {
    if ((degree.get(id) ?? 0) !== 1) return false;
    let v = singleTerminus.get(id);
    if (v !== undefined) return v;
    const s = byId.get(id);
    if (!s) return false;
    const tonnes = stationGoodsTonnesPerDay(s);
    const calls = stationCalls(s, services, (rid) => ends.get(rid), [], 0, true, tonnes, params);
    v = platformFaces(planStation(calls, tonnes, params), true) <= 2;
    singleTerminus.set(id, v);
    return v;
  };

  const result = new Map<number, RailStretchCapacity>();
  for (const r of rail) {
    const t = traffic.get(r.id) ?? { p: 0, g: 0 };
    const lengthM = r.lengthMeters && r.lengthMeters > 0 ? r.lengthMeters : routeLengthM(r.coordinates);
    const singleTrack = isSingleTerminus(r.fromSettlementId) || isSingleTerminus(r.toSettlementId);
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
