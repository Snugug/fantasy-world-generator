// The rules a stretch is laid by, and the chord between two of its stations.
import { haversineMeters } from '../det-geo.js';
import { detAcos, detCos } from '../det-math.js';
import { groundElevationAt } from '../terrain-ground.js';
import type { WorldState } from '@fantasy-maps/core';

/**
 * Laying a stretch of line on the ground the map draws.
 *
 * The planner picks the cells a stretch runs through (stage 1, priced on the ground). The line itself
 * is laid here: it is never required to visit a cell's centre. Where the line passes from one cell
 * into the next it crosses their shared edge (a "gate"), anywhere along it; the cheapest crossing of
 * every gate is chosen together, priced on the ground between them (length, rise and fall, sustained
 * grade, tunnels, turning). Each cell is convex, so the line between two gates of a cell stays inside
 * it: the track passes through exactly the planned cells, in order, and every rule that reads cells
 * still holds.
 */

/** Rules the layer needs from the planner. */
export interface LayRules {
  rulingGradient: number;
  steepGradeOnset: number;
  climbCostMetersPerMeter: number;
  curveGradeCompensationFactor: number;
  heightCutoffMeters: number;
  bridgeCostFactor: number;
  earthworksMeters: number;
  /** Grade a tunnel is driven at; null when this railway age builds no tunnels. */
  tunnelGrade: number | null;
  /** Multiplier of open line in one cell whose highest ground is `highestMeters`. */
  staticMultiplier: (cell: number, highestMeters: number) => number;
  /** Longest tunnel allowed in a cell (with tolerance), m. */
  tunnelCapMeters: (cell: number) => number;
  /** Cost of a metre of tunnel in a cell, in metres of level line. */
  tunnelCostPerMeter: (cell: number) => number;
}

/** A laid stretch: its points (lon, lat) from the first station to the second, and its tunnels as index ranges. */
export interface LaidStretch {
  coords: Float32Array;
  tunnelSpans: Array<[number, number]>;
  /** False when no line held every rule, and the least bad one was laid. */
  holds: boolean;
}

/** Candidate crossings on each gate. */
export const GATE_POINTS = 7;

/** Gate crossings keep this share of the edge's length clear of its corners. */
export const GATE_MARGIN = 0.08;

/** Ground is read along a chord about this often, m. */
const SAMPLE_METERS = 1500;

/** The straight track through a station on either side (platforms are straight), m. */
export const THROAT_METERS = 3000;

/** Of that, the platform end that stays straight; a curve off the axis may begin beyond it, m. */
export const PLATFORM_METERS = 1000;

/** The throat where a branch leaves a track at a junction (it curves away from the junction point), m. */
export const JUNCTION_THROAT_METERS = 400;

/**
 * Turning cost: a bend of 30° costs as much as this many metres of level line, rising with the
 * square of the angle, so a line bends little and often rather than sharply (rougher country had
 * more bends, not sharper ones: research, reports/Rail curvature and station alignment.md).
 */
export const TURN_COST_30DEG_METERS = 2000;

/** Most a gate may raise the ground cost of its two chords to bend the line less (smoothing). */
export const SMOOTH_COST_SHARE = 0.06;

export const RAD30 = Math.PI / 6;

/** No bend of more than this between two pieces of line (a horseshoe is not laid here). */
export const MAX_TURN_RAD = Math.PI / 2;

/** Fillet radius bounds for the drawn bends, m (300 m is the main-line minimum; 6 km a broad curve at map scale). */
export const MIN_RADIUS_METERS = 300;

export const MAX_RADIUS_METERS = 12000;

/** A drawn bend is split into pieces of at most this many degrees. */
export const ARC_STEP_RAD = (3 * Math.PI) / 180;

export interface Chord {
  lengthMeters: number;
  climbMeters: number;
  sustainedGrade: number;
  highestMeters: number;
  /** Underground part when tunnelled (0 if the open line is within the ruling grade), as fractions of the chord. */
  tunnelFrom: number;
  tunnelTo: number;
  tunnelMeters: number;
}

export const chordCache = new WeakMap<WorldState, Map<string, Chord>>();

