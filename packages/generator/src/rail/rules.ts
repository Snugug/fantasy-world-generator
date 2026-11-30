// The engineering, network and planning rules of the railway, as numbers.
import { detCos } from '../det-math.js';
import { tunnelCapMeters } from '../rail-economics.js';

/**
 * Codified civil-engineering alignment rules for mainland railways:
 * 1. Vertical alignment: a hard ruling gradient (3%) and a cost that rises steeply from 1.25%, with flange curve-grade compensation
 *    and summit-tunnel capping so lines thread valleys and pierce mountain passes.
 * 2. Political neutrality: zero border penalty (1.0x); capitals keep a 34° sector between lines.
 * 3. Track sharing & anti-parallel right-of-way: cheap running on existing track, a penalty on
 *    adjacent parallel corridors, and strict planarity. Tracks meet only at stations.
 * 4. Horizontal kinematics: edge-based turn-constrained A* banning countryside switchbacks,
 *    and dry-land-verified spline fairing (<= 12° per vertex).
 * 5. A station is a point on a line, not a corner. Open country lets the smoothed track cut a cell
 *    corner; a station fixes the track to a point, so the cells either side of it must lie within
 *    `maxStationDeflectionDeg` of a straight line. Every track at a station leaves along the
 *    station's one axis, so tracks that continue each other share a tangent there.
 */
export const RAILWAY_ENGINEERING_RULES = {
  /** Hard limit on a step of new track outside a summit tunnel, curve-compensated. */
  rulingGradient: 0.03,
  /** Grade starts to cost steeply from here, so a line goes round high ground where a way exists. */
  steepGradeOnset: 0.0125,
  /** Level metres of new track that one metre of rise or fall costs (cumulative climb). */
  climbCostMetersPerMeter: 75,
  curveGradeCompensationFactor: 0.85,
  maxPassElevMeters: 1650,
  maxBaseTunnelElevMeters: 2200,
  politicalBorderPenalty: 1.0,
  sharedTrackCostMultiplier: 0.035,
  parallelCorridorPenalty: 32.0,
  minCapitalDivergenceDeg: 34,
  minStationDivergenceDeg: 34,
  maxRunningDeflectionDeg: 96,
  /** New track through a station, and new track carrying on from a station's track, turns at most this much there... */
  maxStationDeflectionDeg: 60,
  /** ...except that a line may start from a station's track at up to the open-country limit when no station lets it start straighter. */
  maxStationStartDeflectionDeg: 96,
  stationCurveReferenceDeg: 40,
  /** Two stretches out of one station run to stations whose bearings from it differ by at least this. */
  sideBySideDeg: 30,
  maxRenderedVertexDeflectionDeg: 12,
  /**
   * A line may bridge water where the straight span between the land either side crosses at most
   * this much of it, km (owner, 2026-11-19: a short bridge over a bay's corner, not a climb over
   * the hills behind it). The longest railway bridges of the age were about 3 km (Tay, 1878); the
   * owner keeps it there (2026-11-27).
   */
  bridgeMaxWaterKm: 3,
  /** A kilometre of bridge costs this many kilometres of level line. */
  bridgeCostFactor: 4,
} as const;

export const DEG_TO_RAD = Math.PI / 180;

export const COS_MAX_RUNNING = detCos(RAILWAY_ENGINEERING_RULES.maxRunningDeflectionDeg * DEG_TO_RAD);

export const COS_MIN_CAPITAL_SECTOR = detCos(
  RAILWAY_ENGINEERING_RULES.minCapitalDivergenceDeg * DEG_TO_RAD,
);

export const COS_MIN_STATION_SECTOR = detCos(
  RAILWAY_ENGINEERING_RULES.minStationDivergenceDeg * DEG_TO_RAD,
);

export const COS_MAX_STATION = detCos(RAILWAY_ENGINEERING_RULES.maxStationDeflectionDeg * DEG_TO_RAD);

/** Limits tried in turn for new track that carries on from a station's existing track: straightest first. */
export const STATION_START_COS_TIERS = [
  COS_MAX_STATION,
  detCos(RAILWAY_ENGINEERING_RULES.maxStationStartDeflectionDeg * DEG_TO_RAD),
] as const;

