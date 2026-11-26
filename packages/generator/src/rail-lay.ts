import type { WorldState } from '@fantasy-maps/core';
import { haversineMeters } from './det-geo.js';
import { detAcos, detCos, detSin } from './det-math.js';
import { stage1GradePenalty } from './rail-economics.js';
import { groundElevationAt } from './terrain-ground.js';
import { findNearestCell, getSharedVoronoiEdge } from './voronoi-geom.js';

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
const GATE_POINTS = 7;
/** Gate crossings keep this share of the edge's length clear of its corners. */
const GATE_MARGIN = 0.08;
/** Ground is read along a chord about this often, m. */
const SAMPLE_METERS = 1500;
/** The straight track through a station on either side (platforms are straight), m. */
const THROAT_METERS = 3000;
/** Of that, the platform end that stays straight; a curve off the axis may begin beyond it, m. */
const PLATFORM_METERS = 1000;
/** The throat where a branch leaves a track at a junction (it curves away from the junction point), m. */
const JUNCTION_THROAT_METERS = 400;
/**
 * Turning cost: a bend of 30° costs as much as this many metres of level line, rising with the
 * square of the angle, so a line bends little and often rather than sharply (rougher country had
 * more bends, not sharper ones: research, reports/Rail curvature and station alignment.md).
 */
const TURN_COST_30DEG_METERS = 2000;
/** Most a gate may raise the ground cost of its two chords to bend the line less (smoothing). */
const SMOOTH_COST_SHARE = 0.06;
const RAD30 = Math.PI / 6;
/** No bend of more than this between two pieces of line (a horseshoe is not laid here). */
const MAX_TURN_RAD = Math.PI / 2;
/** Fillet radius bounds for the drawn bends, m (300 m is the main-line minimum; 6 km a broad curve at map scale). */
const MIN_RADIUS_METERS = 300;
const MAX_RADIUS_METERS = 12000;
/** A drawn bend is split into pieces of at most this many degrees. */
const ARC_STEP_RAD = (3 * Math.PI) / 180;

interface Chord {
  lengthMeters: number;
  climbMeters: number;
  sustainedGrade: number;
  highestMeters: number;
  /** Underground part when tunnelled (0 if the open line is within the ruling grade), as fractions of the chord. */
  tunnelFrom: number;
  tunnelTo: number;
  tunnelMeters: number;
}

const chordCache = new WeakMap<WorldState, Map<string, Chord>>();

