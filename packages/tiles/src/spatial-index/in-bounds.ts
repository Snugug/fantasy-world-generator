import type { SpatialQueryEngineQueryFeaturesAtArgs } from './spatial-query-engine-query-features-at-args.js';
import { lonLatToMercatorNormalized } from '@fantasy-maps/core';

/** Part of `spatialQueryEngineQueryFeaturesAt`: `meta`, `mesh`, `cells`, `bounds`, `degTol`, `qNx` and what goes with them. */
export function spatialQueryEngineQueryFeaturesAtInBounds(args: SpatialQueryEngineQueryFeaturesAtArgs) {
  const { lat, lon, self, zoom } = args;
  const { meta, mesh, cells } = self.state;
  const { bounds } = meta;
  const degTol = Math.max(0.015, 2.5 / 2 ** Math.min(12, Math.max(2, zoom)));
  const [qNx, qNy] = lonLatToMercatorNormalized(lon, lat);
  // Nearest Voronoi cell in isotropic Web Mercator space (matching mesh.ts & screen pixels)
  const cellId = { now: 0 };
  const nearCells = self.mercatorKd.within(qNx, qNy, self.mercatorSearchRadius);
  let bestD = Infinity;
  if (nearCells.length > 0) {
    for (let i = 0; i < nearCells.length; i++) {
      const cid = nearCells[i]!;
      if (cid >= mesh.cellCount) continue;
      const d = (self.cellNx[cid]! - qNx) ** 2 + (self.cellNy[cid]! - qNy) ** 2;
      if (d < bestD) {
        bestD = d;
        cellId.now = cid;
      }
    }
  } else {
    for (let cid = 0; cid < mesh.cellCount; cid++) {
      const d = (self.cellNx[cid]! - qNx) ** 2 + (self.cellNy[cid]! - qNy) ** 2;
      if (d < bestD) {
        bestD = d;
        cellId.now = cid;
      }
    }
  }
  const inBounds =
    lon >= bounds.minLon &&
    lon <= bounds.maxLon &&
    lat >= bounds.minLat &&
    lat <= bounds.maxLat;
  return { cellId, cells, degTol, inBounds, mesh, meta, qNx, qNy };
}

export type SpatialQueryEngineQueryFeaturesAtInBounds = ReturnType<typeof spatialQueryEngineQueryFeaturesAtInBounds>;
