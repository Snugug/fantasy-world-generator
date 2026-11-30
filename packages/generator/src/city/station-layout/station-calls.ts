// `arcTowards`, `StationApproach`, `StationLayoutInput`, `stationGoodsTonnesPerDay`, `endOf`, `stationCalls` and what goes with them.
import type { Pt } from '../geom-helpers.js';
import { layoutStationOnce } from './layout-station-once.js';
import {
  divergeLength,
  type StationLayout,
  type StationPlatformArea,
  type StationTrackRole,
  TRACK_HALF_WIDTH_M,
} from './station-layout.js';
import {
  NO_GOODS_TONNES_PER_DAY,
  type RailEraParams,
  type RailService,
  type Settlement,
  type StationCall,
  stationsAlongService,
  type StretchCapacity,
  VICTORIAN_RAIL_PARAMS,
} from '@fantasy-maps/core';

/**
 * A circular arc of radius R from P (heading along s by `sE`) turning towards side `side` (of y),
 * until its heading points at T; null if T lies inside the circle or the turn would pass 200°.
 * Points every 5° or so.
 */
export function arcTowards(
  P: [number, number],
  sE: number,
  side: 1 | -1,
  R: number,
  T: [number, number],
  maxTurnDeg = 200,
): Array<[number, number]> | null {
  const C: [number, number] = [P[0], P[1] + side * R];
  if (Math.hypot(T[0] - C[0], T[1] - C[1]) <= R + 1) return null;
  const phi0 = Math.atan2(P[1] - C[1], P[0] - C[0]);
  const dir = side * sE; // +1: φ increases along the arc
  const out: Array<[number, number]> = [P];
  const step = (5 * Math.PI) / 180;
  const crossAt = (phi: number): number => {
    const px = C[0] + R * Math.cos(phi);
    const py = C[1] + R * Math.sin(phi);
    const hx = -dir * Math.sin(phi);
    const hy = dir * Math.cos(phi);
    return hx * (T[1] - py) - hy * (T[0] - px);
  };
  const c0 = crossAt(phi0);
  if (Math.abs(c0) < 1e-6) return out;
  const want = Math.sign(c0);
  let prev = phi0;
  for (let k = 1; k * step <= (maxTurnDeg * Math.PI) / 180 + 1e-9; k++) {
    const phi = phi0 + dir * k * step;
    const c = crossAt(phi);
    if (Math.sign(c) !== want) {
      // Bisect the heading that points at T.
      let lo = prev;
      let hi = phi;
      for (let i = 0; i < 20; i++) {
        const mid = (lo + hi) / 2;
        if (Math.sign(crossAt(mid)) === want) lo = mid;
        else hi = mid;
      }
      out.push([C[0] + R * Math.cos(hi), C[1] + R * Math.sin(hi)]);
      // Facing T, not away from it.
      const e = out[out.length - 1]!;
      const hx = -dir * Math.sin(hi);
      const hy = dir * Math.cos(hi);
      if (hx * (T[0] - e[0]) + hy * (T[1] - e[1]) <= 0) return null;
      return out;
    }
    out.push([C[0] + R * Math.cos(phi), C[1] + R * Math.sin(phi)]);
    prev = phi;
  }
  return null;
}

/** A station's rail approach: one way a line leaves it. */
export interface StationApproach {
  routeId: number;
  /** Outward bearing from the station, radians. */
  bearingRad: number;
}

