import type { CityTileLayersGeomArgs } from './city-tile-layers-geom-args.js';
import type { RealizedSettlementGeometry } from '@fantasy-maps/core';

/**
 * Part of `cityTileLayersGeom`: `coord`, `resolveSettlementGeometry`, `state`, `buildingFeats`, `detailFeats`, `groundFeats` and what goes with them.
 */
export function cityTileLayersGeomBuildingFeats(given: CityTileLayersGeomArgs) {
  const { args, pushClippedPolyPart, s } = given;
  const { coord, resolveSettlementGeometry, state } = args;
  const {
    buildingFeats, detailFeats, groundFeats, microLabelFeats, pushClippedPoly, pushClippedProjectedPoly, pushClosedOutline, radiusM,
    railDetailFeats, railGroundFeats, railTrackFeats, shadowFeats, streetFeats, wallFeats, waterFeats, zoomMax,
  } = pushClippedPolyPart;
  const geom: RealizedSettlementGeometry | null =
    s.realizedGeometry ?? resolveSettlementGeometry?.(state, s) ?? null;
  return {
    buildingFeats, coord, detailFeats, geom, groundFeats, microLabelFeats, pushClippedPoly, pushClippedProjectedPoly, pushClosedOutline,
    radiusM, railDetailFeats, railGroundFeats, railTrackFeats, shadowFeats, streetFeats, wallFeats, waterFeats, zoomMax,
  };
}

export type CityTileLayersGeomBuildingFeats = ReturnType<typeof cityTileLayersGeomBuildingFeats>;
