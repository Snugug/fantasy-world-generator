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
  planStation,
  reversingNeckLengthFor,
  platformFaces,
  stationBuildingSize,
  stationsAlongService,
  VICTORIAN_RAIL_PARAMS,
  NO_GOODS_TONNES_PER_DAY,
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
  | 'refuge';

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
 * where it ends inside). Its stripe is drawn on the left of travel (left-hand running), `rank` places
 * it beside the others on that side of its track, and `endWeights` (one per point) blends that rank
 * into the one its line has on the open line at each end: −1 at and near `from`, 0 along the
 * track, +1 at and near `to`.
 */
export interface StationServicePath {
  serviceId: number;
  dir: 'aToB' | 'bToA';
  role: 'through' | 'in' | 'out' | 'branch';
  track: number;
  from: 'a' | 'b' | null;
  to: 'a' | 'b' | null;
  rank: number;
  pts: Pt[];
  endWeights: number[];
}

export interface StationPlatformArea {
  ring: Pt[];
  /** Indexes into `tracks` of the tracks whose faces it serves. */
  tracks: number[];
  kind: 'side' | 'island' | 'concourse' | 'loading-bank' | 'cattle-dock';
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
    rects.push([s0, s1, y0 - TRACK_HALF_WIDTH_M, y1 + TRACK_HALF_WIDTH_M]);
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
  // The station's loop for the branch lies between the platform end and the branch's turnout, which
  // moves out past it.
  const stationLoopExt = goods.kind === 'separate' && plan.runRoundFor.branch ? loopLenM + 8 : 0;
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
      if (depot.end === 'a') zoneA = Math.max(zoneA, pe + 8 + stationLoopExt + 8);
      else zoneB = Math.max(zoneB, pe + 8 + stationLoopExt + 8);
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
   * the engine and the margin (`headshuntLengthFor`) runs on beyond the neck and the sidings fan back
   * alongside the branch, so wagons are set back into them (L, reversing at every size). By a
   * reversal, the lead runs on to a reversing neck that holds a goods train beyond the branch's
   * points (`reversingNeckLengthFor`). Targets: the dry points at the quays for a dock branch (on the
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
    const longestSidingM = fanLen + 2 + yardLen;
    const depotBack = longestSidingM + 8;
    const depotWide = sidingOffset(Math.max(0, sidings - 1)) + sideEdge + 6 + 4.5 + 4;
    const hsLen = headshuntLengthFor(longestSidingM, params);
    // The reversing neck beyond the branch's points: a goods train beyond their clearance point (a
    // turnout's leg is a track spacing clear of the straight at the end of its ramp).
    const neckBeyond = reversingNeckLengthFor(loopRampM, params);
    // The depot's loop in the depot frame (a along the branch towards the neck, c across): its depot
    // end 6 m short of the S up to the neck, a goods train's length and two ramps long.
    const loopD = -XD - 6;
    const loopS = loopD - loopLenM;
    const minStraight = -loopS + 6;
    const maxSpan = params.branchBridgeMaxSpanM;
    const throatGuess = Math.max(platEndA, platEndB) + P2P + 120 + stationLoopExt;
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
      // Ways off the station, in order: straight off the lead with a turn of at most 100°; by a reversal
      // (the lead runs on to a reversing neck, and the branch trails back from it alongside the station,
      // L: "a reversal from an inner-city branch", Dallam branch: trains "had no option but to set back");
      // straight off the lead with any turn up to 200°.
      const modes: Array<{ reverse: boolean; maxTurn: number }> = [
        { reverse: false, maxTurn: 100 },
        { reverse: true, maxTurn: 200 },
        { reverse: false, maxTurn: 200 },
      ];
      for (const mode of modes) {
        for (const end of endsTry) {
          const sE = end === 'a' ? -1 : 1;
          const platEnd = end === 'a' ? platEndA : platEndB;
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
            const sNeckEnd = sToe + sE * lc;
            const sBranchToe = sNeckEnd + sE * (XD + 20);
            neck = [...lead, [sBranchToe, sideT * yBranch], [sBranchToe + sE * neckBeyond, sideT * yBranch]];
            head = divergePts(sBranchToe, sideT * yBranch, -sE, sideT * D, N);
            start = head[head.length - 1]!;
            startHeading = -sE;
            reach = Math.abs(sBranchToe) + neckBeyond + 4;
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
                // The run-round loop beside the branch, on the side away from the sidings.
                const loopAc: Array<[number, number]> = [
                  ...divergePts(loopS, -D, 1, -d, N),
                  ...divergePts(loopD, -D, -1, -d, N).reverse(),
                ];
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
                for (let aa = -depotBack; aa <= hsLen + 0.01 && fine; aa += 8) {
                  for (let cc = -2; cc <= depotWide + 0.01 && fine; cc += 6) {
                    const [ps, py] = at(aa, cc);
                    if (!check(ps, py, 2, true)) fine = false;
                  }
                }
                if (!fine) continue;
                // The straight, with the bridge's ends and the loop's turnouts on it.
                const straight: Array<[number, number]> = [];
                for (const [p, q] of bridge) straight.push(p, q);
                straight.push(atS(loopS - shift), atS(loopD - shift));
                const tail: Array<[number, number]> = [...curve, ...straight, ...sPts];
                const branch: Array<[number, number]> = neck ? tail : [...lead, ...tail];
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
                  leadPts: neck ? 0 : lead.length,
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
  const throatA = throatA0 + refugeExt(refugeAtA);
  const throatB = fanB ? throatB0 + refugeExt(refugeAtB) : 0;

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
  ): void => {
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
    layYard({ at }, depot.hsLen);
    // The depot's run-round loop beside the branch's approach (rule 9c).
    tracksOut.push({ role: 'run-round', pts: depot.loop.map(([s, y]) => toWorld(s, y)) });
  }
  if (depotFrom >= 0) for (let i = depotFrom; i < tracksOut.length; i++) branchTracks.add(i);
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
  tracksOut.forEach((t, ti) => {
    const part = !branchTracks.has(ti) ? 'core' : t.role === 'goods-branch' ? 'branch' : 'depot';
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
    for (const k of [0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75]) {
      const sc = k * L;
      let extent = 0;
      for (const r of rects) {
        if (r[1] < sc - halfB || r[0] > sc + halfB) continue;
        extent = Math.max(extent, r[2] * side, r[3] * side);
      }
      const yIn = extent + 3;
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
  if (building) {
    addRingFootprint(building.ring, 'core', 'block');
    addRingFootprint(building.forecourt, 'core', 'block');
  }

  // ---- Which track each service uses, and its way through the station on it.
  const buildingSide: 1 | -1 = building
    ? ((building.center[0] - hub[0]) * l[0] + (building.center[1] - hub[1]) * l[1] >= 0 ? 1 : -1)
    : townSide;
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
    goodsSide: goodsLayout === 'yard' && yardChoice ? yardChoice.side : null,
    buildingSide,
    toWorld,
  });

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
    platformEndsM: { a: platEndA, b: platEndB },
    tracks: tracksOut,
    platforms,
    goodsShed,
    yardRoads,
    building,
    goodsLayout,
    goodsFallback,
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
    bbox: [bx0, by0, bx1, by1],
    localBox,
  };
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
  /** Side (sign of y) of the goods yard beside the platforms, or null. */
  goodsSide: 1 | -1 | null;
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
 *    comes in on its arriving direction's track to the far platform end and leaves on the other
 *    direction's (rules 1 and 3).
 * 5. A service is one line at the station: its calls that use it alike (its own trains and short
 *    workings over the same ends) are taken together, with their trains a day added, and a service
 *    already on a track one way keeps its one place there (its trains are one line on the map).
 * Drawing: each assignment's path runs from the throat end it comes in by along the running line
 * of its direction (left-hand running: a→b on +y at a double end), over a crossover where its track
 * is reached from the other running line, through the turnouts onto its track, and out the same
 * way at the other end (or to the buffers of a bay, or the far platform end). Its stripe lies on
 * the left of travel; services on one side of a track sit side by side in assignment order
 * (`rank`), blending at each end into the order their line has on the open line beyond (tiles).
 * At a single-track end the open line's stripes sit beside a double line's ground, so a path is
 * moved half a track spacing to the left of travel there, back to its track over the turnout.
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
  const rankOn = new Map<string, number>();
  const rankOf = new Map<string, number>();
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
    let rank = rankOf.get(own);
    if (rank === undefined) {
      (t.services ??= []).push({ serviceId, dir });
      const key = `${li}|${dir}`;
      rank = rankOn.get(key) ?? 0;
      rankOn.set(key, rank + 1);
      rankOf.set(own, rank);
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
    const pts: Pt[] = [];
    const endWeights: number[] = [];
    for (const [s, y] of local) {
      const sideEnd: 'a' | 'b' = s < 0 ? 'a' : 'b';
      const w = blend(sideEnd, s, li);
      const q = from === sideEnd ? -w : to === sideEnd ? w : 0;
      // At a single-track end the open line's stripes sit beside a double line's ground (rule above).
      const shift = !inp.doubleAt[sideEnd] && q !== 0 ? (left(dir) * d * Math.abs(q)) / 2 : 0;
      pts.push(inp.toWorld(s, y + shift));
      endWeights.push(q);
    }
    if (pts.length >= 2) paths.push({ serviceId, dir, role, track: ln.track, from, to, rank, pts, endWeights });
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
    for (const [dir, role] of [
      [inDir, 'in'],
      [other(inDir), 'out'],
    ] as const) {
      const cands = [...ofDir(dir, ['platform', 'running']), ...ofDir(dir, ['through'])];
      const li = goods ? nearestGoods(cands) : pick(cands);
      if (li < 0) continue;
      assign(call.serviceId, dir, role, li, e, true);
      addLoad(li);
    }
  }
  // Goods trains calling at a station whose goods go to a depot: along the goods branch too (rule 3).
  if (branchTrack !== undefined && goodsCalling.length > 0) {
    const t = tracks[branchTrack]!;
    goodsCalling.forEach((serviceId, rank) => {
      (t.services ??= []).push({ serviceId, dir: 'aToB' });
      paths.push({
        serviceId,
        dir: 'aToB',
        role: 'branch',
        track: branchTrack,
        from: null,
        to: null,
        rank,
        pts: t.pts.map((p): Pt => [p[0], p[1]]),
        endWeights: t.pts.map(() => 0),
      });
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
  if ((s0 < e[0] - r && s1 < e[0] - r) || (s0 > e[1] + r && s1 > e[1] + r)) return false;
  const c0 = (ax - h[0]) * layout.l[0] + (ay - h[1]) * layout.l[1];
  const c1 = (bx - h[0]) * layout.l[0] + (by - h[1]) * layout.l[1];
  if ((c0 < e[2] - r && c1 < e[2] - r) || (c0 > e[3] + r && c1 > e[3] + r)) return false;
  return true;
}
