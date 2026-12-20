import type { CityRailApproach } from '@fantasy-maps/core';
import type { ActiveCityHub } from './active-city-hub.js';
import type { Pt2 } from './clip-polygon-to-rect.js';
import { minDistSqPolylineToPoint } from './clip-polyline-outside-convex.js';
import type { StationThroat } from './split-at-throat.js';

function pushUnique(out: Pt2[], p: Pt2): void {
  const prev = out[out.length - 1];
  if (!prev || Math.abs(p[0] - prev[0]) + Math.abs(p[1] - prev[1]) > 1e-5) {
    out.push([p[0], p[1]]);
  }
}

function closestPointOnPolyline(
  pts: ReadonlyArray<Pt2>,
  px: number,
  py: number,
): { seg: number; t: number; pt: Pt2; distSq: number } {
  let bestSeg = 0;
  let bestT = 0;
  let bestPt: Pt2 = [pts[0]![0], pts[0]![1]];
  let bestDistSq = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2)) : 0;
    const qx = a[0] + dx * t;
    const qy = a[1] + dy * t;
    const d2 = (px - qx) ** 2 + (py - qy) ** 2;
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      bestSeg = i;
      bestT = t;
      bestPt = [qx, qy];
    }
  }
  return { seg: bestSeg, t: bestT, pt: bestPt, distSq: bestDistSq };
}

/** A solved approach curve placed in a tile (tile units). */
interface ApproachInTile {
  /** Where the curve leaves the line as the world draws it. */
  spliceTile: Pt2;
  /** The curve's end at the station. */
  endTile: Pt2;
  hubTile: Pt2;
  /** How near the splice (or the station) a run must come to be taken as meeting it. */
  tol: number;
  /** The curve, as far as it is drawn: a branch's stops at its junction. */
  appTile: Pt2[];
  /** Whether the curve runs on to the station's throat end (not a branch stopping at a junction). */
  reachesThroat: boolean;
}

/**
 * The replacement for a run that never comes to the approach's splice point. A stretch of track
 * (not a service) cut inside the replaced span is dropped (empty) when the piece splicing at the
 * splice point already draws the whole curve; a service's short sub-run from the station is drawn
 * along the curve as far as it goes. Null where the run is none of these.
 */
function approachForRunShortOfSplice(
  run: ReadonlyArray<Pt2>, approach: CityRailApproach, city: ActiveCityHub, at: ApproachInTile, between: StationThroat['between'],
  isService: boolean, throughRuns: Pt2[][],
): Pt2[] | null {
  const { originX, originY, throat } = city;
  const { appTile, endTile, hubTile, reachesThroat, spliceTile, tol } = at;
  if (!isService) {
    // If `seenRailSegments` split this route inside its replaced approach span, drop the
    // isolated inner fragment because the outer piece splicing at `spliceTile` already draws
    // the complete authoritative curve from `spliceTile` to the junction/throat.
    const spDist = Math.hypot(spliceTile[0] - originX, spliceTile[1] - originY);
    const d0 = Math.hypot(run[0]![0] - originX, run[0]![1] - originY);
    const d1 = Math.hypot(run[run.length - 1]![0] - originX, run[run.length - 1]![1] - originY);
    if (Math.max(d0, d1) < spDist + tol && Math.min(d0, d1) < spDist - tol * 0.5) {
      return [];
    }
    return null;
  }
  // Handle a short sub-run (e.g. triangle-chord service rider) that starts at the station and
  // ends inside the splice radius without reaching `spliceTile`.
  const stationAnchor: Pt2 = approach.junctionIdx !== undefined && throat
    ? [throat.cx, throat.cy]
    : endTile;
  const dStartSq = (run[0]![0] - stationAnchor[0]) ** 2 + (run[0]![1] - stationAnchor[1]) ** 2;
  const dEndSq = (run[run.length - 1]![0] - stationAnchor[0]) ** 2 + (run[run.length - 1]![1] - stationAnchor[1]) ** 2;
  if (Math.min(dStartSq, dEndSq) > tol * tol) return null;
  const startIsStation = dStartSq <= dEndSq;
  const outerPt = startIsStation ? run[run.length - 1]! : run[0]!;
  const hitOnApp = closestPointOnPolyline(appTile, outerPt[0], outerPt[1]);
  const sub: Pt2[] = [hitOnApp.pt];
  for (let i = hitOnApp.seg + 1; i < appTile.length; i++) pushUnique(sub, appTile[i]!);
  if (reachesThroat && between === 'keep') pushUnique(sub, hubTile);
  else if (reachesThroat && between === 'fade') {
    const th: Pt2[] = [appTile[appTile.length - 1]!, hubTile];
    throughRuns.push(startIsStation ? [th[1]!, th[0]!] : th);
  }
  if (startIsStation) sub.reverse();
  return sub.length >= 2 ? sub : null;
}

/**
 * Replaces the inner city approach portion of a macro `rails` or `rail-services` polyline with
 * Rust's authoritative solved dry minimum-radius approach curve (`CityRailApproach`).
 * Returns `null` when `run` does not enter this city's replaced approach span.
 */
