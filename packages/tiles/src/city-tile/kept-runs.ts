import type { Pt2 } from './clip-polygon-to-rect.js';

/** The kept pieces of a polyline as they are gathered: the finished runs and the one being drawn. */
export interface KeptRuns {
  runs: Pt2[][];
  cur: Pt2[];
}

/** Adds a point to the run being drawn, unless it repeats the run's last point. */
export function pushKeptPoint(kept: KeptRuns, p: Pt2): void {
  const prev = kept.cur[kept.cur.length - 1];
  if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-3) {
    kept.cur.push(p);
  }
}

/** Ends the run being drawn, keeping it if it has a step. */
export function flushKeptRun(kept: KeptRuns): void {
  if (kept.cur.length >= 2) kept.runs.push(kept.cur);
  kept.cur = [];
}