function readChord(state: WorldState, rules: LayRules, lon0: number, lat0: number, lon1: number, lat1: number): Chord {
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
interface Cand {
  lon: number;
  lat: number;
  key: string;
}

/** The chain's points: fixed ends, throats, and the candidates on every gate. Each layer's chord to the next lies in `cellOf[layer]`. */
interface Layers {
  cands: Cand[][];
  /** Cell the chords from layer i to layer i+1 lie in. */
  cellOf: number[];
  /** Whether the first / last chord is a station throat (straight along the station's axis). */
  throatStart: boolean;
  throatEnd: boolean;
}

function unitLocal(lon0: number, lat0: number, lon1: number, lat1: number, cosLat: number): [number, number] {
  const dx = (lon1 - lon0) * cosLat;
  const dy = lat1 - lat0;
  const len = Math.sqrt(dx * dx + dy * dy);
  return len > 0 ? [dx / len, dy / len] : [0, 0];
}

/** Turn at b between a→b and b→c, radians. */
function turnAt(a: Cand, b: Cand, c: Cand): number {
  const cosLat = detCos((b.lat * Math.PI) / 180);
  const u = unitLocal(a.lon, a.lat, b.lon, b.lat, cosLat);
  const v = unitLocal(b.lon, b.lat, c.lon, c.lat, cosLat);
  const d = u[0] * v[0] + u[1] * v[1];
  return detAcos(Math.max(-1, Math.min(1, d)));
}

/** A point `meters` from (lon, lat) along a (lon, lat)-space direction scaled to local metres. */
function offsetPoint(state: WorldState, lon: number, lat: number, dir: [number, number], meters: number): [number, number] {
  const degPerMeter = 180 / (Math.PI * state.meta.planetRadiusMeters);
  const cosLat = detCos((lat * Math.PI) / 180);
  return [lon + (dir[0] * meters * degPerMeter) / Math.max(1e-6, cosLat), lat + dir[1] * meters * degPerMeter];
}

function buildLayers(
  state: WorldState,
  cells: ReadonlyArray<number>,
  start: [number, number],
  end: [number, number],
  startOut: [number, number] | null,
  endOut: [number, number] | null,
  junctionEnds: { start?: boolean; end?: boolean; throatMeters?: number },
): Layers {
  const { mesh } = state;
  const cands: Cand[][] = [];
  const cellOf: number[] = [];
  const first = cells[0]!;
  const last = cells[cells.length - 1]!;
  cands.push([{ lon: start[0], lat: start[1], key: `s${first}` }]);
  cellOf.push(first);
  const throat = (at: [number, number], dir: [number, number], cell: number, tag: string, onTrack = false): Cand | null => {
    // A junction's throat is short: the branch begins curving off the track at once, never running
    // on it in a straight line it would lie over and cross.
    const len0 = onTrack ? (junctionEnds.throatMeters ?? JUNCTION_THROAT_METERS) : THROAT_METERS;
    // Shorter where the station stands near its cell's edge, down to about 100 m: a station keeps its
    // axis however little room it has (a line through a station runs straight through it).
    for (let m = len0; m >= Math.min(100, len0 / 4); m /= 2) {
      const p = offsetPoint(state, at[0], at[1], dir, m);
      // At a junction the throat is the track the branch runs beside: it may run on into the track's next cell.
      if (onTrack || findNearestCell(mesh, p[0], p[1], cell) === cell) return { lon: p[0], lat: p[1], key: `${tag}${cell}:${p[0]}:${p[1]}` };
    }
    return null;
  };
  let throatStart = false;
  let throatEnd = false;
  /**
   * A throat leaves by the end of the station the planner chose for it, unless that is a hairpin no
   * train can make: more than 100° from where the line goes both at its next cell and some 30 km out.
   * Either alone is no hairpin: a first cell a little off the end (owner, 2026-11-19: Pakanaskia's
   * line left Okintelle by the far end, and could not run on to Thal), or a line that bends away
   * beyond the station to carry straight on through it (Chaoxian: the Abilley line on to Jing).
   */
  const SIGHT_M = 30_000;
  const sight = (at: [number, number], way: ReadonlyArray<number>): number => {
    for (const c of way) if (haversineMeters(at[0], at[1], mesh.cellLon[c]!, mesh.cellLat[c]!, state.meta.planetRadiusMeters) >= SIGHT_M) return c;
    return way[way.length - 1]!;
  };
  const facing = (at: [number, number], dir: [number, number], towardCell: number): [number, number] => {
    const cosLat = detCos((at[1] * Math.PI) / 180);
    const dx = (mesh.cellLon[towardCell]! - at[0]) * cosLat;
    const dy = mesh.cellLat[towardCell]! - at[1];
    const l = Math.sqrt(dx * dx + dy * dy);
    return l > 0 && (dx * dir[0] + dy * dir[1]) / l < -0.17 ? [-dir[0], -dir[1]] : dir;
  };
  const hairpin = (at: [number, number], dir: [number, number], way: ReadonlyArray<number>): [number, number] => {
    const near = facing(at, dir, way[0]!);
    return near !== dir && facing(at, dir, sight(at, way)) !== dir ? near : dir;
  };
  if (startOut && cells.length >= 2 && !junctionEnds.start) startOut = hairpin(start, startOut, cells.slice(1));
  if (endOut && cells.length >= 2 && !junctionEnds.end) endOut = hairpin(end, endOut, cells.slice(0, -1).reverse());
  if (startOut) {
    const t = throat(start, startOut, first, 't', !!junctionEnds.start);
    if (t) {
      cands.push([t]);
      cellOf.push(first);
      throatStart = true;
    }
  }
  for (let i = 0; i + 1 < cells.length; i++) {
    const u = cells[i]!;
    const v = cells[i + 1]!;
    const edge = getSharedVoronoiEdge(mesh, u, v);
    const layer: Cand[] = [];
    const lo = Math.min(u, v);
    const hi = Math.max(u, v);
    if (edge) {
      // Always ordered from the lower cell's view so the candidate keys are shared by both directions.
      const [a, b] = edge.v0[0] < edge.v1[0] || (edge.v0[0] === edge.v1[0] && edge.v0[1] <= edge.v1[1]) ? [edge.v0, edge.v1] : [edge.v1, edge.v0];
      for (let j = 0; j < GATE_POINTS; j++) {
        const t = GATE_MARGIN + ((1 - 2 * GATE_MARGIN) * j) / (GATE_POINTS - 1);
        layer.push({ lon: a[0] + (b[0] - a[0]) * t, lat: a[1] + (b[1] - a[1]) * t, key: `g${lo}_${hi}_${j}` });
      }
    } else {
      layer.push({ lon: (mesh.cellLon[u]! + mesh.cellLon[v]!) / 2, lat: (mesh.cellLat[u]! + mesh.cellLat[v]!) / 2, key: `m${lo}_${hi}` });
    }
    cands.push(layer);
    cellOf.push(v);
  }
  if (endOut) {
    const t = throat(end, endOut, last, 'u', !!junctionEnds.end);
    if (t) {
      cands.push([t]);
      cellOf.push(last);
      throatEnd = true;
    }
  }
  cands.push([{ lon: end[0], lat: end[1], key: `s${last}` }]);
  return { cands, cellOf, throatStart, throatEnd };
}

/**
 * For three gates in a row (and the cell between the last two), by `p`, `a`, `b` (a point of each):
 * the turn at the middle gate, the cost and breach of the chord on from it, and whether that chord is
 * tunnelled. NaN in `turn`: not yet worked out.
 */
interface GateSteps {
  turn: Float64Array;
  cost: Float64Array;
  breach: Float64Array;
  tunnel: Uint8Array;
}
/** Kept for one set of rules (one plan of the network): the gates' points and the ground are fixed, the rules price them. */
const gateSteps = new WeakMap<LayRules, Map<string, GateSteps>>();
function gateStepsOf(rules: LayRules, key: string, pairs: number, into: number): GateSteps {
  let all = gateSteps.get(rules);
  if (!all) gateSteps.set(rules, (all = new Map()));
  let steps = all.get(key);
  if (!steps) {
    steps = { turn: new Float64Array(pairs * into).fill(NaN), cost: new Float64Array(pairs * into), breach: new Float64Array(pairs * into), tunnel: new Uint8Array(pairs) };
    all.set(key, steps);
  }
  return steps;
}
/** Whether a layer's points are a gate's (fixed by the two cells it lies between), not a station's or a throat's. */
function isGateLayer(layer: ReadonlyArray<Cand>): boolean {
  const first = layer[0]!.key.charCodeAt(0);
  return first === 103 || first === 109; // 'g…' gate points, 'm…' the midpoint where two cells share no edge
}

const DRY_CACHE = new WeakMap<WorldState, Uint8Array>();

/** Drops the chords and dry cells kept for `state`: its cells have moved (see `forgetGround`). */
export function forgetLaidGround(state: WorldState): void {
  chordCache.delete(state);
  DRY_CACHE.delete(state);
}
function isDry(state: WorldState, c: number): boolean {
  let d = DRY_CACHE.get(state);
  if (!d) {
    d = new Uint8Array(state.mesh.cellCount);
    for (let k = 0; k < d.length; k++) d[k] = state.cells.elevationMeters[k]! >= 0 && state.cells.waterbodyId[k] === -1 ? 1 : 0;
    DRY_CACHE.set(state, d);
  }
  return d[c] === 1;
}

/**
 * Lays the stretch through `cells` (stage 1's cells, in order) from `start` to `end` (lon, lat).
 * `startOut` / `endOut` are the directions (lon·cos lat, lat) the track leaves each station by along its
 * axis, or null for a station with no axis. Never fails: when no line holds every rule, the least bad
 * one is laid and `holds` is false (the planner's drawn-grade and tunnel checks then bar a step).
 */
export function layStretch(
  state: WorldState,
  rules: LayRules,
  cells: ReadonlyArray<number>,
  start: [number, number],
  end: [number, number],
  startOut: [number, number] | null,
  endOut: [number, number] | null,
  /** Ends that are junctions on a track: their direction is the track's, never turned round. */
  junctionEnds: { start?: boolean; end?: boolean; throatMeters?: number } = {},
  /** Whether gates slide to bend the line less (off where that would cross another line). */
  smooth = true,
): LaidStretch {
  let cache = chordCache.get(state);
  if (!cache) chordCache.set(state, (cache = new Map()));
  const { cands, cellOf, throatStart, throatEnd } = buildLayers(state, cells, start, end, startOut, endOut, junctionEnds);
  const L = cands.length;

  // The chord between two of this stretch's points, once read, is the same each time it is asked for:
  // kept by the points themselves, so only the first asking builds the key and looks the world's cache up.
  const chordsHere = new Map<Cand, Map<Cand, Chord>>();
  const chordOf = (a: Cand, b: Cand): Chord => {
    let from = chordsHere.get(a);
    if (!from) chordsHere.set(a, (from = new Map()));
    let chord = from.get(b);
    if (!chord) from.set(b, (chord = chordOfAnew(a, b)));
    return chord;
  };
  const chordOfAnew = (a: Cand, b: Cand): Chord => {
    const key = a.key < b.key ? `${a.key}|${b.key}` : `${b.key}|${a.key}`;
    let c = cache!.get(key);
    if (!c) {
      c = a.key < b.key ? readChord(state, rules, a.lon, a.lat, b.lon, b.lat) : readChord(state, rules, b.lon, b.lat, a.lon, a.lat);
      cache!.set(key, c);
    }
    if (a.key < b.key) return c;
    // Seen from the other end, the tunnel's fractions are mirrored.
    return { ...c, tunnelFrom: 1 - c.tunnelTo, tunnelTo: 1 - c.tunnelFrom };
  };

  /** Cost of the chord a→b in `cell` after a turn of `turn` at a; [cost, breach] where breach > 0 means a rule is broken. */
  const chordCost = (a: Cand, b: Cand, cell: number, turn: number): [number, number, Chord] => chordCostOf(chordOf(a, b), cell, turn);
  /** chordCost for a chord already read. */
  const chordCostOf = (ch: Chord, cell: number, turn: number): [number, number, Chord] => {
    const d = ch.lengthMeters;
    if (!isDry(state, cell)) return [d * rules.bridgeCostFactor, 0, ch];
    let breach = 0;
    if (ch.highestMeters > rules.heightCutoffMeters) breach += 1;
    const comp = ch.sustainedGrade * (1 + rules.curveGradeCompensationFactor * detSin(turn * 0.5));
    const mult = rules.staticMultiplier(cell, ch.highestMeters);
    if (comp > rules.rulingGradient) {
      if (rules.tunnelGrade === null || ch.tunnelMeters <= 0) {
        // Too steep to climb in the open and no tunnel: the least bad line pays for the excess.
        breach += 1 + (comp - rules.rulingGradient) * 100;
        return [d * mult * stage1GradePenalty(comp, rules.steepGradeOnset) + ch.climbMeters * rules.climbCostMetersPerMeter, breach, ch];
      }
      if (ch.tunnelMeters > rules.tunnelCapMeters(cell)) breach += 1 + (ch.tunnelMeters - rules.tunnelCapMeters(cell)) / 1000;
      const under = ch.tunnelMeters;
      const cost =
        (d - under) * mult * stage1GradePenalty(rules.tunnelGrade, rules.steepGradeOnset) +
        under * rules.tunnelCostPerMeter(cell) +
        rules.tunnelGrade * d * rules.climbCostMetersPerMeter;
      return [cost, breach, ch];
    }
    return [d * mult * stage1GradePenalty(ch.sustainedGrade, rules.steepGradeOnset) + ch.climbMeters * rules.climbCostMetersPerMeter, breach, ch];
  };
  const turnCost = (t: number): number => TURN_COST_30DEG_METERS * (t / RAD30) * (t / RAD30);

  // DP over (layer, candidate, previous candidate). Breaches are minimised first, then cost.
  // best[i][a*Kp + p]: from the start to candidate a of layer i, arriving from candidate p of layer i-1.
  const BIG = 1e12;
  let prevBreach = new Float64Array(1).fill(0);
  let prevCost = new Float64Array(1).fill(0);
  const back: Int32Array[] = [new Int32Array(1).fill(-1)];
  const tunnelled: Uint8Array[] = [new Uint8Array(1)];
  let prevK = 1; // candidates of layer i-1 (for layer 0: one virtual predecessor)
  for (let i = 1; i < L; i++) {
    const A = cands[i - 1]!;
    const B = cands[i]!;
    const Ka = A.length;
    const Kb = B.length;
    const curBreach = new Float64Array(Kb * Ka).fill(BIG);
    const curCost = new Float64Array(Kb * Ka).fill(BIG);
    const bk = new Int32Array(Kb * Ka).fill(-1);
    const tun = new Uint8Array(Kb * Ka);
    const cell = cellOf[i - 1]!;
    const P = i >= 2 ? cands[i - 2]! : null;
    // Between three gates the turn and the chord's cost are the same every time these cells are laid
    // (a branch is laid over one run of cells many times, from one junction point after another): kept.
    const steps = P && isGateLayer(P) && isGateLayer(A) && isGateLayer(B) ? gateStepsOf(rules, `${P[0]!.key}|${A[0]!.key}|${B[0]!.key}|${cell}`, Ka * Kb, prevK) : null;
    for (let a = 0; a < Ka; a++) {
      // The turn at A[a] (see turnAt) is between two unit pieces read at its latitude: the piece in
      // from each P[p], worked out once here when first wanted, and the piece out to each B[b], once per b below.
      let cosLatA = 0;
      let inU: Array<[number, number]> | null = null;
      for (let b = 0; b < Kb; b++) {
        let bestBr = BIG;
        let bestC = BIG;
        let bestP = -1;
        let bestTun = 0;
        // The chord A[a]→B[b] is the same whichever way the line came in: read when first wanted.
        let chAB: Chord | null = null;
        let outV: [number, number] | null = null;
        const pair = a * Kb + b;
        for (let p = 0; p < prevK; p++) {
          const sb = prevBreach[a * prevK + p]!;
          if (sb >= BIG) continue;
          let turn = 0;
          let cc: number;
          let cb: number;
          let isTun: number;
          const at = pair * prevK + p;
          if (steps && steps.turn[at] === steps.turn[at]) {
            turn = steps.turn[at]!;
            cc = steps.cost[at]!;
            cb = steps.breach[at]!;
            isTun = steps.tunnel[pair]!;
          } else {
            if (P) {
              if (!inU) {
                cosLatA = detCos((A[a]!.lat * Math.PI) / 180);
                inU = [];
                for (let q = 0; q < prevK; q++) inU.push(unitLocal(P[q]!.lon, P[q]!.lat, A[a]!.lon, A[a]!.lat, cosLatA));
              }
              outV ??= unitLocal(A[a]!.lon, A[a]!.lat, B[b]!.lon, B[b]!.lat, cosLatA);
              turn = detAcos(Math.max(-1, Math.min(1, inU[p]![0] * outV[0] + inU[p]![1] * outV[1])));
            }
            chAB ??= chordOf(A[a]!, B[b]!);
            const priced = chordCostOf(chAB, cell, turn);
            cc = priced[0];
            cb = priced[1];
            isTun = chAB.tunnelMeters > 0 && rules.tunnelGrade !== null && chAB.sustainedGrade > rules.rulingGradient && isDry(state, cell) ? 1 : 0;
            if (steps) {
              steps.turn[at] = turn;
              steps.cost[at] = cc;
              steps.breach[at] = cb;
              steps.tunnel[pair] = isTun;
            }
          }
          let br = sb;
          if (turn > MAX_TURN_RAD) br += 1 + (turn - MAX_TURN_RAD);
          br += cb;
          // Two tunnels back to back are one tunnel: together they keep to the cap.
          if (isTun && tunnelled[i - 1]![a * prevK + p] === 1 && P) {
            const ch = (chAB ??= chordOf(A[a]!, B[b]!));
            const before = chordOf(P[p]!, A[a]!);
            if (before.tunnelTo >= 0.999 && ch.tunnelFrom <= 0.001 && before.tunnelMeters + ch.tunnelMeters > rules.tunnelCapMeters(cell)) br += 1;
          }
          const c = prevCost[a * prevK + p]! + cc + turnCost(turn);
          if (br < bestBr - 1e-9 || (Math.abs(br - bestBr) <= 1e-9 && c < bestC)) {
            bestBr = br;
            bestC = c;
            bestP = p;
            bestTun = isTun;
          }
        }
        curBreach[b * Ka + a] = bestBr;
        curCost[b * Ka + a] = bestC;
        bk[b * Ka + a] = bestP;
        tun[b * Ka + a] = bestTun;
      }
    }
    prevBreach = curBreach;
    prevCost = curCost;
    back.push(bk);
    tunnelled.push(tun);
    prevK = Ka;
  }
  // The last layer has one candidate (the end station).
  let bestA = 0;
  for (let a = 1; a < prevK; a++) {
    const br = prevBreach[a]!;
    const bb = prevBreach[bestA]!;
    if (br < bb - 1e-9 || (Math.abs(br - bb) <= 1e-9 && prevCost[a]! < prevCost[bestA]!)) bestA = a;
  }
  const holds = prevBreach[bestA]! < 1e-9;
  // Walk back.
  const pick = new Array<number>(L);
  pick[L - 1] = 0;
  pick[L - 2] = bestA;
  for (let i = L - 1; i >= 2; i--) {
    const b = pick[i]!;
    const a = pick[i - 1]!;
    const Ka = cands[i - 1]!.length;
    pick[i - 2] = back[i]![b * Ka + a]!;
  }
  const pts: Cand[] = pick.map((k, i) => cands[i]![k]!);
  // The gates are a few points along each edge, so a straight line can fall between two of them and
  // be drawn with a small kink either side (owner, 2026-11-22: a wobble into Pakanaskia). Each chosen
  // gate slides along its edge, between its neighbours, wherever that makes its part of the line cheaper.
  {
    /** Breach and cost of chords lo..hi (each after its turn), with the turns at their starts. */
    const partCost = (lo: number, hi: number): [number, number] => {
      let br = 0;
      let c = 0;
      for (let k = Math.max(0, lo); k <= Math.min(L - 2, hi); k++) {
        const turn = k > 0 ? turnAt(pts[k - 1]!, pts[k]!, pts[k + 1]!) : 0;
        if (turn > MAX_TURN_RAD) br += 1 + (turn - MAX_TURN_RAD);
        const [cc, cb] = chordCost(pts[k]!, pts[k + 1]!, cellOf[k]!, turn);
        br += cb;
        c += cc + turnCost(turn);
      }
      return [br, c];
    };
    for (let sweep = 0; sweep < 2; sweep++) {
      for (let i = 1; i + 1 < L; i++) {
        const layer = cands[i]!;
        const j = pick[i]!;
        if (layer.length < 3 || !layer[j]!.key.startsWith('g')) continue;
        const lo = layer[Math.max(0, j - 1)]!;
        const hi = layer[Math.min(layer.length - 1, j + 1)]!;
        let [bestBr, bestC] = partCost(i - 1, i + 1);
        let best = pts[i]!;
        for (const step of [0.5, 0.25, 0.125, 0.0625]) {
          for (const dir of [-1, 1]) {
            const from = best;
            const to = dir < 0 ? lo : hi;
            const lon = from.lon + (to.lon - from.lon) * step;
            const lat = from.lat + (to.lat - from.lat) * step;
            const cand: Cand = { lon, lat, key: `r${i}:${lon}:${lat}` };
            pts[i] = cand;
            const [br, c] = partCost(i - 1, i + 1);
            if (br < bestBr - 1e-9 || (Math.abs(br - bestBr) <= 1e-9 && c < bestC - 1e-6)) (bestBr = br), (bestC = c), (best = cand);
            pts[i] = best;
          }
        }
      }
    }
  }
  // Smoothing (owner, 2026-11-22: "fewer wobblies on the tracks"): a line laid cheapest on the ground
  // keeps small bends that each save a little, and reads as a wobble. Each gate then slides along its
  // edge to bend the line less, where that costs at most SMOOTH_COST_SHARE more on the ground nearby
  // and breaks no rule.
  {
    const bendOf = (k: number): number => (k > 0 && k + 1 < L ? turnAt(pts[k - 1]!, pts[k]!, pts[k + 1]!) : 0);
    /** Bending around gate i: the squared bends at it and its neighbours. */
    const bending = (i: number): number => {
      let e = 0;
      for (let k = i - 1; k <= i + 1; k++) e += bendOf(k) * bendOf(k);
      return e;
    };
    const groundAround = (i: number): [number, number] => {
      let br = 0;
      let c = 0;
      for (let k = Math.max(0, i - 1); k <= Math.min(L - 2, i); k++) {
        const [cc, cb] = chordCost(pts[k]!, pts[k + 1]!, cellOf[k]!, bendOf(k));
        br += cb;
        c += cc;
      }
      return [br, c];
    };
    for (let sweep = 0; sweep < (smooth ? 5 : 0); sweep++) {
      // Not beside a station or junction, where other tracks run in alongside.
      for (let i = 3; i + 3 < L; i++) {
        const layer = cands[i]!;
        const j = pick[i]!;
        if (layer.length < 3 || !layer[j]!.key.startsWith('g') && !pts[i]!.key.startsWith('r')) continue;
        const lo = layer[0]!;
        const hi = layer[layer.length - 1]!;
        const [br0, c0] = groundAround(i);
        let bestE = bending(i);
        let best = pts[i]!;
        for (const step of [0.25, 0.125, 0.0625, 0.03125]) {
          for (const dir of [-1, 1]) {
            const from = best;
            const to = dir < 0 ? lo : hi;
            const cand: Cand = { lon: from.lon + (to.lon - from.lon) * step, lat: from.lat + (to.lat - from.lat) * step, key: '' };
            cand.key = `s${i}:${cand.lon}:${cand.lat}`;
            pts[i] = cand;
            const e = bending(i);
            if (e < bestE - 1e-9) {
              const [br, c] = groundAround(i);
              if (br <= br0 + 1e-9 && c <= c0 * (1 + SMOOTH_COST_SHARE)) (bestE = e), (best = cand);
            }
            pts[i] = best;
          }
        }
      }
    }
  }
  const chords: Chord[] = [];
  for (let i = 0; i + 1 < L; i++) chords.push(chordOf(pts[i]!, pts[i + 1]!));
  const tunnelOn = chords.map((ch, i) => rules.tunnelGrade !== null && ch.tunnelMeters > 0 && ch.sustainedGrade > rules.rulingGradient && isDry(state, cellOf[i]!));
  return drawLaid(state, rules, pts, chords, tunnelOn, cellOf, holds, throatStart, throatEnd, junctionEnds);
}

/** Tightest radius of a drawn curve, m: each inner point's shorter piece over the angle it turns. */
function tightestRadius(planetRadius: number, pts: ReadonlyArray<[number, number]>): number {
  let best = Infinity;
  for (let k = 1; k + 1 < pts.length; k++) {
    const [x0, y0] = pts[k - 1]!;
    const [x1, y1] = pts[k]!;
    const [x2, y2] = pts[k + 1]!;
    const cosLat = detCos((y1 * Math.PI) / 180);
    const ax = (x1 - x0) * cosLat;
    const ay = y1 - y0;
    const bx = (x2 - x1) * cosLat;
    const by = y2 - y1;
    const la = Math.sqrt(ax * ax + ay * ay);
    const lb = Math.sqrt(bx * bx + by * by);
    if (la === 0 || lb === 0) continue;
    const turn = detAcos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb))));
    if (turn <= 1e-6) continue;
    const piece = Math.min(haversineMeters(x0, y0, x1, y1, planetRadius), haversineMeters(x1, y1, x2, y2, planetRadius));
    best = Math.min(best, piece / turn);
  }
  return best;
}

