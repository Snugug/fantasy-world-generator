/**
 * A railway station laid out from the trains that use it (owner, 2026-11-25: "a rail station and its
 * surrounding lines [should] look and feel realistic"). Victorian British practice is the default.
 *
 * Research: reports/Railway station layout and freight.md (L) and reports/Train frequency and platform
 * need.md (T). What is built comes from `planStation` (core rail-stations.ts) and the era's geometry
 * in `RailEraParams`; nothing here is a fixed track count.
 *
 * Station coordinates: `s` along the axis (metres from the hub, the a end at negative s, the b end at
 * positive s) and `y` across it (positive to the left of the a→b direction). World point =
 * hub + s·u + y·l with u = (cos axis, sin axis) and l = (−sin axis, cos axis).
 *
 * Layout rules and their sources:
 * - Running lines: each end of the station takes the track of the stretch it meets (rule 13 of core
 *   rail-stations.ts, from rail-capacity.ts): double (one line a direction, left-hand running, so the
 *   a→b line is on +y) where a main-line service runs or a branch would need too many passing loops,
 *   single on a branch (Victorian main lines double, branches single; L "branch termini were single
 *   track"). A through station on a single line is its crossing place: its platform tracks (one a
 *   direction) are the passing loop, gathered into the one running line at each throat. Without
 *   stretch data an end is double. The running line(s) are centred on the axis at each throat end.
 * - Side platforms beside one platform track a direction at plain track spacing; island platforms
 *   between pairs of platform tracks at `islandPlatformTrackSpacingM` (L; plan rule 7). Platform edge
 *   offset from its track's centre = (track centres across the platform − platform width) / 2.
 * - Through tracks lie between the two directions' platform tracks (British fast lines in the middle,
 *   platform loops outside; L).
 * - Bays are dead-end platform tracks cut into the town-side platform at the end trains turn back at
 *   (L, "a service that terminates at a through station gets a bay"), reached from that throat only.
 * - Run-round loop beside the bay (released into it by a crossover near the buffers), beside the
 *   arrival face at a terminus, or a loop behind the far platform where only goods trains turn (T).
 * - Throats: plain track `platformToPointsM` beyond the platform ends, then a ladder of 1 in
 *   `stationTurnoutN` turnouts off the running line (outer tracks branch first; turnouts spaced N × track
 *   spacing so diverging tracks run one track spacing apart), then a crossover between the running
 *   lines on double track (L, throat; E: one crossover a throat). A diverging track's angle never
 *   exceeds 1 in N; the switch radius is 2·N² m (E: about 130 m for 1 in 8, 290 m for 1 in 12).
 * - Junctions just outside the throat, so one pair of running lines enters it (L): the overworld line
 *   (tiles/src/city-tile.ts) brings every line meeting one end onto the axis at the throat end, so
 *   nothing is drawn here beyond the throat ends.
 * - Directions: here u points from the a end to the b end; `transitHubs.railAxisRad` (site-context.ts)
 *   is the opposite, pointing to the a end, as tiles reads it. A terminus's throat is its a end, on the
 *   side the line comes in from; its b throat end is 0.
 * - Goods yard on the side away from the town beside the platforms, entered by reversing: a trailing
 *   lead off the outermost station track to a neck with a headshunt beyond, sidings fanning back
 *   alongside, in pairs with a cart road between, a goods shed straddling a siding, a loading bank and
 *   a cattle dock (L, "freight shares the running lines but leaves them backwards"; village yard: goods
 *   shed, loading bank, cattle dock). The yard side is the first (far side, then town side; b end, then
 *   a) whose whole yard is dry and off the regional roads.
 * - A separate goods station (plan rule 9: more sidings than a yard holds, or a port's quays away from
 *   the station) is a depot at the end of a freight branch (`planDepot`): a trailing lead off the
 *   outermost station track, then either one curve and a straight to the depot, or a reversal (the
 *   lead runs on to a reversing neck holding a goods train beyond the branch's points, and the branch
 *   trails back from it, L: "a reversal from an inner-city branch"); the depot's sidings fan back from
 *   its neck beside a headshunt holding the longest siding's rake and the engine, so wagons are set
 *   back into them (plan rule 9c). The depot is worked like a terminus (owner 2026-11-26): a run-round
 *   loop beside the branch's straight approach, each road holding the era's longest goods train, so
 *   trains arrive and leave engine first; and because the branch's turnout faces one way, the station
 *   has its own goods run-round loop (plan rule 6) beside the track the branch leaves, between the
 *   platform end and the turnout (the plain track at that end runs on past it). A dock branch's depot
 *   stands at the quays, on their side of any water (site-context.ts, plan rule 9d). The branch, loops
 *   and depot keep to dry land, off the plaza and the station, save that the branch's straight may
 *   cross one river on a bridge (`StationTrack.bridges`, at most `branchBridgeMaxSpanM`; never the sea
 *   or a lake); streets cross the branch at level crossings (or run along it, L: Weymouth harbour
 *   tramway) but are cut by the depot. Where no such branch exists the goods go to a yard
 *   (`goodsFallback` says why).
 * - Refuge loops (plan rule 11) beyond the throat at the end a direction leaves by, on that line's
 *   outer side, each as long as the era's longest goods train (`goodsTrainLengthFor`), joined at both
 *   ends by turnouts; the throat end moves out past them.
 * - The station building (plan rule 12) and its forecourt stand behind the platforms, on the town side
 *   where that is dry and clear (else the far side), along the platforms, clear of every track,
 *   platform, yard, branch and of water.
 * - Siting (site-context.ts) moves the hub along and across the line until the whole footprint is on
 *   dry land, with `STATION_BANK_CLEARANCE_M` kept from river banks.
 * - Services' tracks (`assignStationServices`, its rules 1–5): which platform, through or bay track
 *   each service uses each way, recorded on the tracks (`StationTrack.services`), and its way
 *   through the station on it (`servicePaths`), drawn beside its track at street zoom.
 */
import {
  goodsTrainLengthFor,
  headshuntLengthFor,
  tripTrainLengthFor,
  engineLengthFor,
  planStation,
  platformFaces,
  stationBuildingSize,
  stationsAlongService,
  VICTORIAN_RAIL_PARAMS,
  NO_GOODS_TONNES_PER_DAY,
  tripServiceIdFor,
  type RailEraParams,
  type RailService,
  type Settlement,
  type StationCall,
  type StationPlan,
  type StretchCapacity,
} from '@fantasy-maps/core';
import { SegmentClearanceGrid, type Pt } from './geom-helpers.js';

export type StationTrackRole =
  | 'running'
  | 'platform'
  | 'bay'
  | 'through'
  | 'run-round'
  | 'crossover'
  | 'junction'
  | 'goods-lead'
  | 'headshunt'
  | 'siding'
  | 'goods-branch'
  | 'refuge'
  /** The road from a station track to its engine turntable (rule 14). */
  | 'engine-road'
  /** The turntable's bridge (rule 14): the track across its pit. */
  | 'turntable';

export interface StationTrack {
  role: StationTrackRole;
  /** Local metres (world frame of the city). */
  pts: Pt[];
  /** Pieces of the track carried over a river on a bridge (a freight branch's crossing, rule 9d), each a straight [from, to] on `pts`. */
  bridges?: Pt[][];
  /**
   * The train services assigned to this track (`assignStationServices`), each with its direction of
   * travel along the axis; set on running, platform, through and bay tracks and on a goods branch.
   */
  services?: StationTrackService[];
}

/** A service using a station track, and which way along the axis it travels on it. */
export interface StationTrackService {
  serviceId: number;
  dir: 'aToB' | 'bToA';
}

/**
 * One service's way through the station on its assigned track, for drawing (`assignStationServices`):
 * world metres in its direction of travel, from the throat end it comes in by (`from`, null where it
 * starts inside the station: out of a bay, along a goods branch) to the one it leaves by (`to`, null
 * where it ends inside). It is drawn on the track it runs on, as one of the bands the services using
 * that track share across it: `bands` (one per point) gives its band and the band count there,
 * [k, n], from the left of travel. Along its own track that is its place among the services on the
 * track (by service id); at a throat end it is its place among the services on the running line it
 * comes in or leaves by there (by service id, as the open line beyond orders them), blended between
 * the two by `endWeights` (−1 at and near `from`, 0 along the track, +1 at and near `to`).
 */
export interface StationServicePath {
  serviceId: number;
  dir: 'aToB' | 'bToA';
  role: 'through' | 'in' | 'out' | 'branch';
  track: number;
  from: 'a' | 'b' | null;
  to: 'a' | 'b' | null;
  pts: Pt[];
  endWeights: number[];
  bands: Array<[number, number]>;
  /** Its band [k, n] along its own track, and at each throat end it meets (on the running line there; null where it has none). */
  trackBand: [number, number];
  /** A goods or trip train's move (role 'branch'): whether its engine leads (false: it pushes, shunting). */
  engineLeads?: boolean;
  endBands: { from: [number, number] | null; to: [number, number] | null };
}

export interface StationPlatformArea {
  ring: Pt[];
  /** Indexes into `tracks` of the tracks whose faces it serves. */
  tracks: number[];
  kind: 'side' | 'island' | 'concourse' | 'loading-bank' | 'cattle-dock' | 'turntable-pit';
}

/** A rectangle in station coordinates [s0, s1, y0, y1]. */
export type StationRect = [number, number, number, number];

/** The station building and its forecourt (rule 12 of core rail-stations.ts), in world metres. */
export interface StationBuilding {
  center: Pt;
  /** Angle whose local +y faces the town (away from the tracks), local −y the platforms. */
  angleRad: number;
  lengthM: number;
  depthM: number;
  forecourtDepthM: number;
  /** Platform faces the size was taken from. */
  faces: number;
  ring: Pt[];
  forecourt: Pt[];
  /** Point in front of the forecourt where the station approach starts. */
  approach: Pt;
}

export interface StationLayout {
  plan: StationPlan;
  calls: StationCall[];
  goodsTonnesPerDay: number;
  params: RailEraParams;
  hub: Pt;
  axisRad: number;
  /** Unit vectors along (a→b) and across (left of a→b) the axis. */
  u: Pt;
  l: Pt;
  /** +1 when the town lies on the +y side of the axis, −1 otherwise. */
  townSide: 1 | -1;
  terminus: boolean;
  /** Double track at both ends (a terminus: at its a end). */
  doubleTrack: boolean;
  /** Double running lines at each throat end (a terminus's b end mirrors its a end). */
  doubleTrackAt: { a: boolean; b: boolean };
  /** Metres out along the axis from the hub to each throat end (0: no throat at that end). */
  throatEndsM: { a: number; b: number };
  /** The end each stretch of track coming in to the station comes in by, by route id (a terminus: all a). */
  routeEnds: Record<number, 'a' | 'b'>;
  /** Platform zone end at each end (|s| of the outermost platform end). */
  platformEndsM: { a: number; b: number };
  tracks: StationTrack[];
  platforms: StationPlatformArea[];
  goodsShed: Pt[] | null;
  yardRoads: Pt[][];
  /** The station building and forecourt, clear of every track, platform and water; null if no dry site was found. */
  building: StationBuilding | null;
  /**
   * How the goods are laid out: 'yard' beside the platforms, 'depot' at the end of a freight branch,
   * or 'none'. A plan's separate goods station falls back to a yard (`goodsFallback` says why) only
   * where no dry branch to a depot exists.
   */
  goodsLayout: 'none' | 'yard' | 'depot';
  goodsFallback: string | null;
  /** Indexes into `tracks` of the freight branch and its depot's tracks (they lie beyond the throats, along the branch). */
  freightTracks: number[];
  /**
   * A depot station's exchange sidings (rule 9c of the plan): every track of the exchange yard (its
   * lead, headshunt and roads), and its roads alone, where the main-line goods train leaves and takes
   * the depot's wagons and the trip train meets them. Empty where the goods do not go to a depot.
   */
  exchangeTracks: number[];
  exchangeSidingTracks: number[];
  /** Why a depot station has no exchange sidings (its main-line goods trains then work the branch themselves), or null. */
  exchangeFallback: string | null;
  /** The engine turntable (rule 14 of core rail-stations.ts) where trains turn back: its centre, diameter and its road and bridge (indexes into `tracks`); null where none turn back. */
  turntable: { center: Pt; diameterM: number; tracks: number[] } | null;
  /** Why a station where trains turn back has no turntable, or null. */
  turntableFallback: string | null;
  /** Each service's way through the station on the track it is assigned (`assignStationServices`). */
  servicePaths: StationServicePath[];
  /** Set by site-context: whether the whole footprint (branch and building too) is on dry land, and how far the hub was moved to get there. */
  onDryLand?: boolean;
  movedM?: number;
  /** Everything the station occupies, in station coordinates (for the building's placement). */
  rects: StationRect[];
  /** Tracks, platforms and shed as segments with a half-width, for clearances. */
  footprint: SegmentClearanceGrid;
  /** The footprint less the freight branch line (streets cross it at level crossings). */
  streetCut: SegmentClearanceGrid;
  /**
   * What a street may not cross: the station building and its forecourt only. Every track, throat
   * and platform is crossed (owner 2026-11-25): over a road bridge, or on the level over a single
   * running line at a single-track end (street-networks.ts).
   */
  streetBlock: SegmentClearanceGrid;
  /** The platforms and goods shed: a street crossing them is always carried over on a bridge. */
  platformBlock: SegmentClearanceGrid;
  footprintSegs: Array<[number, number, number, number, number]>;
  /** The segments of `footprintSegs` carried over a river on a bridge (a freight branch's crossing): water beneath them is allowed. */
  bridgeSegs: Array<[number, number, number, number, number]>;
  /** The station proper (not the freight branch or depot): building, forecourt, tracks, platforms, yard. */
  coreSegs: Array<[number, number, number, number, number]>;
  /** The exchange sidings' segments (within `coreSegs`): laid where each site has room, so the hub search does not carry them from one site to the next. */
  exchangeSegs: Array<[number, number, number, number, number]>;
  bbox: [number, number, number, number];
  /** Extent in station coordinates [s0, s1, y0, y1] of everything in the footprint. */
  localBox: [number, number, number, number];
}

/** Half the width a track takes (sleepers ~2.7 m plus a shoulder of ballast), metres. E. */
export const TRACK_HALF_WIDTH_M = 2.0;
/** Ground kept between a river's bank and anything of the station (a towpath or embankment), metres. E. */
export const STATION_BANK_CLEARANCE_M = 6;
/** Width drawn for one station track (the sleeper length, 9 ft). S. */
export const STATION_TRACK_DRAW_WIDTH_M = 2.7;

/** Switch radius of a 1 in N turnout, metres (E: 2·N²). */
function switchRadius(n: number): number {
  return 2 * n * n;
}

/** Length of a diverging path that moves `delta` across with slope ≤ 1/N and switch radius R. */
export function divergeLength(delta: number, n: number): number {
  const r = switchRadius(n);
  const d = Math.abs(delta);
  if (d < 1e-6) return 0;
  if (d >= r / (n * n)) return n * d + r / n;
  return 2 * r * Math.sqrt(d / r);
}

/** Lateral offset (unsigned) x metres from the toe of that diverging path. */
export function divergeOffset(x: number, delta: number, n: number): number {
  const r = switchRadius(n);
  const d = Math.abs(delta);
  const total = divergeLength(d, n);
  if (x <= 0) return 0;
  if (x >= total) return d;
  if (d >= r / (n * n)) {
    const ramp = r / n;
    if (x <= ramp) return (x * x) / (2 * r);
    if (x <= total - ramp) return ramp / (2 * n) + (x - ramp) / n;
    const e = total - x;
    return d - (e * e) / (2 * r);
  }
  const half = total / 2;
  if (x <= half) return (x * x) / (2 * r);
  const e = total - x;
  return d - (e * e) / (2 * r);
}

/** Station-coordinate points of a diverging path from (s0, y0), moving `dirS` along s, ending at y0 + delta. */
function divergePts(s0: number, y0: number, dirS: number, delta: number, n: number): Array<[number, number]> {
  const total = divergeLength(delta, n);
  const out: Array<[number, number]> = [];
  if (total <= 0) return [[s0, y0]];
  const steps = Math.max(2, Math.ceil(total / 6));
  const sign = delta >= 0 ? 1 : -1;
  for (let i = 0; i <= steps; i++) {
    const x = (total * i) / steps;
    out.push([s0 + dirS * x, y0 + sign * divergeOffset(x, delta, n)]);
  }
  return out;
}

/** Turnout toes (distance out from the station zone edge) for a ladder of diverging tracks. */
function ladderToes(deltas: readonly number[], n: number, gap: number, start: number): number[] {
  const toes: number[] = [];
  let prev = start - gap;
  for (const d of deltas) {
    const toe = Math.max(divergeLength(d, n), prev + gap);
    toes.push(toe);
    prev = toe;
  }
  return toes;
}

/** Most sidings drawn at one yard or depot (beyond this a yard would be a marshalling yard). E. */
const MAX_DRAWN_SIDINGS = 12;

/** A freight branch and its depot, in station coordinates. */
interface DepotPlan {
  end: 'a' | 'b';
  /** The whole branch from its toe on the station track to the depot neck. */
  branch: Array<[number, number]>;
  /** Points of `branch` that are its lead off the station track. */
  leadPts: number;
  /** By a reversal: the lead off the station track running on to the reversing neck (the branch trails back from it). */
  neck: Array<[number, number]> | null;
  /** Depot neck, the direction along the depot (towards the headshunt) and across (towards the sidings). */
  J: [number, number];
  hd: [number, number];
  n: [number, number];
  hsLen: number;
  leadReach: number;
  /** The depot's run-round loop road beside the branch's approach (rule 9c), in station coordinates. */
  loop: Array<[number, number]>;
  /** Pieces of the branch over a river (rule 9d), [from, to] in station coordinates. */
  bridges: Array<[[number, number], [number, number]]>;
  /** The station's run-round loop for the branch (plan rule 6), beside the track the branch leaves, or null. */
  stationLoop: Array<[number, number]> | null;
}

/**
 * A circular arc of radius R from P (heading along s by `sE`) turning towards side `side` (of y),
 * until its heading points at T; null if T lies inside the circle or the turn would pass 200°.
 * Points every 5° or so.
 */
