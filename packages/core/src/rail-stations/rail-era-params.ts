// `RailServiceKind`, `RailEraParams`, `VICTORIAN_RAIL_PARAMS`.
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