export function applyRailApproachToRun(
  run: ReadonlyArray<Pt2>,
  approach: CityRailApproach,
  city: ActiveCityHub,
  between: StationThroat['between'],
  isService: boolean,
  throughRuns: Pt2[][],
): Pt2[] | null {
  if (run.length < 2 || approach.pts.length < 2) return null;
  const { originX, originY, scale, throat } = city;
  const toTile = (m: readonly [number, number]): Pt2 => [originX + m[0] * scale, originY - m[1] * scale];

  const spliceTile = toTile(approach.spliceMeters);
  const endTile = toTile(approach.stationEndMeters);
  const hubTile: Pt2 = throat ? [throat.hx, throat.hy] : [originX + city.hubShiftX, originY + city.hubShiftY];
  const tol = Math.max(24 * scale, 10);
  const tolSq = tol * tol;

  const isBranchToJunction = !isService && approach.junctionIdx !== undefined;
  const appRaw = isBranchToJunction
    ? approach.pts.slice(0, Math.min(approach.pts.length, approach.junctionIdx! + 1))
    : approach.pts;
  if (appRaw.length < 2) return null;
  const appTile: Pt2[] = appRaw.map(toTile);
  const reachesThroat = !isBranchToJunction;

  const spHit = closestPointOnPolyline(run, spliceTile[0], spliceTile[1]);
  if (spHit.distSq > tolSq) {
    const at: ApproachInTile = { spliceTile, endTile, hubTile, tol, appTile, reachesThroat };
    return approachForRunShortOfSplice(run, approach, city, at, between, isService, throughRuns);
  }

  // Split `run` at `spHit` into prefix `[0 .. spHit]` and suffix `[spHit .. last]` and identify
  // which half runs inward toward the station/junction.
  const prefix: Pt2[] = [];
  for (let i = 0; i <= spHit.seg; i++) pushUnique(prefix, run[i]!);
  pushUnique(prefix, spHit.pt);

  const suffix: Pt2[] = [];
  pushUnique(suffix, spHit.pt);
  for (let i = spHit.seg + 1; i < run.length; i++) pushUnique(suffix, run[i]!);

  // Snap the outer splice vertex to `spHit.pt` (which lies exact on `run`) so the un-warped outer
  // segment beyond the splice stays bit-for-bit identical across neighbouring tile boundaries.
  const splicedApp: Pt2[] = [spHit.pt, ...appTile.slice(1)];

  const prefDistSq = prefix.length >= 2 ? minDistSqPolylineToPoint(prefix, endTile[0], endTile[1]) : Infinity;
  const suffDistSq = suffix.length >= 2 ? minDistSqPolylineToPoint(suffix, endTile[0], endTile[1]) : Infinity;
  let startIsStation: boolean;
  if (Math.min(prefDistSq, suffDistSq) <= tolSq * 4) {
    startIsStation = prefDistSq <= suffDistSq;
  } else {
    // Fallback for runs truncated on the station side by `seenRailSegments`: align with the
    // authoritative approach's inward tangent at `spliceTile`.
    const segA = run[spHit.seg]!;
    const segB = run[spHit.seg + 1]!;
    const fwdX = segB[0] - segA[0];
    const fwdY = segB[1] - segA[1];
    const inX = appTile[1]![0] - appTile[0]![0];
    const inY = appTile[1]![1] - appTile[0]![1];
    startIsStation = fwdX * inX + fwdY * inY < 0;
  }
  return buildSplicedRun(startIsStation, prefix, suffix, splicedApp, hubTile, reachesThroat, between, throughRuns);
}

function buildSplicedRun(
  startIsStation: boolean,
  prefix: ReadonlyArray<Pt2>,
  suffix: ReadonlyArray<Pt2>,
  appTile: ReadonlyArray<Pt2>,
  hubTile: Pt2,
  reachesThroat: boolean,
  between: StationThroat['between'],
  throughRuns: Pt2[][],
): Pt2[] {
  const out: Pt2[] = [];
  if (startIsStation) {
    // Station -> throatEnd -> ... -> splice -> suffix outer
    if (reachesThroat && between === 'keep') pushUnique(out, hubTile);
    else if (reachesThroat && between === 'fade') throughRuns.push([hubTile, appTile[appTile.length - 1]!]);
    for (let i = appTile.length - 1; i >= 0; i--) pushUnique(out, appTile[i]!);
    for (let i = 1; i < suffix.length; i++) pushUnique(out, suffix[i]!);
  } else {
    // Prefix outer -> splice -> ... -> throatEnd -> station
    for (let i = 0; i < prefix.length - 1; i++) pushUnique(out, prefix[i]!);
    for (let i = 0; i < appTile.length; i++) pushUnique(out, appTile[i]!);
    if (reachesThroat && between === 'keep') pushUnique(out, hubTile);
    else if (reachesThroat && between === 'fade') throughRuns.push([appTile[appTile.length - 1]!, hubTile]);
  }
  return out;
}
