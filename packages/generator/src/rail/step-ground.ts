// The ground under a rail step: its profile, what it costs, and whether a drawn segment keeps to it.
import { haversineMeters, mercatorNormalizedToLonLat } from '../det-geo.js';
import { stage1GradePenalty } from '../rail-economics.js';
import { type GroundProfile, groundProfileOfPiece } from '../rail-ground.js';
import { groundElevationAt } from '../terrain-ground.js';
import { EARTHWORKS_METERS, GROUND_PROFILE_OPTS, type PairProfiles } from './plan-memo.js';
import { RAILWAY_ENGINEERING_RULES } from './rules.js';
import { BIOMES, type WorldState } from '@fantasy-maps/core';

export function groundProfileOfCellPair(state: WorldState, cache: PairProfiles, from: number, to: number): GroundProfile {
  const { mesh } = state;
  const key = from * mesh.cellCount + to;
  let p = cache.get(key);
  if (p === undefined) {
    p = groundProfileOfPiece(state, mesh.cellLon[from]!, mesh.cellLat[from]!, mesh.cellLon[to]!, mesh.cellLat[to]!, GROUND_PROFILE_OPTS);
    cache.set(key, p);
  }
  return p;
}

/**
 * Whether a drawn piece keeps to the ground between its ends: nowhere along it does the ground (the
 * relief the map shows) rise more than EARTHWORKS_METERS above both ends, or fall that far below
 * both. A curve that cut a corner over a hill the planned cells go round would climb it unplanned
 * (owner, 2026-11-20: Tiao–Aniquet's drawn line ran 604 m to 856 m and back within one cell).
 */
export function segmentKeepsToGround(ax: number, ay: number, bx: number, by: number, state: WorldState): boolean {
  const [lon0, lat0] = mercatorNormalizedToLonLat(ax, ay);
  const [lon1, lat1] = mercatorNormalizedToLonLat(bx, by);
  const h0 = Math.max(0, groundElevationAt(state, lon0, lat0));
  const h1 = Math.max(0, groundElevationAt(state, lon1, lat1));
  const hi = Math.max(h0, h1) + EARTHWORKS_METERS;
  const lo = Math.min(h0, h1) - EARTHWORKS_METERS;
  const runAll = haversineMeters(lon0, lat0, lon1, lat1, state.meta.planetRadiusMeters);
  const steps = Math.max(2, Math.ceil(runAll / 1000));
  const h: number[] = [h0];
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const [lon, lat] = mercatorNormalizedToLonLat(ax + (bx - ax) * t, ay + (by - ay) * t);
    const hs = Math.max(0, groundElevationAt(state, lon, lat));
    if (hs > hi || hs < lo) return false;
    h.push(hs);
  }
  h.push(h1);
  // Nor may it climb faster than track can: a straighter piece covers the plan's climb in less
  // distance (owner, 2026-11-20: grades are what the map shows).
  for (let i = 0; i < steps; i++) {
    for (let j = i + 1; j <= steps; j++) {
      const run = (runAll * (j - i)) / steps;
      if (run < 2000 && !(i === 0 && j === steps)) continue;
      if (Math.max(0, Math.abs(h[j]! - h[i]!) - 2 * EARTHWORKS_METERS) / Math.max(1, run) > RAILWAY_ENGINEERING_RULES.rulingGradient) return false;
    }
  }
  return true;
}

