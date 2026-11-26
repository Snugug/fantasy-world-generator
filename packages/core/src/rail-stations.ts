import type { RailService } from './world-state.js';

/**
 * Train service levels and station layouts (owner, 2026-11-25: "a rail station and its surrounding
 * lines [should] look and feel realistic").
 *
 * Research: reports/Railway station layout and freight.md and reports/Train frequency and platform
 * need.md. Owner rulings, all "go with the research":
 * - Platform tracks are per direction of travel. A second one in a direction only where trains must
 *   stand at the same time (terminating or reversing, overtaking, held connections, high frequency),
 *   never one per line.
 * - Through (bypass) tracks only where non-stopping trains must pass stopping ones, never by town size.
 * - Goods: a yard beside, behind or beyond the passenger station, sidings entered by reversing; a
 *   separate goods station only for heavy goods traffic.
 * - Passenger and goods services are separate train lines over the same open-line track.
 * - Service levels are Victorian: all-day service only, trains per day the same both ways, no rush hour.
 * - Users will later edit lines: everything here is computed from variables, never stored per line
 *   or per station as fixed numbers. The era's values live in one table (`VICTORIAN_RAIL_PARAMS`).
 */

/** A train service carries passengers or goods; both run over the same track. */
export type RailServiceKind = 'passenger' | 'goods';

/**
 * The era's values the service and station calculations read. Each is a default to tune; its source
 * (S: sourced, B: borrowed from a later era, E: estimate) is given beside it.
 */
export interface RailEraParams {
  // ---- Passenger service
  /** Seats in one carriage. S: 24-34 seats per four-wheel carriage, Britain 1873-76. */
  seatsPerCarriage: number;
  /** Carriages in a passenger train. E. */
  carriagesPerTrain: number;
  /** Share of seats filled over the day. E. */
  loadFactor: number;
  /** Passenger trains a day each way at least, on a branch line. S: Dyke branch, 4 a day. */
  minPassengerTrainsBranch: number;
  /** Passenger trains a day each way at least, on a main line. S: Brighton-Shoreham 1844, 9 a day. */
  minPassengerTrainsMain: number;
  /** Most passenger trains a day each way on any one service. E. */
  maxPassengerTrains: number;
  /** Rail trips a day between two towns = k x pop_a x pop_b / km^gamma. k calibrated: S Liverpool & Manchester 1831. */
  demandK: number;
  /** Distance exponent of the gravity model. B: 1.44-1.94 fitted on modern rail (England & Wales, China); 1.7. */
  demandGamma: number;

  // ---- Stopping patterns (generator rail-service-patterns.ts)
  /** All-stations trains a day each way a line keeps at least, whatever expresses run. S: Railway Regulation Act 1844, one a day each way. */
  minStoppingTrains: number;
  /** Stations an express must pass without calling, at least, to be run. E. */
  expressMinSkippedStations: number;
  /** Minutes a stop costs a train beyond its dwell: braking in and getting away again. E (Victorian steam, ~40 mph line speed). */
  stopPenaltyMinutes: number;
  /** Minutes an express must save over the all-stations train, at least, to be run (skipped stops x (dwell + stop penalty)). E. */
  expressMinMinutesSaved: number;
  /** Share of the trips between an express's calling towns that ride the express. S: London & Birmingham 1838, 3 limited-stop trains of 8. */
  expressDemandShare: number;
  /** Most express trains a day each way on one express service. S: 16-29 expresses a day each way on the Anglo-Scottish routes, 1888. */
  maxExpressTrains: number;

  // ---- Goods service
  /** Tonnes one goods train carries. S: 116 t, Stockton & Darlington 1838; up to ~245 t by 1900 (B: US early 1900s). */
  goodsTonnesPerTrain: number;
  /** Goods trains a day each way at least on a line with goods stations (the pick-up goods). S: Britain, one a day. */
  minGoodsTrains: number;
  /** One goods train takes the track of this many passenger trains (it runs at half the speed). S: 16 vs 8 mph, 1831. */
  goodsPathWeight: number;
  /** Goods tonnes a day at a town from which it gets a separate goods station rather than a yard beside the platforms. E. */
  separateGoodsStationTonnesPerDay: number;
  /** Goods tonnes a day handled per siding in a goods yard. E. */
  goodsTonnesPerSiding: number;

