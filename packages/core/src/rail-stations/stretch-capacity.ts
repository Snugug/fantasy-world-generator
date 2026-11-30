// `StationLoads`, `stationLoads`, `tracksForLoad`, `platformLengthFor`, `stretchIsSingleTrack`, `planGoods` and what goes with them.
import {
  DEFAULT_ENGINE_LENGTH_M,
  MAX_GOODS_SIDINGS,
  NO_GOODS_TONNES_PER_DAY,
  type StationCall,
  type StationPlan,
} from './max-goods-sidings.js';
import { type RailEraParams, VICTORIAN_RAIL_PARAMS } from './rail-era-params.js';

/** Erlang loads at a station, by direction (a→b, b→a) and by the end trains turn back at. */
export interface StationLoads {
  /** Stopping trains that run through, on their platform tracks. */
  stopping: { aToB: number; bToA: number };
  /** Trains that pass without stopping. */
  passing: { aToB: number; bToA: number };
  /** Passenger trains turning back, by the end they come in and go out by. */
  turnback: { a: number; b: number };
  /** Whether any train (stopping or not) runs through from one end to the other. */
  throughRunning: boolean;
  /** Whether any train stopping here turns back (passenger or goods). */
  anyTurnback: boolean;
  /** Whether any goods train stops here. */
  goodsStops: boolean;
}

/** Loads on each group of tracks at a station, in erlangs (rules 1, 2, 4). O(calls). */
export function stationLoads(
  calls: readonly StationCall[],
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
): StationLoads {
  const loads: StationLoads = {
    stopping: { aToB: 0, bToA: 0 },
    passing: { aToB: 0, bToA: 0 },
    turnback: { a: 0, b: 0 },
    throughRunning: false,
    anyTurnback: false,
    goodsStops: false,
  };
  const hours = Math.max(params.operatingHours, 1e-9);
  for (const call of calls) {
    if (!(call.trainsPerDay > 0)) continue;
    const toA = call.ends.includes('a');
    const toB = call.ends.includes('b');
    if (!toA && !toB) continue;
    const weight = call.kind === 'goods' ? params.goodsPathWeight : 1;
    const perHour = (call.trainsPerDay / hours) * weight;
    if (toA && toB) {
      loads.throughRunning = true;
      const minutes = call.stops
        ? params.dwellMinutes + params.approachClearMinutes
        : params.approachClearMinutes;
      const erlangs = (perHour * minutes) / 60;
      const group = call.stops ? loads.stopping : loads.passing;
      group.aToB += erlangs;
      group.bToA += erlangs;
    } else if (call.stops) {
      // A train that comes in and goes back out without stopping is no train here.
      loads.anyTurnback = true;
      if (call.kind === 'passenger') {
        const erlangs = (perHour * (params.turnbackMinutes + params.approachClearMinutes)) / 60;
        if (toA) loads.turnback.a += erlangs;
        else loads.turnback.b += erlangs;
      }
    }
    if (call.stops && call.kind === 'goods') loads.goodsStops = true;
  }
  return loads;
}

/** Smallest track count ≥ `floor` that keeps `erlangs` per track at or below `cap` (rule 3). */
export function tracksForLoad(erlangs: number, cap: number, floor: number): number {
  if (!(erlangs > 0)) return floor;
  return Math.max(floor, Math.ceil(erlangs / Math.max(cap, 1e-9) - 1e-9));
}

/** Platform length for a main-line or a branch train, metres (rule 8). */
export function platformLengthFor(params: RailEraParams = VICTORIAN_RAIL_PARAMS, mainLine = false): number {
  const carriages = mainLine ? params.carriagesPerMainTrain : params.carriagesPerBranchTrain;
  return (
    carriages * params.carriageLengthM +
    (params.engineLengthM ?? DEFAULT_ENGINE_LENGTH_M) +
    params.platformMarginM
  );
}

/** Whether a stretch is laid single (rule 13), from its traffic and whether a main-line service runs over it. */
export function stretchIsSingleTrack(
  traffic: Omit<StretchTraffic, 'singleTrack'>,
  mainLine: boolean,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
): boolean {
  if (mainLine) return false;
  const single = stretchCapacity({ ...traffic, singleTrack: true }, params);
  return !single.overCapacity && single.holdingPoints <= params.maxPassingLoopsPerStretch;
}