export function segmentsProperlyCross2D(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const minABx = ax < bx ? ax : bx;
  const maxABx = ax > bx ? ax : bx;
  const minCDx = cx < dx ? cx : dx;
  const maxCDx = cx > dx ? cx : dx;
  if (maxABx < minCDx || maxCDx < minABx) return false;

  const minABy = ay < by ? ay : by;
  const maxABy = ay > by ? ay : by;
  const minCDy = cy < dy ? cy : dy;
  const maxCDy = cy > dy ? cy : dy;
  if (maxABy < minCDy || maxCDy < minABy) return false;

  // Ends count as shared when they agree to within the Float32 rounding of a stored coordinate.
  const eps = 1e-7;
  if (
    (Math.abs(ax - cx) < eps && Math.abs(ay - cy) < eps) ||
    (Math.abs(ax - dx) < eps && Math.abs(ay - dy) < eps) ||
    (Math.abs(bx - cx) < eps && Math.abs(by - cy) < eps) ||
    (Math.abs(bx - dx) < eps && Math.abs(by - dy) < eps)
  ) {
    return false;
  }

  const d1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  if ((d1 >= -1e-13 && d2 >= -1e-13) || (d1 <= 1e-13 && d2 <= 1e-13)) return false;

  const d3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  if ((d3 >= -1e-13 && d4 >= -1e-13) || (d3 <= 1e-13 && d4 <= 1e-13)) return false;

  return true;
}

export interface HalfEdgeMetrics {
  origin: Int32Array;
  /**
   * Filled for a half-edge the first time `ensure` is asked for it (profiling every step of the world
   * on the ground up front costs more than the whole plan): read the other arrays only after `ensure`.
   */
  validDry: Uint8Array;
  /** Fills the half-edge's metrics if not yet done and returns its `validDry` code (0 = not buildable). */
  ensure: (he: number) => number;
  /** Called once for each buildable half-edge as it is filled (the planner's tunnel rules hang off it). */
  onFill: ((he: number) => void) | null;
  distMeters: Float32Array;
  staticMultiplier: Float32Array;
  /** The steepest sustained grade of the ground along the step (see `groundProfileOfPiece`). */
  rawSlope: Float32Array;
  /** 1 where the ground's sustained grade along the step is over the ruling gradient: buildable only as tunnel. */
  steep: Uint8Array;
  /** Metres of rise and fall of the ground along the straight piece between the two cell centres. */
  climbMeters: Float32Array;
  /** Highest ground along the step. */
  highestMeters: Float32Array;
  /** Metres of the step where the ground stands above what the approaches reach at the tunnel grade. */
  tunnelMeters: Float32Array;
}

/** Tunnelling, per half-edge, for a world with `railTunnels` on. */
export interface TunnelRules {
  /** Metres of the step that run underground (0 unless the step is steep). */
  meters: Float32Array;
  /** Longest single tunnel allowed where the step lies. */
  capMeters: Float32Array;
  /** Cost of a metre of that tunnel, in metres of level line. */
  costPerMeter: Float32Array;
  /** Grade the track holds on a tunnelled step. */
  grade: number;
}

/** No track is laid where the ground along a step rises above this, m. */
export const RAIL_HEIGHT_CUTOFF_METERS = 2800;

/** How much dearer track is where the highest ground along a step stands this high (tiers 500 / 1,150 / 1,650 / 2,200 m). */
export function elevationPenaltyOf(rawElev: number): number {
  let elevPenalty = 1.0;
  if (rawElev <= 500) {
    elevPenalty = 1.0;
  } else if (rawElev <= 1150) {
    elevPenalty = 1 + Math.pow((rawElev - 500) / 205, 2.2);
  } else if (rawElev <= RAILWAY_ENGINEERING_RULES.maxPassElevMeters) {
    elevPenalty = 9.5 + Math.pow((rawElev - 1150) / 88, 2.45);
  } else if (rawElev <= RAILWAY_ENGINEERING_RULES.maxBaseTunnelElevMeters) {
    // Single-cell narrow base-tunnel saddle (consecutive >1650m cells are forbidden in Pass 1!)
    elevPenalty = 145 + Math.pow((rawElev - RAILWAY_ENGINEERING_RULES.maxPassElevMeters) / 75, 2.5);
  } else {
    elevPenalty =
      420 + Math.pow((rawElev - RAILWAY_ENGINEERING_RULES.maxBaseTunnelElevMeters) / 70, 2.6);
  }
  return elevPenalty;
}

