import type { WorldState } from '@fantasy-maps/core';
import type { ActiveCityHub } from './active-city-hub.js';
import { type CityLocalRiverGuard, classifyPointInRiver, getCityLocalRiverGuard } from './city-local-river-index.js';
import type { Pt2 } from './clip-polygon-to-rect.js';
import { clampArcOutside, mergeIntervals, slicePolylineByArc } from './local-poly-geom.js';
import { classifySegmentCrossesRiverWater, findChordHitRiverIds, MIN_BRIDGE_WET_SPAN_M } from './river-chord-queries.js';
import { throatEndRadius } from './split-at-throat.js';

export { classifySegmentCrossesRiverWater, MIN_BRIDGE_WET_SPAN_M };

/** `scalarB` tag for stone railway river bridge decks (matches rail-service-features.ts & line fragment shader). */
export const RAIL_BRIDGE_SCALAR_B = 5;
export const BRIDGE_ABUTMENT_OVERLAP_M = 6;
/** Minimum end piece length in tile units (> 1 px = 8 tu) so throat-end heading segments stay measurable. */
const MIN_END_PIECE_TU = 9.0;

interface RiverCityEntry {
  city: ActiveCityHub;
  guard: CityLocalRiverGuard;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function collectRunWetIntervals(
  run: ReadonlyArray<Pt2>,
  cum: Float64Array,
  near: ReadonlyArray<RiverCityEntry>,
  isWet: (tx: number, ty: number) => boolean,
  stepTU: number,
): Array<[number, number]> {
  const rawWet: Array<[number, number]> = [];
  let prevWet = isWet(run[0]![0], run[0]![1]);
  let curStart = prevWet ? 0 : -1;
  for (let i = 0; i + 1 < run.length; i++) {
    const a = run[i]!;
    const b = run[i + 1]!;
    const sA = cum[i]!;
    const segLen = cum[i + 1]! - sA;
    if (segLen < 1e-5) continue;
    const minX = a[0] < b[0] ? a[0] : b[0];
    const maxX = a[0] > b[0] ? a[0] : b[0];
    const minY = a[1] < b[1] ? a[1] : b[1];
    const maxY = a[1] > b[1] ? a[1] : b[1];
    const segNear = near.some(
      (rc) =>
        rc.maxX >= minX &&
        rc.minX <= maxX &&
        rc.maxY >= minY &&
        rc.minY <= maxY &&
        findChordHitRiverIds(
          rc.guard,
          (a[0] - rc.city.originX) / rc.city.scale,
          (rc.city.originY - a[1]) / rc.city.scale,
          (b[0] - rc.city.originX) / rc.city.scale,
          (rc.city.originY - b[1]) / rc.city.scale,
          0,
        ).length > 0,
    );
    if (!segNear && !prevWet) continue;
    const steps = Math.max(1, Math.min(200, Math.ceil(segLen / stepTU)));
    let prevT = 0;
    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      const w = isWet(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
      if (w !== prevWet) {
        let lo = prevT;
        let hi = t;
        for (let it = 0; it < 10; it++) {
          const m = (lo + hi) * 0.5;
          if (isWet(a[0] + (b[0] - a[0]) * m, a[1] + (b[1] - a[1]) * m) === prevWet) lo = m;
          else hi = m;
        }
        const crossS = sA + segLen * ((lo + hi) * 0.5);
        if (w) curStart = crossS;
        else if (curStart >= 0) {
          rawWet.push([curStart, crossS]);
          curStart = -1;
        }
      }
      prevT = t;
      prevWet = w;
    }
  }
  if (curStart >= 0) rawWet.push([curStart, cum[run.length - 1]!]);
  return rawWet;
}

/** The active cities that have a hub and rivers near them, each with its river guard and its rivers' box in tile units. */
function riverCitiesOf(activeCities: ReadonlyArray<ActiveCityHub>, state: WorldState): RiverCityEntry[] {
  const riverCities: RiverCityEntry[] = [];
  for (let i = 0; i < activeCities.length; i++) {
    const city = activeCities[i]!;
    if (!city.hasHub || city.scale <= 1e-9) continue;
    const guard = getCityLocalRiverGuard(state, city.settlementId, city.lon, city.lat, city.maxInfluence / city.scale, city.geom);
    if (!guard.hasRivers) continue;
    riverCities.push({
      city,
      guard,
      minX: city.originX + guard.riverMinX * city.scale,
      maxX: city.originX + guard.riverMaxX * city.scale,
      minY: city.originY - guard.riverMaxY * city.scale,
      maxY: city.originY - guard.riverMinY * city.scale,
    });
  }
  return riverCities;
}

/** The river cities whose rivers' box meets the box of `run`. */
function riverCitiesNearRun(run: ReadonlyArray<Pt2>, riverCities: ReadonlyArray<RiverCityEntry>): RiverCityEntry[] {
  let rMinX = Infinity, rMinY = Infinity, rMaxX = -Infinity, rMaxY = -Infinity;
  for (let i = 0; i < run.length; i++) {
    const [x, y] = run[i]!;
    if (x < rMinX) rMinX = x;
    if (y < rMinY) rMinY = y;
    if (x > rMaxX) rMaxX = x;
    if (y > rMaxY) rMaxY = y;
  }
  return riverCities.filter((rc) => rc.maxX >= rMinX && rc.minX <= rMaxX && rc.maxY >= rMinY && rc.minY <= rMaxY);
}

/**
 * The stretches of `run` (distances along it, `cum` at each point) to draw as bridge: where it is
 * over river water of the cities `near` for long enough, with an abutment on each bank, never
 * reaching into a station's throat.
 */
function bridgeStretchesOfRun(run: Pt2[], cum: Float64Array, near: ReadonlyArray<RiverCityEntry>): Array<[number, number]> {
  const totalLen = cum[run.length - 1]!;
  const scale = near[0]!.city.scale;
  const inThroat = (tx: number, ty: number): boolean =>
    near.some(({ city }) => {
      if (!city.throat) return false;
      const dxH = tx - city.throat.hx;
      const dyH = ty - city.throat.hy;
      const len = throatEndRadius(city.throat, dxH, dyH, 0);
      return dxH * dxH + dyH * dyH <= len * len + 1e-6;
    });
  const isWet = (tx: number, ty: number): boolean =>
    !inThroat(tx, ty) &&
    near.some(({ city, guard }) => {
      const dxO = tx - city.originX;
      const dyO = ty - city.originY;
      const coverR = Math.max(city.maxInfluence, 1_150 * city.scale);
      return dxO * dxO + dyO * dyO <= coverR * coverR &&
        classifyPointInRiver(guard, dxO / city.scale, -dyO / city.scale, 0).inWater;
    });
  const mergedWet = mergeIntervals(collectRunWetIntervals(run, cum, near, isWet, Math.max(0.5, 2.5 * scale)), 0.5 * scale);
  const minWetTU = MIN_BRIDGE_WET_SPAN_M * scale;
  const abutTU = BRIDGE_ABUTMENT_OVERLAP_M * scale;
  const expanded: Array<[number, number]> = [];
  for (const [w0, w1] of mergedWet) {
    if (w1 - w0 < minWetTU) continue;
    let b0 = clampArcOutside(run, cum, Math.max(0, w0 - abutTU), w0, inThroat);
    let b1 = clampArcOutside(run, cum, Math.min(totalLen, w1 + abutTU), w1, inThroat);
    if (b0 > 0 && b0 < MIN_END_PIECE_TU) b0 = 0;
    if (b1 < totalLen && totalLen - b1 < MIN_END_PIECE_TU) b1 = totalLen;
    if ((b0 === 0 || b1 === totalLen) && b1 - b0 < MIN_END_PIECE_TU) continue;
    if (b1 - b0 >= minWetTU) expanded.push([b0, b1]);
  }
  return expanded;
}

/**
 * Subdivides post-warp city `rails` polylines at exact wet river/estuary bank entry/exit points
 * (`>= 6 m` wet span, expanded by `+6 m` dry abutment overlap on each bank) so genuine river
 * crossings inside a city's deflection influence render with `scalarB = 5` stone bridge parapets.
 */
export function tagWarpedRailBridges(
  runs: ReadonlyArray<Pt2[]>,
  activeCities: ReadonlyArray<ActiveCityHub>,
  state: WorldState,
): { plainRuns: Pt2[][]; bridgeRuns: Pt2[][] } {
  const riverCities = riverCitiesOf(activeCities, state);
  if (riverCities.length === 0) return { plainRuns: runs.slice(), bridgeRuns: [] };

  const plainRuns: Pt2[][] = [];
  const bridgeRuns: Pt2[][] = [];
  for (let ri = 0; ri < runs.length; ri++) {
    const run = runs[ri]!;
    if (run.length < 2) continue;
    const near = riverCitiesNearRun(run, riverCities);
    if (near.length === 0) {
      plainRuns.push(run);
      continue;
    }
    const cum = new Float64Array(run.length);
    for (let i = 1; i < run.length; i++) {
      cum[i] = cum[i - 1]! + Math.hypot(run[i]![0] - run[i - 1]![0], run[i]![1] - run[i - 1]![1]);
    }
    const totalLen = cum[run.length - 1]!;
    if (totalLen < 1e-4) {
      plainRuns.push(run);
      continue;
    }
    const expanded = bridgeStretchesOfRun(run, cum, near);
    if (expanded.length === 0) {
      plainRuns.push(run);
      continue;
    }
    let cursor = 0;
    for (const [b0, b1] of mergeIntervals(expanded, 1e-4)) {
      if (b0 > cursor + 1e-4) plainRuns.push(slicePolylineByArc(run, cum, cursor, b0));
      bridgeRuns.push(slicePolylineByArc(run, cum, b0, b1));
      cursor = b1;
    }
    if (cursor < totalLen - 1e-4) plainRuns.push(slicePolylineByArc(run, cum, cursor, totalLen));
  }
  return { plainRuns: plainRuns.filter((r) => r.length >= 2), bridgeRuns: bridgeRuns.filter((r) => r.length >= 2) };
}
