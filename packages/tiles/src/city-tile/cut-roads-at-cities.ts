import type { ActiveCityHub } from './active-city-hub.js';
import type { Pt2 } from './clip-polygon-to-rect.js';
import { clipPolylineOutsideCircle, clipPolylineOutsideConvex, minDistSqPolylineToPoint } from './clip-polyline-outside-convex.js';
import { clipPolylineOutsidePolygon } from './clip-polyline-outside-polygon.js';

/** The runs with what lies within `r` of (`cx`, `cy`) cut away; a run that never comes that near is kept as it is. */
function cutRunsOutsideDisk(runs: Pt2[][], cx: number, cy: number, r: number): Pt2[][] {
  const kept: Pt2[][] = [];
  for (const run of runs) {
    if (minDistSqPolylineToPoint(run, cx, cy) < r * r) {
      const clipped = clipPolylineOutsideCircle(run, cx, cy, r);
      for (const c of clipped) kept.push(c);
    } else {
      kept.push(run);
    }
  }
  return kept;
}

/**
 * Regional land highways hand off cleanly at each city's realized inhabited dry-bank urban hull
 * (`urban-pad`), NEVER clipping highways across outer rivers, moats, or empty far-bank loops. A city
 * without a hull hands off at its road hand-off disk and, where it is built off its centre, at the
 * disk about its realized bounds too.
 */
export function handOffRoadsAtCities(runs: Pt2[][], activeCities: readonly ActiveCityHub[]): Pt2[][] {
  for (let ci = 0; ci < activeCities.length; ci++) {
    const city = activeCities[ci]!;
    let nextRuns: Pt2[][] = [];
    if (city.urbanHull && city.urbanHullBox) {
      for (const run of runs) {
        const clipped = clipPolylineOutsidePolygon(run, city.urbanHull, city.urbanHullBox);
        for (const c of clipped) nextRuns.push(c);
      }
    } else {
      nextRuns = cutRunsOutsideDisk(runs, city.originX, city.originY, city.roadHandOffR);
      if (city.realizedCoreR > 0 && nextRuns.length > 0) {
        nextRuns = cutRunsOutsideDisk(nextRuns, city.realizedCenterX, city.realizedCenterY, city.realizedCoreR);
      }
    }
    runs = nextRuns;
    if (runs.length === 0) break;
  }
  return runs;
}

/**
 * No regional road, river or sea route is drawn across a station: the runs cut where each city's
 * station is (its streets meet the road beyond it).
 */
export function cutRunsAtStations(runs: Pt2[][], activeCities: readonly ActiveCityHub[]): Pt2[][] {
  for (const city of activeCities) {
    const quad = city.station;
    if (!quad) continue;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const p of quad) {
      x0 = Math.min(x0, p[0]);
      y0 = Math.min(y0, p[1]);
      x1 = Math.max(x1, p[0]);
      y1 = Math.max(y1, p[1]);
    }
    const nextRuns: Pt2[][] = [];
    for (const run of runs) {
      let near = false;
      for (let i = 0; i + 1 < run.length && !near; i++) {
        const a = run[i]!;
        const b = run[i + 1]!;
        near = Math.max(a[0], b[0]) >= x0 && Math.min(a[0], b[0]) <= x1 && Math.max(a[1], b[1]) >= y0 && Math.min(a[1], b[1]) <= y1;
      }
      if (near) for (const piece of clipPolylineOutsideConvex(run, quad)) nextRuns.push(piece);
      else nextRuns.push(run);
    }
    runs = nextRuns;
  }
  return runs;
}