  // ---- Platform occupation
  /** Hours a day trains run. E. */
  operatingHours: number;
  /** Minutes a stopping train stands at a platform. B: The Hague 1999, about 2.5 min. */
  dwellMinutes: number;
  /** Minutes a terminating train stands before it returns (with running round). E. */
  turnbackMinutes: number;
  /** Minutes a train holds the track entering and leaving (approach and clearing). E. */
  approachClearMinutes: number;
  /** Highest share of the day a platform track may be occupied. B: 0.65 modern all-day. */
  utilisationCap: number;

  // ---- Geometry (metres)
  /** Track centres on the open line and between plain station tracks. S: Britain ~3.26 m (Victorian). */
  trackSpacingM: number;
  /** Track centres across a side platform (track to the far track past the platform). B: Germany >= 6 m. */
  sidePlatformTrackSpacingM: number;
  /** Track centres across an island platform. B: Germany >= 9 m. */
  islandPlatformTrackSpacingM: number;
  /** Width of a side platform. B: Network Rail minimum 2.5 m. */
  sidePlatformWidthM: number;
  /** Width of an island platform. B: Network Rail minimum 4.0 m. */
  islandPlatformWidthM: number;
  /** Length of one carriage. S: 9.86 m, Britain 1876. */
  carriageLengthM: number;
  /** Platform length beyond the longest train. B: Network Rail +5 m. */
  platformMarginM: number;
  /** Length of the engine (with tender) at the head of a train. E (Train frequency report, L_engine 15 m). Optional; 15 m when absent. */
  engineLengthM?: number;
  /** Plain track between a platform's end and the first points. B: 100-200 m by speed; E for Victorian speeds. */
  platformToPointsM: number;
  /** Turnout number (1 in N) in stations and yards. B: LMS 1928, 1 in 8. */
  stationTurnoutN: number;
  /** Turnout number (1 in N) at junctions. B: LMS 1928, 1 in 12. */
  junctionTurnoutN: number;
}

/** Victorian (Britain first, about 1840-1900) defaults. */
export const VICTORIAN_RAIL_PARAMS: RailEraParams = {
  seatsPerCarriage: 30,
  carriagesPerTrain: 5,
  loadFactor: 0.6,
  minPassengerTrainsBranch: 4,
  minPassengerTrainsMain: 9,
  maxPassengerTrains: 30,
  demandK: 0, // set by the service-level calculation's calibration (rail-service-levels.ts)
  demandGamma: 1.7,
  minStoppingTrains: 1,
  expressMinSkippedStations: 3,
  stopPenaltyMinutes: 3,
  expressMinMinutesSaved: 15,
  expressDemandShare: 0.375,
  maxExpressTrains: 29,
  goodsTonnesPerTrain: 180,
  minGoodsTrains: 1,
  goodsPathWeight: 2,
  separateGoodsStationTonnesPerDay: 1500,
  goodsTonnesPerSiding: 120,
  operatingHours: 16,
  dwellMinutes: 2.5,
  turnbackMinutes: 20,
  approachClearMinutes: 2,
  utilisationCap: 0.65,
  trackSpacingM: 3.4,
  sidePlatformTrackSpacingM: 6,
  islandPlatformTrackSpacingM: 9,
  sidePlatformWidthM: 3,
  islandPlatformWidthM: 5,
  carriageLengthM: 9.86,
  platformMarginM: 5,
  engineLengthM: 15,
  platformToPointsM: 60,
  stationTurnoutN: 8,
  junctionTurnoutN: 12,
};

/**
 * One service's use of a station, as the station calculation needs it. Directions are along the
 * station's axis: `a` is the end of the station one way, `b` the other.
 */
export interface StationCall {
  serviceId: number;
  kind: RailServiceKind;
  /** Trains a day in each direction. */
  trainsPerDay: number;
  /** Ends of the station the service's trains come in and go out by: ['a','b'] runs through, ['a'] turns back at the a end. */
  ends: ReadonlyArray<'a' | 'b'>;
  /**
   * Whether its trains stop here (a goods service through a station without a goods yard does not;
   * an express does not at a station on its routes that is not one of its calls: `stationsAlongService`).
   */
  stops: boolean;
}