/** Inner points of the quadratic Bézier p0–ctrl–p2, placed so the heading turns at most ARC_STEP_RAD between them. */
function bezierByAngle(p0: [number, number], ctrl: [number, number], p2: [number, number]): Array<[number, number]> {
  const cosLat = detCos((ctrl[1] * Math.PI) / 180);
  const at = (t: number): [number, number] => {
    const u = 1 - t;
    return [u * u * p0[0] + 2 * u * t * ctrl[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * ctrl[1] + t * t * p2[1]];
  };
  const dirAt = (t: number): [number, number] => {
    const dx = (2 * (1 - t) * (ctrl[0] - p0[0]) + 2 * t * (p2[0] - ctrl[0])) * cosLat;
    const dy = 2 * (1 - t) * (ctrl[1] - p0[1]) + 2 * t * (p2[1] - ctrl[1]);
    const l = Math.sqrt(dx * dx + dy * dy);
    return l > 0 ? [dx / l, dy / l] : [0, 0];
  };
  const out: Array<[number, number]> = [];
  const FINE = 256;
  let last = dirAt(0);
  let prevT = 0;
  for (let k = 1; k < FINE; k++) {
    const t = k / FINE;
    const d = dirAt(t);
    const turn = detAcos(Math.max(-1, Math.min(1, d[0] * last[0] + d[1] * last[1])));
    // Emit the point half way (in angle) between the last kept tangent and here, once the step is full.
    if (turn >= ARC_STEP_RAD) {
      out.push(at((prevT + t) / 2));
      last = d;
      prevT = t;
    }
  }
  out.push(at((prevT + 1) / 2));
  return out;
}

/**
 * The drawn line: the laid points with each bend rounded on a curve no tighter than the minimum
 * radius, kept inside the two cells either side of the bend, clear of tunnel portals, and no higher
 * or steeper on the ground than the corner it replaces.
 */
function drawLaid(
  state: WorldState,
  rules: LayRules,
  pts: ReadonlyArray<Cand>,
  chords: ReadonlyArray<Chord>,
  tunnelOn: ReadonlyArray<boolean>,
  cellOf: ReadonlyArray<number>,
  holds: boolean,
  throatStart: boolean,
  throatEnd: boolean,
  junctionEnds: { start?: boolean; end?: boolean; throatMeters?: number } = {},
): LaidStretch {
  const { mesh } = state;
  const R = state.meta.planetRadiusMeters;
  const out: number[] = [];
  const spans: Array<[number, number]> = [];
  let openTunnel = -1;
  /** Points closer than this to the one before are dropped (stored as float32, they would make false corners), degrees. */
  const MIN_STEP_DEG = 5 / ((Math.PI / 180) * R);
  const push = (lon: number, lat: number, keep = false): void => {
    const x = Math.fround(lon);
    const y = Math.fround(lat);
    const n = out.length;
    if (n >= 2) {
      const dx = (x - out[n - 2]!) * detCos((y * Math.PI) / 180);
      const dy = y - out[n - 1]!;
      if (Math.sqrt(dx * dx + dy * dy) < MIN_STEP_DEG) {
        // The station's own point is kept exactly; the one just before it gives way.
        if (keep && n >= 4) (out[n - 2] = x), (out[n - 1] = y);
        return;
      }
    }
    out.push(x, y);
  };
  const lerp = (a: Cand, b: Cand, t: number): [number, number] => [a.lon + (b.lon - a.lon) * t, a.lat + (b.lat - a.lat) * t];
  push(pts[0]!.lon, pts[0]!.lat);
  // The bend at each point (0 at the ends).
  const bend = pts.map((_, k) => (k === 0 || k === pts.length - 1 ? 0 : turnAt(pts[k - 1]!, pts[k]!, pts[k + 1]!)));
  const lastChord = chords.length - 1;
  /** Most of chord i a curve may take at either end (a station throat keeps its platform end straight). */
  const cap = (i: number): number =>
    (i === 0 && throatStart && junctionEnds.start) || (i === lastChord && throatEnd && junctionEnds.end)
      ? 1
      : (i === 0 && throatStart) || (i === lastChord && throatEnd)
        ? 1 - Math.min(PLATFORM_METERS / chords[i]!.lengthMeters, 1 / 3)
        : 0.95;
  /** Share of chord i the bend at its far end (point i + 1) may take. */
  const endShare = (i: number): number => {
    const a = bend[i]!;
    const b = bend[i + 1]!;
    return a + b > 0 ? Math.min(cap(i), b / (a + b)) : 0;
  };
  /** Share of chord i the bend at its near end (point i) may take. */
  const startShare = (i: number): number => {
    const a = bend[i]!;
    const b = bend[i + 1]!;
    return a + b > 0 ? Math.min(cap(i), a / (a + b)) : 0;
  };
  // Where each chord's drawn part starts (after the previous bend's curve), as a fraction of the chord.
  let startFrac = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const ch = chords[i]!;
    // The bend at b (if any) shortens this chord's end.
    let endFrac = 1;
    let arc: Array<[number, number]> = [];
    let nextStart = 0;
    if (i + 2 < pts.length) {
      const c = pts[i + 2]!;
      const theta = turnAt(a, b, c);
      if (theta > (0.5 * Math.PI) / 180) {
        const next = chords[i + 1]!;
        const half = theta / 2;
        const tanHalf = detSin(half) / detCos(half);
        // Room for the curve on either chord: under half of it (all of a station throat, so a line
        // turning off a station's axis curves away from the platform end), and clear of a tunnel on it.
        // Each bend takes a share of the chords either side in proportion to its angle against the bend
        // at the chord's other end, so a sharp bend beside a gentle one sweeps round over most of the
        // chord rather than hooking in a corner (owner, 2026-11-21: Menbornborms–Suvarvarak).
        let roomA = endShare(i) * ch.lengthMeters;
        let roomB = startShare(i + 1) * next.lengthMeters;
        if (tunnelOn[i]) roomA = Math.min(roomA, (1 - ch.tunnelTo) * ch.lengthMeters * 0.9);
        if (tunnelOn[i + 1]) roomB = Math.min(roomB, next.tunnelFrom * next.lengthMeters * 0.9);
        let tA = Math.min(roomA, MAX_RADIUS_METERS * tanHalf);
        let tB = Math.min(roomB, MAX_RADIUS_METERS * tanHalf);
        /** The curve from tA before b to tB after it: a quadratic Bézier tangent to both chords, split by angle. */
        const curveFor = (ta0: number, tb0: number): { fa: number; fb: number; pts: Array<[number, number]> } => {
          // A lopsided curve is tight at its short end: the arms differ by at most 3 to 1.
          const ta = Math.min(ta0, 3 * tb0);
          const tb = Math.min(tb0, 3 * ta0);
          const fa = 1 - ta / ch.lengthMeters;
          const fb = tb / next.lengthMeters;
          return { fa, fb, pts: bezierByAngle(lerp(a, b, fa), [b.lon, b.lat], lerp(b, c, fb)) };
        };
        let chosen: { fa: number; fb: number; pts: Array<[number, number]> } | null = null;
        // Broadest first; inside the two cells either side of the bend, then (rather than a visible
        // corner) allowed to clip a neighbouring cell's corner.
        const tA0 = tA;
        const tB0 = tB;
        // A junction's throat runs beside the track it leaves, out of its own cell: the curve off its end
        // is held to the ground, not to the cells (or it is cut down to the tightest radius and hooks).
        const offJunction = (i === 0 && throatStart && !!junctionEnds.start) || (i + 1 === lastChord && throatEnd && !!junctionEnds.end);
        for (let tries = offJunction ? 5 : 0; tries < 10 && Math.min(tA, tB) / tanHalf >= MIN_RADIUS_METERS; tries++, tA /= 2, tB /= 2) {
          if (tries === 5) (tA = tA0), (tB = tB0);
          const strict = tries < 5;
          const cand = curveFor(tA, tB);
          // Inside the two cells either side of the bend.
          let inside = true;
          for (const [lon, lat] of strict ? cand.pts : []) {
            const cell = findNearestCell(mesh, lon, lat, cellOf[i + 1]!);
            if (cell !== cellOf[i]! && cell !== cellOf[i + 1]!) {
              inside = false;
              break;
            }
          }
          if (!inside) continue;
          if (tightestRadius(R, [lerp(a, b, cand.fa), ...cand.pts, lerp(b, c, cand.fb)]) < MIN_RADIUS_METERS) continue;
          // The curve keeps to the ground of the corner it cuts: no higher than it beyond the earthworks, and no steeper than track may climb.
          const p0 = lerp(a, b, cand.fa);
          const p2 = lerp(b, c, cand.fb);
          const curve: Array<[number, number]> = [p0, ...cand.pts, p2];
          let cornerHi = -Infinity;
          for (const [x0, y0, x1, y1] of [
            [p0[0], p0[1], b.lon, b.lat],
            [b.lon, b.lat, p2[0], p2[1]],
          ] as const) {
            for (let s = 0; s <= 4; s++) cornerHi = Math.max(cornerHi, groundElevationAt(state, x0 + ((x1 - x0) * s) / 4, y0 + ((y1 - y0) * s) / 4));
          }
          let ok = true;
          let hPrev = Math.max(0, groundElevationAt(state, p0[0], p0[1]));
          let run = 0;
          for (let k = 1; k < curve.length && ok; k++) {
            const h = Math.max(0, groundElevationAt(state, curve[k]![0], curve[k]![1]));
            if (h > cornerHi + rules.earthworksMeters) ok = false;
            run += haversineMeters(curve[k - 1]![0], curve[k - 1]![1], curve[k]![0], curve[k]![1], R);
            if (run >= 2000) {
              if ((Math.abs(h - hPrev) - 2 * rules.earthworksMeters) / run > rules.rulingGradient) ok = false;
              hPrev = h;
              run = 0;
            }
          }
          if (!ok) continue;
          chosen = cand;
          break;
        }
        // A bend is never left as a corner: where no broader curve fits the cells and the ground, the
        // track takes the tightest curve a line may (the minimum radius), or as much as the chords allow.
        if (!chosen) {
          // Symmetric, so its tightest point is the arc's own radius (2 × the minimum's tangent, for the Bézier's tighter middle).
          const t = Math.max(1, Math.min(roomA, roomB, 2 * MIN_RADIUS_METERS * tanHalf));
          chosen = curveFor(t, t);
        }
        endFrac = chosen.fa;
        arc = chosen.pts;
        nextStart = chosen.fb;
      }
    }
    // The chord's own part, with its tunnel portals.
    if (tunnelOn[i] && ch.tunnelTo > ch.tunnelFrom) {
      const f0 = Math.max(startFrac, ch.tunnelFrom);
      const f1 = Math.min(endFrac, ch.tunnelTo);
      if (f1 > f0) {
        const p0 = lerp(a, b, f0);
        push(p0[0], p0[1]);
        const i0 = out.length / 2 - 1;
        const p1 = lerp(a, b, f1);
        push(p1[0], p1[1]);
        const i1 = out.length / 2 - 1;
        // A tunnel that runs on from the one before (back to back) is one tunnel.
        if (openTunnel >= 0 && spans.length > 0 && spans[spans.length - 1]![1] === i0) spans[spans.length - 1]![1] = i1;
        else if (i1 > i0) spans.push([i0, i1]);
        openTunnel = ch.tunnelTo >= 0.999 ? i1 : -1;
      }
    } else openTunnel = -1;
    if (i + 1 === pts.length - 1) {
      push(b.lon, b.lat, true);
    } else if (endFrac < 1) {
      const p = lerp(a, b, endFrac);
      push(p[0], p[1]);
      for (const q of arc) push(q[0], q[1]);
      const c = pts[i + 2]!;
      const p2 = lerp(b, c, nextStart);
      push(p2[0], p2[1]);
    } else push(b.lon, b.lat);
    startFrac = nextStart;
  }
  // The ends are the stations exactly.
  return { coords: Float32Array.from(out), tunnelSpans: spans, holds };
}
