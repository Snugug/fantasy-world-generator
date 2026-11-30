import {
  computeGroundField,
  getGroundCandidatesTable,
  groundCandidatesOf,
  smoothGroundElevationWithCandidates,
  type GroundCandidates,
  type GroundField,
  type WorldState,
} from '@fantasy-maps/core';
import { findNearestCell } from './voronoi-geom.js';

/**
 * The ground the map shows (core terrain-surface: the smooth ground through every cell's elevation
 * and slope). The tiles draw the relief from the same function inside the map.
 */
interface Ground {
  field: GroundField;
  table: Array<GroundCandidates | undefined>;
  hint: number;
}

const cache = new WeakMap<WorldState, Ground>();
const forgetCallbacks: Array<(state: WorldState) => void> = [];

/** Registers a per-world cache cleaner to run whenever `forgetGround(state)` is called. */
export function onForgetGround(fn: (state: WorldState) => void): void {
  forgetCallbacks.push(fn);
}

function getGround(state: WorldState): Ground {
  let g = cache.get(state);
  if (!g) {
    const field = computeGroundField(state);
    g = { field, table: getGroundCandidatesTable(state, field), hint: 0 };
    cache.set(state, g);
  }
  return g;
}

/** Drops the ground kept for `state`: its cells have moved (a resize, a new latitude band, a rotation). */
export function forgetGround(state: WorldState): void {
  cache.delete(state);
  for (const fn of forgetCallbacks) fn(state);
}

/** Elevation of the ground at (lon, lat), metres. */
export function groundElevationAt(state: WorldState, lon: number, lat: number): number {
  const g = getGround(state);
  const { mesh, cells } = state;
  const c = (g.hint = findNearestCell(mesh, lon, lat, g.hint));
  const cands = g.table[c] ?? groundCandidatesOf(state, g.field, c, g.table);
  return smoothGroundElevationWithCandidates(cands, mesh.cellLon[c]!, mesh.cellLat[c]!, cells.elevationMeters[c]!, lon, lat);
}

/** Returns a hoisted elevation sampler along a line on `state` (identical to `groundElevationAt`). */
export function groundSampler(state: WorldState): (lon: number, lat: number) => number {
  const g = getGround(state);
  const { mesh, cells } = state;
  const { cellLon, cellLat } = mesh;
  const elev = cells.elevationMeters;
  const { field, table } = g;
  let lastCell = -1;
  let lastCands: GroundCandidates | undefined;
  return (lon: number, lat: number): number => {
    const c = (g.hint = findNearestCell(mesh, lon, lat, g.hint));
    if (c !== lastCell) {
      lastCell = c;
      lastCands = table[c] ?? groundCandidatesOf(state, field, c, table);
    }
    return smoothGroundElevationWithCandidates(lastCands!, cellLon[c]!, cellLat[c]!, elev[c]!, lon, lat);
  };
}
