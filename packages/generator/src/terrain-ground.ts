import { computeGroundField, smoothGroundElevation, type GroundField, type WorldState } from '@fantasy-maps/core';
import { findNearestCell } from './voronoi-geom.js';

/**
 * The ground the map shows (core terrain-surface: the smooth ground through every cell's elevation
 * and slope). The tiles draw the relief from the same function inside the map.
 */
interface Ground {
  field: GroundField;
  hint: number;
}

const cache = new WeakMap<WorldState, Ground>();

/** Drops the ground kept for `state`: its cells have moved (a resize, a new latitude band, a rotation). */
export function forgetGround(state: WorldState): void {
  cache.delete(state);
}

/** Elevation of the ground at (lon, lat), metres. */
export function groundElevationAt(state: WorldState, lon: number, lat: number): number {
  let g = cache.get(state);
  if (!g) cache.set(state, (g = { field: computeGroundField(state), hint: 0 }));
  g.hint = findNearestCell(state.mesh, lon, lat, g.hint);
  return smoothGroundElevation(state, g.field, g.hint, lon, lat);
}
