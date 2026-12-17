// Where a stretch's holding points stand: `stationApproachM`, `holdingPointSpanM`, `holdingPointsAlong`.
import { type RailEraParams, VICTORIAN_RAIL_PARAMS } from './rail-era-params.js';
import { goodsTrainLengthFor } from './stretch-capacity.js';

/** Town density used to estimate a station town's radius from its population, people per km². */
const TOWN_PEOPLE_PER_KM2 = 3_200;
/** The town's own rail approach runs this many town radii out from its station. */
const APPROACH_TOWN_RADII = 1.8;
/** Shortest and longest town rail approach, metres. */
const MIN_APPROACH_M = 3_600;
const MAX_APPROACH_M = 4_800;
/** Each turnout of a holding point (the S-curve from the running line onto the loop or refuge), metres. */
export const HOLDING_POINT_TURNOUT_M = 36;
/** Longest stand of a single-track passing loop, metres. */
const MAX_PASSING_LOOP_STAND_M = 200;

/**
 * Length of line beyond a station's town centre that is the town's own rail approach, metres: the
 * town's map draws the line there (city-tile approach curves), so no open-line holding point or
 * macro bridge stands inside it. Grows with the town's estimated radius.
 */
export function stationApproachM(population: number): number {
  const areaM2 = (Math.max(500, population) / TOWN_PEOPLE_PER_KM2) * 1_000_000;
  const townRadiusM = Math.max(160, Math.sqrt(areaM2 / Math.PI));
  return Math.max(MIN_APPROACH_M, Math.min(MAX_APPROACH_M, townRadiusM * APPROACH_TOWN_RADII));
}

/** Train a holding point stands, metres: a passing loop (single track) or a refuge siding (double track) holding a goods train. */
export function holdingPointStandM(singleTrack: boolean, params: RailEraParams = VICTORIAN_RAIL_PARAMS): number {
  const goodsLenM = goodsTrainLengthFor(params);
  return singleTrack ? Math.min(MAX_PASSING_LOOP_STAND_M, goodsLenM) : goodsLenM;
}

/** Length of running line one holding point takes, metres: its stand and a turnout at each end. */
export function holdingPointSpanM(singleTrack: boolean, params: RailEraParams = VICTORIAN_RAIL_PARAMS): number {
  return holdingPointStandM(singleTrack, params) + 2 * HOLDING_POINT_TURNOUT_M;
}

/**
 * Metres along a stretch to each of its `k` holding points. They divide the open line between the
 * two stations' approaches (`fromClearM`, `toClearM` from each end) into equal sections, so every
 * holding point stands wholly on open line. Where the open line cannot hold all `k` (each section
 * at least one span `spanM` long, half a span past each approach), it holds as many as fit.
 */
export function holdingPointsAlong(k: number, lengthM: number, fromClearM: number, toClearM: number, spanM: number): number[] {
  const openM = lengthM - fromClearM - toClearM;
  const span = Math.max(spanM, 1e-9);
  if (!(k > 0) || !(openM >= span)) return [];
  const n = Math.min(Math.round(k), Math.max(1, Math.floor(openM / span) - 1));
  return Array.from({ length: n }, (_, i) => fromClearM + (openM * (i + 1)) / (n + 1));
}
