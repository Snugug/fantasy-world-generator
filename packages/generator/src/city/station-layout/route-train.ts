// `routeTrain`, `AssignLane`, `AssignInput`.
import type { Pt } from '../geom-helpers.js';
import type { TrainState, TurnAllowed } from './cut-path.js';
import type { StationTrack, StationTrackRole } from './station-layout.js';
import type { RailEraParams, StationCall } from '@fantasy-maps/core';

/**
 * The way a train runs over a station's tracks, from the first stretch of any `starts` (each a run of
 * points on a track, travelled in their order; the train may leave it anywhere along it) until
 * `goal`: along tracks and through the turnouts that join them (where one track's end lies on
 * another) only the way a train runs through a turnout, never doubling back on itself, and reversing
 * only where `canTurn` allows (on a track where its engine can run round it, or at the far end of a
 * headshunt). Each piece is
 * the part of one track run along, in the order travelled; null where no such way exists.
 */
export function routeTrain(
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
export interface AssignLane {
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

export interface AssignInput {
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
