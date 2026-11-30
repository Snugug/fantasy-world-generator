// `cutPath`, `TrainState`, `TurnAllowed`.
import type { Pt } from '../geom-helpers.js';
import type { StationServicePath } from './station-layout.js';

/**
 * Part of a service's path: from the point of it nearest `from` (or its start) to the point nearest
 * `to` (or its end), its per-point weights carried with it; a cut end is inside the station (no throat end).
 */
export function cutPath(p: StationServicePath, from: Pt | null, to: Pt | null): StationServicePath {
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
export interface TrainState {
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
export interface TurnAllowed {
  shunt: boolean;
  runRound: boolean;
}