function arcTowards(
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
function endOf(bearingRad: number, axisRad: number): 'a' | 'b' {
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

interface Lane {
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

interface PlatformBox {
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

function layoutStationOnce(input: StationLayoutInput): StationLayout {
  const params = input.params ?? VICTORIAN_RAIL_PARAMS;
  const { settlement, hub, terminus } = input;
  const axisRad = input.axisRad;
  const u: Pt = [Math.cos(axisRad), Math.sin(axisRad)];
  const l: Pt = [-u[1], u[0]];
  const townSide: 1 | -1 = input.townNormal[0] * l[0] + input.townNormal[1] * l[1] >= 0 ? 1 : -1;
  const farSide = (-townSide) as 1 | -1;

  const goodsTonnesPerDay = stationGoodsTonnesPerDay(settlement);
  const calls = stationCalls(
    settlement,
    input.railServices,
    input.routeEnds,
    input.approaches,
    axisRad,
    terminus,
    goodsTonnesPerDay,
    params,
    input.mainLineServiceIds,
  );
  const isWater = input.isWater ?? input.isWet;
  // Rule 9b measures from the station to the quays; rule 11's refuge loops come from the stretches
  // out of the station, each for the direction leaving by the end that stretch comes in at (a
  // terminus is left by its a end, on the b→a line).
  const quayDistanceM = input.goodsTarget
    ? Math.hypot(input.goodsTarget[0] - hub[0], input.goodsTarget[1] - hub[1])
    : null;
  const refugeAsked = { aToB: 0, bToA: 0 };
  if (input.stretchCapacity) {
    const seen = new Set<string>();
    for (const ap of input.approaches) {
      const c = input.stretchCapacity(ap.routeId);
      if (!c || !(c.refugeLoopsAtEnds > 0)) continue;
      const dir: 'aToB' | 'bToA' = terminus ? 'bToA' : endOf(ap.bearingRad, axisRad) === 'b' ? 'aToB' : 'bToA';
      const key = `${ap.routeId}|${dir}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refugeAsked[dir] = Math.max(refugeAsked[dir], c.refugeLoopsAtEnds);
    }
  }
  const plan = planStation(calls, goodsTonnesPerDay, params, { quayDistanceM, refugeLoops: refugeAsked });

  const d = params.trackSpacingM;
  const N = params.stationTurnoutN;
  const L = plan.platformLengthM;
  const sideEdge = Math.max(0.5, (params.sidePlatformTrackSpacingM - params.sidePlatformWidthM) / 2);
  const sideW = params.sidePlatformWidthM;
  const islandSp = params.islandPlatformTrackSpacingM;
  const islandEdge = Math.max(0.5, (islandSp - params.islandPlatformWidthM) / 2);
  const ladderGap = N * d;

  const lanes: Lane[] = [];
  const boxes: PlatformBox[] = [];
  const halfL = L / 2;
  // Each throat end takes the track of the stretch(es) it meets (rule 13): double where any of them is
  // double, or where no stretch data says otherwise; a terminus is met at its a end only.
  const doubleAt = { a: true, b: true };
  if (input.stretchCapacity) {
    const seen = { a: false, b: false };
    const anyDouble = { a: false, b: false };
    for (const ap of input.approaches) {
      const c = input.stretchCapacity(ap.routeId);
      if (!c || c.singleTrack === undefined) continue;
      const end = terminus ? 'a' : endOf(ap.bearingRad, axisRad);
      seen[end] = true;
      if (!c.singleTrack) anyDouble[end] = true;
    }
    for (const end of ['a', 'b'] as const) if (seen[end]) doubleAt[end] = anyDouble[end];
    if (terminus) doubleAt.b = doubleAt.a;
  }
  const doubleTrack = doubleAt.a && doubleAt.b;

  /** Lays one direction's (or a terminus's) platform tracks outwards from `cursor` on side σ. */
  const layPlatformTracks = (
    count: number,
    sigma: 1 | -1,
    cursor: number,
    island: boolean,
    s0: number,
    s1: number,
    connA: boolean,
    connB: boolean,
    role: StationTrackRole,
    sidePlatformOutside: boolean,
  ): number => {
    let k = 0;
    while (k < count) {
      if (count - k >= 2 && island) {
        const i1 = lanes.push({ y: sigma * cursor, role, s0, s1, connA, connB }) - 1;
        const i2 = lanes.push({ y: sigma * (cursor + islandSp), role, s0, s1, connA, connB }) - 1;
        const ya = sigma * (cursor + islandEdge);
        const yb = sigma * (cursor + islandSp - islandEdge);
        boxes.push({ s0, s1, y0: Math.min(ya, yb), y1: Math.max(ya, yb), lanes: [i1, i2], kind: 'island' });
        cursor += islandSp;
        k += 2;
        if (k < count) cursor += d;
      } else {
        const i = lanes.push({ y: sigma * cursor, role, s0, s1, connA, connB }) - 1;
        if (sidePlatformOutside) {
          const ya = sigma * (cursor + sideEdge);
          const yb = sigma * (cursor + sideEdge + sideW);
          boxes.push({ s0, s1, y0: Math.min(ya, yb), y1: Math.max(ya, yb), lanes: [i], kind: 'side' });
        }
        k += 1;
        if (k < count) cursor += sidePlatformOutside ? sideEdge * 2 + sideW : d;
      }
    }
    return cursor;
  };

  // Buffer stops' s at a terminus, and the extents of the platform zone at each end.
  let platEndA = halfL;
  let platEndB = halfL;

  if (!terminus) {
    for (const sigma of [1, -1] as const) {
      const p = sigma > 0 ? plan.platformTracks.aToB : plan.platformTracks.bToA;
      let cursor = d / 2;
      if (p === 0) {
        // Every train here turns back (in bays): the running line passes the station without a platform.
        lanes.push({ y: sigma * cursor, role: 'running', s0: -halfL, s1: halfL, connA: true, connB: true });
        continue;
      }
      if (plan.throughTracks > 0) {
        for (let t = 0; t < plan.throughTracks; t++) {
          lanes.push({ y: sigma * cursor, role: 'through', s0: -halfL, s1: halfL, connA: true, connB: true });
          cursor += d;
        }
      }
      layPlatformTracks(p, sigma, cursor, plan.island, -halfL, halfL, true, true, 'platform', true);
    }
    // Bays on the town side at the end(s) trains turn back at.
    const bayEnds: Array<'a' | 'b'> = [];
    if (plan.bays.a > 0) bayEnds.push('a');
    if (plan.bays.b > 0) bayEnds.push('b');
    if (bayEnds.length > 0) {
      let outerTown = 0;
      let outerLane = -1;
      for (let i = 0; i < lanes.length; i++) {
        if (lanes[i]!.y * townSide > outerTown) {
          outerTown = lanes[i]!.y * townSide;
          outerLane = i;
        }
      }
      // Split the outer town-side side platform around the bay stretches so pieces do not overlap.
      const sideBoxIdx = boxes.findIndex((b) => b.kind === 'side' && b.lanes.includes(outerLane));
      const bayRange = (end: 'a' | 'b'): [number, number] =>
        end === 'a' ? [-halfL - 0.6 * L, -halfL + 0.4 * L] : [halfL - 0.4 * L, halfL + 0.6 * L];
      let maxBayLateral = outerTown;
      for (const end of bayEnds) {
        const n = end === 'a' ? plan.bays.a : plan.bays.b;
        const [b0, b1] = bayRange(end);
        let prevLane = outerLane;
        let prevY = outerTown;
        for (let k = 0; k < n; k++) {
          const y = outerTown + islandSp * (k + 1);
          const li = lanes.push({
            y: townSide * y,
            role: 'bay',
            s0: b0,
            s1: b1,
            connA: end === 'a',
            connB: end === 'b',
          }) - 1;
          const ya = townSide * (prevY + sideEdge);
          const yb = townSide * (y - sideEdge);
          boxes.push({
            s0: b0,
            s1: b1,
            y0: Math.min(ya, yb),
            y1: Math.max(ya, yb),
            lanes: [prevLane, li],
            kind: 'island',
          });
          prevLane = li;
          prevY = y;
          if (y > maxBayLateral) maxBayLateral = y;
        }
        if (end === 'a') platEndA = Math.max(platEndA, -b0);
        else platEndB = Math.max(platEndB, b1);
        if (plan.runRoundFor.turnback && k0RunRound(end)) {
          // Run-round loop beside the outermost bay, released into it near the buffers.
          const yLoop = prevY + d;
          lanes.push({
            y: townSide * yLoop,
            role: 'run-round',
            s0: b0,
            s1: b1,
            connA: end === 'a',
            connB: end === 'b',
            release: { toY: townSide * prevY, end: end === 'a' ? 'b' : 'a' },
          });
        }
      }
      if (sideBoxIdx >= 0) {
        const sb = boxes[sideBoxIdx]!;
        let s0 = sb.s0;
        let s1 = sb.s1;
        if (plan.bays.a > 0) s0 = Math.max(s0, bayRange('a')[1]);
        if (plan.bays.b > 0) s1 = Math.min(s1, bayRange('b')[0]);
        if (s1 - s0 > 2) {
          sb.s0 = s0;
          sb.s1 = s1;
        } else boxes.splice(sideBoxIdx, 1);
      }
      void maxBayLateral;
    } else if (plan.runRoundFor.turnback) {
      // Only goods trains turn here: a loop behind the far platform, joined at both throats.
      let outerFar = 0;
      for (const b of boxes) outerFar = Math.max(outerFar, b.y0 * farSide, b.y1 * farSide);
      for (const ln of lanes) outerFar = Math.max(outerFar, ln.y * farSide);
      lanes.push({
        y: farSide * (outerFar + sideEdge),
        role: 'run-round',
        s0: -halfL,
        s1: halfL,
        connA: true,
        connB: true,
      });
    }
  } else {
    // Terminus: every face a dead end at the b side, the throat at a.
    const faces = Math.max(
      1,
      plan.bays.a + plan.bays.b + Math.max(plan.platformTracks.aToB, plan.platformTracks.bToA),
    );
    const island = plan.island || faces >= 2;
    // Lay faces from the far side towards the town (σ = +1 here, mirrored after).
    layPlatformTracks(faces, 1, 0, island, -halfL, halfL, true, false, 'bay', true);
    // Run-round beside the far-most face (its far side is free of platform).
    if (plan.runRoundFor.turnback) {
      lanes.push({ y: -d, role: 'run-round', s0: -halfL, s1: halfL, connA: true, connB: false, release: { toY: 0, end: 'b' } });
    }
    // Shift so a middle face sits on a running line, then mirror to the town side.
    const faceLanes = lanes.filter((ln) => ln.role === 'bay').map((ln) => ln.y).sort((p, q) => p - q);
    const mid = faceLanes[Math.floor((faceLanes.length - 1) / 2)] ?? 0;
    const shift = (doubleAt.a ? d / 2 : 0) - mid;
    for (const ln of lanes) {
      ln.y = townSide * (ln.y + shift);
      if (ln.release) ln.release.toY = townSide * (ln.release.toY + shift);
    }
    for (const b of boxes) {
      const y0 = townSide * (b.y0 + shift);
      const y1 = townSide * (b.y1 + shift);
      b.y0 = Math.min(y0, y1);
      b.y1 = Math.max(y0, y1);
    }
    platEndB = halfL + 3;
    for (const ln of lanes) ln.s1 = halfL + 3;
    let yMin = Infinity;
    let yMax = -Infinity;
    for (const ln of lanes) {
      yMin = Math.min(yMin, ln.y - 1.5);
      yMax = Math.max(yMax, ln.y + 1.5);
    }
    for (const b of boxes) {
      yMin = Math.min(yMin, b.y0);
      yMax = Math.max(yMax, b.y1);
    }
    // Concourse across the buffer end.
    boxes.push({ s0: halfL + 4, s1: halfL + 14, y0: yMin, y1: yMax, lanes: [], kind: 'concourse' });
  }

  function k0RunRound(end: 'a' | 'b'): boolean {
    // One run-round loop, at the first bay end listed (a before b).
    return end === 'a' ? true : plan.bays.a === 0;
  }

  // ---- Throats: plain track beyond the platforms, then the turnouts.
  const goods = plan.goods;
  const P2P = params.platformToPointsM;
  // Plain track out to the points at each end; the end a freight branch leaves by runs on past the
  // station's run-round loop for the branch to the branch's turnout (set once the branch is planned).
  let zoneA = platEndA + P2P;
  let zoneB = terminus ? platEndB : platEndB + P2P;

  // ---- Running lines and throats.
  const runYsAt = (end: 'a' | 'b'): number[] => (doubleAt[end] ? [d / 2, -d / 2] : [0]);
  const tracksOut: StationTrack[] = [];
  const toWorld = (s: number, y: number): Pt => [hub[0] + u[0] * s + l[0] * y, hub[1] + u[1] * s + l[1] * y];
  const rects: StationRect[] = [];
  const addTrack = (role: StationTrackRole, local: Array<[number, number]>): number => {
    if (local.length < 2) return -1;
    let s0 = Infinity;
    let s1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const [s, y] of local) {
      if (s < s0) s0 = s;
      if (s > s1) s1 = s;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    // A curving freight branch's box would take in the ground inside its curve (the building was
    // pushed half a kilometre off): it is kept clear by its own line in the footprint instead.
    if (role !== 'goods-branch') rects.push([s0, s1, y0 - TRACK_HALF_WIDTH_M, y1 + TRACK_HALF_WIDTH_M]);
    return tracksOut.push({ role, pts: local.map(([s, y]) => toWorld(s, y)) }) - 1;
  };

  interface EndFan {
    /** Per lane index: its toe distance out from the zone edge, its running line y. */
    toe: Map<number, { toe: number; runY: number }>;
    /** Running line y → innermost toe (where it stops if no lane continues it). */
    innermost: Map<number, number>;
    /** Lane continuing each running line straight. */
    straight: Map<number, number>;
    fan: number;
  }
  const fanAt = (end: 'a' | 'b'): EndFan => {
    const res: EndFan = { toe: new Map(), innermost: new Map(), straight: new Map(), fan: 0 };
    const conn = lanes.map((ln, i) => ({ ln, i })).filter(({ ln }) => (end === 'a' ? ln.connA : ln.connB));
    const groups: Array<{ runY: number; dir: 1 | -1; members: Array<{ i: number; delta: number }> }> = [];
    const double = doubleAt[end];
    for (const ry of runYsAt(end)) {
      groups.push({ runY: ry, dir: 1, members: [] });
      groups.push({ runY: ry, dir: -1, members: [] });
    }
    for (const { ln, i } of conn) {
      let runY: number;
      if (double) runY = ln.y >= 0 ? d / 2 : -d / 2;
      else runY = 0;
      const delta = ln.y - runY;
      if (Math.abs(delta) < 0.05) {
        if (!res.straight.has(runY)) {
          res.straight.set(runY, i);
          continue;
        }
      }
      const dir: 1 | -1 = delta >= 0 ? 1 : -1;
      groups.find((g) => g.runY === runY && g.dir === dir)!.members.push({ i, delta: Math.abs(delta) < 0.05 ? 0.05 * dir : delta });
    }
    let stagger = 0;
    for (const g of groups) {
      if (g.members.length === 0) continue;
      g.members.sort((p, q) => Math.abs(p.delta) - Math.abs(q.delta));
      const toes = ladderToes(g.members.map((m) => Math.abs(m.delta)), N, ladderGap, stagger);
      stagger += ladderGap / 2;
      g.members.forEach((m, k) => {
        res.toe.set(m.i, { toe: toes[k]!, runY: g.runY });
        const cur = res.innermost.get(g.runY);
        if (cur === undefined || toes[k]! < cur) res.innermost.set(g.runY, toes[k]!);
        if (toes[k]! > res.fan) res.fan = toes[k]!;
      });
    }
    return res;
  };

  // ---- Goods placement (its lead and headshunt must lie inside the throat end at their end).
  const leadReach = { a: 0, b: 0 };
  /** The outermost track on `side` that runs out to `end` (a bay or loop ending short of it cannot carry a lead). */
  const outerOn = (side: 1 | -1, end?: 'a' | 'b'): { y: number; lane: number } => {
    let best = -Infinity;
    let lane = -1;
    for (let i = 0; i < lanes.length; i++) {
      const ln = lanes[i]!;
      if (end && !(end === 'a' ? ln.connA : ln.connB)) continue;
      const v = ln.y * side;
      if (v > best) {
        best = v;
        lane = i;
      }
    }
    return { y: best, lane };
  };
  const extentOn = (side: 1 | -1): number => {
    let e = 0;
    for (const ln of lanes) e = Math.max(e, (ln.y - TRACK_HALF_WIDTH_M) * side, (ln.y + TRACK_HALF_WIDTH_M) * side);
    for (const bx of boxes) e = Math.max(e, bx.y0 * side, bx.y1 * side);
    return e;
  };
  // Between pairs of sidings: a loading bank and a cart road (12 m).
  const roadW = 12;
  const sidingOffset = (j: number): number => j * d + Math.floor(j / 2) * roadW;
  const yardLen = Math.max(60, L);
  /** Whether a rectangle in station coordinates is on dry land (sampled every 12 m, edges and inside; the whole footprint is checked again once laid out). */
  const rectDry = (s0: number, s1: number, y0: number, y1: number, margin: number): boolean => {
    const ns = Math.max(1, Math.ceil(Math.abs(s1 - s0) / 12));
    const ny = Math.max(1, Math.ceil(Math.abs(y1 - y0) / 12));
    for (let i = 0; i <= ns; i++) {
      for (let j = 0; j <= ny; j++) {
        const p = toWorld(s0 + ((s1 - s0) * i) / ns, y0 + ((y1 - y0) * j) / ny);
        if (isWater(p[0], p[1], margin)) return false;
      }
    }
    return true;
  };

  // A separate goods station: a freight branch from the station to a depot (rule 9 of the plan).
  let goodsLayout: 'none' | 'yard' | 'depot' = goods.kind === 'none' ? 'none' : goods.kind === 'yard' ? 'yard' : 'depot';
  let goodsFallback: string | null = null;
  const sidings = Math.min(goods.sidings, MAX_DRAWN_SIDINGS);
  // Run-round loops for goods trains (plan rules 6 and 9c): each road holds the era's longest goods
  // train between the ramps of the loop's two turnouts (each moving one track spacing across).
  const goodsTrainM = goodsTrainLengthFor(params);
  const loopRampM = divergeLength(d, N);
  const loopLenM = goodsTrainM + 2 * loopRampM;
  // The station's run-round for the branch (plan rule 6) must not lengthen the station (owner
  // 2026-11-26: a 1.4 km throat could not be drawn into the main line). A through station has a
  // platform track each way joined to the running line(s) at both throats (over the crossovers where
  // double), and a terminus its run-round lane: an engine runs round its train on them, so no loop is
  // laid for the branch.
  const stationLoopExtAt = (_end: 'a' | 'b'): number => 0;
  // How far out each throat ends as the station's own tracks lay it, before any goods lead: a
  // reversing neck must fit inside it (it may not lengthen the station either).
  const naturalThroat = (end: 'a' | 'b'): number =>
    (end === 'a' ? zoneA : zoneB) + fanAt(end).fan + (doubleAt[end] ? 6 + divergeLength(d, N) : 0) + 6;
  // The depot's sidings: siding 0 with the branch alongside is its run-round loop, which holds the
  // trip train with room for the engine to get past it at each end (rule 9c; G rule 15: "trip × 6.4
  // m + 2 × 20 m", the 20 m an engine and its margin here), past the 4 m to the loop's points.
  const tripTrainM = tripTrainLengthFor(params);
  const depotFanLen = (() => {
    const deltas: number[] = [];
    for (let j = 1; j < sidings; j++) deltas.push(sidingOffset(j));
    const toes = ladderToes(deltas, N, ladderGap, 0);
    return toes.length ? toes[toes.length - 1]! : 0;
  })();
  const engineRoomM = engineLengthFor(params) + params.platformMarginM;
  const depotYardLen = Math.max(yardLen, tripTrainM + 2 * engineRoomM + 4 - depotFanLen - 2);
  const depot = goodsLayout === 'depot' ? planDepot() : null;
  if (goodsLayout === 'depot' && !depot) {
    goodsLayout = 'yard';
    goodsFallback =
      goods.separateReason === 'dock'
        ? 'no branch on dry land (bar one river bridge) clear of the plaza reaches the quays'
        : 'no branch on dry land (bar one river bridge) clear of the plaza reaches the commercial side';
  }
  if (depot) {
    leadReach[depot.end] = depot.leadReach;
    if (depot.stationLoop) {
      // The plain track at the branch's end runs on past the loop to the branch's turnout.
      const pe = depot.end === 'a' ? platEndA : platEndB;
      const ext = stationLoopExtAt(depot.end);
      if (depot.end === 'a') zoneA = Math.max(zoneA, pe + 8 + ext + 8);
      else zoneB = Math.max(zoneB, pe + 8 + ext + 8);
    }
  }
  const yardWidth = sidingOffset(Math.max(0, sidings - 1)) + 14;

  /**
   * The freight branch and its depot (rules 9a–9d): a trailing lead off the outermost station track at
   * the end nearer the target (as a yard lead: trains pass it and set back), 12 m on along the line, a
   * curve of radius R away from the line towards the target, and a straight to the depot. Where the
   * plan gives the station a run-round loop for the branch (rule 6), the lead leaves beyond it. Along
   * the straight, just short of the depot, a run-round loop beside the branch (on the side away from
   * the sidings) holds a goods train on each road, so trains arrive and leave engine first. The
   * depot's neck line is reached by an S off the branch; a headshunt as long as the longest siding,
   * the wagons for the longest loading platform and the margin (`headshuntLengthFor`) runs on beyond the neck and the sidings fan back
   * alongside the branch, so wagons are set back into them (L, reversing at every size). By a
   * reversal, the branch trails back off the outermost running track at the throat; trains draw
   * forward clear of its points on the running line and set back onto it (no neck track: the
   * station is no longer for it). Targets: the dry points at the quays for a dock branch (on the
   * quays' side of any water, site-context.ts), the commercial side for an overflowing yard. Ends
   * (nearer first), a curve radius of 200 m (E: Victorian goods and dock lines) and the depot's side
   * are tried in order, the depot's neck at the target or set back until its headshunt ends there;
   * the first branch and depot on dry land, clear of the plaza and of the station, is taken. The straight alone may cross water, and only a river, once, on a bridge of at
   * most `branchBridgeMaxSpanM` clear of the loop (rule 9d: never the sea or a lake; curves, loops,
   * the depot and its headshunt stay on dry land). Null when none is.
   */
  function planDepot(): DepotPlan | null {
    const targets: Pt[] =
      goods.separateReason === 'dock'
        ? [...(typeof input.depotTargets === "function" ? input.depotTargets() : (input.depotTargets ?? []))]
        : input.commercialTarget
          ? [input.commercialTarget]
          : [];
    const keep = input.keepClear;
    const isOpen = input.isOpenWater ?? ((x: number, y: number): boolean => isWater(x, y, 0));
    const D = 2 * d;
    const XD = divergeLength(D, N);
    const fanDeltas: number[] = [];
    for (let j = 1; j < sidings; j++) fanDeltas.push(sidingOffset(j));
    const fanToes = ladderToes(fanDeltas, N, ladderGap, 0);
    const fanLen = fanToes.length ? fanToes[fanToes.length - 1]! : 0;
    // Siding 0, the longest, runs from the neck back past the fan to the buffers (layYard).
    const longestSidingM = fanLen + 2 + depotYardLen;
    const depotBack = longestSidingM + 8;
    const depotWide = sidingOffset(Math.max(0, sidings - 1)) + sideEdge + 6 + 4.5 + 4;
    // The longest loading platform the depot lays (layYard): its loading bank (from 14 m inside the
    // buffers to the goods shed or 30 m on) or its cattle dock (11 m).
    const shedLenM = Math.min(30, depotYardLen * 0.45);
    const bankM = goods.shed ? depotYardLen - 21 - shedLenM : Math.min(30, depotYardLen * 0.4);
    const hsLen = headshuntLengthFor(Math.max(bankM, goods.cattleDock ? 11 : 0), params);
    // The depot's loop in the depot frame (a along the branch towards the neck, c across): its depot
    // end 6 m short of the S up to the neck, a goods train's length and two ramps long.
    // The depot's run-round (rule 9c): a goods train working to the depot is set into one of its
    // sidings, so it is no longer than the longest siding; siding 0 (the longest, from the neck back
    // to its buffers) is joined again to the branch at its far end, so siding and branch alongside
    // make a loop that holds such a train: the engine runs round it beside the depot, with no loop on
    // the approach (owner 2026-11-26: a train-long loop on the approach sent Tirilmar's branch round
    // the town). The branch runs straight alongside the depot from that connection to the neck.
    const loopS = -longestSidingM + 4 - XD - 2;
    const minStraight = -loopS + 6;
    const maxSpan = params.branchBridgeMaxSpanM;
    const throatGuess = Math.max(platEndA, platEndB) + P2P + 120 + Math.max(stationLoopExtAt('a'), stationLoopExtAt('b'));
    // Ways off the station, in order: straight off the lead with a turn of at most 100°; by a reversal
    // (the branch trails back off the running line alongside the station,
    // L: "a reversal from an inner-city branch", Dallam branch: trains "had no option but to set back");
    // straight off the lead with any turn up to 200°.
    const modes: Array<{ reverse: boolean; maxTurn: number }> = [
      { reverse: false, maxTurn: 100 },
      { reverse: true, maxTurn: 200 },
      { reverse: false, maxTurn: 200 },
    ];
    // The simplest way off the station to any of the targets first (a nearer quay by a loop round the
    // town is no better than a farther one by one curve).
    for (const mode of modes) {
    for (const T of targets) {
      const dx = T[0] - hub[0];
      const dy = T[1] - hub[1];
      // A branch keeps near the straight line to its target (one curve and a straight, or a reversal
      // alongside the station first): a target that line crosses the sea or a lake to (tested every
      // 25 m) is across a bay from the station and is not tried (a river is bridged).
      const steps = Math.ceil(Math.hypot(dx, dy) / 25);
      let crosses = false;
      for (let k = 1; k < steps && !crosses; k++) crosses = isOpen(hub[0] + (dx * k) / steps, hub[1] + (dy * k) / steps);
      if (crosses) continue;
      const ts = dx * u[0] + dy * u[1];
      const ty = dx * l[0] + dy * l[1];
      const sideT: 1 | -1 = ty >= 0 ? 1 : -1;
      const prefEnd: 'a' | 'b' = terminus ? 'a' : ts >= 0 ? 'b' : 'a';
      const endsTry: Array<'a' | 'b'> = terminus ? ['a'] : [prefEnd, prefEnd === 'a' ? 'b' : 'a'];
      const extSide = extentOn(sideT);
      const extOther = extentOn((-sideT) as 1 | -1);
      const onStation = (ps: number, py: number): boolean =>
        Math.abs(ps) < throatGuess && py * sideT < extSide + 4 && -py * sideT < extOther + 4;
      const check = (ps: number, py: number, r: number, offStation: boolean): boolean => {
        if (offStation && onStation(ps, py)) return false;
        const w = toWorld(ps, py);
        if (keep && keep(w[0], w[1], r)) return false;
        if (isWater(w[0], w[1], r)) return false;
        return true;
      };
      {
        for (const end of endsTry) {
          const sE = end === 'a' ? -1 : 1;
          const platEnd = end === 'a' ? platEndA : platEndB;
          const stationLoopExt = stationLoopExtAt(end);
          const outer = outerOn(sideT, end);
          if (outer.lane < 0) continue;
          const yBranch = extSide + 8;
          const dc = yBranch - outer.y;
          const lc = divergeLength(dc, N);
          const sToe = sE * (platEnd + 8 + stationLoopExt);
          const lead = divergePts(sToe, sideT * outer.y, sE, sideT * dc, N);
          let start: [number, number];
          let startHeading: number;
          let head: Array<[number, number]>;
          let neck: Array<[number, number]> | null = null;
          let reach: number;
          if (!mode.reverse) {
            start = [sToe + sE * (lc + 12), sideT * yBranch];
            startHeading = sE;
            head = [start];
            reach = platEnd + 8 + stationLoopExt + lc + 12;
          } else {
            // By a reversal (L: "a reversal from an inner-city branch"; trailing connections, trains
            // "set back"): the branch trails off the outermost running track at the throat, heading back
            // alongside the station; a goods train draws forward clear of its points on the running line
            // itself, as any train standing at the station does, and sets back onto it. No neck track is
            // laid, so the station is no longer for it (owner 2026-11-26).
            // Its points on the plain running line of that side, between the fan and the crossover.
            const runY = doubleAt[end] ? d / 2 : 0;
            const sBranchToe = sE * ((end === 'a' ? zoneA : zoneB) + fanAt(end).fan + 3);
            head = divergePts(sBranchToe, sideT * runY, -sE, sideT * (yBranch + D - runY), N);
            start = head[head.length - 1]!;
            startHeading = -sE;
            reach = Math.abs(sBranchToe) + 4;
          }
          for (const R of [200]) {
            const arc = arcTowards(start, startHeading, sideT, R, [ts, ty], mode.maxTurn);
            if (!arc) continue;
            const arcEnd = arc[arc.length - 1]!;
            const straightLen = Math.hypot(ts - arcEnd[0], ty - arcEnd[1]);
            if (straightLen < minStraight) continue;
            const hd: [number, number] = [(ts - arcEnd[0]) / straightLen, (ty - arcEnd[1]) / straightLen];
            // The lead's end (or the reversal's S) and the curve: on dry land, off the plaza and the station.
            const curve: Array<[number, number]> = [...head, ...arc.slice(1)];
            const firstFree = head.length; // the reversal's S may pass close to the neck
            let ok = true;
            for (let i = 0; i + 1 < curve.length && ok; i++) {
              const p0 = curve[i]!;
              const p1 = curve[i + 1]!;
              const k = Math.max(1, Math.ceil(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) / 8));
              for (let q = 0; q <= k && ok; q++) {
                if (!check(p0[0] + ((p1[0] - p0[0]) * q) / k, p0[1] + ((p1[1] - p0[1]) * q) / k, 3, i >= firstFree)) ok = false;
              }
            }
            if (!ok) continue;
            // The straight, sampled every 4 m or so from the curve's end (a = −straightLen) to the target
            // (a = 0): ground the branch may not cross (the station, the plaza, the sea or a lake) and river.
            const atS = (aa: number): [number, number] => [ts + hd[0] * aa, ty + hd[1] * aa];
            const kS = Math.max(1, Math.ceil(straightLen / 4));
            const stepS = straightLen / kS;
            const sampleBad: boolean[] = [];
            const sampleWet: boolean[] = [];
            for (let q = 0; q <= kS; q++) {
              const [ps, py] = atS(-straightLen + q * stepS);
              const w = toWorld(ps, py);
              sampleBad.push(onStation(ps, py) || (keep !== undefined && keep(w[0], w[1], 3)) || isOpen(w[0], w[1]));
              sampleWet.push(isWater(w[0], w[1], 3));
            }
            // The depot stands with its neck at the target, or set back along the branch until its
            // headshunt ends at the target (the quays' edge beyond): `shift` metres back from it.
            for (const shift of [0, hsLen]) {
              if (straightLen - shift < minStraight) continue;
              // Dry up to the loop's outer turnout, or over one river on a bridge that ends short of it.
              const qEnd = Math.floor((straightLen - shift + loopS) / stepS);
              let span: [number, number] | null = null;
              let spans = 0;
              let wetPrev = false;
              let ok2 = true;
              for (let q = 0; q <= qEnd; q++) {
                if (sampleBad[q]) {
                  ok2 = false;
                  break;
                }
                const aa = -straightLen + q * stepS;
                const wet = sampleWet[q]!;
                if (wet && !wetPrev) {
                  spans++;
                  span = [aa, aa];
                }
                if (wet) span![1] = aa;
                wetPrev = wet;
              }
              // A bridge ends on dry land before the loop, and spans no more than the era allows.
              // The bridge runs 4 m onto the ground at each end (its abutments).
              if (!ok2 || spans > 1 || wetPrev || (span && span[1] - span[0] + 8 > maxSpan)) continue;
              const bridge: Array<[[number, number], [number, number]]> = span
                ? [[atS(Math.max(-straightLen, span[0] - 4)), atS(Math.min(loopS - shift - 4, span[1] + 4))]]
                : [];
              const T0 = atS(-shift);
              for (const depSide of [1, -1] as const) {
                // Depot frame in station coordinates: neck J, along hd, across n (sidings on +n). The branch
                // runs at −D from the neck line, through the depot's point T0, and joins it by an S ending at J.
                const n: [number, number] = [-hd[1] * depSide, hd[0] * depSide];
                const J: [number, number] = [T0[0] + n[0] * D, T0[1] + n[1] * D];
                const at = (aa: number, cc: number): [number, number] => [J[0] + hd[0] * aa + n[0] * cc, J[1] + hd[1] * aa + n[1] * cc];
                const sPts = divergePts(-XD, -D, 1, D, N).map(([aa, cc]) => at(aa, cc));
                // The connection closing the loop: off siding 0 just inside its buffers, heading away from
                // the neck, across to the branch (c = −D) beyond the depot.
                const loopAc: Array<[number, number]> = divergePts(-longestSidingM + 4, 0, -1, -D, N);
                const loop = loopAc.map(([aa, cc]) => at(aa, cc));
                let fine = true;
                for (const pts of [sPts, loop]) {
                  for (let i = 0; i + 1 < pts.length && fine; i++) {
                    const p0 = pts[i]!;
                    const p1 = pts[i + 1]!;
                    const k = Math.max(1, Math.ceil(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) / 8));
                    for (let q = 0; q <= k && fine; q++) {
                      if (!check(p0[0] + ((p1[0] - p0[0]) * q) / k, p0[1] + ((p1[1] - p0[1]) * q) / k, 3, true)) fine = false;
                    }
                  }
                }
                // The depot: from the headshunt end back past the buffers, across the sidings and roads.
                // Every 8 m or so, ending exactly at the headshunt's end.
                const stepsA = Math.max(1, Math.ceil((hsLen + depotBack) / 8));
                for (let q = 0; q <= stepsA && fine; q++) {
                  const aa = -depotBack + ((hsLen + depotBack) * q) / stepsA;
                  for (let cc = -2; cc <= depotWide + 0.01 && fine; cc += 6) {
                    const [ps, py] = at(aa, cc);
                    if (!check(ps, py, 2, true)) fine = false;
                  }
                }
                if (!fine) continue;
                // The straight, with the bridge's ends and the loop's turnouts on it.
                const straight: Array<[number, number]> = [];
                for (const [p, q] of bridge) straight.push(p, q);
                straight.push(atS(loopS + 2 - shift));
                const tail: Array<[number, number]> = [...curve, ...straight, ...sPts];
                const branch: Array<[number, number]> = mode.reverse ? tail : [...lead, ...tail];
                let stationLoop: Array<[number, number]> | null = null;
                if (stationLoopExt > 0) {
                  // The station's loop for the branch (rule 6), outside the track the lead leaves.
                  const s0 = sE * (platEnd + 8);
                  const s1 = sE * (platEnd + 8 + loopLenM);
                  stationLoop = [
                    ...divergePts(s0, sideT * outer.y, sE, sideT * d, N),
                    ...divergePts(s1, sideT * outer.y, -sE, sideT * d, N).reverse(),
                  ];
                }
                return {
                  end,
                  branch,
                  neck,
                  leadPts: mode.reverse ? 0 : lead.length,
                  J,
                  hd,
                  n,
                  hsLen,
                  leadReach: reach,
                  loop,
                  bridges: bridge,
                  stationLoop,
                };
              }
            }
          }
        }
      }
    }
    }
    return null;
  }
  let yardChoice: {
    side: 1 | -1;
    end: 'a' | 'b';
    sE: number;
    platEnd: number;
    yOuter: number;
    yNeck: number;
    dc: number;
    lc: number;
  } | null = null;
  if (goodsLayout === 'yard') {
    // Try the far side at each end, then the town side: the first whose yard is dry and off the roads.
    const endsTry: Array<'a' | 'b'> = terminus ? ['a'] : ['b', 'a'];
    const options: Array<{ side: 1 | -1; end: 'a' | 'b' }> = [];
    for (const side of [farSide, townSide]) for (const end of endsTry) options.push({ side, end });
    let chosen = options[0]!;
    for (const opt of options) {
      const base = extentOn(opt.side) + 6;
      const sE = opt.end === 'a' ? -1 : 1;
      const sMid = sE * ((opt.end === 'a' ? platEndA : platEndB) - yardLen / 2);
      const yMid = opt.side * (base + yardWidth / 2);
      let wet = false;
      for (const [ss, yy] of [
        [sMid, yMid],
        [sMid - yardLen / 2, yMid],
        [sMid + yardLen / 2, yMid],
        [sMid, opt.side * (base + yardWidth)],
      ] as const) {
        const p = toWorld(ss, yy);
        if (input.isWet(p[0], p[1], 4)) wet = true;
      }
      if (!wet) {
        // The whole yard, from its headshunt to the buffers, on dry land.
        const pe = opt.end === 'a' ? platEndA : platEndB;
        const sFar = sE * (pe + 8 + 110);
        const sBack = sE * (pe - yardLen - 30);
        wet = !rectDry(Math.min(sFar, sBack), Math.max(sFar, sBack), opt.side * base, opt.side * (base + yardWidth), 2);
      }
      if (!wet) {
        chosen = opt;
        break;
      }
    }
    const side = chosen.side;
    const sE = chosen.end === 'a' ? -1 : 1;
    const platEnd = chosen.end === 'a' ? platEndA : platEndB;
    const outer = outerOn(side, chosen.end);
    const yOuter = outer.y; // a positive distance on `side`
    const yNeck = extentOn(side) + 6;
    const dc = yNeck - yOuter;
    const lc = divergeLength(dc, N);
    yardChoice = { side, end: chosen.end, sE, platEnd, yOuter, yNeck, dc, lc };
    // The lead and a headshunt of at least 30 m lie inside the throat end.
    leadReach[chosen.end] = platEnd + 8 + lc + 34;
  }

  // Exchange sidings (rule 9c of the plan; G = reports/Steam goods working and engine turning.md): at a
  // station whose goods go to a depot, the main-line goods train sets the depot's wagons down and
  // takes the depot's wagons up on sidings here (G rule 1), entered by a trailing lead (G rule 12),
  // and a trip train works them to and from the depot (G rule 2). They are a yard laid as rule 9a's
  // beside the platforms (so the station is no longer for them), with `exchangeSidings` roads each
  // holding a trip train (G rule 13) and nothing loaded there. The far side first, then the town side,
  // at each end: the first on dry land and clear of the depot's branch.
  let exchangeChoice: (NonNullable<typeof yardChoice> & { sToe: number; outward: boolean }) | null = null;
  let exchangeFallback: string | null = null;
  const exchangeN = Math.max(1, Math.round(params.exchangeSidings));
  const exchangeLenM = tripTrainM;
  if (goodsLayout === 'depot' && depot) {
    const exFan = (() => {
      const deltas: number[] = [];
      for (let j = 1; j < exchangeN; j++) deltas.push(sidingOffset(j));
      const toes = ladderToes(deltas, N, ladderGap, 0);
      return toes.length ? toes[toes.length - 1]! : 0;
    })();
    const exWidth = sidingOffset(exchangeN - 1);
    // The depot's tracks at the station end, sampled every 4 m (station coordinates).
    const branchPts: Array<[number, number]> = [];
    for (const line of [depot.branch, depot.neck ?? [], depot.stationLoop ?? []]) {
      for (let i = 0; i + 1 < line.length; i++) {
        const p0 = line[i]!;
        const p1 = line[i + 1]!;
        const k = Math.max(1, Math.ceil(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) / 4));
        for (let q = 0; q <= k; q++) branchPts.push([p0[0] + ((p1[0] - p0[0]) * q) / k, p0[1] + ((p1[1] - p0[1]) * q) / k]);
      }
    }
    // Two ways to lay them, in order: beyond the platform end on either side, inside the station's
    // ends as its own tracks lay them (clear of the building, which stands along the platforms); then
    // alongside the platforms on the far side (never on the town side, between the platforms and the
    // building, where passengers would cross them).
    const endsTry: Array<'a' | 'b'> = terminus ? ['a'] : ['b', 'a'];
    // Last, beyond the platform end with the station's end moved out to take them where nothing else
    // fits (owner 2026-11-26, "a is fine": a depot no train can work is worse than a longer station).
    for (const [outward, lengthen] of [[true, false], [false, false], ...(input.plain ? [] : [[true, true] as const])] as const) {
    for (const side of [farSide, townSide] as const) {
      if (!outward && side !== farSide) continue;
      // Alongside the platforms on the far side only where the building can stand on the town side.
      if (!outward) {
        const sz = stationBuildingSize(platformFaces(plan, terminus), L, params, input.tier ?? settlement.administrativeTier ?? 'none');
        const yIn = extentOn(townSide) + 3;
        const yOut = yIn + sz.depthM + sz.forecourtDepthM;
        if (!rectDry(-sz.lengthM / 2, sz.lengthM / 2, Math.min(townSide * yIn, townSide * yOut), Math.max(townSide * yIn, townSide * yOut), 1)) continue;
      }
      for (const end of endsTry) {
        if (exchangeChoice) break;
        const sE = end === 'a' ? -1 : 1;
        const platEnd = end === 'a' ? platEndA : platEndB;
        const outer = outerOn(side, end);
        if (outer.lane < 0) continue;
        const fanHere = fanAt(end);
        const ownToe = fanHere.toe.get(outer.lane);
        const zoneHere = end === 'a' ? zoneA : zoneB;
        /** The outermost track's y (as a positive distance on `side`) at |s|: it may curve in to its running line in the fan. */
        const outerYAt = (sAbs: number): number => {
          if (!ownToe) return outer.y;
          const curve = divergePts(zoneHere + ownToe.toe, ownToe.runY, -1, side * outer.y - ownToe.runY, N);
          if (sAbs <= curve[curve.length - 1]![0]) return outer.y;
          for (let i = 0; i + 1 < curve.length; i++) {
            const [s0, y0] = curve[i + 1]!;
            const [s1, y1] = curve[i]!;
            if (sAbs >= s0 && sAbs <= s1) return (y0 + ((y1 - y0) * (sAbs - s0)) / Math.max(1e-9, s1 - s0)) * side;
          }
          return ownToe.runY * side;
        };
        let sToeAbs = -1;
        let yToe = 0;
        let lengthenTo = 0;
        let yNeck: number;
        let sBufAbs: number;
        if (!outward) {
          // Alongside the platforms: the roads clear the outermost platform's edge as a platform track
          // does (sideEdge). The lead's toe on the outermost track beyond the platform end, before that
          // track's own turnout in the fan, its heel (the neck) in towards the platforms: a train leaving
          // by this end passes it, stops on its running line clear of it and sets back into the roads
          // (G rule 12), so no headshunt is laid and the throat is no longer for it (owner 2026-11-26).
          yNeck = extentOn(side) + Math.max(sideEdge, 1.5) + 0.5;
          const lastS = ownToe ? zoneHere + ownToe.toe - 4 : naturalThroat(end) - 4;
          // The toe as far in as the S across to the neck allows (the neck 8 m past the platform end).
          for (let sa = platEnd + 8 + divergeLength(yNeck - outer.y, N); sa <= lastS + 1e-9; sa += 2) {
            const y = outerYAt(sa);
            if (platEnd + 8 + divergeLength(yNeck - y, N) <= sa + 1e-9) {
              sToeAbs = sa;
              yToe = y;
              break;
            }
          }
          if (sToeAbs < 0) continue;
          sBufAbs = sToeAbs - divergeLength(yNeck - yToe, N) - exFan - 2 - exchangeLenM;
        } else {
          // Beyond the platform end: the toe 8 m past it on the outermost track, the lead heading out to
          // the neck a track spacing outside it, the roads on out to their buffers short of the throat's
          // end: a train coming in by this end passes the lead, stops at the platform and sets back into
          // the roads (G rule 12).
          sToeAbs = platEnd + 8;
          yToe = outerYAt(sToeAbs);
          yNeck = yToe + d;
          sBufAbs = sToeAbs + divergeLength(yNeck - yToe, N) + exFan + 2 + exchangeLenM;
          // The station's end as it is laid without them: its throat, and beyond it any refuge loops
          // (plan rule 11) on the other side of the running lines, beside which the roads may run.
          const refugeK = end === 'a' ? (doubleAt.a ? plan.refugeLoops.bToA : 0) : doubleAt.b && !terminus ? plan.refugeLoops.aToB : 0;
          const refugeSide = end === 'a' ? -1 : 1;
          const refugeExtM = refugeK > 0 && side !== refugeSide ? 6 + goodsTrainLengthFor(params) + 2 * refugeK * divergeLength(d, N) + 6 : 0;
          const within = Math.max(naturalThroat(end), leadReach[end]) + refugeExtM;
          if (sBufAbs + 4 > within && !lengthen) continue;
          lengthenTo = sBufAbs + 4 > within ? sBufAbs + 4 - refugeExtM : 0;
          // Clear of the outermost track all along (it only curves in, away from them, in the fan).
        }
        const yOuter = yToe;
        const dc = yNeck - yOuter;
        const lc = divergeLength(dc, N);
        const sToe = sE * sToeAbs;
        const sBuf = sE * sBufAbs;
        const s0 = Math.min(sBuf, sToe);
        const s1 = Math.max(sBuf, sToe);
        const yIn = side * (yOuter + TRACK_HALF_WIDTH_M);
        const yFar = side * (yNeck + exWidth + TRACK_HALF_WIDTH_M + 2);
        const y0 = Math.min(yIn, yFar);
        const y1 = Math.max(yIn, yFar);
        if (branchPts.some(([ps, py]) => ps > s0 - 6 && ps < s1 + 6 && py > y0 - 6 && py < y1 + 6 && Math.abs(py) > Math.abs(yOuter) + 1)) continue;
        // Dry with the bank kept clear as for the whole station (site-context.ts tests its footprint so).
        if (!rectDry(s0, s1, Math.min(yIn, yFar), Math.max(yIn, yFar), STATION_BANK_CLEARANCE_M + TRACK_HALF_WIDTH_M)) continue;
        // Off the plaza (site-context.ts keeps the whole station off it).
        if (input.keepClear) {
          let onPlaza = false;
          for (let sa = s0; sa <= s1 + 1e-9 && !onPlaza; sa += 8) {
            for (let yy = Math.min(yIn, yFar); yy <= Math.max(yIn, yFar) + 1e-9 && !onPlaza; yy += 4) {
              const w = toWorld(sa, yy);
              onPlaza = input.keepClear(w[0], w[1], TRACK_HALF_WIDTH_M);
            }
          }
          if (onPlaza) continue;
        }
        exchangeChoice = { side, end, sE, platEnd, yOuter, yNeck, dc, lc, sToe, outward };
        if (lengthenTo > 0) leadReach[end] = Math.max(leadReach[end], lengthenTo);
      }
    }
    }
    if (!exchangeChoice) {
      exchangeFallback = 'no dry ground beside the platforms (far side) or beyond them within the throat, clear of the goods branch, for exchange sidings';
    }
  }

  // Plain track before the goods lead: the lead leaves the outermost far-side track in the plain stretch.
  const fanA = fanAt('a');
  const fanB = terminus ? null : fanAt('b');
  const xoverLen = divergeLength(d, N);
  const throatLen = (fan: EndFan, end: 'a' | 'b'): number => fan.fan + (doubleAt[end] ? 6 + xoverLen : 0) + 6;
  const throatA0 = Math.max(zoneA + throatLen(fanA, 'a'), leadReach.a);
  const throatB0 = fanB ? Math.max(zoneB + throatLen(fanB, 'b'), leadReach.b) : 0;
  // Refuge loops (plan rule 11) beyond the throat at the end trains leave by into the stretch that
  // asks for them: the a→b line's loops beyond the b throat on its own (+y) side, the b→a line's
  // beyond the a throat on −y (a terminus is left by its a end). Each loop holds the era's longest
  // goods train and is joined to the running line (an outer loop to the loop inside it) by a turnout
  // at either end; the throat end moves out past them.
  const refugeX = divergeLength(d, N);
  const refugeLen = goodsTrainLengthFor(params);
  const refugeAtA = doubleAt.a ? plan.refugeLoops.bToA : 0;
  const refugeAtB = doubleAt.b && fanB ? plan.refugeLoops.aToB : 0;
  const refugeExt = (k: number): number => (k > 0 ? 6 + refugeLen + 2 * k * refugeX + 6 : 0);
  // The engine turntable's ground beyond everything else at an end (rule 14), where it is moved out for it.
  const ttExt = divergeLength(params.turntableDiameterM / 2 + TRACK_HALF_WIDTH_M + 2.5, N) + 3 + params.turntableDiameterM + 12;
  const ttAdd = input.turntableExtM ?? ttExt;
  const throatA = throatA0 + refugeExt(refugeAtA) + (input.turntableExtAt === 'a' ? ttAdd : 0);
  const throatB = fanB ? throatB0 + refugeExt(refugeAtB) + (input.turntableExtAt === 'b' ? ttAdd : 0) : 0;

  // Lanes → polylines (a side to b side).
  const zoneOf = (end: 'a' | 'b'): number => (end === 'a' ? zoneA : zoneB);
  const laneIndexToTrack = new Map<number, number>();
  /** Each lane's polyline in station coordinates (a side to b side), for the services' paths. */
  const laneLocal = new Map<number, Array<[number, number]>>();
  const straightA = new Set(fanA.straight.values());
  const straightB = new Set(fanB ? fanB.straight.values() : []);
  for (let i = 0; i < lanes.length; i++) {
    const ln = lanes[i]!;
    const pts: Array<[number, number]> = [];
    // a end
    if (ln.connA) {
      const ft = fanA.toe.get(i);
      if (ft) {
        const start = -(zoneA + ft.toe);
        const dp = divergePts(start, ft.runY, 1, ln.y - ft.runY, N);
        pts.push(...dp);
      } else if (straightA.has(i)) {
        pts.push([-throatA, ln.y]);
      } else {
        pts.push([-zoneA, ln.y]);
      }
    } else {
      pts.push([ln.s0, ln.y]);
    }
    // b end
    if (ln.connB && fanB) {
      const ft = fanB.toe.get(i);
      if (ft) {
        const start = zoneB + ft.toe;
        const dp = divergePts(start, ft.runY, -1, ln.y - ft.runY, N).reverse();
        pts.push(...dp);
      } else if (straightB.has(i)) {
        pts.push([throatB, ln.y]);
      } else {
        pts.push([zoneB, ln.y]);
      }
    } else if (ln.release) {
      // Release crossover into the neighbouring lane before the dead end.
      const xl = divergeLength(ln.y - ln.release.toY, N);
      const deadEnd = ln.release.end === 'b' ? ln.s1 - 6 : ln.s0 + 6;
      if (ln.release.end === 'b') {
        const startS = deadEnd - xl;
        pts.push([startS, ln.y]);
        pts.push(...divergePts(startS, ln.y, 1, ln.release.toY - ln.y, N).slice(1));
      } else {
        pts.push([ln.s1, ln.y]);
      }
    } else {
      pts.push([ln.s1, ln.y]);
    }
    if (ln.release && ln.release.end === 'a' && !ln.connA) {
      const xl = divergeLength(ln.y - ln.release.toY, N);
      const startS = ln.s0 + 6 + xl;
      const head = divergePts(startS, ln.y, -1, ln.release.toY - ln.y, N).reverse();
      pts.splice(0, 1, ...head);
    }
    const ti = addTrack(ln.role, pts);
    laneIndexToTrack.set(i, ti);
    laneLocal.set(i, pts);
  }

  // Running lines that no lane continues: from the throat end to their innermost turnout.
  const runningStubs = (end: 'a' | 'b', fan: EndFan, throat: number): void => {
    const sgn = end === 'a' ? -1 : 1;
    const zone = zoneOf(end);
    for (const ry of runYsAt(end)) {
      if (fan.straight.has(ry)) continue;
      const inner = fan.innermost.get(ry) ?? fan.fan;
      addTrack('running', [
        [sgn * throat, ry],
        [sgn * (zone + inner), ry],
      ]);
    }
    if (doubleAt[end]) {
      const c0 = zone + fan.fan + 6;
      // Trailing crossover from the +y line out to the −y line in.
      addTrack(
        'crossover',
        divergePts(sgn * (c0 + xoverLen), d / 2, -sgn, -d, N),
      );
    }
  };
  runningStubs('a', fanA, throatA);
  if (fanB) runningStubs('b', fanB, throatB);

  const layRefuges = (end: 'a' | 'b', k: number, throat0: number): void => {
    if (k <= 0) return;
    const sgn = end === 'a' ? -1 : 1;
    const sigma = end === 'a' ? -1 : 1;
    const runY = (sigma * d) / 2;
    const r0 = throat0 + 6;
    const r1 = r0 + refugeLen + 2 * k * refugeX;
    for (let j = 1; j <= k; j++) {
      const y0 = runY + sigma * d * (j - 1);
      const inn = divergePts(sgn * (r0 + (j - 1) * refugeX), y0, sgn, sigma * d, N);
      const out = divergePts(sgn * (r1 - (j - 1) * refugeX), y0, -sgn, sigma * d, N).reverse();
      addTrack('refuge', [...inn, ...out]);
    }
  };
  layRefuges('a', refugeAtA, throatA0);
  if (fanB) layRefuges('b', refugeAtB, throatB0);

  // Junctions: tiles/src/city-tile.ts brings every line meeting one end of the station onto the axis
  // at the throat end (a 60 m straight lead beyond it, then each line curving off to its own heading),
  // so lines from one end join just outside the throat and one pair of running lines enters it. Nothing
  // is drawn here beyond the throat ends, where the overworld line takes over.

  // ---- Goods.
  const platforms: StationPlatformArea[] = [];
  const yardRoads: Pt[][] = [];
  let goodsShed: Pt[] | null = null;
  const pushBox = (b: PlatformBox): void => {
    const ring: Pt[] = [toWorld(b.s0, b.y0), toWorld(b.s1, b.y0), toWorld(b.s1, b.y1), toWorld(b.s0, b.y1)];
    rects.push([b.s0, b.s1, b.y0, b.y1]);
    platforms.push({
      ring,
      tracks: b.lanes.map((li) => laneIndexToTrack.get(li) ?? -1).filter((t) => t >= 0),
      kind: b.kind,
    });
  };
  for (const b of boxes) pushBox(b);

  /**
   * A goods yard laid in a frame (a along the yard, positive towards the headshunt; c across it,
   * positive away from the lead): the neck at (0, 0), a headshunt on beyond it, siding 0 back from the
   * neck and the others fanning off it in pairs with a cart road between, a goods shed straddling the
   * second siding at the neck end, a loading bank beside it towards the buffers, a cattle dock at the
   * buffer end of the outermost, and cart roads between pairs and along the outer side.
   * `station` maps the frame to station coordinates for a yard beside the platforms (so the yard
   * joins the station's rectangles); a depot maps it to world points only.
   */
  const layYard = (
    frame: { at: (a: number, c: number) => Pt; station?: (a: number, c: number) => [number, number] },
    hsLen: number,
    opts: { sidings: number; lenM: number; handling: boolean } = { sidings, lenM: yardLen, handling: true },
  ): number[] => {
    // An exchange yard (rule 9c of the plan) handles no goods: no shed, bank, cattle dock or cart roads.
    const sidings = opts.sidings;
    const yardLen = opts.lenM;
    const handling = opts.handling;
    const track = (role: StationTrackRole, ac: Array<[number, number]>): number => {
      if (frame.station) return addTrack(role, ac.map(([a, c]) => frame.station!(a, c)));
      return tracksOut.push({ role, pts: ac.map(([a, c]) => frame.at(a, c)) }) - 1;
    };
    const box = (a0: number, a1: number, c0: number, c1: number, kind: StationPlatformArea['kind'], trackIdx: number): void => {
      const ring: Pt[] = [frame.at(a0, c0), frame.at(a1, c0), frame.at(a1, c1), frame.at(a0, c1)];
      if (frame.station) {
        const p = frame.station(a0, c0);
        const q = frame.station(a1, c1);
        rects.push([Math.min(p[0], q[0]), Math.max(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[1], q[1])]);
      }
      platforms.push({ ring, tracks: trackIdx >= 0 ? [trackIdx] : [], kind });
    };
    if (hsLen > 8) track('headshunt', [[0, 0], [hsLen, 0]]);
    const deltas = [] as number[];
    for (let j = 1; j < sidings; j++) deltas.push(sidingOffset(j));
    const toes = ladderToes(deltas, N, ladderGap, 0);
    const fanLen = toes.length ? toes[toes.length - 1]! : 0;
    const aZone = -(fanLen + 2); // where all sidings run parallel
    const aBuf = aZone - yardLen;
    const sidingTrack: number[] = [track('siding', [[0, 0], [aBuf, 0]])];
    for (let j = 1; j < sidings; j++) {
      const pts = divergePts(aZone + toes[j - 1]!, 0, -1, sidingOffset(j), N);
      pts.push([aBuf, sidingOffset(j)]);
      sidingTrack.push(track('siding', pts));
    }
    if (!handling) return sidingTrack;
    const js = Math.min(1, sidings - 1);
    const shedLen = Math.min(30, yardLen * 0.45);
    const shedNear = aZone - 4;
    const shedFar = shedNear - shedLen;
    if (goods.shed) {
      const ring: Pt[] = [
        frame.at(shedFar, sidingOffset(js) - 2),
        frame.at(shedNear, sidingOffset(js) - 2),
        frame.at(shedNear, sidingOffset(js) + 6),
        frame.at(shedFar, sidingOffset(js) + 6),
      ];
      goodsShed = ring;
      if (frame.station) {
        const p = frame.station(shedFar, sidingOffset(js) - 2);
        const q = frame.station(shedNear, sidingOffset(js) + 6);
        rects.push([Math.min(p[0], q[0]), Math.max(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[1], q[1])]);
      }
    }
    const bankFrom = aBuf + 14;
    const bankTo = goods.shed ? shedFar - 3 : aBuf + 14 + Math.min(30, yardLen * 0.4);
    if (bankTo - bankFrom > 6) {
      box(bankFrom, bankTo, sidingOffset(js) + sideEdge, sidingOffset(js) + sideEdge + 3, 'loading-bank', sidingTrack[js]!);
    }
    const jo = sidings - 1;
    if (goods.cattleDock) {
      box(aBuf + 1, aBuf + 12, sidingOffset(jo) + sideEdge, sidingOffset(jo) + sideEdge + 6, 'cattle-dock', sidingTrack[jo]!);
    }
    for (let j = 1; j < sidings; j += 2) {
      const cr = sidingOffset(j) + sideEdge + 3 + 0.5 + 3;
      if (j + 1 < sidings) yardRoads.push([frame.at(aBuf, cr), frame.at(aZone, cr)]);
    }
    const cOut = sidingOffset(jo) + sideEdge + (goods.cattleDock ? 6 : 3) + 4.5;
    yardRoads.push([frame.at(aBuf - 6, cOut), frame.at(aZone + 6, cOut)]);
    return sidingTrack;
  };

  const branchTracks = new Set<number>();
  let depotFrom = -1;
  if (goodsLayout === 'yard' && yardChoice) {
    const { side, sE, platEnd, yOuter, yNeck, dc, lc } = yardChoice;
    // Trailing lead: toe inward, diverging leg heading out towards the end (trains from that end
    // pass it, stop, and reverse into the yard).
    const sToe = sE * (platEnd + 8);
    const lead = divergePts(sToe, side * yOuter, sE, side * dc, N);
    addTrack('goods-lead', lead);
    const jS = sToe + sE * lc;
    // Headshunt beyond the neck, parallel to the running lines, ending short of the throat end.
    const throatHere = yardChoice.end === 'a' ? throatA0 : throatB0;
    const hsEnd = Math.min(Math.abs(jS) + 50, throatHere - 4);
    const station = (a: number, c: number): [number, number] => [jS + sE * a, side * (yNeck + c)];
    layYard({ at: (a, c) => toWorld(...station(a, c)), station }, hsEnd - Math.abs(jS));
  } else if (goodsLayout === 'depot' && depot) {
    // Separate goods station: the freight branch off the station to its depot (planDepot).
    if (depot.neck) addTrack('goods-lead', depot.neck);
    // The station's run-round loop for the branch (plan rule 6), part of the station.
    if (depot.stationLoop) addTrack('run-round', depot.stationLoop);
    const bi = addTrack('goods-branch', depot.branch);
    branchTracks.add(bi);
    if (depot.bridges.length > 0) tracksOut[bi]!.bridges = depot.bridges.map(([p, q]) => [toWorld(...p), toWorld(...q)]);
    depotFrom = tracksOut.length;
    const { J, hd, n } = depot;
    const at = (a: number, c: number): Pt => toWorld(J[0] + hd[0] * a + n[0] * c, J[1] + hd[1] * a + n[1] * c);
    layYard({ at }, depot.hsLen, { sidings, lenM: depotYardLen, handling: true });
    // The depot's run-round loop beside the branch's approach (rule 9c).
    tracksOut.push({ role: 'run-round', pts: depot.loop.map(([s, y]) => toWorld(s, y)) });
  }
  if (depotFrom >= 0) for (let i = depotFrom; i < tracksOut.length; i++) branchTracks.add(i);
  // The exchange sidings (rule 9c of the plan): a trailing lead off the outermost track, a headshunt
  // beyond the neck, the roads back alongside the platforms; part of the station.
  const exchangeTracks: number[] = [];
  const exchangeSidingTracks: number[] = [];
  if (exchangeChoice) {
    const { side, sE, platEnd, yOuter, yNeck, dc, lc } = exchangeChoice;
    void platEnd;
    const { sToe, outward } = exchangeChoice;
    // Alongside the platforms the lead runs in from its toe to the neck and the roads on in; beyond the
    // platform end it runs out from its toe and the roads on out.
    const way = outward ? sE : -sE;
    const jS = sToe + way * lc;
    const from = tracksOut.length;
    addTrack('goods-lead', divergePts(sToe, side * yOuter, way, side * dc, N));
    const station = (a: number, c: number): [number, number] => [jS - way * a, side * (yNeck + c)];
    exchangeSidingTracks.push(
      ...layYard({ at: (a, c) => toWorld(...station(a, c)), station }, 0, { sidings: exchangeN, lenM: exchangeLenM, handling: false }),
    );
    for (let i = from; i < tracksOut.length; i++) exchangeTracks.push(i);
  }
  const depotPlatformsFrom = goodsLayout === 'depot' ? platforms.findIndex((p) => p.kind === 'loading-bank' || p.kind === 'cattle-dock') : -1;
  // ---- Footprint for clearances.
  const footprint = new SegmentClearanceGrid(48);
  /** The footprint without the freight branch line: streets cross the branch at level crossings or run along it (L: Weymouth harbour tramway), never the station or depot. */
  const streetCut = new SegmentClearanceGrid(48);
  const streetBlock = new SegmentClearanceGrid(48);
  const platformBlock = new SegmentClearanceGrid(48);
  const footprintSegs: Array<[number, number, number, number, number]> = [];
  const bridgeSegs: Array<[number, number, number, number, number]> = [];
  /** Segments of the station proper (not the freight branch or its depot) whose ground the hub search moves: x0, y0, x1, y1, r. */
  const coreSegs: Array<[number, number, number, number, number]> = [];
  let bx0 = Infinity;
  let by0 = Infinity;
  let bx1 = -Infinity;
  let by1 = -Infinity;
  /** `street`: 'block' for what no street crosses (building, forecourt), 'bridge' for what only a bridge crosses (platforms, shed). */
  const addSeg = (a: Pt, b: Pt, r: number, part: 'core' | 'depot' | 'branch', street: 'track' | 'bridge' | 'block' = 'track'): void => {
    footprint.insertSegment(a[0], a[1], b[0], b[1], r);
    if (part !== 'branch') streetCut.insertSegment(a[0], a[1], b[0], b[1], r);
    if (street === 'block') streetBlock.insertSegment(a[0], a[1], b[0], b[1], r);
    if (street === 'bridge') platformBlock.insertSegment(a[0], a[1], b[0], b[1], r);
    const seg: [number, number, number, number, number] = [a[0], a[1], b[0], b[1], r];
    footprintSegs.push(seg);
    if (part === 'core') coreSegs.push(seg);
    bx0 = Math.min(bx0, a[0] - r, b[0] - r);
    by0 = Math.min(by0, a[1] - r, b[1] - r);
    bx1 = Math.max(bx1, a[0] + r, b[0] + r);
    by1 = Math.max(by1, a[1] + r, b[1] + r);
  };
  /** The exchange sidings' segments (part of the core), each site choosing its own. */
  const exchangeSegs: Array<[number, number, number, number, number]> = [];
  tracksOut.forEach((t, ti) => {
    const part = !branchTracks.has(ti) ? 'core' : t.role === 'goods-branch' ? 'branch' : 'depot';
    const fromSeg = footprintSegs.length;
    // The branch's lead off the station track is the station's ground too.
    const leadSegs = part === 'branch' && depot ? depot.leadPts - 1 : 0;
    const bridged = t.bridges ?? [];
    for (let i = 0; i < t.pts.length - 1; i++) {
      addSeg(t.pts[i]!, t.pts[i + 1]!, TRACK_HALF_WIDTH_M, i < leadSegs ? 'core' : part);
      // A bridge's ends are points of the track (planDepot), so a bridged segment is one of its spans.
      const a = t.pts[i]!;
      const b = t.pts[i + 1]!;
      if (bridged.some(([p, q]) => p![0] === a[0] && p![1] === a[1] && q![0] === b[0] && q![1] === b[1])) {
        bridgeSegs.push(footprintSegs[footprintSegs.length - 1]!);
      }
    }
    if (exchangeTracks.includes(ti)) exchangeSegs.push(...footprintSegs.slice(fromSeg));
  });
  const addRingFootprint = (ring: Pt[], part: 'core' | 'depot', street: 'bridge' | 'block'): void => {
    // A rectangle: its long centre line with half its short side.
    const e01 = Math.hypot(ring[1]![0] - ring[0]![0], ring[1]![1] - ring[0]![1]);
    const e12 = Math.hypot(ring[2]![0] - ring[1]![0], ring[2]![1] - ring[1]![1]);
    const mid = (p: Pt, q: Pt): Pt => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    if (e01 >= e12) addSeg(mid(ring[0]!, ring[3]!), mid(ring[1]!, ring[2]!), e12 / 2, part, street);
    else addSeg(mid(ring[0]!, ring[1]!), mid(ring[3]!, ring[2]!), e01 / 2, part, street);
  };
  platforms.forEach((p, i) => addRingFootprint(p.ring, depotPlatformsFrom >= 0 && i >= depotPlatformsFrom ? 'depot' : 'core', 'bridge'));
  if (goodsShed) addRingFootprint(goodsShed, goodsLayout === 'depot' ? 'depot' : 'core', 'bridge');

  // ---- The station building and forecourt (plan rule 12), behind the platforms on the town side
  // (the far side where the town side is wet or taken), along the platforms, clear of every track,
  // platform, yard and branch and of water. Offsets along the platforms are tried centre first.
  const faces = platformFaces(plan, terminus);
  const size = stationBuildingSize(faces, L, params, input.tier ?? settlement.administrativeTier ?? 'none');
  let building: StationBuilding | null = null;
  const halfB = size.lengthM / 2;
  // The goods yard's cart roads (6 m, and a footway) are kept off too.
  const yardRoadGrid = new SegmentClearanceGrid(48);
  for (const r of yardRoads) for (let i = 0; i + 1 < r.length; i++) yardRoadGrid.insertSegment(r[i]![0], r[i]![1], r[i + 1]![0], r[i + 1]![1], 3 + 2);
  const fits = (s0: number, s1: number, y0: number, y1: number): boolean => {
    const ns = Math.max(1, Math.ceil((s1 - s0) / 6));
    const ny = Math.max(1, Math.ceil(Math.abs(y1 - y0) / 6));
    for (let i = 0; i <= ns; i++) {
      for (let j = 0; j <= ny; j++) {
        const p = toWorld(s0 + ((s1 - s0) * i) / ns, y0 + ((y1 - y0) * j) / ny);
        if (isWater(p[0], p[1], 1)) return false;
        if (footprint.overlaps(p[0], p[1], 0.5, 0)) return false;
        if (yardRoadGrid.overlaps(p[0], p[1], 0.5, 0)) return false;
      }
    }
    return true;
  };
  search: for (const side of [townSide, farSide]) {
    // Not across exchange roads laid alongside the platforms (passengers would cross them).
    if (exchangeChoice && !exchangeChoice.outward && side === exchangeChoice.side) continue;
    for (const extraY of [0, 8, 18, 30]) {
      for (const k of [0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 1, -1]) {
        const sc = k * L;
        let extent = 0;
        for (const r of rects) {
          if (r[1] < sc - halfB || r[0] > sc + halfB) continue;
          extent = Math.max(extent, r[2] * side, r[3] * side);
        }
        const yIn = extent + 3 + extraY;
        const yMid = yIn + size.depthM;
        const yOut = yMid + size.forecourtDepthM;
        if (!fits(sc - halfB, sc + halfB, side * yIn, side * yOut)) continue;
        const ring: Pt[] = [
          toWorld(sc - halfB, side * yIn),
          toWorld(sc + halfB, side * yIn),
          toWorld(sc + halfB, side * yMid),
          toWorld(sc - halfB, side * yMid),
        ];
        const forecourt: Pt[] = [
          toWorld(sc - halfB, side * yMid),
          toWorld(sc + halfB, side * yMid),
          toWorld(sc + halfB, side * yOut),
          toWorld(sc - halfB, side * yOut),
        ];
        building = {
          center: toWorld(sc, side * (yIn + size.depthM / 2)),
          // Local +y (rotate (0,1) by angle) must equal side·l: angle = axis on +y, axis + π otherwise.
          angleRad: side > 0 ? axisRad : axisRad + Math.PI,
          lengthM: size.lengthM,
          depthM: size.depthM,
          forecourtDepthM: size.forecourtDepthM,
          faces,
          ring,
          forecourt,
          approach: toWorld(sc, side * (yOut + 8)),
        };
        break search;
      }
    }
  }
  if (building) {
    addRingFootprint(building.ring, 'core', 'block');
    addRingFootprint(building.forecourt, 'core', 'block');
  }

  // ---- Engine turntable (rule 14 of core rail-stations.ts): where any train turns back, its engine
  // runs round it and is turned here, so it never leaves tender first (owner 2026-11-26). A short
  // engine road off the outermost station track, turning out a pit's radius and more from it, then
  // straight to the pit; beyond the platform end at an end trains turn back by first (outwards, inside
  // the station's ends), then the other end, then alongside the platforms (inwards); either side.
  let turntable: StationLayout['turntable'] = null;
  let turntableFallback: string | null = null;
  const turnEnds = new Set<'a' | 'b'>();
  for (const c of calls) if (c.trainsPerDay > 0 && c.ends.length > 0 && (terminus || c.ends.length === 1)) turnEnds.add(terminus ? 'a' : c.ends[0]!);
  if (turnEnds.size > 0 && !input.plain) {
    const R = params.turntableDiameterM / 2;
    const local = (p: Pt): [number, number] => {
      const dx = p[0] - hub[0];
      const dy = p[1] - hub[1];
      return [dx * u[0] + dy * u[1], dx * l[0] + dy * l[1]];
    };
    // The station's own tracks (not its goods branch, depot or exchange roads), in station coordinates.
    // Any track of the station proper (a goods yard's or exchange roads' too: engine roads left yards
    // as often as running lines), never the goods branch or its depot.
    const mains = tracksOut
      .map((t, i) => ({ i, t }))
      .filter(({ i, t }) => !branchTracks.has(i) && t.role !== 'crossover' && t.role !== 'junction')
      .map(({ i, t }) => ({ i, pts: t.pts.map(local) }));
    /** y of a local polyline at s, or null where it does not reach s. */
    const yAt = (pts: Array<[number, number]>, sv: number): number | null => {
      for (let k = 0; k + 1 < pts.length; k++) {
        const [s0, y0] = pts[k]!;
        const [s1, y1] = pts[k + 1]!;
        if ((sv - s0) * (sv - s1) <= 0 && Math.abs(s1 - s0) > 1e-9) return y0 + ((y1 - y0) * (sv - s0)) / (s1 - s0);
      }
      return null;
    };
    const throatOf = (e: 'a' | 'b'): number => (e === 'a' ? throatA : terminus ? platEndB : throatB);
    const dc = R + TRACK_HALF_WIDTH_M + 2.5;
    const lc = divergeLength(dc, N);
    // Dry (the bank kept clear), off the station's tracks, platforms and building, its yard's cart
    // roads and the plaza.
    const clearOf = (p: Pt, r: number): boolean =>
      !isWater(p[0], p[1], STATION_BANK_CLEARANCE_M) &&
      !footprint.overlaps(p[0], p[1], r, 0) &&
      !yardRoadGrid.overlaps(p[0], p[1], r, 0) &&
      !(input.keepClear && input.keepClear(p[0], p[1], r));
    const ends: Array<'a' | 'b'> = [...turnEnds];
    if (!terminus) for (const e of ['a', 'b'] as const) if (!turnEnds.has(e)) ends.push(e);
    search: for (const way of ['out', 'in'] as const) {
      for (const e of ends) {
        const sE = e === 'a' ? -1 : 1;
        const platEnd = e === 'a' ? platEndA : platEndB;
        const limit = throatOf(e) - 2;
        for (const side of [farSide, townSide] as const) {
          for (let sa = platEnd + 8; sa <= limit; sa += 4) {
            // The outermost station track on this side here, straight along the engine road's turnout.
            let best: { i: number; y: number } | null = null;
            for (const m of mains) {
              const y = yAt(m.pts, sE * sa);
              if (y !== null && (!best || y * side > best.y * side)) best = { i: m.i, y };
            }
            if (!best || best.y * side < -0.1) continue;
            const track = mains.find((m) => m.i === best!.i)!;
            const span = way === 'out' ? [sa, sa + lc + 2] : [sa - lc - 2, sa];
            const straight = [span[0]!, (span[0]! + span[1]!) / 2, span[1]!].every((q) => {
              const y = yAt(track.pts, sE * q);
              return y !== null && Math.abs(y - best!.y) < 0.05;
            });
            if (!straight) continue;
            const dir = way === 'out' ? sE : -sE;
            const road = divergePts(sE * sa, best.y, dir, side * dc, N);
            const neck = road[road.length - 1]!;
            const cS = neck[0] + dir * (3 + R);
            const cY = neck[1];
            const farS = cS + dir * R;
            if (way === 'out' && Math.abs(farS) > limit) continue;
            // Clear of everything but the track it leaves (from half the turnout on), dry, off the plaza.
            let ok = true;
            for (let k = Math.floor(road.length / 2); k < road.length && ok; k++) ok = clearOf(toWorld(...road[k]!), TRACK_HALF_WIDTH_M + 0.5);
            for (let q = 0; q <= 3 && ok; q++) ok = clearOf(toWorld(neck[0] + (dir * (3 * q)) / 3, cY), TRACK_HALF_WIDTH_M + 0.5);
            for (let a = 0; a < 16 && ok; a++) {
              const ang = (a / 16) * 2 * Math.PI;
              ok = clearOf(toWorld(cS + Math.cos(ang) * R, cY + Math.sin(ang) * R), 1);
            }
            if (ok) ok = clearOf(toWorld(cS, cY), R);
            if (!ok) continue;
            const roadTrack = addTrack('engine-road', [...road, [cS - dir * R, cY]]);
            const bridgeTrack = addTrack('turntable', [[cS - dir * R, cY], [cS + dir * R, cY]]);
            const center = toWorld(cS, cY);
            const ring: Pt[] = [];
            for (let a = 0; a < 24; a++) {
              const ang = (a / 24) * 2 * Math.PI;
              ring.push(toWorld(cS + Math.cos(ang) * R, cY + Math.sin(ang) * R));
            }
            platforms.push({ ring, tracks: [bridgeTrack], kind: 'turntable-pit' });
            for (const ti of [roadTrack, bridgeTrack]) {
              const tp = tracksOut[ti]!.pts;
              for (let k = 0; k + 1 < tp.length; k++) addSeg(tp[k]!, tp[k + 1]!, TRACK_HALF_WIDTH_M, 'core');
            }
            addSeg(center, center, R, 'core', 'bridge');
            turntable = { center, diameterM: params.turntableDiameterM, tracks: [roadTrack, bridgeTrack] };
            break search;
          }
        }
      }
    }
    if (!turntable) turntableFallback = 'no dry ground clear of the station for an engine turntable beyond or beside its platforms within its ends';
    // An end moved out for it runs its tracks on over dry land only.
    const ext = input.turntableExtAt;
    if (turntable && ext) {
      const sE = ext === 'a' ? -1 : 1;
      const to = ext === 'a' ? throatA : throatB;
      for (let sa = to - ttAdd; sa <= to + 1e-9 && turntable; sa += 4) {
        for (const yy of [-d, 0, d]) {
          const w = toWorld(sE * sa, yy);
          if (isWater(w[0], w[1], STATION_BANK_CLEARANCE_M)) {
            turntable = null;
            turntableFallback = 'the end moved out for the engine turntable would run onto water';
            break;
          }
        }
      }
    }
  }

  // ---- Which track each service uses, and its way through the station on it.
  const buildingSide: 1 | -1 = building
    ? ((building.center[0] - hub[0]) * l[0] + (building.center[1] - hub[1]) * l[1] >= 0 ? 1 : -1)
    : townSide;
  const tracksBeforeAssign = tracksOut.length;
  const servicePaths = assignStationServices({
    calls,
    params,
    terminus,
    lanes: lanes.map((ln, i) => ({
      y: ln.y,
      role: ln.role,
      connA: ln.connA,
      connB: ln.connB,
      track: laneIndexToTrack.get(i) ?? -1,
      pts: laneLocal.get(i) ?? [],
      runY: {
        a: fanA.toe.get(i)?.runY ?? ln.y,
        b: fanB?.toe.get(i)?.runY ?? ln.y,
      },
    })),
    tracks: tracksOut,
    freightTracks: [...branchTracks],
    goodsPlatformTracks: platforms.filter((p) => p.kind === 'loading-bank' || p.kind === 'cattle-dock').flatMap((p) => p.tracks),
    doubleAt,
    trackSpacingM: d,
    turnoutN: N,
    throatEndsM: { a: throatA, b: terminus ? 0 : throatB },
    zoneM: { a: zoneA, b: zoneB },
    crossoverM: {
      a: zoneA + fanA.fan + 6,
      b: fanB ? zoneB + fanB.fan + 6 : 0,
    },
    platformEndsM: { a: platEndA, b: platEndB },
    platformHalfM: halfL,
    goodsSide: goodsLayout === 'yard' && yardChoice ? yardChoice.side : exchangeChoice ? exchangeChoice.side : null,
    exchangeSidings: exchangeSidingTracks,
    tripServiceId: tripServiceIdFor(settlement.id),
    // The way along the axis the exchange lead trails (from its heel towards its toe): trains running
    // that way pass it and set back into the roads (G rule 12).
    exchangeTrailing: exchangeChoice ? ((exchangeChoice.outward ? -exchangeChoice.sE : exchangeChoice.sE) > 0 ? 'aToB' : 'bToA') : undefined,
    buildingSide,
    toWorld,
  });
  // Facing crossovers added by assignStationServices are part of the station's core track footprint.
  for (let ti = tracksBeforeAssign; ti < tracksOut.length; ti++) {
    const tp = tracksOut[ti]!.pts;
    for (let k = 0; k + 1 < tp.length; k++) addSeg(tp[k]!, tp[k + 1]!, TRACK_HALF_WIDTH_M, 'core');
  }

  const localBox: [number, number, number, number] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const sg of footprintSegs) {
    for (const [px, py] of [[sg[0], sg[1]], [sg[2], sg[3]]] as const) {
      const dx = px - hub[0];
      const dy = py - hub[1];
      const ss = dx * u[0] + dy * u[1];
      const cc = dx * l[0] + dy * l[1];
      localBox[0] = Math.min(localBox[0], ss - sg[4]);
      localBox[1] = Math.max(localBox[1], ss + sg[4]);
      localBox[2] = Math.min(localBox[2], cc - sg[4]);
      localBox[3] = Math.max(localBox[3], cc + sg[4]);
    }
  }

  return {
    plan,
    calls,
    goodsTonnesPerDay,
    params,
    hub,
    axisRad,
    u,
    l,
    townSide,
    terminus,
    doubleTrack,
    doubleTrackAt: { ...doubleAt },
    throatEndsM: { a: throatA, b: terminus ? 0 : throatB },
    routeEnds: Object.fromEntries(input.approaches.map((ap) => [ap.routeId, terminus ? 'a' : endOf(ap.bearingRad, axisRad)])),
    platformEndsM: { a: platEndA, b: platEndB },
    tracks: tracksOut,
    platforms,
    goodsShed,
    yardRoads,
    building,
    goodsLayout,
    goodsFallback,
    exchangeTracks,
    exchangeSidingTracks,
    exchangeFallback,
    turntable,
    turntableFallback,
    freightTracks: [...branchTracks].sort((p, q) => p - q),
    servicePaths,
    rects,
    footprint,
    streetCut,
    streetBlock,
    platformBlock,
    footprintSegs,
    bridgeSegs,
    coreSegs,
    exchangeSegs,
    bbox: [bx0, by0, bx1, by1],
    localBox,
  };
}

/**
 * Part of a service's path: from the point of it nearest `from` (or its start) to the point nearest
 * `to` (or its end), its per-point weights carried with it; a cut end is inside the station (no throat end).
 */
function cutPath(p: StationServicePath, from: Pt | null, to: Pt | null): StationServicePath {
  const cum = [0];
  for (let i = 1; i < p.pts.length; i++) cum.push(cum[i - 1]! + Math.hypot(p.pts[i]![0] - p.pts[i - 1]![0], p.pts[i]![1] - p.pts[i - 1]![1]));
  const posOf = (q: Pt): number => {
    let best = { pos: 0, d: Infinity };
    for (let i = 0; i + 1 < p.pts.length; i++) {
      const a = p.pts[i]!;
      const b = p.pts[i + 1]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2)) : 0;
      const d = Math.hypot(a[0] + dx * t - q[0], a[1] + dy * t - q[1]);
      if (d < best.d) best = { pos: cum[i]! + t * Math.sqrt(l2), d };
    }
    return best.pos;
  };
  const total = cum[cum.length - 1]!;
  const lo = from ? posOf(from) : 0;
  const hi = to ? posOf(to) : total;
  const at = (pos: number): { pt: Pt; w: number } => {
    let i = 0;
    while (i + 2 < cum.length && cum[i + 1]! < pos) i++;
    const seg = cum[i + 1]! - cum[i]!;
    const t = seg > 0 ? Math.max(0, Math.min(1, (pos - cum[i]!) / seg)) : 0;
    const a = p.pts[i]!;
    const b = p.pts[i + 1]!;
    return { pt: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], w: p.endWeights[i]! + (p.endWeights[i + 1]! - p.endWeights[i]!) * t };
  };
  const pts: Pt[] = [];
  const weights: number[] = [];
  const s0 = at(lo);
  if (from && Math.hypot(s0.pt[0] - from[0], s0.pt[1] - from[1]) > 0.05) {
    pts.push([from[0], from[1]]);
    weights.push(0);
  }
  pts.push(s0.pt);
  weights.push(from ? 0 : s0.w);
  for (let i = 0; i < p.pts.length; i++) {
    if (cum[i]! > lo + 1e-6 && cum[i]! < hi - 1e-6) {
      pts.push(p.pts[i]!);
      weights.push(p.endWeights[i]!);
    }
  }
  const s1 = at(hi);
  pts.push(s1.pt);
  weights.push(to ? 0 : s1.w);
  if (to && Math.hypot(s1.pt[0] - to[0], s1.pt[1] - to[1]) > 0.05) {
    pts.push([to[0], to[1]]);
    weights.push(0);
  }
  return {
    ...p,
    role: from && !to ? 'out' : to && !from ? 'in' : p.role,
    from: from ? null : p.from,
    to: to ? null : p.to,
    pts,
    endWeights: weights,
    bands: [],
  };
}

/** A train's state on a station track for `routeTrain`. */
interface TrainState {
  track: number;
  /** +1 running the way the track's points run, −1 against. */
  heading: 1 | -1;
  /** Whether the train is within the span of `pts` (a path drawn on this track). */
  onPath: (pts: readonly Pt[]) => boolean;
  /** Whether the train has reached the end of its track it is heading for, with no track beyond (buffers). */
  atFarEnd: boolean;
  /** Whether its engine is at the end it is heading for (leading), not pushing from the rear. */
  engineAhead: boolean;
}

/** How a train may reverse at a place: by setting back (its engine stays at its end) or by its engine running round it (the engine changes ends). */
interface TurnAllowed {
  shunt: boolean;
  runRound: boolean;
}

/**
 * The way a train runs over a station's tracks, from the first stretch of any `starts` (each a run of
 * points on a track, travelled in their order; the train may leave it anywhere along it) until
 * `goal`: along tracks and through the turnouts that join them (where one track's end lies on
 * another) only the way a train runs through a turnout, never doubling back on itself, and reversing
 * only where `canTurn` allows (on a track where its engine can run round it, or at the far end of a
 * headshunt). Each piece is
 * the part of one track run along, in the order travelled; null where no such way exists.
 */
function routeTrain(
  tracks: readonly StationTrack[],
  starts: ReadonlyArray<{ track: number; pts: readonly Pt[]; engineAhead?: boolean; atStart?: boolean }>,
  goal: (st: TrainState) => boolean,
  canTurn: (track: number, atFarEnd: boolean, at: Pt, arrivedAlong: boolean) => TurnAllowed,
): Array<{ track: number; pts: Pt[]; engineAhead: boolean }> | null {
  const JOIN_M = 0.5;
  const TURN_COST_M = 400;
  // An engine running round its train: off it, along another track past it and back on (E).
  const RUN_ROUND_COST_M = 300;
  // Pushing wagons (shunting, at walking pace) costs more than drawing them, so the engine leads
  // wherever it can (owner 2026-11-26: engine first; G rule 10: propelling only on short siding trips).
  const PROPEL_FACTOR = 3;
  /** Track a train may not be pushed along: the open goods branch (G rule 10). */
  const leadOnly = (ti: number): boolean => tracks[ti]!.role === 'goods-branch';
  const cum = tracks.map((t) => {
    const c = [0];
    for (let i = 1; i < t.pts.length; i++) c.push(c[i - 1]! + Math.hypot(t.pts[i]![0] - t.pts[i - 1]![0], t.pts[i]![1] - t.pts[i - 1]![1]));
    return c;
  });
  const lenOf = (ti: number): number => cum[ti]![cum[ti]!.length - 1]!;
  const project = (ti: number, p: Pt): { pos: number; dist: number } => {
    const pts = tracks[ti]!.pts;
    let best = { pos: 0, dist: Infinity };
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
      const dist = Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]);
      if (dist < best.dist) best = { pos: cum[ti]![i]! + t * Math.sqrt(len2), dist };
    }
    return best;
  };
  const pointAt = (ti: number, pos: number): Pt => {
    const pts = tracks[ti]!.pts;
    const c = cum[ti]!;
    let i = 0;
    while (i + 2 < c.length && c[i + 1]! < pos) i++;
    const seg = c[i + 1]! - c[i]!;
    const t = seg > 0 ? Math.max(0, Math.min(1, (pos - c[i]!) / seg)) : 0;
    return [pts[i]![0] + (pts[i + 1]![0] - pts[i]![0]) * t, pts[i]![1] + (pts[i + 1]![1] - pts[i]![1]) * t];
  };
  /** The track's unit tangent at pos, the way its points run. */
  const tangent = (ti: number, pos: number): Pt => {
    const len = lenOf(ti);
    const a = pointAt(ti, Math.max(0, Math.min(len, pos - 1)));
    const b = pointAt(ti, Math.max(0, Math.min(len, pos + 1)));
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  };
  const nodes: Array<{ track: number; pos: number }> = [];
  const nodeAt = new Map<string, number>();
  const node = (track: number, pos: number): number => {
    const key = `${track}|${pos.toFixed(2)}`;
    let k = nodeAt.get(key);
    if (k === undefined) nodeAt.set(key, (k = nodes.push({ track, pos }) - 1));
    return k;
  };
  const joins: Array<[number, number]> = [];
  for (let i = 0; i < tracks.length; i++) {
    const pts = tracks[i]!.pts;
    if (pts.length < 2) continue;
    node(i, 0);
    node(i, lenOf(i));
    for (const [end, pos] of [
      [pts[0]!, 0],
      [pts[pts.length - 1]!, lenOf(i)],
    ] as const) {
      for (let j = 0; j < tracks.length; j++) {
        if (j === i || tracks[j]!.pts.length < 2) continue;
        const q = project(j, end);
        // A reversing goods-branch leaves its parent track by a turnout at pos 0; don't let an
        // adjacent track endpoint grazing the diverging lead a few metres past pos 0 bypass the toe.
        if (tracks[j]!.role === 'goods-branch' && q.pos > 0.5 && q.pos < 20) continue;
        if (q.dist <= JOIN_M) joins.push([node(i, pos), node(j, q.pos)]);
      }
    }
  }
  // Start states: every node within each start run (and its ends), heading the way the run goes.
  const startStates: Array<[number, 1 | -1, 0 | 1]> = [];
  for (const st of starts) {
    if (!tracks[st.track] || st.pts.length < 2) continue;
    const p0 = project(st.track, st.pts[0]!).pos;
    const p1 = project(st.track, st.pts[st.pts.length - 1]!).pos;
    const h: 1 | -1 = p1 >= p0 ? 1 : -1;
    node(st.track, p0);
    node(st.track, p1);
    const lo = Math.min(p0, p1);
    const hi = Math.max(p0, p1);
    // A train standing at the start of its run (`atStart`: at a siding's buffers) sets off from there;
    // one running along it (its own line) may leave it anywhere along it.
    nodes.forEach((n, k) => {
      const at = st.atStart ? Math.abs(n.pos - p0) <= 1e-6 : n.pos >= lo - 1e-6 && n.pos <= hi + 1e-6;
      if (n.track === st.track && at) startStates.push([k, h, st.engineAhead === false ? 0 : 1]);
    });
  }
  if (startStates.length === 0) return null;
  const byTrack = new Map<number, number[]>();
  nodes.forEach((n, k) => (byTrack.get(n.track) ?? byTrack.set(n.track, []).get(n.track)!).push(k));
  for (const ks of byTrack.values()) ks.sort((x, y) => nodes[x]!.pos - nodes[y]!.pos);
  const motion = (k: number, h: 1 | -1): Pt => {
    const t = tangent(nodes[k]!.track, nodes[k]!.pos);
    return [t[0] * h, t[1] * h];
  };
  // A state: the node, the heading, whether the engine leads (e), and whether the train came to the
  // node by running along its track (m: not just over a turnout onto it, or by reversing there).
  const stateKey = (k: number, h: 1 | -1, e: 0 | 1, m: 0 | 1 = 0): number => ((k * 2 + (h > 0 ? 1 : 0)) * 2 + e) * 2 + m;
  const nodeOf = (key: number): number => key >> 3;
  const headingOf = (key: number): 1 | -1 => ((key >> 2) & 1 ? 1 : -1);
  const engineOf = (key: number): 0 | 1 => ((key >> 1) & 1) as 0 | 1;
  const dist = new Map<number, number>();
  const prev = new Map<number, number>();
  const open: Array<[number, number, 1 | -1, 0 | 1, 0 | 1]> = [];
  for (const [k, h, e] of startStates) {
    dist.set(stateKey(k, h, e), 0);
    open.push([0, k, h, e, 0]);
  }
  const done = new Set<number>();
  const relax = (fromKey: number, d: number, k: number, h: 1 | -1, e: 0 | 1, m: 0 | 1 = 0): void => {
    const key = stateKey(k, h, e, m);
    if (d < (dist.get(key) ?? Infinity)) {
      dist.set(key, d);
      prev.set(key, fromKey);
      open.push([d, k, h, e, m]);
    }
  };
  let reached = -1;
  const isGoal = (k: number, h: 1 | -1, e: 0 | 1): boolean => {
    const n = nodes[k]!;
    const ks = byTrack.get(n.track)!;
    const farEnd = h > 0 ? n.pos >= lenOf(n.track) - 1e-6 : n.pos <= 1e-6;
    const beyond = joins.some(([a, b]) => a === k || b === k);
    return goal({
      track: n.track,
      heading: h,
      atFarEnd: farEnd && !beyond,
      engineAhead: e === 1,
      onPath: (pts) => {
        const p0 = project(n.track, pts[0]!).pos;
        const p1 = project(n.track, pts[pts.length - 1]!).pos;
        return n.pos >= Math.min(p0, p1) - 1e-6 && n.pos <= Math.max(p0, p1) + 1e-6 && (p1 >= p0 ? 1 : -1) === h;
      },
    }) && ks.length > 0;
  };
  while (open.length > 0) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (open[i]![0] < open[bi]![0]) bi = i;
    const [d, k, h, e, m] = open.splice(bi, 1)[0]!;
    const key = stateKey(k, h, e, m);
    if (done.has(key) || d > (dist.get(key) ?? Infinity)) continue;
    done.add(key);
    if (isGoal(k, h, e)) {
      reached = key;
      break;
    }
    const n = nodes[k]!;
    const ks = byTrack.get(n.track)!;
    const idx = ks.indexOf(k);
    const next = ks[idx + h];
    if (next !== undefined && (e === 1 || !leadOnly(n.track))) relax(key, d + Math.abs(nodes[next]!.pos - n.pos) * (e === 1 ? 1 : PROPEL_FACTOR), next, h, e, 1);
    const atEnd = h > 0 ? n.pos >= lenOf(n.track) - 1e-6 : n.pos <= 1e-6;
    const turn = canTurn(n.track, atEnd, pointAt(n.track, n.pos), m === 1);
    // Setting back: the engine stays at its end, so it now pushes (or leads, if it pushed).
    if (turn.shunt) relax(key, d + TURN_COST_M, k, (-h) as 1 | -1, (1 - e) as 0 | 1);
    // Running round: the engine changes ends, so it is at the same end of the train's travel as before.
    if (turn.runRound) relax(key, d + TURN_COST_M + RUN_ROUND_COST_M, k, (-h) as 1 | -1, e);
    for (const [a, b] of joins) {
      if (a !== k && b !== k) continue;
      const o = a === k ? b : a;
      if (e === 0 && leadOnly(nodes[o]!.track)) continue;
      const mv = motion(k, h);
      for (const ho of [1, -1] as const) {
        const mo = motion(o, ho);
        if (mv[0] * mo[0] + mv[1] * mo[1] > 0.7) relax(key, d, o, ho, e);
      }
    }
  }
  if (reached < 0) return null;
  const chain: number[] = [];
  for (let key: number | undefined = reached; key !== undefined; key = prev.get(key)) chain.unshift(key);
  const out: Array<{ track: number; pts: Pt[]; engineAhead: boolean }> = [];
  for (let i = 0; i + 1 < chain.length; i++) {
    const a = nodes[nodeOf(chain[i]!)]!;
    const b = nodes[nodeOf(chain[i + 1]!)]!;
    if (a.track !== b.track || Math.abs(b.pos - a.pos) < 1e-6) continue;
    const pts = tracks[a.track]!.pts;
    const c = cum[a.track]!;
    const lo = Math.min(a.pos, b.pos);
    const hi = Math.max(a.pos, b.pos);
    const seg: Pt[] = [pointAt(a.track, lo)];
    for (let j = 0; j < pts.length; j++) if (c[j]! > lo && c[j]! < hi) seg.push(pts[j]!);
    seg.push(pointAt(a.track, hi));
    if (b.pos < a.pos) seg.reverse();
    const last = out[out.length - 1];
    const sameRun = last && last.track === a.track && headingOf(chain[i]!) === headingOf(chain[i - 1]!) && engineOf(chain[i]!) === engineOf(chain[i - 1]!);
    if (sameRun) last!.pts.push(...seg.slice(1));
    else out.push({ track: a.track, pts: seg, engineAhead: engineOf(chain[i]!) === 1 });
  }
  return out;
}

/** A main-line lane of the layout as `assignStationServices` reads it (station coordinates). */
interface AssignLane {
  y: number;
  role: StationTrackRole;
  connA: boolean;
  connB: boolean;
  /** Index into the layout's tracks. */
  track: number;
  /** The lane's polyline, a side to b side. */
  pts: Array<[number, number]>;
  /** The running line it leaves at each end (its own y where it continues one straight). */
  runY: { a: number; b: number };
}

interface AssignInput {
  calls: readonly StationCall[];
  params: RailEraParams;
  terminus: boolean;
  lanes: readonly AssignLane[];
  tracks: StationTrack[];
  freightTracks: readonly number[];
  /** Tracks the goods depot's loading bank and cattle dock serve (where its wagons are set back to). */
  goodsPlatformTracks?: readonly number[];
  doubleAt: { a: boolean; b: boolean };
  trackSpacingM: number;
  turnoutN: number;
  throatEndsM: { a: number; b: number };
  /** |s| of each end's platform zone edge (where the throat's plain track begins). */
  zoneM: { a: number; b: number };
  /** |s| of the inner end of each throat's crossover (its outer end is a crossover's length further out). */
  crossoverM: { a: number; b: number };
  platformEndsM: { a: number; b: number };
  platformHalfM: number;
  /** Side (sign of y) of the goods yard (or a depot station's exchange yard) beside the platforms, or null. */
  goodsSide: 1 | -1 | null;
  /** A depot station's exchange sidings (empty: none, its goods trains work the branch themselves). */
  exchangeSidings?: readonly number[];
  /** The service id its trip train is drawn under (`tripServiceIdFor`). */
  tripServiceId?: number;
  /** The way of travel along the axis for which the exchange lead trails. */
  exchangeTrailing?: 'aToB' | 'bToA';
  /** Side of the station building (the town side where it has none). */
  buildingSide: 1 | -1;
  toWorld: (s: number, y: number) => Pt;
}

/**
 * Which track each service uses at the station, per direction of travel along its axis (owner
 * 2026-11-26: "I can't actually see what lines go to which platforms"), and its way through the
 * station on that track, for drawing (tiles city-tile.ts draws each as a stripe beside its track in
 * the service's colour). Computed from the calls (the services' kinds, trains a day, ends and
 * whether they stop) and the laid-out tracks at the point of use, never stored per line, so it
 * follows any edit to the lines. Rules, in order of the calls (trains a day, most first, then service
 * id; reasons from reports/Railway station layout and freight.md, L, and Train frequency and
 * platform need.md, T):
 * 1. A stopping passenger train running through stands at a platform track of its direction (L:
 *    platform tracks are per direction of travel). Where its direction has several, it takes the
 *    least loaded (load = trains a day, a goods train counting `goodsPathWeight`, T rule 1), ties
 *    going to the track nearest the station building (the platform passengers reach first). A
 *    direction laid without a platform (every stopping train turns back) is passed on its running line.
 * 2. A train running through without stopping (an express passing, a goods train where the station
 *    handles no goods) takes the through (platformless) track of its direction where there is one
 *    (T: through roads exist for trains passing standing ones), else a platform track as rule 1.
 * 3. A goods train that calls takes, in each direction, that direction's track nearest the goods
 *    side (the yard's side, or the side the goods branch leaves by; the building's where neither
 *    shows): the track its lead or branch is reached from, since goods trains leave the running
 *    lines backwards into the sidings (L). Yard tracks carry no service. Where the station's goods
 *    go to a depot on a goods branch, the goods trains calling are drawn along the branch too.
 * 4. A train that turns back (it comes in and goes out by one end, a short working's end or a
 *    terminus) uses a bay at that end, both ways, balanced as rule 1 (L: "a service that terminates
 *    at a through station gets a bay"; a terminus is all bays). A goods train turning back takes the
 *    bay or track nearest the goods side (rule 3); a train turning back where its end has no bay
 *    comes in on its arriving direction's track to the far platform end and leaves back along it
 *    (rules 1 and 3), crossing to its own running line at the throat as from a bay, so its line at
 *    the station is one (owner 2026-11-26: broken lines).
 * 5. A service is one line at the station: its calls that use it alike (its own trains and short
 *    workings over the same ends) are taken together, with their trains a day added, and a service
 *    already on a track one way keeps its one place there (its trains are one line on the map).
 * Drawing: each assignment's path runs from the throat end it comes in by along the running line
 * of its direction (left-hand running: a→b on +y at a double end), over a crossover where its track
 * is reached from the other running line, through the turnouts onto its track, and out the same
 * way at the other end (or to the buffers of a bay, or the far platform end). It is drawn on that
 * track (owner 2026-11-26: lines must run on the rail and into the platforms), as one band of the
 * services sharing the track, side by side across it by service id (`bands`), blending at each end
 * into its band on the running line there, which is the open line's order beyond (by id), so the
 * two meet. The open line is drawn double, so at a single-track end a path is moved half a track
 * spacing to the left of travel there, onto the open line's track, back to its own over the turnout.
 */
export function assignStationServices(inp: AssignInput): StationServicePath[] {
  const { calls, lanes, tracks, params } = inp;
  const d = inp.trackSpacingM;
  const N = inp.turnoutN;
  const left = (dir: 'aToB' | 'bToA'): 1 | -1 => (dir === 'aToB' ? 1 : -1);
  const other = (dir: 'aToB' | 'bToA'): 'aToB' | 'bToA' => (dir === 'aToB' ? 'bToA' : 'aToB');
  const ofDir = (dir: 'aToB' | 'bToA', roles: readonly StationTrackRole[]): number[] =>
    lanes.flatMap((ln, i) => (roles.includes(ln.role) && ln.y * left(dir) > 0 && ln.connA && ln.connB ? [i] : []));
  const bays = (e: 'a' | 'b'): number[] => lanes.flatMap((ln, i) => (ln.role === 'bay' && (e === 'a' ? ln.connA : ln.connB) ? [i] : []));

  // The goods side: the yard's, else the side the goods branch leaves the station by, else the building's.
  let goodsSide = inp.goodsSide;
  const branchTrack = inp.freightTracks.find((t) => tracks[t]?.role === 'goods-branch');
  if (goodsSide === null && branchTrack !== undefined) {
    const p = tracks[branchTrack]!.pts[0]!;
    const o = inp.toWorld(0, 0);
    const l1 = inp.toWorld(0, 1);
    goodsSide = (p[0] - o[0]) * (l1[0] - o[0]) + (p[1] - o[1]) * (l1[1] - o[1]) >= 0 ? 1 : -1;
  }
  const gSide = goodsSide ?? inp.buildingSide;

  const load = new Map<number, number>();
  const pick = (cands: readonly number[]): number => {
    let best = -1;
    for (const i of cands) {
      if (best < 0) {
        best = i;
        continue;
      }
      const li = load.get(i) ?? 0;
      const lb = load.get(best) ?? 0;
      if (li < lb - 1e-9 || (Math.abs(li - lb) <= 1e-9 && lanes[i]!.y * inp.buildingSide > lanes[best]!.y * inp.buildingSide + 1e-9)) best = i;
    }
    return best;
  };
  const nearestGoods = (cands: readonly number[]): number => {
    let best = -1;
    for (const i of cands) if (best < 0 || lanes[i]!.y * gSide > lanes[best]!.y * gSide + 1e-9) best = i;
    return best;
  };

  // ---- Paths in station coordinates.
  const facingLaid = new Set<'a' | 'b'>();
  const runYFor = (dir: 'aToB' | 'bToA', e: 'a' | 'b'): number => (inp.doubleAt[e] ? (left(dir) * d) / 2 : 0);
  /** From throat end `e` inwards to the start of lane `li`'s own points there: the running line, and a crossover onto the lane's running line where it is the other one. */
  const approach = (e: 'a' | 'b', dir: 'aToB' | 'bToA', li: number): Array<[number, number]> => {
    const sgn = e === 'a' ? -1 : 1;
    const yRun = runYFor(dir, e);
    const laneRun = lanes[li]!.runY[e];
    const out: Array<[number, number]> = [[sgn * inp.throatEndsM[e], yRun]];
    const delta = laneRun - yRun;
    if (Math.abs(delta) > 0.05) {
      const c0 = inp.crossoverM[e];
      const xl = divergeLength(delta, N);
      const xover = divergePts(sgn * (c0 + xl), yRun, -sgn, delta, N);
      out.push(...xover);
      // The throat's crossover runs from the +y line out to the −y line in; a train crossing the
      // other way (−y out to +y in) needs the facing one beside it, a scissors crossover (L, throat).
      if (yRun < 0 && !facingLaid.has(e)) {
        facingLaid.add(e);
        tracks.push({ role: 'crossover', pts: xover.map(([s, y]) => inp.toWorld(s, y)) });
      }
    }
    return out;
  };
  /** Lane `li`'s points inwards from end `e`, cut at the far platform end when `cut`. */
  const laneFrom = (e: 'a' | 'b', li: number, cut: boolean): Array<[number, number]> => {
    const pts = e === 'a' ? [...lanes[li]!.pts] : [...lanes[li]!.pts].reverse();
    if (!cut) return pts;
    const stopS = e === 'a' ? inp.platformHalfM : -inp.platformHalfM;
    const past = (s: number): boolean => (e === 'a' ? s > stopS : s < stopS);
    const out: Array<[number, number]> = [];
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k]!;
      if (!past(p[0])) {
        out.push(p);
        continue;
      }
      const q = out[out.length - 1];
      if (q) {
        const t = (stopS - q[0]) / (p[0] - q[0] || 1e-9);
        out.push([stopS, q[1] + (p[1] - q[1]) * t]);
      }
      break;
    }
    return out;
  };
  const join = (parts: Array<Array<[number, number]>>): Array<[number, number]> => {
    const out: Array<[number, number]> = [];
    for (const part of parts) {
      for (const p of part) {
        const q = out[out.length - 1];
        if (!q || Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) > 1e-6) out.push(p);
      }
    }
    return out;
  };
  /** How far a point at s is into end e's blend: 1 from where its lane leaves the running line outwards, 0 from the platform end inwards. */
  const blend = (e: 'a' | 'b', s: number, li: number): number => {
    const sgn = e === 'a' ? -1 : 1;
    const along = s * sgn;
    if (along <= 0) return 0;
    const ln = lanes[li]!;
    const first = e === 'a' ? ln.pts[0] : ln.pts[ln.pts.length - 1];
    const inner = inp.platformEndsM[e];
    const toeAt = first && Math.abs(first[1] - ln.y) > 0.05 ? Math.abs(first[0]) : inp.zoneM[e];
    const outer = Math.max(inner + 1, toeAt);
    return Math.max(0, Math.min(1, (along - inner) / (outer - inner)));
  };

  const paths: StationServicePath[] = [];
  const onTrack = new Set<string>();
  const assign = (
    serviceId: number,
    dir: 'aToB' | 'bToA',
    role: 'through' | 'in' | 'out',
    li: number,
    e: 'a' | 'b' | null,
    cut: boolean,
  ): void => {
    const ln = lanes[li]!;
    if (ln.track < 0) return;
    const t = tracks[ln.track]!;
    // A service already on this track this way (its through trains, where its short workings also
    // turn back on it) keeps its one place there: the paths coincide on the track.
    const own = `${li}|${dir}|${serviceId}`;
    if (!onTrack.has(own)) {
      onTrack.add(own);
      (t.services ??= []).push({ serviceId, dir });
    }
    let local: Array<[number, number]>;
    let from: 'a' | 'b' | null;
    let to: 'a' | 'b' | null;
    if (role === 'through') {
      from = dir === 'aToB' ? 'a' : 'b';
      to = dir === 'aToB' ? 'b' : 'a';
      const inner = laneFrom(from, li, false);
      local = join([approach(from, dir, li), inner, [...approach(to, dir, li)].reverse()]);
    } else {
      // In by end e (arriving direction) or out by it (the path laid inwards, then turned round).
      const inwards = join([approach(e!, dir, li), laneFrom(e!, li, cut)]);
      local = role === 'in' ? inwards : [...inwards].reverse();
      from = role === 'in' ? e : null;
      to = role === 'out' ? e : null;
    }
    // Points where the blend into each end begins and ends (the platform zone's edge, the plain
    // track's), so a straight path's band settles to its own track's between them.
    const breaks = [-inp.zoneM.a, -inp.platformEndsM.a, inp.platformEndsM.b, inp.zoneM.b];
    const dense: Array<[number, number]> = [];
    for (let i = 0; i < local.length; i++) {
      const q = local[i]!;
      if (i > 0) {
        const o = local[i - 1]!;
        const cuts = breaks.filter((b) => (b - o[0]) * (b - q[0]) < 0).sort((x, y2) => (q[0] > o[0] ? x - y2 : y2 - x));
        for (const b of cuts) {
          const t = (b - o[0]) / (q[0] - o[0]);
          dense.push([b, o[1] + (q[1] - o[1]) * t]);
        }
      }
      dense.push(q);
    }
    const pts: Pt[] = [];
    const endWeights: number[] = [];
    for (const [s, y] of dense) {
      const sideEnd: 'a' | 'b' = s < 0 ? 'a' : 'b';
      const w = blend(sideEnd, s, li);
      const q = from === sideEnd ? -w : to === sideEnd ? w : 0;
      // At a single-track end the open line's stripes sit beside a double line's ground (rule above).
      const shift = !inp.doubleAt[sideEnd] && q !== 0 ? (left(dir) * d * Math.abs(q)) / 2 : 0;
      pts.push(inp.toWorld(s, y + shift));
      endWeights.push(q);
    }
    if (pts.length >= 2) paths.push({ serviceId, dir, role, track: ln.track, from, to, pts, endWeights, bands: [], trackBand: [0, 1], endBands: { from: null, to: null } });
  };

  // A service's calls that use the station alike (its own trains and short workings over the same
  // ends) are its one line here: one track, its trains a day together.
  const merged = new Map<string, StationCall>();
  for (const c of calls) {
    const key = `${c.serviceId}|${c.kind}|${c.stops}|${[...c.ends].sort().join('')}`;
    const m = merged.get(key);
    merged.set(key, m ? { ...m, trainsPerDay: m.trainsPerDay + c.trainsPerDay } : c);
  }
  const order = [...merged.values()].sort((p, q) => q.trainsPerDay - p.trainsPerDay || p.serviceId - q.serviceId);
  const goodsCalling: number[] = [];
  for (const call of order) {
    if (!(call.trainsPerDay > 0) || call.ends.length === 0) continue;
    const goods = call.kind === 'goods';
    const weight = call.trainsPerDay * (goods ? params.goodsPathWeight : 1);
    const addLoad = (li: number): void => {
      load.set(li, (load.get(li) ?? 0) + weight);
    };
    if (goods && call.stops && !goodsCalling.includes(call.serviceId)) goodsCalling.push(call.serviceId);
    if (call.ends.length === 2 && !inp.terminus) {
      for (const dir of ['aToB', 'bToA'] as const) {
        const platform = ofDir(dir, ['platform', 'running']);
        const through = ofDir(dir, ['through']);
        let li: number;
        if (goods && call.stops) li = nearestGoods([...platform, ...through]);
        else if (!call.stops && through.length > 0) li = pick(through);
        else li = pick(platform.length > 0 ? platform : through);
        if (li < 0) continue;
        assign(call.serviceId, dir, 'through', li, null, false);
        addLoad(li);
      }
      continue;
    }
    // Turning back at its one end (a terminus: always its a end).
    const e: 'a' | 'b' = inp.terminus ? 'a' : call.ends[0]!;
    const inDir: 'aToB' | 'bToA' = e === 'a' ? 'aToB' : 'bToA';
    const bayHere = bays(e);
    if (bayHere.length > 0) {
      const li = goods ? nearestGoods(bayHere) : pick(bayHere);
      assign(call.serviceId, inDir, 'in', li, e, false);
      assign(call.serviceId, other(inDir), 'out', li, e, false);
      addLoad(li);
      continue;
    }
    // No bay: it stands at its arriving direction's track to the far platform end and leaves back
    // along the same track (its engine having run round it), crossing to its own running line at the
    // throat as a train leaving a bay does, so its line is one (owner 2026-11-26: broken lines).
    const cands = [...ofDir(inDir, ['platform', 'running']), ...ofDir(inDir, ['through'])];
    const li = goods ? nearestGoods(cands) : pick(cands);
    if (li < 0) continue;
    assign(call.serviceId, inDir, 'in', li, e, true);
    assign(call.serviceId, other(inDir), 'out', li, e, true);
    addLoad(li);
  }
  // Goods at a station whose goods go to a depot (rule 3; rule 9c of the plan; G =
  // reports/Steam goods working and engine turning.md; owner 2026-11-26: every train works engine
  // first, never propelled along a running line). Each train is drawn on the tracks it actually runs
  // over (`routeTrain`: along tracks and through turnouts only the way a train can run, reversing
  // only where its engine can run round it or at a headshunt's end):
  // - With exchange sidings, a goods train calling runs no further than them (G rule 1): from where
  //   it leaves its own path at the station, it sets back into the inward road to its buffers (G rule
  //   12: by the trailing lead and the headshunt), leaving the depot's wagons; draws out and sets back
  //   into the outward road for the depot's wagons; and leaves from there to the running line it
  //   leaves by. The trip train (G rule 2, drawn under `tripServiceId`) takes the inward road's
  //   wagons to the depot engine first (its engine runs round on the station's tracks where it must),
  //   along the branch to the neck, on to the end of the headshunt, and sets them back to the loading
  //   bank; it leaves with the depot's wagons made up in the longest siding, by its far end over the
  //   depot's loop (its engine runs round on it, G rule 15), and runs back along the branch into the
  //   outward road.
  // - Without them (`exchangeFallback`), each goods train calling works the branch itself in the same
  //   way: in off its own path onto the branch, the depot, and out to the running line it leaves by.
  const exchange = inp.exchangeSidings ?? [];
  if (branchTrack !== undefined && goodsCalling.length > 0) {
    const toLocal = (() => {
      const o = inp.toWorld(0, 0);
      const ux = inp.toWorld(1, 0);
      const ax: Pt = [ux[0] - o[0], ux[1] - o[1]];
      return (q: Pt): number => (q[0] - o[0]) * ax[0] + (q[1] - o[1]) * ax[1];
    })();
    // Where a train may reverse: on a station running or platform track (its engine runs round it over
    // the crossovers at both throats), in a bay or on its run-round loop (laid for that), or at the far
    // end of a headshunt (drawn out onto it, set back).
    const trackLenOf = (ti: number): number => {
      const q = tracks[ti]!.pts;
      let len = 0;
      for (let i = 1; i < q.length; i++) len += Math.hypot(q[i]![0] - q[i - 1]![0], q[i]![1] - q[i - 1]![1]);
      return len;
    };
    /** Where a train `trainM` metres long may reverse. */
    const canTurnFor = (trainM: number) => (ti: number, atFarEnd: boolean, at: Pt, arrivedAlong: boolean): TurnAllowed => {
      const r = tracks[ti]!.role;
      const none = { shunt: false, runRound: false };
      // Drawn out onto a headshunt and set back from its far end.
      if (r === 'headshunt') return { shunt: atFarEnd, runRound: false };
      // The station's loop where it holds the train (the depot's loop is worked by the depot's own
      // moves), or a bay (its release crossover): set back, or the engine runs round its train.
      // (Run round there once it has run along the loop to its far end, the whole train on it.)
      if (r === 'run-round') return inp.freightTracks.includes(ti) ? none : { shunt: true, runRound: arrivedAlong && atFarEnd && trackLenOf(ti) >= trainM };
      if (r === 'bay') return { shunt: true, runRound: true };
      // A station's own running or platform track: set back anywhere; its engine can run round it only
      // where it stands between the turnouts that join the tracks at each throat, and they are far
      // enough apart to hold it (the engine leaves it at one end, passes it on another track and comes
      // back on at the other).
      if (r === 'platform' || r === 'running' || r === 'through') {
        const sAt = toLocal(at);
        const zb = inp.terminus ? inp.zoneM.a : inp.zoneM.b;
        const between = arrivedAlong && sAt >= -inp.zoneM.a - 1e-6 && sAt <= zb + 1e-6 && inp.zoneM.a + zb >= trainM;
        return { shunt: true, runRound: between };
      }
      return none;
    };
    const goodsTrainM = goodsTrainLengthFor(params);
    const tripM = tripTrainLengthFor(params);
    let canTurn = canTurnFor(goodsTrainM);
    const push = (serviceId: number, piece: { track: number; pts: Pt[]; engineAhead?: boolean }): void => {
      if (piece.pts.length < 2) return;
      const dir: 'aToB' | 'bToA' = toLocal(piece.pts[piece.pts.length - 1]!) >= toLocal(piece.pts[0]!) ? 'aToB' : 'bToA';
      const t = tracks[piece.track]!;
      if (!(t.services ?? []).some((x) => x.serviceId === serviceId)) (t.services ??= []).push({ serviceId, dir });
      paths.push({
        serviceId,
        dir,
        role: 'branch',
        track: piece.track,
        from: null,
        to: null,
        pts: piece.pts,
        engineLeads: piece.engineAhead ?? true,
        endWeights: piece.pts.map(() => 0),
        bands: [],
        trackBand: [0, 1],
        endBands: { from: null, to: null },
      });
    };
    const branchLen = tracks[branchTrack]!.pts.length;
    const trackLen = (ti: number): number => {
      const q = tracks[ti]!.pts;
      let l = 0;
      for (let i = 1; i < q.length; i++) l += Math.hypot(q[i]![0] - q[i - 1]![0], q[i]![1] - q[i - 1]![1]);
      return l;
    };
    const sidingsAtBank = (inp.goodsPlatformTracks ?? []).filter((ti) => tracks[ti]?.role === 'siding');
    const depotSidings = inp.freightTracks.filter((ti) => tracks[ti]?.role === 'siding');
    const bankSidings = sidingsAtBank.length > 0 ? sidingsAtBank : depotSidings;
    /** A start in a siding at its buffers, heading out of it (its last 12 m, travelled away from the buffers). */
    const fromBuffers = (ti: number): { track: number; pts: Pt[]; atStart: true } => {
      const sp = tracks[ti]!.pts;
      const e1 = sp[sp.length - 1]!;
      const e0 = sp[sp.length - 2]!;
      const sl = Math.hypot(e1[0] - e0[0], e1[1] - e0[1]) || 1;
      const back: Pt = [e1[0] + ((e0[0] - e1[0]) * Math.min(12, sl)) / sl, e1[1] + ((e0[1] - e1[1]) * Math.min(12, sl)) / sl];
      return { track: ti, pts: [e1, back], atStart: true };
    };
    /** From a train's own lines into the station: where it leaves them for the goods and rejoins them. */
    /** Routes a train off its own lines to the goods and back; whether it gets there and away. */
    const leaveOwn = (serviceId: number, goal: (st: TrainState) => boolean, startOut: { track: number; pts: Pt[]; atStart?: boolean }, trailing?: 'aToB' | 'bToA'): boolean => {
      const own = paths.filter((p) => p.serviceId === serviceId && p.role !== 'branch');
      let ins = own.filter((p) => p.role === 'in' || p.role === 'through');
      let outs = own.filter((p) => p.role === 'out' || p.role === 'through');
      // G rule 12: "A facing connection needs a run-round loop, or is served on the return trip." A
      // train running through both ways works the exchange only the way its lead trails, and passes
      // it the other way; one that only ever comes in facing it runs round on the station's tracks.
      if (trailing && ins.some((p) => p.dir === trailing)) {
        ins = ins.filter((p) => p.dir === trailing);
        outs = outs.filter((p) => p.role === 'out' || p.dir === trailing);
      }
      // Its own lines at the station run only as far as it really goes on them (owner 2026-11-26: a
      // goods train for the depot was drawn on into the passenger platform): the line it comes in on
      // ends where it turns off for the goods, the line it leaves by starts where it rejoins it.
      const routeIn = new Map<StationServicePath, Array<{ track: number; pts: Pt[]; engineAhead: boolean }>>();
      const routeOut = new Map<StationServicePath, Array<{ track: number; pts: Pt[]; engineAhead: boolean }>>();
      for (const inP of ins) {
        const r = routeTrain(tracks, [{ track: inP.track, pts: inP.pts }], goal, canTurn);
        if (r && r.length > 0) routeIn.set(inP, r);
      }
      for (const outP of outs) {
        // Away engine first.
        const r = routeTrain(tracks, [startOut], (st) => st.track === outP.track && st.onPath(outP.pts) && st.engineAhead, canTurn);
        if (r && r.length > 0) routeOut.set(outP, r);
      }
      // A train goes in only where it can also come out (a through train's line is cut only where both
      // its way in and its way out exist; otherwise it passes the station that way unbroken).
      const anyIn = [...routeIn.keys()].some((p) => p.role !== 'through' || routeOut.has(p));
      const anyOut = [...routeOut.keys()].some((p) => p.role !== 'through' || routeIn.has(p));
      const usable = (p: StationServicePath): boolean => (p.role === 'through' ? routeIn.has(p) && routeOut.has(p) : p.role === 'in' ? routeIn.has(p) && anyOut : routeOut.has(p) && anyIn);
      const keepTo = new Map<StationServicePath, Pt>();
      const keepFrom = new Map<StationServicePath, Pt>();
      for (const [p, r] of routeIn) {
        if (!usable(p)) continue;
        for (const piece of r) push(serviceId, piece);
        keepTo.set(p, r[0]!.pts[0]!);
      }
      for (const [p, r] of routeOut) {
        if (!usable(p)) continue;
        for (const piece of r) push(serviceId, piece);
        const last = r[r.length - 1]!;
        keepFrom.set(p, last.pts[last.pts.length - 1]!);
      }
      for (const p of own) {
        const to = keepTo.get(p);
        const from = keepFrom.get(p);
        if (!to && !from) continue;
        paths.splice(paths.indexOf(p), 1);
        // A through train's line is cut into the part it comes in on and the part it leaves by.
        if (to) paths.push(cutPath(p, null, to));
        if (from) paths.push(cutPath(p, from, null));
      }
      return keepTo.size > 0 && keepFrom.size > 0;
    };
    const branchStart = { track: branchTrack, pts: [tracks[branchTrack]!.pts[1]!, tracks[branchTrack]!.pts[0]!] };
    /** The depot's working, from the branch's station end: along it, to the loading bank, and away over the loop. */
    const workDepot = (serviceId: number): void => {
      push(serviceId, { track: branchTrack, pts: tracks[branchTrack]!.pts.map((q): Pt => [q[0], q[1]]) });
      const branchEnd = tracks[branchTrack]!.pts;
      const toBank = routeTrain(
        tracks,
        [{ track: branchTrack, pts: [branchEnd[branchLen - 2]!, branchEnd[branchLen - 1]!] }],
        (st) => bankSidings.includes(st.track) && st.atFarEnd && !st.engineAhead,
        canTurn,
      );
      for (const piece of toBank ?? []) push(serviceId, piece);
      const bankRoad = toBank && toBank.length > 0 ? toBank[toBank.length - 1]!.track : -1;
      // Leaving engine first: the train is made up in the longest siding and leaves by its far end over
      // the depot's loop onto the branch towards the station (the engine runs round it on the loop).
      // The siding the depot's loop leaves (siding 0, laid the longest): where the loop's points lie on
      // it; else the longest by measure.
      const loopTrack = inp.freightTracks.find((ti) => tracks[ti]?.role === 'run-round');
      const loopToe = loopTrack !== undefined ? tracks[loopTrack]!.pts[0] : undefined;
      const distToPolyline = (q: Pt, pts: readonly Pt[]): number => {
        let m = Infinity;
        for (let i = 0; i + 1 < pts.length; i++) {
          const [ax, ay] = pts[i]!;
          const [bx, by] = pts[i + 1]!;
          const dx = bx - ax;
          const dy = by - ay;
          const l2 = dx * dx + dy * dy;
          const t = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - ax) * dx + (q[1] - ay) * dy) / l2)) : 0;
          m = Math.min(m, Math.hypot(ax + dx * t - q[0], ay + dy * t - q[1]));
        }
        return m;
      };
      const onLoop = loopToe ? depotSidings.find((ti) => distToPolyline(loopToe, tracks[ti]!.pts) <= 0.5) : undefined;
      const longest = onLoop ?? depotSidings.reduce<number>((a, b) => (a < 0 || (tracks[b]!.pts.length > 1 && trackLen(b) > trackLen(a)) ? b : a), -1);
      if (longest >= 0) {
        // Out of the loading road engine first and set back into the longest siding, where the depot's
        // wagons are made up (its line runs on unbroken from the bank to the loop, owner 2026-11-26).
        let stood: Pt | null = null;
        if (bankRoad >= 0 && bankRoad !== longest) {
          // Set back along it past the loop's points (its end there is joined to the loop, no buffer stop).
          const lp = tracks[longest]!.pts;
          const past: readonly Pt[] = loopToe ? [loopToe, lp[lp.length - 1]!] : [lp[lp.length - 2]!, lp[lp.length - 1]!];
          const toLongest = routeTrain(tracks, [fromBuffers(bankRoad)], (st) => st.track === longest && st.heading > 0 && !st.engineAhead && st.onPath(past), canTurn);
          for (const piece of toLongest ?? []) push(serviceId, piece);
          const last = toLongest?.[toLongest.length - 1];
          if (last && last.track === longest) stood = last.pts[last.pts.length - 1]!;
        }
        // From its buffer end (the last 12 m of it, past the loop's points), heading for the buffers.
        const sp = tracks[longest]!.pts;
        const e1 = sp[sp.length - 1]!;
        const e0 = sp[sp.length - 2]!;
        const sl = Math.hypot(e1[0] - e0[0], e1[1] - e0[1]) || 1;
        const back: Pt = [e1[0] + ((e0[0] - e1[0]) * Math.min(12, sl)) / sl, e1[1] + ((e0[1] - e1[1]) * Math.min(12, sl)) / sl];
        // From where it was set back to, where it was (its line runs on from there).
        const from = stood ? { track: longest, pts: [stood, e1], atStart: true } : { track: longest, pts: [back, e1] };
        const away = routeTrain(tracks, [from], (st) => st.track === branchTrack && st.heading < 0 && st.engineAhead, () => ({ shunt: false, runRound: false }));
        for (const piece of away ?? []) push(serviceId, piece);
      }
    };
    if (exchange.length > 0) {
      const inRoad = exchange[0]!;
      const outRoad = exchange[Math.min(1, exchange.length - 1)]!;
      for (const serviceId of goodsCalling) {
        // Wagons first into the road (the engine pushing them in from its end).
        const worked = leaveOwn(serviceId, (st) => st.track === inRoad && st.atFarEnd && !st.engineAhead, fromBuffers(outRoad), inp.exchangeTrailing);
        if (worked && outRoad !== inRoad) {
          const shunt = routeTrain(tracks, [fromBuffers(inRoad)], (st) => st.track === outRoad && st.atFarEnd && !st.engineAhead, canTurn);
          for (const piece of shunt ?? []) push(serviceId, piece);
        }
      }
      const trip = inp.tripServiceId;
      if (trip !== undefined) {
        canTurn = canTurnFor(tripM);
        const out = routeTrain(tracks, [fromBuffers(inRoad)], (st) => st.track === branchTrack && st.heading > 0 && st.engineAhead, canTurn);
        for (const piece of out ?? []) push(trip, piece);
        workDepot(trip);
        const home = routeTrain(tracks, [branchStart], (st) => st.track === outRoad && st.atFarEnd && !st.engineAhead, canTurn);
        for (const piece of home ?? []) push(trip, piece);
      }
    } else {
      for (const serviceId of goodsCalling) {
        if (leaveOwn(serviceId, (st) => st.track === branchTrack && st.heading > 0 && st.engineAhead, branchStart)) workDepot(serviceId);
      }
    }
  }

  // Bands (rule 5: a service is one line on a track): each track's services side by side by id;
  // at each throat end, each running line's (the services coming in or leaving by that end that way)
  // by id, the order the open line beyond has them in (tiles world-geojson.ts `band`).
  const onTrackIds = new Map<number, number[]>();
  const onRunIds = new Map<string, number[]>();
  const addId = <K>(m: Map<K, number[]>, k: K, id: number): void => {
    const l = m.get(k);
    if (!l) m.set(k, [id]);
    else if (!l.includes(id)) l.push(id);
  };
  for (const p of paths) {
    addId(onTrackIds, p.track, p.serviceId);
    if (p.from) addId(onRunIds, `${p.from}|${p.dir}`, p.serviceId);
    if (p.to) addId(onRunIds, `${p.to}|${p.dir}`, p.serviceId);
  }
  for (const l of [...onTrackIds.values(), ...onRunIds.values()]) l.sort((x, y) => x - y);
  for (const p of paths) {
    const own = onTrackIds.get(p.track)!;
    const nT = own.length;
    // A track's bands lie in one order across it whichever way a train runs on it (by id from its
    // +y side, the left of a→b travel), so a service turning back in a bay keeps its band; a path's
    // bands are counted from the left of its own travel, so a b→a path counts them from the other side.
    const kFixed = own.indexOf(p.serviceId);
    const kT = p.dir === 'aToB' ? kFixed : nT - 1 - kFixed;
    const runAt = (e: 'a' | 'b' | null): [number, number] => {
      const l = e ? onRunIds.get(`${e}|${p.dir}`) : undefined;
      return l ? [l.indexOf(p.serviceId), l.length] : [kT, nT];
    };
    const [kF, nF] = runAt(p.from);
    const [kE, nE] = runAt(p.to);
    p.trackBand = [kT, nT];
    p.endBands = { from: p.from ? [kF, nF] : null, to: p.to ? [kE, nE] : null };
    p.bands = p.endWeights.map((q): [number, number] => {
      const w = Math.abs(q);
      const [k1, n1] = q < 0 ? [kF, nF] : [kE, nE];
      return [kT + (k1 - kT) * w, nT + (n1 - nT) * w];
    });
  }
  return paths;
}

/**
 * Points round the outline of a footprint's segments, about every `stepM` metres along each side and
 * across each end: [x, y, …] pairs, for testing ground the footprint would stand on.
 */
export function footprintOutlineSamples(segs: ReadonlyArray<readonly [number, number, number, number, number]>, stepM = 8): Float64Array {
  const out: number[] = [];
  for (const [ax, ay, bx, by, r] of segs) {
    const len = Math.hypot(bx - ax, by - ay);
    const ux = len > 1e-9 ? (bx - ax) / len : 1;
    const uy = len > 1e-9 ? (by - ay) / len : 0;
    const nx = -uy;
    const ny = ux;
    const k = Math.max(1, Math.ceil(len / stepM));
    for (let i = 0; i <= k; i++) {
      const x = ax + ((bx - ax) * i) / k;
      const y = ay + ((by - ay) * i) / k;
      out.push(x + nx * r, y + ny * r, x - nx * r, y - ny * r);
      if (i === 0) out.push(x - ux * r, y - uy * r);
      if (i === k) out.push(x + ux * r, y + uy * r);
    }
  }
  return Float64Array.from(out);
}
/**
 * Whether a point (with a radius) touches the station's tracks, platforms, goods shed, building or
 * forecourt. `forStreets`: leave out the freight branch line, which streets cross at level crossings.
 */
export function onStationFootprint(layout: StationLayout | null, x: number, y: number, r: number, forStreets = false): boolean {
  if (!layout) return false;
  const b = layout.bbox;
  if (x < b[0] - r || x > b[2] + r || y < b[1] - r || y > b[3] + r) return false;
  const e = layout.localBox;
  const dx = x - layout.hub[0];
  const dy = y - layout.hub[1];
  const s = dx * layout.u[0] + dy * layout.u[1];
  if (s < e[0] - r || s > e[1] + r) return false;
  const c = dx * layout.l[0] + dy * layout.l[1];
  if (c < e[2] - r || c > e[3] + r) return false;
  return (forStreets ? layout.streetCut : layout.footprint).overlaps(x, y, r, 0);
}

/** Whether a point (with a radius) touches what a street may not cross at the station (`streetBlock`: the building and forecourt). */
export function onStationStreetBlock(layout: StationLayout, x: number, y: number, r: number): boolean {
  const b = layout.bbox;
  if (x < b[0] - r || x > b[2] + r || y < b[1] - r || y > b[3] + r) return false;
  return layout.streetBlock.overlaps(x, y, r, 0);
}

/** Whether a point (with a radius) touches a platform or the goods shed (`platformBlock`): a street crosses them only on a bridge. */
export function onStationPlatform(layout: StationLayout, x: number, y: number, r: number): boolean {
  const b = layout.bbox;
  if (x < b[0] - r || x > b[2] + r || y < b[1] - r || y > b[3] + r) return false;
  return layout.platformBlock.overlaps(x, y, r, 0);
}

/** Whether a segment may come within r of the station (its box along the axis); false means it cannot. */
export function segmentNearStation(layout: StationLayout, ax: number, ay: number, bx: number, by: number, r: number): boolean {
  const e = layout.localBox;
  const h = layout.hub;
  const s0 = (ax - h[0]) * layout.u[0] + (ay - h[1]) * layout.u[1];
  const s1 = (bx - h[0]) * layout.u[0] + (by - h[1]) * layout.u[1];
  const c0 = (ax - h[0]) * layout.l[0] + (ay - h[1]) * layout.l[1];
  const c1 = (bx - h[0]) * layout.l[0] + (by - h[1]) * layout.l[1];
  // Exact Liang-Barsky slab intersection against [e[0]-r, e[1]+r] x [e[2]-r, e[3]+r] in station coords.
  let tMin = 0;
  let tMax = 1;
  const ds = s1 - s0;
  if (Math.abs(ds) < 1e-12) {
    if (s0 < e[0] - r || s0 > e[1] + r) return false;
  } else {
    let a = (e[0] - r - s0) / ds;
    let b = (e[1] + r - s0) / ds;
    if (a > b) [a, b] = [b, a];
    if (a > tMin) tMin = a;
    if (b < tMax) tMax = b;
    if (tMin > tMax) return false;
  }
  const dc = c1 - c0;
  if (Math.abs(dc) < 1e-12) {
    if (c0 < e[2] - r || c0 > e[3] + r) return false;
  } else {
    let a = (e[2] - r - c0) / dc;
    let b = (e[3] + r - c0) / dc;
    if (a > b) [a, b] = [b, a];
    if (a > tMin) tMin = a;
    if (b < tMax) tMax = b;
    if (tMin > tMax) return false;
  }
  return true;
}
