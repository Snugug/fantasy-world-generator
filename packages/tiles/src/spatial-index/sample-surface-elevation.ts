import { computeTerrainStamp } from '../terrain-tile/get-cached-delaunay-terrain.js';
import {
  applyWaterfallEscarpmentElevation,
  computeGroundField,
  getGroundCandidatesTable,
  getWorldWaterfallEscarpments,
  type GroundCandidates,
  type GroundField,
  groundCandidatesOf,
  smoothGroundElevationWithCandidates,
  type WaterfallEscarpmentRecord,
  type WorldState,
} from '@fantasy-maps/core';

interface CachedSurfaceQueryData {
  stamp: string;
  ground: GroundField;
  candTable: Array<GroundCandidates | undefined>;
  escarpments: readonly WaterfallEscarpmentRecord[];
}

const surfaceQueryCache = new WeakMap<WorldState, CachedSurfaceQueryData>();

function getSurfaceQueryData(state: WorldState): CachedSurfaceQueryData {
  const stamp = computeTerrainStamp(state);
  const existing = surfaceQueryCache.get(state);
  if (existing && existing.stamp === stamp) return existing;
  const ground = computeGroundField(state);
  const candTable = getGroundCandidatesTable(state, ground);
  const escarpments = getWorldWaterfallEscarpments(state, ground);
  const entry: CachedSurfaceQueryData = { stamp, ground, candTable, escarpments };
  surfaceQueryCache.set(state, entry);
  return entry;
}

/**
 * Evaluates the exact continuous terrain elevation (Renka-Shepard smooth ground + monotonic
 * waterfall escarpment relief) rendered by `buildTerrainFieldTile` at `(lon, lat)`.
 */
export function sampleContinuousSurfaceElevation(
  state: WorldState,
  nearestCell: number,
  lon: number,
  lat: number,
): number {
  const { mesh, cells } = state;
  if (mesh.cellCount === 0 || nearestCell < 0 || nearestCell >= mesh.cellCount) {
    return cells.elevationMeters[nearestCell] ?? 0;
  }
  const { ground, candTable, escarpments } = getSurfaceQueryData(state);
  const cands = groundCandidatesOf(state, ground, nearestCell, candTable);
  const baseElev = smoothGroundElevationWithCandidates(
    cands,
    mesh.cellLon[nearestCell]!,
    mesh.cellLat[nearestCell]!,
    cells.elevationMeters[nearestCell]!,
    lon,
    lat,
  );
  if (escarpments.length === 0) return baseElev;
  return applyWaterfallEscarpmentElevation(baseElev, escarpments, lon, lat);
}