/** Goods facilities from the goods handled and whether goods trains call (rule 9). */
export function planGoods(
  goodsTonnesPerDay: number,
  goodsStops: boolean,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
  quayDistanceM: number | null = null,
): StationPlan['goods'] {
  const tonnes = Number.isFinite(goodsTonnesPerDay) ? Math.max(0, goodsTonnesPerDay) : 0;
  if (!goodsStops && tonnes <= NO_GOODS_TONNES_PER_DAY) {
    return { kind: 'none', separateReason: null, sidings: 0, shed: false, cattleDock: false, reversingAccess: false };
  }
  const sidings = Math.min(
    MAX_GOODS_SIDINGS,
    Math.max(1, Math.ceil(tonnes / Math.max(params.goodsTonnesPerSiding, 1e-9) - 1e-9)),
  );
  const separateReason: StationPlan['goods']['separateReason'] =
    sidings > params.maxYardSidings
      ? 'sidings'
      : quayDistanceM !== null &&
          Number.isFinite(quayDistanceM) &&
          quayDistanceM >= params.dockBranchMinDistanceM &&
          sidings >= params.dockBranchMinSidings
        ? 'dock'
        : null;
  return {
    kind: separateReason ? 'separate' : 'yard',
    separateReason,
    sidings,
    shed: sidings >= 2,
    cattleDock: sidings >= 2,
    reversingAccess: true,
  };
}

/** Length of the era's engine (with tender), metres. */
export function engineLengthFor(params: RailEraParams = VICTORIAN_RAIL_PARAMS): number {
  return params.engineLengthM ?? DEFAULT_ENGINE_LENGTH_M;
}

/**
 * Headshunt beyond a goods yard's or depot's neck (rule 9c), metres: the engine draws wagons onto it
 * and sets them back alongside, so it holds the engine, the platform margin and the longer of a
 * quay cut (`quayCutWagons`, G rule 16) and the wagons standing at the longest loading bank or
 * cattle dock.
 */
export function headshuntLengthFor(longestPlatformM: number, params: RailEraParams = VICTORIAN_RAIL_PARAMS): number {
  const cutM = Math.max(0, Math.round(params.quayCutWagons)) * params.wagonLengthM;
  return Math.max(0, longestPlatformM, cutM) + engineLengthFor(params) + params.platformMarginM;
}

/**
 * Length of a dock branch's trip train (rule 9c), metres: `tripTrainWagons` wagons, a brake van, the
 * engine and the platform margin. Exchange sidings each hold one (report rule 13: "hold at least one
 * trip train"); the depot's run-round loop holds one with room for the engine past it at each end
 * (rule 15).
 */
export function tripTrainLengthFor(params: RailEraParams = VICTORIAN_RAIL_PARAMS): number {
  return (Math.max(1, Math.round(params.tripTrainWagons)) + 1) * params.wagonLengthM + engineLengthFor(params) + params.platformMarginM;
}

/** Length of the era's longest goods train, metres: its wagons, a brake van, the engine and the platform margin. */
export function goodsTrainLengthFor(params: RailEraParams = VICTORIAN_RAIL_PARAMS): number {
  const wagons = Math.ceil(params.goodsTonnesPerTrain / Math.max(params.wagonTonnes, 1e-9) - 1e-9);
  return (wagons + 1) * params.wagonLengthM + engineLengthFor(params) + params.platformMarginM;
}

/** Traffic over one stretch of track between two stations, trains a day each way. */
export interface StretchTraffic {
  lengthM: number;
  passengerTrainsPerDay: number;
  goodsTrainsPerDay: number;
  singleTrack: boolean;
}

/** What a stretch needs to carry its trains (rule 11). */
export interface StretchCapacity {
  /** Share of the day the stretch is held, per direction on double track, both ways on single track, with no holding point. */
  utilisation: number;
  /** The cap it is held to (utilisationCap or singleTrackUtilisationCap). */
  cap: number;
  /** Holding points between the end stations: refuge sidings at block posts (double track) or passing loops (single track). */
  holdingPoints: number;
  /** Metres along the stretch from its first station to each holding point (equal running-time fractions). */
  holdingAlongM: number[];
  /** Refuge loops each end station gets for the direction leaving it into the stretch (double track only). */
  refugeLoopsAtEnds: number;
  /** No number of holding points brings it under the cap (only one speed of train, or headways alone fill the day). */
  overCapacity: boolean;
}

/** Most holding points one stretch is given: a guard only (a stretch needing more is flagged over capacity). */
export const MAX_HOLDING_POINTS = 100;

