// `computeCellElevationGradients`, `smoothstep01`, `GroundField` and what goes with them.
import type { WorldState } from '../world-state.js';

/**
 * The ground between cell centres: the one surface the map's relief is drawn from and the railway's
 * grades are measured on (owner, 2026-11-20: grades must be what the map shows). Each cell carries
 * its elevation and a limited slope.
 */

/**
 * Each cell's elevation slope (metres per degree of lon and lat): a least-squares plane through its
 * neighbours, damped, and limited so the plane never overshoots a neighbour at the midpoint toward
 * it (a Barth–Jespersen limiter: no invented peaks or pits between cells). A land cell treats a sea
 * neighbour as near sea level, and the other way round, so coasts do not pull slopes steep.
 */
interface CellPlaneFit {
  sxx: number;
  sxy: number;
  syy: number;
  sxz: number;
  syz: number;
  minDh: number;
  maxDh: number;
  count: number;
}

function accumulateCellPlaneFit(
  mesh: WorldState['mesh'],
  elev: Float32Array,
  c: number,
): CellPlaneFit {
  const lon = mesh.cellLon[c]!;
  const lat = mesh.cellLat[c]!;
  const h0 = elev[c]!;
  const isLand0 = h0 >= 0;
  const ns = mesh.cellNeighborOffsets[c]!;
  const ne = mesh.cellNeighborOffsets[c + 1]!;

  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  let sxz = 0;
  let syz = 0;
  let minDh = 0;
  let maxDh = 0;
  let count = 0;

  for (let i = ns; i < ne; i++) {
    const nb = mesh.cellNeighborIds[i]!;
    const dx = mesh.cellLon[nb]! - lon;
    const dy = mesh.cellLat[nb]! - lat;
    const d2 = dx * dx + dy * dy;
    if (d2 < 1e-12) continue;

    const hNbRaw = elev[nb]!;
    let hNb = hNbRaw;
    if (isLand0 && hNbRaw < 0) {
      hNb = Math.max(-12, hNbRaw * 0.04);
    } else if (!isLand0 && hNbRaw >= 0) {
      hNb = Math.min(12, hNbRaw * 0.04);
    }

    const dh = hNb - h0;
    if (dh < minDh) minDh = dh;
    if (dh > maxDh) maxDh = dh;

    const w = 1 / Math.max(1e-6, d2);
    sxx += w * dx * dx;
    sxy += w * dx * dy;
    syy += w * dy * dy;
    sxz += w * dx * dh;
    syz += w * dy * dh;
    count++;
  }

  return { sxx, sxy, syy, sxz, syz, minDh, maxDh, count };
}

function limitCellGradient(
  mesh: WorldState['mesh'],
  c: number,
  gx: number,
  gy: number,
  minDh: number,
  maxDh: number,
): number {
  const lon = mesh.cellLon[c]!;
  const lat = mesh.cellLat[c]!;
  const ns = mesh.cellNeighborOffsets[c]!;
  const ne = mesh.cellNeighborOffsets[c + 1]!;
  let alpha = 1;
  for (let i = ns; i < ne; i++) {
    const nb = mesh.cellNeighborIds[i]!;
    const mx = (mesh.cellLon[nb]! - lon) * 0.5;
    const my = (mesh.cellLat[nb]! - lat) * 0.5;
    const delta = gx * mx + gy * my;
    if (delta > maxDh && delta > 1e-9) {
      alpha = Math.min(alpha, maxDh / delta);
    } else if (delta < minDh && delta < -1e-9) {
      alpha = Math.min(alpha, minDh / delta);
    }
  }
  return alpha;
}

export function computeCellElevationGradients(
  state: WorldState,
  elevOverride?: Float32Array,
): { gradLon: Float32Array; gradLat: Float32Array } {
  const { mesh, cells } = state;
  const elev = elevOverride ?? cells.elevationMeters;
  const n = mesh.cellCount;
  const gradLon = new Float32Array(n);
  const gradLat = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    const fit = accumulateCellPlaneFit(mesh, elev, c);
    const det = fit.sxx * fit.syy - fit.sxy * fit.sxy;
    if (fit.count >= 2 && det > 1e-12) {
      const gx = ((fit.syy * fit.sxz - fit.sxy * fit.syz) / det) * 0.8;
      const gy = ((fit.sxx * fit.syz - fit.sxy * fit.sxz) / det) * 0.8;
      const alpha = limitCellGradient(mesh, c, gx, gy, fit.minDh, fit.maxDh);
      gradLon[c] = gx * alpha;
      gradLat[c] = gy * alpha;
    }
  }
  return { gradLon, gradLat };
}

export function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/** Each cell's reach for the smooth ground: this many times the distance to its farthest neighbour. */
export const GROUND_REACH_FACTOR = 1.1;

/** Rings of neighbours around the nearest cell searched for cells whose reach covers a point. */
export const GROUND_CANDIDATE_RINGS = 3;

/** Per-cell data of the smooth ground: slopes (see computeCellElevationGradients) and reach (degrees). */
export interface GroundField {
  gradLon: Float32Array;
  gradLat: Float32Array;
  reach: Float32Array;
}
