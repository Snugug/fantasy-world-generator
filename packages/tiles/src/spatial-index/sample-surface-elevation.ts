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

/** A cheap fingerprint of the cell positions and climate a cached surface was built from. */
function computeTerrainStamp(state: WorldState): string {
  const { meta, mesh, cells, volcanoes } = state;
  const { minLon, minLat, maxLon, maxLat } = meta.bounds;
  const n = mesh.cellCount;
  const last = Math.max(0, n - 1);
  const mid = n >>> 1;
  const coords = `${n}:${minLon}:${minLat}:${maxLon}:${maxLat}:${mesh.cellLon[0] ?? 0}:${mesh.cellLat[0] ?? 0}:${mesh.cellLon[mid] ?? 0}:${mesh.cellLat[mid] ?? 0}:${mesh.cellLon[last] ?? 0}:${mesh.cellLat[last] ?? 0}`;
  const vCount = volcanoes?.length ?? 0;
  const v0 = vCount > 0 ? `${volcanoes[0]!.lon}:${volcanoes[0]!.lat}` : '';
  return `${coords}:${cells.elevationMeters[0] ?? 0}:${cells.tempMeanC[0] ?? 0}:${cells.precipMm[0] ?? 0}:${cells.tempMeanC[mid] ?? 0}:${cells.precipMm[mid] ?? 0}:v${vCount}:${v0}`;
}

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
 * waterfall escarpment relief) the terrain tiles render at `(lon, lat)`.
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
