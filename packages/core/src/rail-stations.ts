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
  /** Whether its trains stop here (a goods service through a station without a goods yard does not). */
  stops: boolean;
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