export interface StationLayoutInput {
  settlement: Settlement;
  railServices: readonly RailService[];
  /** A rail route's two stations (for walking a service's stretches). */
  routeEnds: (routeId: number) => readonly [number, number] | undefined;
  approaches: readonly StationApproach[];
  hub: Pt;
  axisRad: number;
  /** Unit normal from the tracks towards the town. */
  townNormal: Pt;
  terminus: boolean;
  /** The town's quays (harbour anchor), if any: the plan's dock rule measures from the station to it. */
  goodsTarget: Pt | null;
  /** Where a dock branch's goods depot may stand (dry points by the quays), nearest first. */
  depotTargets?: readonly Pt[] | (() => readonly Pt[]);
  /** Where a separate goods station for overflowing sidings heads (the commercial side of town). */
  commercialTarget?: Pt | null;
  /** Water or a regional road (keeps the yard off both). */
  isWet: (x: number, y: number, marginM: number) => boolean;
  /** Water alone (sea, lakes, rivers), within a margin. Defaults to `isWet`. */
  isWater?: (x: number, y: number, marginM: number) => boolean;
  /** The sea or a lake at a point (never bridged; a river is). Without it every water is taken as open water and no branch bridges a river. */
  isOpenWater?: (x: number, y: number) => boolean;
  /** Places the freight branch and depot must keep off (the town's central plaza). */
  keepClear?: (x: number, y: number, marginM: number) => boolean;
  /** Laid without an engine turntable or an end moved out for it or for exchange sidings: the station's plain shape (site-context.ts slides it to find dry ground). */
  plain?: boolean;
  /** Internal (`layoutStation`): the end moved out to take the engine turntable where it fits nowhere else (rule 14). */
  turntableExtAt?: 'a' | 'b';
  /** Internal (`layoutStation`): custom extension length (metres) for `turntableExtAt` when full `ttExt` would hit water. */
  turntableExtM?: number;
  /** Capacity of a stretch of track by route id (rail-capacity.ts), for refuge loops and whether it is single track. */
  stretchCapacity?: (routeId: number) => (StretchCapacity & { singleTrack?: boolean }) | undefined;
  /** Passenger services whose trains are main-line trains (rail-capacity.ts `railMainLineServiceIds`): they set the platform length. */
  mainLineServiceIds?: ReadonlySet<number>;
  /** The town's administrative tier: the station building's size multiplier (plan rule 12). */
  tier?: Settlement['administrativeTier'];
  params?: RailEraParams;
}

/**
 * Goods handled at a station, tonnes a day: everything the settlement ships out or brings in (the
 * absolute surplus or deficit of every good, a year's tonnes over 365), on the assumption that once
 * a town has a station its bulk goods go by rail (E).
 */
export function stationGoodsTonnesPerDay(settlement: Settlement): number {
  let t = 0;
  for (const v of Object.values(settlement.economy?.surplusDeficit ?? {})) {
    if (typeof v === 'number' && Number.isFinite(v)) t += Math.abs(v);
  }
  return t / 365;
}

/** The end of the station a bearing leaves by. */
export function endOf(bearingRad: number, axisRad: number): 'a' | 'b' {
  return Math.cos(bearingRad - axisRad) < 0 ? 'a' : 'b';
}

/**
 * The station's calls from the world's services: kind, trains a day, the ends trains come in and go
 * out by (from the bearings, at this station, of the stretches the service runs over on either side
 * of it), and whether they stop.
 * - Which stations a service runs through comes from core `stationsAlongService`: an all-stations
 *   service stops at every one; an express (`pattern: 'express'`) passes the stations on its stretches
 *   that are not among its calls (stops: false), so they may need a through track.
 * - Goods trains stop where the station handles goods (its tonnes above core `NO_GOODS_TONNES_PER_DAY`).
 * - Short workings folded into a service are calls of their own with their extra trains a day: at
 *   their end stations they come in and go back out by one end, so they turn back there.
 * - Through carriages (`throughPortions`) ride in trains already counted, so they add no call.
 * - A service with no trains a day set (0, e.g. a hand-made world) is counted at the era's minimum
 *   for its kind, since a service that exists runs trains (E).
 */
