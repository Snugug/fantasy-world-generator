// `StationCall`, `stationsAlongService`, `StationPlan`, `StationSite`, `MAX_GOODS_SIDINGS`, `NO_GOODS_TONNES_PER_DAY` and what goes with them.
import type { RailService } from '../world-state.js';
import type { RailServiceKind } from './rail-era-params.js';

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

export const DEFAULT_ENGINE_LENGTH_M = 15;