/**
 * The fixed multiplier of a step from cell `u` to cell `v`: the elevation penalty, alpine ground at
 * either end, a valley or a river crossing at `v`, and the border factor. With `u === v` it is the
 * multiplier of ground in that one cell.
 */
export function stepStaticMultiplier(state: WorldState, u: number, v: number, riverThreshold: number, elevPenalty: number): number {
  const { cells } = state;
  const alpineBiomeIdx = BIOMES.indexOf('alpine');
  const alpinePenalty =
    cells.biomeId[u] === alpineBiomeIdx || cells.biomeId[v] === alpineBiomeIdx ? 4.2 : 1.0;
  const valleyBonus =
    cells.runoffFlux[v]! > 3.0 && cells.runoffFlux[v]! <= riverThreshold ? 0.76 : 1.0;
  const bridgePenalty = cells.runoffFlux[v]! > riverThreshold ? 2.15 : 1.0;

  return (
    elevPenalty *
    alpinePenalty *
    valleyBonus *
    bridgePenalty *
    RAILWAY_ENGINEERING_RULES.politicalBorderPenalty
  );
}

/**
 * Ground profile of the way a line crosses from cell `u` into cell `v`, kept for the world (the ground
 * never changes while rail is planned). The line is laid freely through the cells (rail-lay.ts), so a
 * step is priced on the best way across the cells' shared edge: the straight piece between the centres,
 * or a piece from `u`'s centre to a point on the edge and on to `v`'s centre, whichever is cheapest on
 * the ground. A hill standing on the line between the centres does not make the step steep when the
 * line can pass beside it inside the same two cells.
 */
export const halfEdgeProfiles = new WeakMap<WorldState, Map<number, GroundProfile>>();

/** Drops the ground profiles kept for `state`: its cells have moved (see `forgetGround`). */
export function forgetRailGround(state: WorldState): void {
  halfEdgeProfiles.delete(state);
}

/**
 * The planner's price on the ground of the line through `pts` (lon, lat pairs), metres of level line:
 * the line cut into pieces about `pieceMeters` long, each priced as straightening prices a piece
 * (length with the high-ground and grade penalties, and its climb; Infinity where a piece is too steep
 * to climb in the open). How "no dearer on the ground" is read (owner ruling 2026-11-20).
 */
export function railGroundCostOfLine(state: WorldState, pts: ArrayLike<number>, pieceMeters = 10_000): number {
  const R = state.meta.planetRadiusMeters;
  const n = pts.length / 2;
  const along = [0];
  for (let k = 1; k < n; k++) along.push(along[k - 1]! + haversineMeters(pts[2 * k - 2]!, pts[2 * k - 1]!, pts[2 * k]!, pts[2 * k + 1]!, R));
  const total = along[n - 1]!;
  const at = (d: number): [number, number] => {
    let k = 1;
    while (k < n - 1 && along[k]! < d) k++;
    const t = along[k]! > along[k - 1]! ? (d - along[k - 1]!) / (along[k]! - along[k - 1]!) : 0;
    return [pts[2 * k - 2]! + (pts[2 * k]! - pts[2 * k - 2]!) * t, pts[2 * k - 1]! + (pts[2 * k + 1]! - pts[2 * k - 1]!) * t];
  };
  const pieces = Math.max(1, Math.round(total / pieceMeters));
  let cost = 0;
  let prev = at(0);
  for (let i = 1; i <= pieces; i++) {
    const next = at((total * i) / pieces);
    const p = groundProfileOfPiece(state, prev[0], prev[1], next[0], next[1], GROUND_PROFILE_OPTS);
    if (p.sustainedGrade > RAILWAY_ENGINEERING_RULES.rulingGradient) return Infinity;
    cost +=
      p.lengthMeters * elevationPenaltyOf(p.highestMeters) * stage1GradePenalty(p.sustainedGrade, RAILWAY_ENGINEERING_RULES.steepGradeOnset) +
      p.climbMeters * RAILWAY_ENGINEERING_RULES.climbCostMetersPerMeter;
    prev = next;
  }
  return cost;
}
