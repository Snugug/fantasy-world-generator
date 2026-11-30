// The per-half-edge figures the planner prices steps with, worked out as they are asked for.
import { haversineMeters } from '../det-geo.js';
import { stage1GradePenalty } from '../rail-economics.js';
import { type GroundProfile, groundProfileOfPiece } from '../rail-ground.js';
import { groundElevationAt } from '../terrain-ground.js';
import { getSharedVoronoiEdge } from '../voronoi-geom.js';
import { isDryLandCell } from './dry-land.js';
import { EARTHWORKS_METERS, GROUND_PROFILE_OPTS } from './plan-memo.js';
import { RAILWAY_ENGINEERING_RULES } from './rules.js';
import {
  elevationPenaltyOf,
  type HalfEdgeMetrics,
  halfEdgeProfiles,
  RAIL_HEIGHT_CUTOFF_METERS,
  stepStaticMultiplier,
} from './step-ground.js';
import { BIOMES, type WorldState } from '@fantasy-maps/core';

/** Points along the shared edge a step may cross at, as shares of the edge (the laying search's own points include them). */
const STEP_CROSSINGS = [0.22, 0.5, 0.78];

function stepRank(p: GroundProfile): number {
  const steep = p.sustainedGrade > RAILWAY_ENGINEERING_RULES.rulingGradient;
  const open = p.lengthMeters * elevationPenaltyOf(p.highestMeters) * stage1GradePenalty(Math.min(p.sustainedGrade, RAILWAY_ENGINEERING_RULES.rulingGradient), RAILWAY_ENGINEERING_RULES.steepGradeOnset) + p.climbMeters * RAILWAY_ENGINEERING_RULES.climbCostMetersPerMeter;
  return steep ? 1e15 + p.tunnelMeters * 1e6 + open : open;
}

export function halfEdgeProfile(state: WorldState, _he: number, cu: number, cv: number): GroundProfile {
  let m = halfEdgeProfiles.get(state);
  if (!m) halfEdgeProfiles.set(state, (m = new Map()));
  // The same either way along the step: kept once per pair of cells, read from the lower cell.
  const u = Math.min(cu, cv);
  const v = Math.max(cu, cv);
  const key = u * state.mesh.cellCount + v;
  let p = m.get(key);
  if (p === undefined) {
    const { mesh } = state;
    const lu = mesh.cellLon[u]!;
    const au = mesh.cellLat[u]!;
    const lv = mesh.cellLon[v]!;
    const av = mesh.cellLat[v]!;
    p = groundProfileOfPiece(state, lu, au, lv, av, GROUND_PROFILE_OPTS);
    const rise = Math.abs(groundElevationAt(state, lv, av) - groundElevationAt(state, lu, au));
    const edge = p.sustainedGrade > RAILWAY_ENGINEERING_RULES.steepGradeOnset || p.climbMeters > 1.5 * rise + 2 * EARTHWORKS_METERS ? getSharedVoronoiEdge(mesh, u, v) : null;
    if (edge) {
      let best = stepRank(p);
      for (const t of STEP_CROSSINGS) {
        const gx = edge.v0[0] + (edge.v1[0] - edge.v0[0]) * t;
        const gy = edge.v0[1] + (edge.v1[1] - edge.v0[1]) * t;
        const a = groundProfileOfPiece(state, lu, au, gx, gy, GROUND_PROFILE_OPTS);
        const b = groundProfileOfPiece(state, gx, gy, lv, av, GROUND_PROFILE_OPTS);
        // A tunnel at the crossing is one tunnel through both halves.
        const both: GroundProfile = {
          lengthMeters: a.lengthMeters + b.lengthMeters,
          climbMeters: a.climbMeters + b.climbMeters,
          sustainedGrade: Math.max(a.sustainedGrade, b.sustainedGrade),
          highestMeters: Math.max(a.highestMeters, b.highestMeters),
          tunnelMeters: a.tunnelMeters + b.tunnelMeters,
        };
        const r = stepRank(both);
        if (r < best) (best = r), (p = both);
      }
    }
    m.set(key, p);
  }
  return p;
}

/**
 * What `HalfEdgeMetrics.ensure` reads of each step on the ground, kept from one plan to the next (the
 * world and the river threshold are the same in every plan; only the barred steps differ).
 */
export interface HalfEdgeGround {
  /** 0 not yet read; 1 no step can be built (water, no shared edge, ice); 2 read, but too high; 3 read in full. */
  stage: Uint8Array;
  validDry: Uint8Array;
  distMeters: Float32Array;
  staticMultiplier: Float32Array;
  rawSlope: Float32Array;
  steep: Uint8Array;
  climbMeters: Float32Array;
  highestMeters: Float32Array;
  tunnelMeters: Float32Array;
}

export function createHalfEdgeGround(total: number): HalfEdgeGround {
  return {
    stage: new Uint8Array(total),
    validDry: new Uint8Array(total),
    distMeters: new Float32Array(total),
    staticMultiplier: new Float32Array(total),
    rawSlope: new Float32Array(total),
    steep: new Uint8Array(total),
    climbMeters: new Float32Array(total),
    highestMeters: new Float32Array(total),
    tunnelMeters: new Float32Array(total),
  };
}