/** Line capacity of one stretch and the holding points it needs (rule 11). O(1). */
export function stretchCapacity(
  traffic: StretchTraffic,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
): StretchCapacity {
  const day = Math.max(params.operatingHours, 1e-9) * 60;
  const np = Math.max(0, traffic.passengerTrainsPerDay || 0);
  const ng = Math.max(0, traffic.goodsTrainsPerDay || 0);
  const runP = (Math.max(0, traffic.lengthM) / 1000 / Math.max(params.passengerSpeedKmh, 1e-9)) * 60;
  const runG = runP * Math.max(1, params.goodsPathWeight);
  const along = (k: number): number[] =>
    Array.from({ length: k }, (_, i) => (traffic.lengthM * (i + 1)) / (k + 1));
  if (traffic.singleTrack) {
    const cap = params.singleTrackUtilisationCap;
    const m = params.crossingMarginMinutes;
    const utilisation = (2 * (np * (runP + m) + ng * (runG + m))) / day;
    let k = 0;
    let overCapacity = false;
    if (utilisation > cap) {
      const room = cap * day - 2 * (np + ng) * m;
      if (room <= 0) {
        overCapacity = true;
        k = MAX_HOLDING_POINTS;
      } else {
        k = Math.max(0, Math.ceil((2 * (np * runP + ng * runG)) / room - 1e-9) - 1);
        if (k > MAX_HOLDING_POINTS) {
          k = MAX_HOLDING_POINTS;
          overCapacity = true;
        }
      }
    }
    return { utilisation, cap, holdingPoints: k, holdingAlongM: along(k), refugeLoopsAtEnds: 0, overCapacity };
  }
  const cap = params.utilisationCap;
  const h = params.headwayMinutes;
  const lag = runG - runP;
  const utilisation = (np * h + ng * (h + lag)) / day;
  if (utilisation <= cap) {
    return { utilisation, cap, holdingPoints: 0, holdingAlongM: [], refugeLoopsAtEnds: 0, overCapacity: false };
  }
  if (np === 0 || ng === 0) {
    return { utilisation, cap, holdingPoints: 0, holdingAlongM: [], refugeLoopsAtEnds: 0, overCapacity: true };
  }
  const room = cap * day - (np + ng) * h;
  let k: number;
  let overCapacity = false;
  if (room <= 0) {
    k = MAX_HOLDING_POINTS;
    overCapacity = true;
  } else {
    k = Math.max(1, Math.ceil((ng * lag) / room - 1e-9) - 1);
    if (k > MAX_HOLDING_POINTS) {
      k = MAX_HOLDING_POINTS;
      overCapacity = true;
    }
  }
  // A goods train held at an end stands while a faster train clears the headway ahead and behind it.
  const held = ((ng / (day / 60)) * 2 * h) / 60;
  const refugeLoopsAtEnds = tracksForLoad(held, cap, 1);
  return { utilisation, cap, holdingPoints: k, holdingAlongM: along(k), refugeLoopsAtEnds, overCapacity };
}

/** Building, forecourt (metres) from the platform faces a station serves, its platform length and its town's tier (rule 12). */
export function stationBuildingSize(
  faces: number,
  platformLengthM: number,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
  tier: keyof RailEraParams['buildingTierScale'] = 'none',
): { lengthM: number; depthM: number; forecourtDepthM: number } {
  const extra = Math.max(0, Math.round(faces) - 1);
  const k = Math.max(1, params.buildingTierScale[tier] ?? 1);
  const byFaces = params.buildingBaseLengthM + params.buildingLengthPerFaceM * extra;
  const byPlatform = params.buildingPlatformShare * platformLengthM;
  return {
    lengthM: Math.min(platformLengthM, Math.max(byFaces, byPlatform) * k),
    depthM: Math.min(params.buildingMaxDepthM, params.buildingBaseDepthM + params.buildingDepthPerFaceM * extra) * k,
    forecourtDepthM: (params.forecourtBaseDepthM + params.forecourtDepthPerFaceM * extra) * k,
  };
}

/** Platform faces a plan builds: every platform track and bay (a terminus: its dead-end faces, at least one). */
export function platformFaces(plan: StationPlan, terminus: boolean): number {
  if (terminus) {
    return Math.max(1, plan.bays.a + plan.bays.b + Math.max(plan.platformTracks.aToB, plan.platformTracks.bToA));
  }
  return plan.platformTracks.aToB + plan.platformTracks.bToA + plan.bays.a + plan.bays.b;
}
