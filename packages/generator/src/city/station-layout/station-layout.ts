// `StationTrackRole`, `StationTrack`, `StationTrackService`, `StationServicePath`, `StationPlatformArea`, `StationRect` and what goes with them.
import type { Pt, SegmentClearanceGrid } from '../geom-helpers.js';
import type { RailEraParams, StationCall, StationPlan } from '@fantasy-maps/core';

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
export function divergePts(s0: number, y0: number, dirS: number, delta: number, n: number): Array<[number, number]> {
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
export function ladderToes(deltas: readonly number[], n: number, gap: number, start: number): number[] {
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
export const MAX_DRAWN_SIDINGS = 12;

/** A freight branch and its depot, in station coordinates. */
export interface DepotPlan {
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