export const COS_RELAXED_RUNNING = detCos(104 * DEG_TO_RAD);

/** Least a metre of new track costs in the search, as a share of its length (valley and station discounts together). */
export const NEW_TRACK_HEURISTIC_SCALE = 0.39;

/**
 * The same for a search for a line of its own (rail round 5): a weighted search, which promises
 * more than the least a metre can cost, so it settles far fewer states for a line very near the
 * cheapest; the planned lines are searched many times over as calls are added.
 */
export const NEW_ONLY_HEURISTIC_SCALE = 0.8;

export const COS_SIDE_BY_SIDE = detCos(RAILWAY_ENGINEERING_RULES.sideBySideDeg * DEG_TO_RAD);

/** Most a line may turn carrying straight on from another track at a station. */
const LINE_CARRY_ON_DEG = 45;

export const COS_LINE_CARRY_ON = detCos(LINE_CARRY_ON_DEG * DEG_TO_RAD);

/** How much longer than the branch it replaces a branch laid again may be (see the jogging branches). */
export const BRANCH_REATTACH_SHARE = 2;

/** Most a seat's rail journey to its capital over its own country's stations may be, times the straight line (see the home lines). */
export const HOME_DETOUR = 1.5;

/** The curve cost reaches at this turn through a station what it reaches at 60° in open country. */
export const STATION_CURVE_REFERENCE_RAD = RAILWAY_ENGINEERING_RULES.stationCurveReferenceDeg * DEG_TO_RAD;

/** Limits on the shape of a line, whatever planned it (rail rework and through-running rounds, design §10). */
export const RAIL_NETWORK_RULES = {
  /** A stretch of new track between two consecutive stations is at most this many times the straight distance between them. */
  maxStretchDetour: 1.4,
  /** New track does not run within two cells of other track that is more than this many cells away along the track, away from stations. */
  parallelApartCells: 6,
  /** No hook near a station: within this many cells of a station on new track ... */
  stationApproachCells: 5,
  /** ... the straight distance between two cells of the line is at least this share of the track between them. */
  minApproachChordToArc: 0.62,
} as const;

/**
 * How the mature railway is planned and in what order it is built (rail round 5, design §10).
 * Every distance is in real kilometres; mesh cells are 13 to 15 km apart on a 3,200 km map and
 * proportionally more on a wider one.
 */