export function precomputeHalfEdgeMetrics(state: WorldState, riverThreshold: number, barred: ReadonlySet<number> = new Set(), kept?: HalfEdgeGround): HalfEdgeMetrics {
  const { meta, mesh, cells } = state;
  const total = mesh.cellNeighborIds.length;
  const origin = new Int32Array(total);
  const validDry = new Uint8Array(total);
  const distMeters = new Float32Array(total);
  const staticMultiplier = new Float32Array(total);
  const rawSlope = new Float32Array(total);
  const steep = new Uint8Array(total);
  const climbMeters = new Float32Array(total);
  const highestMeters = new Float32Array(total);
  const tunnelMeters = new Float32Array(total);
  const iceBiomeIdx = BIOMES.indexOf('ice');

  const filled = new Uint8Array(total);
  for (let u = 0; u < mesh.cellCount; u++) {
    for (let he = mesh.cellNeighborOffsets[u]!; he < mesh.cellNeighborOffsets[u + 1]!; he++) origin[he] = u;
  }
  const metrics: HalfEdgeMetrics = { origin, validDry, distMeters, staticMultiplier, rawSlope, steep, climbMeters, highestMeters, tunnelMeters, ensure: () => 0, onFill: null };
  metrics.ensure = (he: number): number => {
    if (filled[he] === 1) return validDry[he]!;
    filled[he] = 1;
    // What an earlier plan read of this step on the ground, where one did: the same but for the barred steps.
    const known = kept ? kept.stage[he]! : 0;
    if (known !== 0) {
      if (known === 1) return 0;
      if (barred.has(he)) return 0;
      rawSlope[he] = kept!.rawSlope[he]!;
      climbMeters[he] = kept!.climbMeters[he]!;
      highestMeters[he] = kept!.highestMeters[he]!;
      tunnelMeters[he] = kept!.tunnelMeters[he]!;
      if (known === 2) return 0;
      validDry[he] = kept!.validDry[he]!;
      distMeters[he] = kept!.distMeters[he]!;
      steep[he] = kept!.steep[he]!;
      staticMultiplier[he] = kept!.staticMultiplier[he]!;
      metrics.onFill?.(he);
      return validDry[he]!;
    }
    const u = origin[he]!;
    const v = mesh.cellNeighborIds[he]!;
    if (!isDryLandCell(state, u) || !isDryLandCell(state, v) || !getSharedVoronoiEdge(mesh, u, v)) {
      if (kept) kept.stage[he] = 1;
      return 0;
    }
    // A step the drawn line could not keep within the ruling grade on the ground (see generateEngineeredRailRoutes).
    if (barred.has(he)) return 0;
    if (cells.biomeId[u] === iceBiomeIdx || cells.biomeId[v] === iceBiomeIdx) {
      if (kept) kept.stage[he] = 1;
      return 0;
    }
    const p: GroundProfile = halfEdgeProfile(state, he, u, v);
    rawSlope[he] = p.sustainedGrade;
    climbMeters[he] = p.climbMeters;
    highestMeters[he] = p.highestMeters;
    tunnelMeters[he] = p.tunnelMeters;
    if (kept) {
      kept.rawSlope[he] = rawSlope[he]!;
      kept.climbMeters[he] = climbMeters[he]!;
      kept.highestMeters[he] = highestMeters[he]!;
      kept.tunnelMeters[he] = tunnelMeters[he]!;
    }
    const rawElev = p.highestMeters;
    if (rawElev > RAIL_HEIGHT_CUTOFF_METERS) {
      if (kept) kept.stage[he] = 2;
      return 0;
    }
    // 1 = standard civil pass/base-tunnel envelope (<= 2200m); 2 = emergency continental-divide saddle only
    validDry[he] = rawElev <= RAILWAY_ENGINEERING_RULES.maxBaseTunnelElevMeters ? 1 : 2;
    const dist = haversineMeters(mesh.cellLon[u]!, mesh.cellLat[u]!, mesh.cellLon[v]!, mesh.cellLat[v]!, meta.planetRadiusMeters);
    // The step is as long as the way it crosses (never shorter than the straight piece).
    distMeters[he] = Math.max(dist, p.lengthMeters);
    if (p.sustainedGrade > RAILWAY_ENGINEERING_RULES.rulingGradient) steep[he] = 1;
    staticMultiplier[he] = stepStaticMultiplier(state, u, v, riverThreshold, elevationPenaltyOf(rawElev));
    if (kept) {
      kept.validDry[he] = validDry[he]!;
      kept.distMeters[he] = distMeters[he]!;
      kept.steep[he] = steep[he]!;
      kept.staticMultiplier[he] = staticMultiplier[he]!;
      kept.stage[he] = 3;
    }
    metrics.onFill?.(he);
    return validDry[he]!;
  };
  return metrics;
}