/**
 * The stations a service's trains run through, in order, and whether they stop at each: what a
 * station's `StationCall.stops` is for a passenger service. An all-stations service stops at every
 * station on its routes; an express (`pattern: 'express'`) stops at its `stationIds` only and passes
 * the other stations its `routeIds` run through (stops: false). `routeEnds` gives a rail route's two
 * stations. O(routes).
 */
export function stationsAlongService(
  service: Pick<RailService, 'stationIds' | 'routeIds' | 'pattern'>,
  routeEnds: (routeId: number) => readonly [number, number] | undefined,
): Array<{ stationId: number; stops: boolean }> {
  const first = service.stationIds[0];
  if (first === undefined) return [];
  const calls = new Set(service.stationIds);
  const express = service.pattern === 'express';
  const out = [{ stationId: first, stops: true }];
  let at = first;
  for (const id of service.routeIds) {
    const ends = routeEnds(id);
    if (!ends) break;
    at = ends[0] === at ? ends[1] : ends[0];
    out.push({ stationId: at, stops: !express || calls.has(at) });
  }
  return out;
}

/** What a station is built with, from the trains that use it. */
export interface StationPlan {
  /** Platform tracks for trains travelling from the a end towards b, and from b towards a. */
  platformTracks: { aToB: number; bToA: number };
  /** Bay platforms (dead-end platform tracks) at each end, for trains that turn back. */
  bays: { a: number; b: number };
  /** Through (non-platform) tracks per direction, for trains that pass without stopping. */
  throughTracks: number;
  /** A loop for an engine to run round its train (a terminus or a turnback with no bay to reverse in). */
  runRound: boolean;
  /** Platform length, metres: the longest train plus the margin. */
  platformLengthM: number;
  /** Island platforms rather than side platforms. */
  island: boolean;
  /** Goods handling: none, a yard beside the passenger station, or a separate goods station. */
  goods: {
    kind: 'none' | 'yard' | 'separate';
    sidings: number;
    shed: boolean;
    cattleDock: boolean;
    /** Sidings are entered by reversing from a headshunt or the running line. */
    reversingAccess: boolean;
  };
}

// ---------------------------------------------------------------------------------------------
// Station layout from the trains that use it.
//
// Rules (T = reports/Train frequency and platform need.md, L = reports/Railway station layout and
// freight.md; E = this code's estimate where neither report gives one):
//
// 1. Load is counted in erlangs, per direction: trains a day ÷ operatingHours × minutes each holds a
//    track ÷ 60 (T, "Each train adds occupation time"). Trains are spread evenly over the day: no
//    rush hour (owner ruling). A goods train counts `goodsPathWeight` times a passenger train (T, φ_g:
//    it runs at half the speed, so it holds the track twice as long).
// 2. Minutes held: a stopping train that runs through holds its platform track for dwell +
//    approach/clear; a train that passes without stopping holds the track it passes on for
//    approach/clear; a train that turns back holds its track for turnback + approach/clear (T).
// 3. Platform tracks per direction = the smallest count keeping its load ≤ `utilisationCap` per track,
//    at least one in each direction wherever any train runs through the station (T, n_floor = 1 per
//    direction; L, "two side platforms, one per direction"). Services share a track: one per
//    direction, never one per service (L, verdict (a)). The Erlang B loss test the report also offers
//    is not applied: at p_loss 0.05 it gives two tracks a direction even at 0.09 erlang, against the
//    report's own finding that at Victorian volumes the floor decides (T, "Victorian stations rarely
//    need more than the floor").
// 4. Trains that turn back stand in a bay at the end they came in by, never on a through platform:
//    where trains also run through, a turning train standing turnback minutes on the through platform
//    would block them (L, "A service that terminates at a through station gets a bay"; T,
//    "Terminating trains get bays"); where nothing runs through, the station is a terminus and every
//    face is a dead-end one (T, "termini are all bays"), so a terminus has bays and no platform
//    tracks. Bays at an end = smallest count keeping the turning load ≤ `utilisationCap` per bay. Only
//    passenger trains get bays: a goods train that turns back stands in the goods yard.
// 5. Through (platformless) tracks: one per direction where, in some direction, non-stopping trains
//    run beside stopping ones and the stopping and passing load together would put the platform
//    tracks over `utilisationCap` (the passing trains could no longer count on a free platform road to
//    pass a standing train on). Never more than one per direction, none at a terminus (T, "Through
//    roads and goods loops exist for speed differences", cap 1 per direction; L, "never by size").
//    The report's lag walk needs speeds and distances between stations; this station-only test is E.
// 6. Run-round loop wherever any train (passenger or goods) turns back here: a locomotive-hauled train
//    must have its engine change ends to leave (T, "implies a run-round loop or a release crossover
//    at termini and bays", E).
// 7. Island platforms where a direction (or, at a terminus, an end) has two or more platform tracks:
//    only a platform between them reaches both, so islands take fewer platforms there (L, island is
//    "standard at any station with many through platforms"). With one track a direction two side
//    platforms keep the running lines at plain spacing (`trackSpacingM` rather than
//    `islandPlatformTrackSpacingM`, no slew), so side platforms (L, "the basic design").
// 8. Platform length = carriagesPerTrain × carriageLengthM + engineLengthM + platformMarginM (T,
//    "L_platform = L_train,max + 5 m"; engine 15 m is E).
// 9. Goods: none where no goods train calls and no goods tonnes are handled; a yard beside the
//    passenger station otherwise; a separate goods station from `separateGoodsStationTonnesPerDay`
//    (L, "Freight shares the running lines but leaves them backwards"; the threshold is E).
//    Sidings = ceil(tonnes ÷ goodsTonnesPerSiding), at least 1, at most MAX_GOODS_SIDINGS (E). A goods
//    shed and cattle dock from two sidings up (L, "Halt: none or 1 siding. Village or small town: 2–4
//    sidings, goods shed, loading bank, cattle dock"). Sidings are always entered by reversing (L,
//    trailing connections, "reversing was the default at every size").
// 10. A station no train uses is a halt: one platform track a direction, nothing else, goods by its
//    tonnes as in rule 9 (E).
// ---------------------------------------------------------------------------------------------

