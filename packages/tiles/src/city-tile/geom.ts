import { cityTileLayersGeomBMinX } from './b-min-x.js';
import { cityTileLayersGeomBuildingFeats } from './building-feats.js';
import type { CityTileLayersGeomArgs } from './city-tile-layers-geom-args.js';
import { cityTileLayersGeomCityTileLayersGeomPart4 } from './city-tile-layers-geom-part4.js';
import { CLIP_MAX, CLIP_MIN } from './clip-polygon-to-rect.js';
import type { CompileCityTileLayersArgs } from './compile-city-tile-layers-args.js';
import { cityTileLayersGeomInvScaleQ } from './inv-scale-q.js';
import type { CityTileLayersPushClippedPoly } from './push-clipped-poly.js';
import type { Settlement } from '@fantasy-maps/core';

/**
 * Part of `compileCityTileLayers`: the block at `geom`, `originX`, `originY`, `cosLat`, `tileUnitsPerMeter`, `bMinX` and what goes with them.
 */
export function cityTileLayersGeom(args: CompileCityTileLayersArgs, pushClippedPolyPart: CityTileLayersPushClippedPoly, s: Settlement): void {
  const given: CityTileLayersGeomArgs = { args, pushClippedPolyPart, s };
  const buildingFeatsPart = cityTileLayersGeomBuildingFeats(given);
  const { geom } = buildingFeatsPart;
  if (!geom) return;
  const bMinXPart = cityTileLayersGeomBMinX(given, buildingFeatsPart);
  const { tMaxX, tMaxY, tMinX, tMinY } = bMinXPart;
  if (tMaxX < CLIP_MIN || tMinX > CLIP_MAX || tMaxY < CLIP_MIN || tMinY > CLIP_MAX) {
    return;
  }
  const invScaleQPart = cityTileLayersGeomInvScaleQ(buildingFeatsPart, bMinXPart);
  const cityTileLayersGeomPart4Part = cityTileLayersGeomCityTileLayersGeomPart4(given, buildingFeatsPart, bMinXPart, invScaleQPart);
}
