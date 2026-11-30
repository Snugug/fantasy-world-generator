import type { CompileCityTileLayersArgs } from './compile-city-tile-layers-args.js';
import type { CityTileLayersPushClippedPoly } from './push-clipped-poly.js';
import type { Settlement } from '@fantasy-maps/core';

/** The arguments of `cityTileLayersGeom`, as its parts take them. */
export interface CityTileLayersGeomArgs {
  args: CompileCityTileLayersArgs;
  pushClippedPolyPart: CityTileLayersPushClippedPoly;
  s: Settlement;
}
