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
 * - Running lines: double track (one line a direction, left-hand running, so the a→b line is on +y)
 *   through every through station; a terminus with one or two faces is a single-track branch end,
 *   more faces mean main lines end there, so double (E, after L "branch termini were single track").
 *   The running line(s) are centred on the axis at each throat end.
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
 *   shed, loading bank, cattle dock). A separate goods station (heavy goods) is a short freight branch
 *   off the station, entered the same way, to a depot towards the harbour or town (L).
 */
import {
  planStation,
  stationsAlongService,
  VICTORIAN_RAIL_PARAMS,
  NO_GOODS_TONNES_PER_DAY,
  type RailEraParams,
  type RailService,
  type Settlement,
  type StationCall,
  type StationPlan,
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
  | 'goods-branch';

export interface StationTrack {
  role: StationTrackRole;
  /** Local metres (world frame of the city). */
  pts: Pt[];
}

export interface StationPlatformArea {
  ring: Pt[];
  /** Indexes into `tracks` of the tracks whose faces it serves. */
  tracks: number[];
  kind: 'side' | 'island' | 'concourse' | 'loading-bank' | 'cattle-dock';
}

/** A rectangle in station coordinates [s0, s1, y0, y1]. */
export type StationRect = [number, number, number, number];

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
  doubleTrack: boolean;
  /** Metres out along the axis from the hub to each throat end (0: no throat at that end). */
  throatEndsM: { a: number; b: number };
  /** Platform zone end at each end (|s| of the outermost platform end). */
  platformEndsM: { a: number; b: number };
  tracks: StationTrack[];
  platforms: StationPlatformArea[];
  goodsShed: Pt[] | null;
  yardRoads: Pt[][];
  /** Everything the station occupies, in station coordinates (for the building's placement). */
  rects: StationRect[];
  /** Tracks, platforms and shed as segments with a half-width, for clearances. */
  footprint: SegmentClearanceGrid;
  footprintSegs: Array<[number, number, number, number, number]>;
  bbox: [number, number, number, number];
  /** Extent in station coordinates [s0, s1, y0, y1] of everything in the footprint. */
  localBox: [number, number, number, number];
}

