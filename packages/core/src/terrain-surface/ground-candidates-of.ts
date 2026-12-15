// `computeGroundField`, `GroundCandidates`, `groundCandidates`, `getGroundCandidatesTable`, `groundCandidatesOf`, `filterGroundCandidatesForBox` and what goes with them.
import type { WorldState } from '../world-state.js';
import {
  computeCellElevationGradients,
  GROUND_CANDIDATE_RINGS,
  GROUND_REACH_FACTOR,
  type GroundField,
  smoothstep01,
} from './compute-cell-elevation-gradients.js';

export function computeGroundField(state: WorldState, elevOverride?: Float32Array): GroundField {
  const { mesh } = state;
  const { gradLon, gradLat } = computeCellElevationGradients(state, elevOverride);
  const reach = new Float32Array(mesh.cellCount);
  for (let c = 0; c < mesh.cellCount; c++) {
    let far = 0;
    for (let i = mesh.cellNeighborOffsets[c]!; i < mesh.cellNeighborOffsets[c + 1]!; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      far = Math.max(far, Math.hypot(mesh.cellLon[nb]! - mesh.cellLon[c]!, mesh.cellLat[nb]! - mesh.cellLat[c]!));
    }
    reach[c] = Math.max(1e-6, far * GROUND_REACH_FACTOR);
  }
  return { gradLon, gradLat, reach };
}

/**
 * For each nearest cell, the cells searched around it (see smoothGroundElevation), in the order they
 * are summed, packed into a single compact interleaved Float32Array (stride 7:
 * [slack, lon, lat, reach, elev, gradLon, gradLat]) for minimal allocations and L1 cache locality.
 */
export const GROUND_CAND_STRIDE = 7;

export interface GroundCandidates {
  ids: Int32Array;
  count: number;
  /** Interleaved stride-7: [slack, lon, lat, reach, elev, gradLon, gradLat]. */
  data: Float32Array;
}

const groundCandidates = new WeakMap<GroundField, Array<GroundCandidates | undefined>>();

export function getGroundCandidatesTable(
  state: WorldState,
  field: GroundField,
): Array<GroundCandidates | undefined> {
  let all = groundCandidates.get(field);
  if (!all) groundCandidates.set(field, (all = new Array<GroundCandidates | undefined>(state.mesh.cellCount)));
  return all;
}

export function groundCandidatesOf(
  state: WorldState,
  field: GroundField,
  nearestCell: number,
  table?: Array<GroundCandidates | undefined>,
  elevOverride?: Float32Array,
): GroundCandidates {
  const all = table ?? getGroundCandidatesTable(state, field);
  const had = all[nearestCell];
  if (had) return had;
  const { mesh, cells } = state;
  const elev = elevOverride ?? cells.elevationMeters;
  const seen = new Set<number>([nearestCell]);
  let ring = [nearestCell];
  // Every cell whose reach can cover the point, whichever cell it lies nearest: the same set from
  // either side of a cell edge, so the ground has no step there.
  for (let r = 0; r < GROUND_CANDIDATE_RINGS; r++) {
    const next: number[] = [];
    for (const c of ring) {
      for (let i = mesh.cellNeighborOffsets[c]!; i < mesh.cellNeighborOffsets[c + 1]!; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (!seen.has(nb)) {
          seen.add(nb);
          next.push(nb);
        }
      }
    }
    ring = next;
  }
  const ids = Int32Array.from(seen);
  const len = ids.length;
  const data = new Float32Array(len * GROUND_CAND_STRIDE);
  const nearLon = mesh.cellLon[nearestCell]!;
  const nearLat = mesh.cellLat[nearestCell]!;
  for (let k = 0; k < len; k++) {
    const c = ids[k]!;
    const cx = mesh.cellLon[c]!;
    const cy = mesh.cellLat[c]!;
    const R = field.reach[c]!;
    const apart = Math.hypot(cx - nearLon, cy - nearLat);
    const x = apart - R * 1.000001;
    const base = k * GROUND_CAND_STRIDE;
    data[base] = x - Math.abs(x) * 1e-6 - 1e-9;
    data[base + 1] = cx;
    data[base + 2] = cy;
    data[base + 3] = R;
    data[base + 4] = elev[c]!;
    data[base + 5] = field.gradLon[c]!;
    data[base + 6] = field.gradLat[c]!;
  }
  const list: GroundCandidates = { ids, count: len, data };
  all[nearestCell] = list;
  return list;
}

/**
 * Exact subset of `candidates` whose reach disks intersect `[minLon, maxLon] x [minLat, maxLat]`,
 * preserving summation order so floating-point results remain identical.
 */
