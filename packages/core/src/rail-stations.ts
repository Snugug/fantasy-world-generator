import { resolveSettlementScaleBand } from './ontology.js';
import type { RailService, WorldState } from './world-state.js';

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
  /** Carriages a passenger train is counted at for passenger demand (rail-service-levels.ts; every line is floor-bound, so it decides no train count today). E. */
  carriagesPerTrain: number;
  /**
   * Carriages in a main-line or express train (a service `isMainLine` calls a main line, or an
   * express): what the platforms it calls at must hold. S/E: c.1840–1880 four-wheeler trains ran 4–8
   * carriages (research_notes/Train frequency and platform need/line_frequencies.md, from the cited
   * per-coach figures); the main line takes the top of that range (the report's own default, 6, is E).
   */
  carriagesPerMainTrain: number;
  /** Carriages in a branch train (any other passenger service). S/E: the bottom of the same 4–8 range (the report's E default is 3). */
  carriagesPerBranchTrain: number;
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
  /** Goods tonnes a day handled per siding in a goods yard. E. */
  goodsTonnesPerSiding: number;
  /**
   * Most sidings a goods yard beside the passenger station holds; a town whose goods need more gets a
   * separate goods station on a freight branch. E (site limit: the strip behind a platform, L "the
   * combined yard would overflow"; a village or small town yard is 2–4 sidings, L).
   */
  maxYardSidings: number;
  /**
   * A port's goods go to a goods depot at its quays on a dock branch where its station is at least
   * this far from the quays (beyond a short cart haul) ... E.
   */
  dockBranchMinDistanceM: number;
  /** ... and its goods fill at least this many sidings (a town yard, not a halt's siding). E (L: village or small town yard 2–4 sidings). */
  dockBranchMinSidings: number;
  /** Tonnes one goods wagon carries. S: S&DR 1838, 116 t in 28 wagons ≈ 4.1 t (T). */
  wagonTonnes: number;
  /** Length of one goods wagon over buffers, metres. E (a Victorian four-wheel wagon, about 15–18 ft). */
  wagonLengthM: number;
  /**
   * Longest river crossing a freight branch may bridge to reach its goods station (rule 9d), bank to
   * bank with the abutments, metres. E: Victorian dock and harbour lines bridged town rivers and dock
   * entrances on a few girder spans and a swing span (Bristol Harbour Railway's Ashton swing bridge
   * over the New Cut, 1906); never the open sea or a lake.
   */
  branchBridgeMaxSpanM: number;
  /**
   * Wagons in a trip train working a dock branch between the station's exchange sidings and the
   * depot (rule 9c). I: reports/Steam goods working and engine turning.md rule 5, "10–30 wagons on
   * an open dock branch" (no period working timetable gives one).
   */
  tripTrainWagons: number;
  /**
   * Wagons the depot's engine draws onto its headshunt at once to set them to a loading bank or quay
   * siding (rule 9c). I: the same report, rule 16, "the length of the engine plus one quay cut (6–12
   * wagons)".
   */
  quayCutWagons: number;
  /**
   * Exchange sidings at a station whose goods go to a depot, where the main-line goods train leaves
   * and collects the depot's wagons and the trip train meets them (rule 9c). S: the same report,
   * rule 1 (the main-line goods "stops at the town station and sets down or collects dock wagons on
   * sidings there"); the count is E (one road for wagons in, one for wagons out).
   */
  exchangeSidings: number;
  /**
   * Diameter of the engine turntable at a station where trains turn back (rule 13), metres. S:
   * reports/Steam goods working and engine turning.md rule 20 (Britain 50–55 ft 1880–1900; Swanage
   * branch terminus 55 ft); 55 ft = 16.8 m, turning the era's engine and tender (15 m).
   */
  turntableDiameterM: number;

  // ---- Line capacity and holding points (rule 11)
  /** Passenger train speed on the open line, km/h. S: 16 mph, Liverpool & Manchester 1831 (T). Goods run at this ÷ goodsPathWeight (8 mph, S 1831). */
  passengerSpeedKmh: number;
  /** Minutes one train holds a double-track line before the next may follow (block or time-interval working). E (T: h_min 10 min, Victorian block working unsourced). */
  headwayMinutes: number;
  /** Minutes a single-track train adds to its running time for the crossing at each end (token, points). E (T: t_m 3 min). */
  crossingMarginMinutes: number;
  /** Highest share of the day a single-track section may be occupied. B: US NCRRP 2014, half the theoretical capacity (T). */
  singleTrackUtilisationCap: number;
  /**
   * Most passing loops a branch stretch is laid single with (rule 13): a branch whose traffic would
   * need more crossing places than this between its stations is doubled instead. E (a Victorian
   * single line had a crossing place at its stations and seldom more than one or two loops between).
   */
  maxPassingLoopsPerStretch: number;

  // ---- Station building (rule 12)
  /** Building length along the platforms for a station's first face, metres: booking office, booking hall, one waiting room. E. */
  buildingBaseLengthM: number;
  /** Building length added per platform face beyond it (another waiting room, porters' and parcels rooms), metres. E. */
  buildingLengthPerFaceM: number;
  /** Building depth for the first face, metres. E (a two-room-deep station house). */
  buildingBaseDepthM: number;
  /** Building depth added per platform face beyond the first, metres, up to `buildingMaxDepthM`. E. */
  buildingDepthPerFaceM: number;
  /** Deepest station building, metres. E. */
  buildingMaxDepthM: number;
  /** Forecourt (cab yard) depth in front of the building for the first face, metres. E. */
  forecourtBaseDepthM: number;
  /** Forecourt depth added per platform face beyond the first, metres. E. */
  forecourtDepthPerFaceM: number;
  /**
   * Share of its platforms a station building runs along at least (rule 12): booking hall, waiting
   * rooms, parcels and refreshment rooms behind the platform the trains stand at. E (a Victorian
   * through station's buildings ran about a third of the platform).
   */
  buildingPlatformShare: number;
  /**
   * Size multiplier by the town's administrative tier (rule 12): a capital's station is the grand
   * building of its town, a provincial seat's a large one. E.
   */
  buildingTierScale: { capital: number; provincial: number; municipal: number; none: number };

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
  carriagesPerMainTrain: 8,
  carriagesPerBranchTrain: 4,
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
  goodsTonnesPerSiding: 120,
  maxYardSidings: 6,
  dockBranchMinDistanceM: 400,
  dockBranchMinSidings: 2,
  wagonTonnes: 4.1,
  wagonLengthM: 5.5,
  branchBridgeMaxSpanM: 300,
  tripTrainWagons: 20,
  quayCutWagons: 8,
  exchangeSidings: 2,
  turntableDiameterM: 16.8,
  passengerSpeedKmh: 25.75,
  headwayMinutes: 10,
  crossingMarginMinutes: 3,
  singleTrackUtilisationCap: 0.5,
  maxPassingLoopsPerStretch: 2,
  buildingBaseLengthM: 12,
  buildingLengthPerFaceM: 6,
  buildingBaseDepthM: 8,
  buildingDepthPerFaceM: 1,
  buildingMaxDepthM: 16,
  forecourtBaseDepthM: 8,
  forecourtDepthPerFaceM: 2,
  buildingPlatformShare: 0.3,
  buildingTierScale: { capital: 2, provincial: 1.5, municipal: 1, none: 1 },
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
  /**
   * Whether its trains are main-line trains (a main-line or express passenger service): their
   * length (`carriagesPerMainTrain`) sets the platforms' (rule 8). Branch length when absent.
   */
  mainLine?: boolean;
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
  /** A loop for an engine to run round its train (rule 6): wherever `runRoundFor` gives a reason. */
  runRound: boolean;
  /**
   * Why the station has a run-round loop (rule 6): `turnback`, trains turn back here; `branch`, its
   * goods go to a separate goods station on a freight branch whose junction faces one way, so goods
   * trains from the other direction run round here to take the branch engine first.
   */
  runRoundFor: { turnback: boolean; branch: boolean };
  /** Platform length, metres: the longest train plus the margin. */
  platformLengthM: number;
  /** Island platforms rather than side platforms. */
  island: boolean;
  /** Goods handling: none, a yard beside the passenger station, or a separate goods station. */
  goods: {
    kind: 'none' | 'yard' | 'separate';
    /**
     * Why the goods go to a separate goods station (rule 9): 'sidings', more sidings than a yard
     * beside the platforms holds; 'dock', a port whose quays lie away from the station. Null otherwise.
     */
    separateReason: 'sidings' | 'dock' | null;
    sidings: number;
    shed: boolean;
    cattleDock: boolean;
    /** Sidings are entered by reversing from a headshunt or the running line. */
    reversingAccess: boolean;
  };
  /**
   * Refuge loops (rule 11): loops off the running line where a goods train is held for a faster
   * train to pass, per direction of travel out of the station (a→b leaves by the b end).
   */
  refugeLoops: { aToB: number; bToA: number };
}