/** Half the width a track takes (sleepers ~2.7 m plus a shoulder of ballast), metres. E. */
export const TRACK_HALF_WIDTH_M = 2.0;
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
  /** Point the heavy-goods depot heads for (harbour), if any. */
  goodsTarget: Pt | null;
  isWet: (x: number, y: number, marginM: number) => boolean;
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
  );
  const plan = planStation(calls, goodsTonnesPerDay, params);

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
  let doubleTrack = true;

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
        if (plan.runRound && k0RunRound(end)) {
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
    } else if (plan.runRound) {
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
    doubleTrack = faces > 2;
    const island = plan.island || faces >= 2;
    // Lay faces from the far side towards the town (σ = +1 here, mirrored after).
    layPlatformTracks(faces, 1, 0, island, -halfL, halfL, true, false, 'bay', true);
    // Run-round beside the far-most face (its far side is free of platform).
    if (plan.runRound) {
      lanes.push({ y: -d, role: 'run-round', s0: -halfL, s1: halfL, connA: true, connB: false, release: { toY: 0, end: 'b' } });
    }
    // Shift so a middle face sits on a running line, then mirror to the town side.
    const faceLanes = lanes.filter((ln) => ln.role === 'bay').map((ln) => ln.y).sort((p, q) => p - q);
    const mid = faceLanes[Math.floor((faceLanes.length - 1) / 2)] ?? 0;
    const shift = (doubleTrack ? d / 2 : 0) - mid;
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
  const zoneA = platEndA + P2P;
  const zoneB = terminus ? platEndB : platEndB + P2P;

  // ---- Running lines and throats.
  const runYs = doubleTrack ? [d / 2, -d / 2] : [0];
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
    for (const ry of runYs) {
      groups.push({ runY: ry, dir: 1, members: [] });
      groups.push({ runY: ry, dir: -1, members: [] });
    }
    for (const { ln, i } of conn) {
      let runY: number;
      if (doubleTrack) runY = ln.y >= 0 ? d / 2 : -d / 2;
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
  const outerOn = (side: 1 | -1): { y: number; lane: number } => {
    let best = -Infinity;
    let lane = -1;
    for (let i = 0; i < lanes.length; i++) {
      const v = lanes[i]!.y * side;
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
  const sidings = goods.kind === 'separate' ? Math.min(goods.sidings, 12) : goods.sidings;
  // Between pairs of sidings: a loading bank and a cart road (12 m).
  const roadW = 12;
  const sidingOffset = (j: number): number => j * d + Math.floor(j / 2) * roadW;
  const yardWidth = sidingOffset(Math.max(0, sidings - 1)) + 14;
  const yardLen = Math.max(60, L);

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
  if (goods.kind === 'yard') {
    // Try the far side at each end, then the town side.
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
        chosen = opt;
        break;
      }
    }
    const side = chosen.side;
    const sE = chosen.end === 'a' ? -1 : 1;
    const platEnd = chosen.end === 'a' ? platEndA : platEndB;
    const outer = outerOn(side);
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
  const xoverLen = doubleTrack ? divergeLength(d, N) : 0;
  const throatLen = (fan: EndFan): number => fan.fan + (doubleTrack ? 6 + xoverLen : 0) + 6;
  const throatA = Math.max(zoneA + throatLen(fanA), leadReach.a);
  const throatB = fanB ? Math.max(zoneB + throatLen(fanB), leadReach.b) : 0;

  // Lanes → polylines (a side to b side).
  const zoneOf = (end: 'a' | 'b'): number => (end === 'a' ? zoneA : zoneB);
  const laneIndexToTrack = new Map<number, number>();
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
  }

  // Running lines that no lane continues: from the throat end to their innermost turnout.
  const runningStubs = (end: 'a' | 'b', fan: EndFan, throat: number): void => {
    const sgn = end === 'a' ? -1 : 1;
    const zone = zoneOf(end);
    for (const ry of runYs) {
      if (fan.straight.has(ry)) continue;
      const inner = fan.innermost.get(ry) ?? fan.fan;
      addTrack('running', [
        [sgn * throat, ry],
        [sgn * (zone + inner), ry],
      ]);
    }
    if (doubleTrack) {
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

  if (goods.kind !== 'none') {
    if (goods.kind === 'yard' && yardChoice) {
      const { side, sE, platEnd, yOuter, yNeck, dc, lc } = yardChoice;
      // Trailing lead: toe inward, diverging leg heading out towards the end (trains from that end
      // pass it, stop, and reverse into the yard).
      const sToe = sE * (platEnd + 8);
      const lead = divergePts(sToe, side * yOuter, sE, side * dc, N);
      addTrack('goods-lead', lead);
      const jS = sToe + sE * lc;
      // Headshunt beyond the neck, parallel to the running lines, ending short of the throat end.
      const throatHere = yardChoice.end === 'a' ? throatA : throatB;
      const hsEnd = Math.min(Math.abs(jS) + 50, throatHere - 4);
      if (hsEnd - Math.abs(jS) > 8) {
        addTrack('headshunt', [
          [jS, side * yNeck],
          [sE * hsEnd, side * yNeck],
        ]);
      }
      // Sidings fan back from the neck alongside the platforms.
      const deltas = [] as number[];
      for (let j = 1; j < sidings; j++) deltas.push(sidingOffset(j));
      const toes = ladderToes(deltas, N, ladderGap, 0);
      const fanLen = toes.length ? toes[toes.length - 1]! : 0;
      const sZone = jS - sE * (fanLen + 2); // where all sidings run parallel
      const sBuf = sZone - sE * yardLen;
      const sidingY = (j: number): number => side * (yNeck + sidingOffset(j));
      const sidingTrack: number[] = [];
      sidingTrack.push(addTrack('siding', [
        [jS, sidingY(0)],
        [sBuf, sidingY(0)],
      ]));
      for (let j = 1; j < sidings; j++) {
        const toeS = sZone + sE * toes[j - 1]!;
        const pts = divergePts(toeS, sidingY(0), -sE, side * sidingOffset(j), N);
        pts.push([sBuf, sidingY(j)]);
        sidingTrack.push(addTrack('siding', pts));
      }
      const sLo = Math.min(sZone, sBuf);
      const sHi = Math.max(sZone, sBuf);
      // Goods shed straddling a siding (the second, with the cart road on its outer side), at the
      // neck end; loading bank beside the same siding towards the buffers; cattle dock at the buffer
      // end of the outermost siding.
      const js = Math.min(1, sidings - 1);
      const shedLen = Math.min(30, yardLen * 0.45);
      const shedNear = sZone - sE * 4; // shed's end nearer the fan
      const shedFar = shedNear - sE * shedLen;
      if (goods.shed) {
        const yA = sidingY(js) - side * 2;
        const yB = sidingY(js) + side * 6;
        const y0 = Math.min(yA, yB);
        const y1 = Math.max(yA, yB);
        const s0 = Math.min(shedNear, shedFar);
        const s1 = Math.max(shedNear, shedFar);
        goodsShed = [toWorld(s0, y0), toWorld(s1, y0), toWorld(s1, y1), toWorld(s0, y1)];
        rects.push([s0, s1, y0, y1]);
      }
      const bankFrom = sBuf + sE * 14;
      const bankTo = goods.shed ? shedFar - sE * 3 : sBuf + sE * (14 + Math.min(30, yardLen * 0.4));
      if ((bankTo - bankFrom) * sE > 6) {
        const bankY0 = sidingY(js) + side * sideEdge;
        const bankY1 = sidingY(js) + side * (sideEdge + 3);
        pushBox({
          s0: Math.min(bankFrom, bankTo),
          s1: Math.max(bankFrom, bankTo),
          y0: Math.min(bankY0, bankY1),
          y1: Math.max(bankY0, bankY1),
          lanes: [],
          kind: 'loading-bank',
        });
        platforms[platforms.length - 1]!.tracks = [sidingTrack[js]!];
      }
      const jo = sidings - 1;
      if (goods.cattleDock) {
        const cy0 = sidingY(jo) + side * sideEdge;
        const cy1 = sidingY(jo) + side * (sideEdge + 6);
        const ds0 = sBuf + sE * 1;
        const ds1 = sBuf + sE * 12;
        pushBox({ s0: Math.min(ds0, ds1), s1: Math.max(ds0, ds1), y0: Math.min(cy0, cy1), y1: Math.max(cy0, cy1), lanes: [], kind: 'cattle-dock' });
        platforms[platforms.length - 1]!.tracks = [sidingTrack[jo]!];
      }
      // Cart roads between pairs of sidings and along the yard's outer side.
      for (let j = 1; j < sidings; j += 2) {
        const yr = sidingY(j) + side * (sideEdge + 3 + 0.5 + 3);
        if (j + 1 < sidings) yardRoads.push([toWorld(sLo, yr), toWorld(sHi, yr)]);
      }
      const yOut = sidingY(jo) + side * (sideEdge + (goods.cattleDock ? 6 : 3) + 4.5);
      yardRoads.push([toWorld(sLo - 6, yOut), toWorld(sHi + 6, yOut)]);
    } else {
      // Separate goods station: a freight branch off the station to a depot.
      let side: 1 | -1 = townSide;
      let end: 'a' | 'b' = terminus ? 'a' : 'b';
      if (input.goodsTarget) {
        const tx = input.goodsTarget[0] - hub[0];
        const ty = input.goodsTarget[1] - hub[1];
        side = tx * l[0] + ty * l[1] >= 0 ? 1 : -1;
        if (!terminus) end = tx * u[0] + ty * u[1] >= 0 ? 'b' : 'a';
      }
      const sE = end === 'a' ? -1 : 1;
      const platEnd = end === 'a' ? platEndA : platEndB;
      const outer = outerOn(side);
      const yOuter = outer.y;
      const yBranch = extentOn(side) + 8;
      const dc = yBranch - yOuter;
      const sToe = sE * (platEnd + 8);
      const lead = divergePts(sToe, side * yOuter, sE, side * dc, N);
      // Branch: on out along the axis, then a curve of 180 m radius turning 50 degrees away from the line.
      const R = 180;
      const turn = (50 * Math.PI) / 180;
      const last = lead[lead.length - 1]!;
      const branch: Array<[number, number]> = [...lead, [last[0] + sE * 30, last[1]]];
      const cs = last[0] + sE * 30;
      const cy = last[1];
      const steps = 12;
      for (let i = 1; i <= steps; i++) {
        const a = (turn * i) / steps;
        branch.push([cs + sE * R * Math.sin(a), cy + side * R * (1 - Math.cos(a))]);
      }
      const end0 = branch[branch.length - 1]!;
      const dirS = sE * Math.cos(turn);
      const dirY = side * Math.sin(turn);
      let reach = 150;
      if (input.goodsTarget) {
        const tx = input.goodsTarget[0] - hub[0];
        const ty = input.goodsTarget[1] - hub[1];
        const ts = tx * u[0] + ty * u[1];
        const tyy = tx * l[0] + ty * l[1];
        reach = Math.max(80, Math.min(400, Math.hypot(ts - end0[0], tyy - end0[1]) - yardLen));
      }
      const depot: [number, number] = [end0[0] + dirS * reach, end0[1] + dirY * reach];
      branch.push(depot);
      addTrack('goods-branch', branch);
      // Depot sidings fan from the branch end along its heading (local frame rotated by the heading).
      const hs = dirS;
      const hy = dirY;
      const ns = -hy * side;
      const ny = hs * side;
      const deltas = [] as number[];
      for (let j = 1; j < sidings; j++) deltas.push(sidingOffset(j));
      const toes = ladderToes(deltas, N, ladderGap, 0);
      const fanLen = toes.length ? toes[toes.length - 1]! : 0;
      const at = (along: number, across: number): [number, number] => [
        depot[0] + hs * along + ns * across,
        depot[1] + hy * along + ny * across,
      ];
      addTrack('siding', [at(0, 0), at(fanLen + yardLen, 0)]);
      for (let j = 1; j < sidings; j++) {
        const toeAlong = fanLen - toes[j - 1]!;
        const local = divergePts(toeAlong, 0, 1, sidingOffset(j), N);
        const pts = local.map(([a, c]) => at(a, c));
        pts.push(at(fanLen + yardLen, sidingOffset(j)));
        addTrack('siding', pts);
      }
      if (goods.shed) {
        const js = Math.min(1, sidings - 1);
        const c0 = sidingOffset(js) - 2;
        const c1 = sidingOffset(js) + 6;
        const a0 = fanLen + 6;
        const a1 = a0 + Math.min(36, yardLen * 0.5);
        const ring = [at(a0, c0), at(a1, c0), at(a1, c1), at(a0, c1)];
        goodsShed = ring.map(([s, y]) => toWorld(s, y));
        let s0 = Infinity;
        let s1 = -Infinity;
        let y0 = Infinity;
        let y1 = -Infinity;
        for (const [s, y] of ring) {
          s0 = Math.min(s0, s);
          s1 = Math.max(s1, s);
          y0 = Math.min(y0, y);
          y1 = Math.max(y1, y);
        }
        rects.push([s0, s1, y0, y1]);
      }
      const jo = sidings - 1;
      const bank = [
        at(fanLen + yardLen * 0.5, sidingOffset(jo) + sideEdge),
        at(fanLen + yardLen - 2, sidingOffset(jo) + sideEdge),
        at(fanLen + yardLen - 2, sidingOffset(jo) + sideEdge + 3),
        at(fanLen + yardLen * 0.5, sidingOffset(jo) + sideEdge + 3),
      ];
      platforms.push({ ring: bank.map(([s, y]) => toWorld(s, y)), tracks: [tracksOut.length - 1], kind: 'loading-bank' });
      const yr = sidingOffset(jo) + sideEdge + 3 + 4.5;
      yardRoads.push([toWorld(...at(fanLen, yr)), toWorld(...at(fanLen + yardLen + 6, yr))]);
      void yardWidth;
    }
  }

  // ---- Footprint for clearances.
  const footprint = new SegmentClearanceGrid(48);
  const footprintSegs: Array<[number, number, number, number, number]> = [];
  let bx0 = Infinity;
  let by0 = Infinity;
  let bx1 = -Infinity;
  let by1 = -Infinity;
  const addSeg = (a: Pt, b: Pt, r: number): void => {
    footprint.insertSegment(a[0], a[1], b[0], b[1], r);
    footprintSegs.push([a[0], a[1], b[0], b[1], r]);
    bx0 = Math.min(bx0, a[0] - r, b[0] - r);
    by0 = Math.min(by0, a[1] - r, b[1] - r);
    bx1 = Math.max(bx1, a[0] + r, b[0] + r);
    by1 = Math.max(by1, a[1] + r, b[1] + r);
  };
  for (const t of tracksOut) {
    for (let i = 0; i < t.pts.length - 1; i++) addSeg(t.pts[i]!, t.pts[i + 1]!, TRACK_HALF_WIDTH_M);
  }
  const addRingFootprint = (ring: Pt[]): void => {
    // A rectangle: its long centre line with half its short side.
    const e01 = Math.hypot(ring[1]![0] - ring[0]![0], ring[1]![1] - ring[0]![1]);
    const e12 = Math.hypot(ring[2]![0] - ring[1]![0], ring[2]![1] - ring[1]![1]);
    const mid = (p: Pt, q: Pt): Pt => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    if (e01 >= e12) addSeg(mid(ring[0]!, ring[3]!), mid(ring[1]!, ring[2]!), e12 / 2);
    else addSeg(mid(ring[0]!, ring[1]!), mid(ring[3]!, ring[2]!), e01 / 2);
  };
  for (const p of platforms) addRingFootprint(p.ring);
  if (goodsShed) addRingFootprint(goodsShed);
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
    throatEndsM: { a: throatA, b: terminus ? 0 : throatB },
    platformEndsM: { a: platEndA, b: platEndB },
    tracks: tracksOut,
    platforms,
    goodsShed,
    yardRoads,
    rects,
    footprint,
    footprintSegs,
    bbox: [bx0, by0, bx1, by1],
    localBox,
  };
}

/**
 * Where the station building goes: on the town side behind the platforms, clear of everything the
 * station occupies over the building's length. Returns its centre and the angle whose local +y faces
 * the town (local −y faces the tracks).
 */
export function stationBuildingSite(
  layout: StationLayout,
  lengthM: number,
  backHalfDepthM: number,
  gapM = 3,
): { center: Pt; angleRad: number } {
  const t = layout.townSide;
  const half = lengthM / 2;
  let extent = 0;
  for (const r of layout.rects) {
    if (r[1] < -half || r[0] > half) continue;
    extent = Math.max(extent, r[2] * t, r[3] * t);
  }
  const y = t * (extent + gapM + backHalfDepthM);
  const center: Pt = [
    layout.hub[0] + layout.l[0] * y,
    layout.hub[1] + layout.l[1] * y,
  ];
  // Local +y (rotate (0,1) by angle) must equal t·l, i.e. angle = axis when t = 1, axis + π otherwise.
  return { center, angleRad: t > 0 ? layout.axisRad : layout.axisRad + Math.PI };
}

/** Whether a point (with a radius) touches the station's tracks, platforms or goods shed. */
export function onStationFootprint(layout: StationLayout | null, x: number, y: number, r: number): boolean {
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
  return layout.footprint.overlaps(x, y, r, 0);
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
