import type { CityTileLayersGeomBuildingFeats } from './building-feats.js';
import type { CityTileLayersGeomArgs } from './city-tile-layers-geom-args.js';
import { lineClipMargin } from './clip-polygon-to-rect.js';
import { degToRad, lonLatToTileLocal } from '@fantasy-maps/core';

/** Part of `cityTileLayersGeom`: `originX`, `originY`, `cosLat`, `tileUnitsPerMeter`, `bMinX`, `bMinY` and what goes with them. */
export function cityTileLayersGeomBMinX(given: CityTileLayersGeomArgs, buildingFeatsPart: CityTileLayersGeomBuildingFeats) {
  const { s } = given;
  const { coord, geom, radiusM } = buildingFeatsPart;
  const [originX, originY] = lonLatToTileLocal(s.lon, s.lat, coord, 4096);
  const cosLat = Math.max(1e-4, Math.cos(degToRad(s.lat)));
  const tileUnitsPerMeter = (4096 * 2 ** coord.z) / (2 * Math.PI * radiusM * cosLat);
  const linePad = lineClipMargin(tileUnitsPerMeter, 11);
  const lineClipMin = -linePad;
  const lineClipMax = 4096 + linePad;
  // Quick tile rejection using union of realized urban + peri-urban boundsMeters
  let [bMinX, bMinY, bMaxX, bMaxY] = geom!.boundsMeters;
  if (geom!.periUrban) {
    const pb = geom!.periUrban.boundsMeters;
    if (pb[0] < bMinX) bMinX = pb[0];
    if (pb[1] < bMinY) bMinY = pb[1];
    if (pb[2] > bMaxX) bMaxX = pb[2];
    if (pb[3] > bMaxY) bMaxY = pb[3];
  }
  const tMinX = originX + bMinX * tileUnitsPerMeter;
  const tMaxX = originX + bMaxX * tileUnitsPerMeter;
  const tMinY = originY - bMaxY * tileUnitsPerMeter;
  const tMaxY = originY - bMinY * tileUnitsPerMeter;
  return { lineClipMax, lineClipMin, originX, originY, tMaxX, tMaxY, tMinX, tMinY, tileUnitsPerMeter };
}

export type CityTileLayersGeomBMinX = ReturnType<typeof cityTileLayersGeomBMinX>;
