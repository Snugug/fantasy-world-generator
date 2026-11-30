// Whether a rail step or a drawn segment keeps to dry land.
import { mercatorNormalizedToLonLat } from '../det-geo.js';
import { findNearestCell } from '../voronoi-geom.js';
import { segmentKeepsToGround } from './step-ground.js';
import type { WorldState } from '@fantasy-maps/core';

export function isDryLandCell(state: WorldState, c: number): boolean {
  return state.cells.elevationMeters[c]! >= 0 && state.cells.waterbodyId[c] === -1;
}

/** The edge between two cells as one number, whichever way round they are given (cell ids are far below 2^26). */
export function edgeKey(u: number, v: number): number {
  return u < v ? u * 0x4000000 + v : v * 0x4000000 + u;
}

export function unitVec(dx: number, dy: number): [number, number] {
  const len = Math.hypot(dx, dy);
  return len > 1e-12 ? [dx / len, dy / len] : [1, 0];
}

function mercPointDryCell(
  state: WorldState,
  mx: number,
  my: number,
  hintCell: number,
): number {
  const [lon, lat] = mercatorNormalizedToLonLat(mx, my);
  const c = findNearestCell(state.mesh, Math.fround(lon), Math.fround(lat), hintCell);
  return isDryLandCell(state, c) ? c : -1;
}

export interface RailDryCache {
  stamp: string;
  deepDry: Uint8Array;
}

const railDryCacheMap = new WeakMap<WorldState, RailDryCache>();

function getRailDeepDry(state: WorldState): Uint8Array {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const last = Math.max(0, n - 1);
  const stamp = `${n}:${mesh.cellLon[0] ?? 0}:${mesh.cellLat[0] ?? 0}:${mesh.cellLon[last] ?? 0}:${mesh.cellLat[last] ?? 0}:${cells.waterbodyId[0] ?? -2}:${cells.waterbodyId[last] ?? -2}`;
  const cached = railDryCacheMap.get(state);
  if (cached && cached.stamp === stamp) {
    return cached.deepDry;
  }

  const dry1Ring = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (mesh.cellBoundaryFlags[c] !== 0 || !isDryLandCell(state, c)) continue;
    let ok = true;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      if (!isDryLandCell(state, mesh.cellNeighborIds[i]!)) {
        ok = false;
        break;
      }
    }
    if (ok) dry1Ring[c] = 1;
  }

  const deepDry = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (dry1Ring[c] !== 1) continue;
    let ok = true;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      if (dry1Ring[mesh.cellNeighborIds[i]!] !== 1) {
        ok = false;
        break;
      }
    }
    if (ok) deepDry[c] = 1;
  }

  railDryCacheMap.set(state, { stamp, deepDry });
  return deepDry;
}

function areCellsEqualOrNeighbors(state: WorldState, a: number, b: number): boolean {
  if (a === b) return true;
  const { mesh } = state;
  const s = mesh.cellNeighborOffsets[a]!;
  const e = mesh.cellNeighborOffsets[a + 1]!;
  for (let i = s; i < e; i++) {
    if (mesh.cellNeighborIds[i] === b) return true;
  }
  return false;
}

export function mercSegmentStaysDryLand(
  state: WorldState,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  hintCell: number,
  samples: number = 14,
): boolean {
  const deepDry = getRailDeepDry(state);
  let dry = false;
  if (deepDry[hintCell] === 1) {
    const cStart = mercPointDryCell(state, ax, ay, hintCell);
    if (cStart >= 0 && deepDry[cStart] === 1) {
      const cEnd = mercPointDryCell(state, bx, by, cStart);
      if (cEnd >= 0 && areCellsEqualOrNeighbors(state, cStart, cEnd)) dry = true;
    }
  }
  if (!dry) {
    let hint = hintCell;
    for (let s = 0; s <= samples; s++) {
      const t = s / samples;
      const [lon, lat] = mercatorNormalizedToLonLat(ax + (bx - ax) * t, ay + (by - ay) * t);
      hint = findNearestCell(state.mesh, Math.fround(lon), Math.fround(lat), hint);
      if (!isDryLandCell(state, hint)) return false;
    }
  }
  return segmentKeepsToGround(ax, ay, bx, by, state);
}
