import type { CompileCityTileLayersArgs } from './compile-city-tile-layers-args.js';
import { tileXYToBounds } from '@fantasy-maps/core';

/** Part of `compileCityTileLayers`: `bounds`, `padLon`, `padLat`, `candidates`, `ruralCandidates`. */
export function cityTileLayersRuralCandidates(args: CompileCityTileLayersArgs) {
  const { bboxIndex, coord, resolveRuralSiteGeometry, ruralSiteBboxIndex } = args;
  const bounds = tileXYToBounds(coord);
  const padLon = (bounds.maxLon - bounds.minLon) * 0.04;
  const padLat = (bounds.maxLat - bounds.minLat) * 0.04;
  const candidates = bboxIndex.searchBounds(
    bounds.minLon - padLon,
    bounds.minLat - padLat,
    bounds.maxLon + padLon,
    bounds.maxLat + padLat,
  );
  const ruralCandidates =
    coord.z >= 9 && ruralSiteBboxIndex && resolveRuralSiteGeometry
      ? ruralSiteBboxIndex.searchBounds(
          bounds.minLon - padLon,
          bounds.minLat - padLat,
          bounds.maxLon + padLon,
          bounds.maxLat + padLat,
        )
      : [];
  return { candidates, ruralCandidates };
}

export type CityTileLayersRuralCandidates = ReturnType<typeof cityTileLayersRuralCandidates>;