export function filterGroundCandidatesForBox(
  cands: GroundCandidates,
  minLon: number,
  maxLon: number,
  minLat: number,
  maxLat: number,
): GroundCandidates {
  const len = cands.count;
  const src = cands.data;
  let kept = 0;
  const keepIdx = new Int32Array(len);
  for (let k = 0; k < len; k++) {
    const base = k * GROUND_CAND_STRIDE;
    const cx = src[base + 1]!;
    const cy = src[base + 2]!;
    const R = src[base + 3]!;
    const bx = cx < minLon ? minLon : cx > maxLon ? maxLon : cx;
    const by = cy < minLat ? minLat : cy > maxLat ? maxLat : cy;
    const dx = cx - bx;
    const dy = cy - by;
    if (dx * dx + dy * dy <= R * R * 1.000001) {
      keepIdx[kept++] = k;
    }
  }
  if (kept === len) return cands;
  const ids = new Int32Array(kept);
  const data = new Float32Array(kept * GROUND_CAND_STRIDE);
  for (let i = 0; i < kept; i++) {
    const k = keepIdx[i]!;
    ids[i] = cands.ids[k]!;
    const sBase = k * GROUND_CAND_STRIDE;
    const dBase = i * GROUND_CAND_STRIDE;
    data[dBase] = src[sBase]!;
    data[dBase + 1] = src[sBase + 1]!;
    data[dBase + 2] = src[sBase + 2]!;
    data[dBase + 3] = src[sBase + 3]!;
    data[dBase + 4] = src[sBase + 4]!;
    data[dBase + 5] = src[sBase + 5]!;
    data[dBase + 6] = src[sBase + 6]!;
  }
  return { ids, count: kept, data };
}

export const COASTAL_SHELF_START_SHARE = 0.12;
export const COASTAL_SHELF_FLOOR_SHARE = 0.36;
export const COASTAL_SHELF_FLOOR_SPAN = 0.64;
export const COASTAL_SHELF_BLEND_SPAN = 0.08;

/**
 * Shared coastal-shelf elevation adjustment keeping land above sea level where nearby cells are
 * mostly land. Used identically by both `smoothGroundElevationWithCandidates` and the high-zoom
 * convexity fast path in `buildTerrainFieldTile` so `z13.9 -> z14.0` has zero elevation jump.
 */
export function applyCoastalShelfElevation(
  raw: number,
  landW: number,
  landH: number,
  wSum: number,
): number {
  const landShare = landW / wSum;
  if (landShare <= COASTAL_SHELF_START_SHARE) return raw;
  const landAvg = landW > 0 ? landH / landW : 0;
  const coastalFloor =
    landShare > COASTAL_SHELF_FLOOR_SHARE
      ? landAvg * ((landShare - COASTAL_SHELF_FLOOR_SHARE) / COASTAL_SHELF_FLOOR_SPAN)
      : 0;
  const shelfBlend = smoothstep01(
    (landShare - COASTAL_SHELF_START_SHARE) / COASTAL_SHELF_BLEND_SPAN,
  );
  return raw + (Math.max(coastalFloor, raw) - raw) * shelfBlend;
}

/** Evaluates smooth ground elevation from pre-packed candidates (identical to `smoothGroundElevation`). */
export function smoothGroundElevationWithCandidates(
  candidates: GroundCandidates,
  nearLon: number,
  nearLat: number,
  nearElev: number,
  lon: number,
  lat: number,
): number {
  const data = candidates.data;
  const end = candidates.count * GROUND_CAND_STRIDE;
  const nearDx = lon - nearLon;
  const nearDy = lat - nearLat;
  const nearD = Math.sqrt(nearDx * nearDx + nearDy * nearDy) * 1.000001 + 1e-9;
  let wSum = 0;
  let hSum = 0;
  let landW = 0;
  let landH = 0;
  for (let base = 0; base < end; base += GROUND_CAND_STRIDE) {
    if (data[base]! > nearD) continue;
    const dx = lon - data[base + 1]!;
    const dy = lat - data[base + 2]!;
    const R = data[base + 3]!;
    const d2 = dx * dx + dy * dy;
    if (d2 > R * R * 1.000001) continue;
    const d = Math.sqrt(d2);
    const h0 = data[base + 4]!;
    if (d < 1e-9) return h0;
    if (d >= R) continue;
    const t = (R - d) / (R * d);
    const w = t * t;
    const plane = h0 + data[base + 5]! * dx + data[base + 6]! * dy;
    wSum += w;
    hSum += w * plane;
    if (h0 >= 0) {
      landW += w;
      landH += w * (plane > 0 ? plane : 0);
    }
  }
  if (wSum <= 0) return nearElev;
  return applyCoastalShelfElevation(hSum / wSum, landW, landH, wSum);
}

/**
 * Elevation of the ground at (lon, lat), metres: Renka's modified Shepard method. Each cell within
 * GROUND_CANDIDATE_RINGS rings of `nearestCell` contributes its plane (elevation and limited slope) with the
 * Franke–Little weight ((R − d)₊ / (R·d))², R its own reach, so the ground passes through every
 * cell's elevation, is smooth everywhere, and has no triangle facets or starbursts (owner,
 * 2026-11-20: the relief must show what is really there). Land stays above sea level where the
 * nearby cells are mostly land (the coastal shelf).
 */
export function smoothGroundElevation(
  state: WorldState,
  field: GroundField,
  nearestCell: number,
  lon: number,
  lat: number,
  elevOverride?: Float32Array,
): number {
  const { mesh, cells } = state;
  const elev = elevOverride ?? cells.elevationMeters;
  const candidates = groundCandidatesOf(state, field, nearestCell, undefined, elev);
  return smoothGroundElevationWithCandidates(
    candidates,
    mesh.cellLon[nearestCell]!,
    mesh.cellLat[nearestCell]!,
    elev[nearestCell]!,
    lon,
    lat,
  );
}
