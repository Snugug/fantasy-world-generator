// Lays one stretch of track on the ground between two stations.
import { detAcos, detCos, detSin } from '../det-math.js';
import { stage1GradePenalty } from '../rail-economics.js';
import { drawLaid } from './lay-draw.js';
import { buildLayers, gateStepsOf, isDry, isGateLayer } from './lay-layers.js';
import {
  type Cand,
  type Chord,
  chordCache,
  type LaidStretch,
  type LayRules,
  MAX_TURN_RAD,
  RAD30,
  readChord,
  SMOOTH_COST_SHARE,
  TURN_COST_30DEG_METERS,
  turnAt,
  unitLocal,
} from './lay-rules.js';
import type { WorldState } from '@fantasy-maps/core';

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