/** Where a station stands, as far as its plan depends on it. */
export interface StationSite {
  /** Metres from the station to its town's quays, or null for a town without a harbour. */
  quayDistanceM?: number | null;
  /** Refuge loops the stretches out of the station ask of it, per direction (`stretchCapacity`). */
  refugeLoops?: { aToB: number; bToA: number };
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
//    at termini and bays", E). Also wherever the goods go to a separate goods station (rule 9): its
//    freight branch leaves the station by one turnout, which trains from one direction take engine
//    first; a goods train from the other direction would have to propel the whole branch, so it runs
//    round here first (owner 2026-11-26: "trains have no way to get their engine to the front
//    again"). That loop holds the era's longest goods train (`goodsTrainLengthFor`) and stands at the
//    branch's end of the station, between the platforms and the branch's turnout.
// 7. Island platforms where a direction (or, at a terminus, an end) has two or more platform tracks:
//    only a platform between them reaches both, so islands take fewer platforms there (L, island is
//    "standard at any station with many through platforms"). With one track a direction two side
//    platforms keep the running lines at plain spacing (`trackSpacingM` rather than
//    `islandPlatformTrackSpacingM`, no slew), so side platforms (L, "the basic design").
// 8. Platform length = the longest passenger train stopping here (carriagesPerMainTrain for a main-line
//    or express train, carriagesPerBranchTrain for a branch one) × carriageLengthM + engineLengthM +
//    platformMarginM (T, "L_platform = L_train,max + 5 m"; engine 15 m is E). A station no passenger
//    train stops at gets a branch train's platform.
// 9. Goods: none where no goods train calls and no goods tonnes are handled. Otherwise sidings =
//    ceil(tonnes ÷ goodsTonnesPerSiding), at least 1, at most MAX_GOODS_SIDINGS (E), and:
//    a. a yard beside the passenger station (L, "Freight shares the running lines but leaves them
//       backwards") holding at most `maxYardSidings`; a town needing more sidings gets a separate
//       goods station on a freight branch instead (L, "Separate goods station when the combined yard
//       would overflow"; the site limit is E). Reason 'sidings'.
//    b. a port (a town with a harbour) whose quays are at least `dockBranchMinDistanceM` from the
//       station and whose goods fill at least `dockBranchMinSidings` sidings has its goods station at
//       the quays, on a dock branch from the station (L, "City or port: ... dock branch ... to the
//       quays"; Weymouth harbour tramway; the two thresholds are E: past a short cart haul, and a town
//       yard's traffic rather than a halt's siding). Reason 'dock'.
//    A goods shed and cattle dock from two sidings up (L, "Halt: none or 1 siding. Village or small
//    town: 2–4 sidings, goods shed, loading bank, cattle dock"). Sidings are always entered by
//    reversing (L, trailing connections, "reversing was the default at every size").
//    c. How a separate goods station is worked (G = reports/Steam goods working and engine
//       turning.md, owner 2026-11-26: every train works engine first and as railways really did):
//       - The main-line goods train does not run to the depot (G rule 1, S: Bristol, Übergabezug,
//         Calcutta, Victoria, NZ). It calls at the station and sets its depot wagons down, and takes
//         the depot's wagons up, on `exchangeSidings` exchange sidings there, entered by a trailing
//         connection: it passes the points, stops and sets back (G rule 12, S). A train running
//         through both ways works them only the way the connection trails and passes them the other
//         way, and one that only comes in facing it runs round on the station's tracks first (G rule
//         12: "A facing connection needs a run-round loop, or is served on the return trip"). They
//         lie beyond the platform end within the station's ends as its own tracks lay them, or
//         alongside the platforms on the far side (never between the platforms and the building),
//         with no goods handled there (nothing is loaded at them), and each holds one trip train
//         (`tripTrainLengthFor`; G rule 13, I).
//       - A trip train of `tripTrainWagons` wagons (G rule 5, I) works the branch between the
//         exchange sidings and the depot (G rule 2, S). Its engine is a tank engine (G rule 3, S),
//         which runs either way round without turning (G rule 7, S), so no engine turntable is laid
//         at the depot or the station for it (G rules 19–20). It still leads its train: it runs
//         round it on the station's own tracks (a through station's platform track each way, joined
//         to the running line(s) at both throats, over the crossovers where double; a terminus's
//         run-round lane) and on the depot's loop, never propelling it along the branch (G rule 10:
//         propelling only on short siding trips).
//       - At the depot its run-round loop holds the trip train with room for the engine to get past
//         it at each end (G rule 15, I): siding 0, the longest, is joined again to the branch at its
//         far end, and with the branch alongside makes the loop (no train-long loop on the approach:
//         owner 2026-11-26, it sent Tirilmar's branch round the town). Wagons are set back to the
//         loading bank, the cattle dock or a quay siding from a headshunt beyond the depot's neck
//         holding the engine and a quay cut of `quayCutWagons` wagons (G rule 16, I), and at least
//         the wagons standing at the longest platform (owner 2026-11-26: the train must fit in the Y
//         and then back up to the platform; `headshuntLengthFor`).
//       - Where the branch leaves the station by a reversal, it trails off the outermost running
//         track at the throat: a train draws forward clear of its points on the running line itself
//         and sets back onto it, so no neck track is laid. Nothing for the branch lengthens the
//         station (owner 2026-11-26: a 1.4 km throat could not be drawn into the main line).
//       - Where they fit nowhere beside the platforms or beyond them inside the station's ends, the
//         station's end moves out beyond the platform end to take them (owner 2026-11-26: "a is
//         fine"). Only where even that fails does the main-line goods train work the branch itself
//         as the trip train would (the station's `exchangeFallback` says so).
//    d. The depot stands at the quays it serves (owner 2026-11-26: a dock branch goes to the quays,
//       never to the station's own bank across the water from them): on dry land on the quays' side of
//       any water. The branch may cross a river to get there, on a bridge of at most
//       `branchBridgeMaxSpanM` (Victorian dock lines did: Bristol Harbour Railway's Ashton swing
//       bridge); never the open sea or a lake. Where no such branch exists the goods go to a yard.
// 10. A station no train uses is a halt: one platform track a direction, nothing else, goods by its
//    tonnes as in rule 9 (E).
// 11. Line capacity and holding points, per stretch of track between two stations (`stretchCapacity`;
//    T, "Section capacity caps the sum and places the loops"; "Through roads and goods loops exist for
//    speed differences"). Trains a day each way: every service over the stretch (all-stations,
//    expresses, short workings, goods). Running time T = length ÷ passengerSpeedKmh; a goods train
//    takes goodsPathWeight × T (it runs at half the speed: 8 against 16 mph, S 1831), so it holds the
//    faster trains behind it for lag = (goodsPathWeight − 1) × T.
//    a. Double track, per direction: a passenger train holds the line for `headwayMinutes`; a goods
//       train for headway + lag, where nothing lets it step aside. Utilisation = Σ over the day ÷
//       (operatingHours × 60). Over `utilisationCap`, with both goods and faster trains on it, the
//       goods trains must be held for the faster ones: each end station gets refuge loops for the
//       direction leaving it into the stretch (sized by the station test of rule 3 on the goods
//       trains held, at least one), and the stretch gets k holding points between (refuge sidings at
//       block posts, at equal running-time fractions, T), k the fewest that bring the utilisation with
//       lag ÷ (k + 1) per section under the cap. Without both kinds of train holding cannot help: the
//       stretch is flagged over capacity (T: lengthen trains or add tracks).
//    b. Single track (a branch stretch laid single, rule 13): both
//       directions share it, each train holding a section for its running time + `crossingMarginMinutes`.
//       Passing loops k = the fewest that split it into k + 1 sections of equal running time each
//       under `singleTrackUtilisationCap` (T, "N_loops = ceil(T_run / T_sec,max) − 1").
//    More trains never give fewer loops (each count is the least meeting a bound its load only raises).
// 12. Station building (`stationBuildingSize`): booking hall, offices and waiting rooms grow with the
//    platform faces the station serves, and the building runs along a share of the platform its
//    trains stand at (E). Length = the larger of buildingBaseLengthM + buildingLengthPerFaceM ×
//    (faces − 1) and buildingPlatformShare × platform length, times the town's tier scale
//    (`buildingTierScale`: a capital's station is the grand building of its town, E), never longer
//    than the platforms; depth = (buildingBaseDepthM + buildingDepthPerFaceM × (faces − 1), at most
//    buildingMaxDepthM) × tier scale; a forecourt in front, (forecourtBaseDepthM +
//    forecourtDepthPerFaceM × (faces − 1)) × tier scale deep.
// 13. Single or double track (`stretchIsSingleTrack`): Victorian main lines were double, branches
//    single with crossing places at their stations (L, "branch termini were single track"; T). A
//    stretch is double where any main-line service (an express, or a passenger service the
//    service-level main-line rule picks) runs over it, or where, laid single, its traffic would need
//    more than `maxPassingLoopsPerStretch` passing loops between its stations; any other (branch
//    services only) is single.
// 14. Engine turntable wherever a train turns back (it comes in and leaves by one end: a terminus, a
//    short working's end, a goods train ending here): its engine runs round its train (rule 6) and is
//    turned, so it never leaves tender first (owner 2026-11-26; reports/Steam goods working and
//    engine turning.md: Board of Trade Requirements clause 17, turntables "at terminal stations,
//    junctions and other places at which the engines require to be turned", S; tender-first running
//    only as a short slow fallback, G rules 8–9, S). One table of `turntableDiameterM` at the
//    station (G rule 20: at the town station's engine shed, S), on a short engine road off the
//    station's outermost track there (its goods yard's or exchange roads' too, never the goods
//    branch) beyond the platform end at the end trains turn back by (or the other end, or alongside
//    the platforms), clear of every track, platform, building, the plaza and water. Where it fits
//    nowhere within the station's ends, an end moves out to take it beyond everything else there,
//    off the plain running line (the turning end first). The trip train's tank engine needs none
//    (rule 9c; G rule 7).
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

type RailCapacityState = Pick<WorldState, 'routes' | 'railServices' | 'settlements'>;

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