/** Most sidings at one goods yard or goods station. E. */
export const MAX_GOODS_SIDINGS = 30;
/** Goods tonnes a day at or below which a station handles no goods. E. */
export const NO_GOODS_TONNES_PER_DAY = 0.5;
const DEFAULT_ENGINE_LENGTH_M = 15;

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

/** Platform length for the era's trains, metres (rule 8). */
export function platformLengthFor(params: RailEraParams = VICTORIAN_RAIL_PARAMS): number {
  return (
    params.carriagesPerTrain * params.carriageLengthM +
    (params.engineLengthM ?? DEFAULT_ENGINE_LENGTH_M) +
    params.platformMarginM
  );
}

/** Goods facilities from the goods handled and whether goods trains call (rule 9). */
export function planGoods(
  goodsTonnesPerDay: number,
  goodsStops: boolean,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
): StationPlan['goods'] {
  const tonnes = Number.isFinite(goodsTonnesPerDay) ? Math.max(0, goodsTonnesPerDay) : 0;
  if (!goodsStops && tonnes <= NO_GOODS_TONNES_PER_DAY) {
    return { kind: 'none', sidings: 0, shed: false, cattleDock: false, reversingAccess: false };
  }
  const kind = tonnes >= params.separateGoodsStationTonnesPerDay ? 'separate' : 'yard';
  const sidings = Math.min(
    MAX_GOODS_SIDINGS,
    Math.max(1, Math.ceil(tonnes / Math.max(params.goodsTonnesPerSiding, 1e-9) - 1e-9)),
  );
  return { kind, sidings, shed: sidings >= 2, cattleDock: sidings >= 2, reversingAccess: true };
}

/** What a station is built with, from the trains that use it and the goods it handles. O(calls). */
export function planStation(
  calls: readonly StationCall[],
  goodsTonnesPerDay: number,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
): StationPlan {
  const loads = stationLoads(calls, params);
  const goods = planGoods(goodsTonnesPerDay, loads.goodsStops, params);
  const platformLengthM = platformLengthFor(params);
  const cap = params.utilisationCap;

  if (!loads.throughRunning && !loads.anyTurnback) {
    // Rule 10: a halt.
    return {
      platformTracks: { aToB: 1, bToA: 1 },
      bays: { a: 0, b: 0 },
      throughTracks: 0,
      runRound: false,
      platformLengthM,
      island: false,
      goods,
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
    runRound: loads.anyTurnback,
    platformLengthM,
    island,
    goods,
  };
}