export const RAIL_PLAN_RULES = {
  /** The network is planned as it will be in this railway age; `railMaturity` shows how far its build list has got. */
  planMaturity: 1,
  /** Rail a landmass has in that age, as a share of its paved road (the share at maturity 1). */
  matureShare: 1,
  /** Besides the capitals, provincial seats and port towns at least this large are the places trunks join. */
  majorPopulation: 20_000,
  /** A line calls at every seat, and every town at least this large, that lies within callKm of it. */
  callPopulation: 5_000,
  callKm: 30,
  /**
   * A line also calls at a major place (a capital, or a provincial seat or port town of
   * majorPopulation) within this many km of it: such a place sends four times the traffic of the
   * smallest calling town or more, and a railway turns aside for it (Thal, 38 km off the coast line,
   * owner review 2026-11-19).
   */
  majorCallKm: 60,
  /** callKm as planned on the line through cell centres: the drawn line cuts corners, so the plan keeps a margin. */
  callPlanKm: 34,
  /** In choosing the trunks, a way to or from a capital counts as this share of its cost (each capital end). */
  capitalTrunkFactor: 0.75,
  /** Most items of one line taken together where one alone would leave near stations far apart by rail. */
  groupItems: 4,
  /** Trunks beyond those that join every major place are laid while the landmass's rail stays within this share of its mature share. */
  optionalTrunkShare: 0.85,
  /** An extra trunk is laid only where the way by rail between its two places is over this many times its own estimated length. */
  extraTrunkDetour: 1.6,
  /** A capital with one trunk tries this many of the next places by build cost for its second. */
  secondTrunkTries: 3,
  /** A line also calls, where it can, at smaller places within callKm of it that lie this near either of its ends, km. */
  junctionCallKm: 80,
  /** ... and no nearer than this to it, km. */
  minSoftCallKm: 25,
  /** A trunk is searched within this many cells of the cheapest way between its two places at most. */
  maxBandCells: 10,
  /** Searches a corridor makes, calls added and dropped, before it is given up. */
  maxCorridorAttempts: 12,
  /** Villages a last-resort join of bordering capitals may pass without calling, and tries of each kind (see routeLine). */
  lastResortPassTries: 3,
  /** A major place's station is laid out along its trunks' bearings, sighted this far along each. */
  axisSightKm: 40,
  /** A line is laid until a landmass has its share of rail; one that would take it more than this share past it is left out. */
  capOvershoot: 0.1,
  /** A line not yet planned is ranked as if it ran this many times the straight distance. */
  estimateDetour: 1.15,
  /** A trunk that cannot run into one of its places joins that place's line at a station no farther from it than this share of the trunk, */
  attachNearShare: 0.5,
  /** priced at this much per metre of the detour the join makes (new track on the level costs about 1). */
  attachDetourWeight: 0.25,
  /** A branch may start at one of this many stations nearest the place it runs to. */
  attachStations: 6,
  /** A branch's search for where it starts keeps within this many times the steps over land to the nearest station it could start from, */
  attachAreaFactor: 1.6,
  /** and never within fewer steps than this of the place. */
  minAttachAreaSteps: 10,
  /** A search for where a branch starts is given up after settling this many states. */
  maxAttachStates: 150_000,
  /** A bulk exporter's line to the water may stand alone when it is no longer than this, km. */
  maxLoneBulkKm: 50,
  /** Two stations nearer than this, km, on one piece of network ... */
  neighbourKm: 150,
  /** ... are no more than this many times that apart by rail. */
  neighbourDetour: 2,
  /** Two stations nearer than this, km, on one piece of network ... */
  farKm: 220,
  /** ... are no more than this many times that apart by rail (lines that meet only far round read as a lattice). */
  farDetour: 3,
  /** No ring of the network is shorter than this, km of track. */
  minRingKm: 250,
  /** Pairs of stations, nearest first, tried for a line joining two pieces that hold the capitals of bordering polities. */
  joinTries: 8,
  /** Within this, km, of a station the track is at most densityLimit times what the stations there need (rail-shapes measure). */
  densityKm: 80,
  densityLimit: 1.5,
  /** A line may not end heading within this many degrees of a station under farKm ahead that is farDetour times that by rail. */
  stopShortConeDeg: 30,
  /**
   * The same check on the drawn network, where a flagged end gets a second try run on to the
   * station it points at: within this many degrees (the end the owner rejected in round 5, Suvara,
   * points 38° off Ornaia; rail-shapes stopShortConeDeg).
   */
  drawnStopShortConeDeg: 40,
  /** Candidate lines join line ends no farther apart than this, km. */
  maxLineKm: 400,
  /** Candidate lines planned in each round of the ranking before the round gives up. */
  plansPerRound: 3,
} as const;

/** Least maturity (0..1) whose tunnel cap admits a tunnel of `meters`; above 1 when none does. */
function maturityForTunnel(meters: number, tunneller: boolean): number {
  if (!(meters > 0) || tunnelCapMeters(0, tunneller) >= meters) return 0;
  if (tunnelCapMeters(1, tunneller) < meters) return 2;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (tunnelCapMeters(mid, tunneller) >= meters) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** How far a through station may sit from its town's centre, as a share of the town's radius. */
export const STATION_OFF_CENTRE_SHARE = 0.6;

/** How many cells out each track's way is read for the line through a station. */
export const STATION_SIGHT_CELLS = 2;

/** A spur's first step off its junction, and the town it led to. */
export interface SpurStep {
  end: number;
  he: number;
}

/** Most times the network is planned again for steps barred (each round bars at least one). */
export const MAX_GRADE_REPLANS = 6;

/** Most times the network is planned again for home lines that made a journey far round. */
export const MAX_HOME_REPLANS = 8;

/** How much longer than the stretch it replaces a stretch laid again to call at a seat may be (see the seat calls). */
export const SEAT_CALL_SHARE = 1.6;

/** The crowding limit the drawn network is read with: within this many km of a station (rail-shapes, owner fits). */
export const DENSITY_KM = 80;

/** …at most this many times the track its stations and their own tracks need. */
export const DENSITY_LIMIT = 1.5;