export function stationCalls(
  settlement: Settlement,
  services: readonly RailService[],
  routeEnds: (routeId: number) => readonly [number, number] | undefined,
  approaches: readonly StationApproach[],
  axisRad: number,
  terminus: boolean,
  goodsTonnesPerDay: number,
  params: RailEraParams,
  mainLineServiceIds?: ReadonlySet<number>,
): StationCall[] {
  const calls: StationCall[] = [];
  const handlesGoods = goodsTonnesPerDay > NO_GOODS_TONNES_PER_DAY;
  const callOf = (
    serviceId: number,
    kind: RailService['kind'],
    line: Pick<RailService, 'stationIds' | 'routeIds' | 'pattern'>,
    trainsPerDay: number,
    fallbackWhenZero: boolean,
  ): void => {
    const along = stationsAlongService(line, routeEnds);
    const i = along.findIndex((x) => x.stationId === settlement.id);
    if (i < 0) return;
    // The stretches on either side of this station: routeIds[i - 1] before it, routeIds[i] after.
    const adjacent: number[] = [];
    if (i > 0 && line.routeIds[i - 1] !== undefined) adjacent.push(line.routeIds[i - 1]!);
    if (i < along.length - 1 && line.routeIds[i] !== undefined) adjacent.push(line.routeIds[i]!);
    const ends = new Set<'a' | 'b'>();
    for (const ap of approaches) {
      if (adjacent.includes(ap.routeId)) ends.add(terminus ? 'a' : endOf(ap.bearingRad, axisRad));
    }
    if (ends.size === 0) {
      ends.add('a');
      if (adjacent.length === 2 && !terminus) ends.add('b');
    }
    const list = [...ends].sort() as Array<'a' | 'b'>;
    let trains = trainsPerDay;
    if (!(trains > 0)) {
      if (!fallbackWhenZero) return;
      trains =
        kind === 'goods'
          ? params.minGoodsTrains
          : list.length === 2
            ? params.minPassengerTrainsMain
            : params.minPassengerTrainsBranch;
    }
    calls.push({
      serviceId,
      kind,
      trainsPerDay: trains,
      ends: list,
      stops: kind === 'passenger' ? along[i]!.stops : handlesGoods,
      mainLine: kind === 'passenger' && (mainLineServiceIds?.has(serviceId) ?? false),
    });
  };
  for (const sv of services) {
    callOf(sv.id, sv.kind, sv, sv.trainsPerDay, true);
    for (const sw of sv.shortWorkings ?? []) {
      callOf(sv.id, sv.kind, { stationIds: sw.stationIds, routeIds: sw.routeIds }, sw.trainsPerDay, false);
    }
  }
  return calls;
}

export interface Lane {
  y: number;
  role: StationTrackRole;
  /** Straight extent; for an end the lane connects at, the straight runs on to the zone edge. */
  s0: number;
  s1: number;
  connA: boolean;
  connB: boolean;
  /** Release crossover into another lane near a dead end: [lateral target, at end 'a' | 'b']. */
  release?: { toY: number; end: 'a' | 'b' };
}

export interface PlatformBox {
  s0: number;
  s1: number;
  y0: number;
  y1: number;
  lanes: number[];
  kind: StationPlatformArea['kind'];
}

export function layoutStation(input: StationLayoutInput): StationLayout {
  const laid = layoutStationOnce(input);
  if (input.plain || !laid.turntableFallback || input.turntableExtAt) return laid;
  // Rule 14: where the engine turntable fits nowhere within the station's ends, an end moves out to
  // take it (beyond everything else there, off the plain running line), trains' turning end first.
  const ends: Array<'a' | 'b'> = [];
  for (const c of laid.calls) if (c.trainsPerDay > 0 && c.ends.length > 0 && (laid.terminus || c.ends.length === 1)) ends.push(laid.terminus ? 'a' : c.ends[0]!);
  if (!laid.terminus) ends.push('a', 'b');
  const params = input.params ?? VICTORIAN_RAIL_PARAMS;
  const ttMin = divergeLength(params.turntableDiameterM / 2 + TRACK_HALF_WIDTH_M + 2.5, params.stationTurnoutN) + 3 + params.turntableDiameterM + 4;
  for (const e of [...new Set(ends)]) {
    const need = Math.max(0, laid.platformEndsM[e] + 8 + ttMin - laid.throatEndsM[e]);
    if (need > 1 && need < ttMin + 8) {
      const tight = layoutStationOnce({ ...input, turntableExtAt: e, turntableExtM: need });
      if (!tight.turntableFallback) return tight;
    }
    const again = layoutStationOnce({ ...input, turntableExtAt: e });
    if (!again.turntableFallback) return again;
  }
  return laid;
}