export function readChord(state: WorldState, rules: LayRules, lon0: number, lat0: number, lon1: number, lat1: number): Chord {
  const lengthMeters = haversineMeters(lon0, lat0, lon1, lat1, state.meta.planetRadiusMeters);
  const n = Math.max(1, Math.ceil(lengthMeters / SAMPLE_METERS));
  const spacing = lengthMeters / n;
  const h = new Float64Array(n + 1);
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    h[i] = Math.max(0, groundElevationAt(state, lon0 + (lon1 - lon0) * t, lat0 + (lat1 - lat0) * t));
  }
  let climbMeters = 0;
  let highestMeters = h[0]!;
  for (let i = 1; i <= n; i++) {
    climbMeters += Math.abs(h[i]! - h[i - 1]!);
    if (h[i]! > highestMeters) highestMeters = h[i]!;
  }
  // Steepest sustained grade over windows of 2–30 km, earthworks allowed at both ends.
  let sustainedGrade = 0;
  if (lengthMeters >= 2000) {
    const minSteps = Math.max(1, Math.ceil(2000 / spacing));
    const maxSteps = Math.max(minSteps, Math.floor(30000 / spacing));
    for (let i = 0; i + minSteps <= n; i++) {
      for (let j = i + minSteps; j <= Math.min(n, i + maxSteps); j++) {
        const g = (Math.abs(h[j]! - h[i]!) - 2 * rules.earthworksMeters) / ((j - i) * spacing);
        if (g > sustainedGrade) sustainedGrade = g;
      }
    }
  }
  let tunnelFrom = 0;
  let tunnelTo = 0;
  let tunnelMeters = 0;
  if (rules.tunnelGrade !== null && sustainedGrade > rules.rulingGradient) {
    // The track climbs at the tunnel grade from each end and is as high as the lower of the two reaches.
    let first = -1;
    let last = -1;
    for (let i = 0; i <= n; i++) {
      const track = Math.min(h[0]! + rules.tunnelGrade * i * spacing, h[n]! + rules.tunnelGrade * (n - i) * spacing);
      if (h[i]! > track) {
        if (first < 0) first = i;
        last = i;
      }
    }
    if (first >= 0) {
      tunnelFrom = Math.max(0, (first - 0.5) / n);
      tunnelTo = Math.min(1, (last + 0.5) / n);
      tunnelMeters = (tunnelTo - tunnelFrom) * lengthMeters;
    }
  }
  return { lengthMeters, climbMeters, sustainedGrade, highestMeters, tunnelFrom, tunnelTo, tunnelMeters };
}

/** A candidate point of the line: where it may cross a gate (or a fixed point: a station, a throat end). */
export interface Cand {
  lon: number;
  lat: number;
  key: string;
}

/** The chain's points: fixed ends, throats, and the candidates on every gate. Each layer's chord to the next lies in `cellOf[layer]`. */
export interface Layers {
  cands: Cand[][];
  /** Cell the chords from layer i to layer i+1 lie in. */
  cellOf: number[];
  /** Whether the first / last chord is a station throat (straight along the station's axis). */
  throatStart: boolean;
  throatEnd: boolean;
}

export function unitLocal(lon0: number, lat0: number, lon1: number, lat1: number, cosLat: number): [number, number] {
  const dx = (lon1 - lon0) * cosLat;
  const dy = lat1 - lat0;
  const len = Math.sqrt(dx * dx + dy * dy);
  return len > 0 ? [dx / len, dy / len] : [0, 0];
}

/** Turn at b between a→b and b→c, radians. */
export function turnAt(a: Cand, b: Cand, c: Cand): number {
  const cosLat = detCos((b.lat * Math.PI) / 180);
  const u = unitLocal(a.lon, a.lat, b.lon, b.lat, cosLat);
  const v = unitLocal(b.lon, b.lat, c.lon, c.lat, cosLat);
  const d = u[0] * v[0] + u[1] * v[1];
  return detAcos(Math.max(-1, Math.min(1, d)));
}

/** A point `meters` from (lon, lat) along a (lon, lat)-space direction scaled to local metres. */
export function offsetPoint(state: WorldState, lon: number, lat: number, dir: [number, number], meters: number): [number, number] {
  const degPerMeter = 180 / (Math.PI * state.meta.planetRadiusMeters);
  const cosLat = detCos((lat * Math.PI) / 180);
  return [lon + (dir[0] * meters * degPerMeter) / Math.max(1e-6, cosLat), lat + dir[1] * meters * degPerMeter];
}
