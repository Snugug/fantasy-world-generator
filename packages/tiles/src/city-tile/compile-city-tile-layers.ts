// `compileCityTileLayers`.
import { extrudeVtLines } from '../line-buffer.js';
import { triangulateVtPolygons } from '../polygon-buffer.js';
import type { SdfGlyphAtlas } from '../sdf-atlas.js';
import { layoutTileSymbols } from '../symbol-buffer.js';
import { cityTileLayersCityTileLayersPart3 } from './city-tile-layers-part3.js';
import type { RuralSiteBBoxIndex, SettlementBBoxIndex } from './clip-polygon-to-rect.js';
import { type CityCompiledTileLayers, emptyCityLayers } from './clip-polyline-to-rect.js';
import type { CompileCityTileLayersArgs } from './compile-city-tile-layers-args.js';
import { cityTileLayersGeom } from './geom.js';
import { cityTileLayersPushClippedPoly } from './push-clipped-poly.js';
import { cityTileLayersRuralCandidates } from './rural-candidates.js';
import type { RuralSiteGeometryResolver, SettlementGeometryResolver, TileCoord, WorldState } from '@fantasy-maps/core';

export function compileCityTileLayers(
  state: WorldState,
  coord: TileCoord,
  bboxIndex: SettlementBBoxIndex,
  atlas: SdfGlyphAtlas,
  resolveSettlementGeometry?: SettlementGeometryResolver,
  ruralSiteBboxIndex?: RuralSiteBBoxIndex,
  resolveRuralSiteGeometry?: RuralSiteGeometryResolver,
): CityCompiledTileLayers {
  const args: CompileCityTileLayersArgs = {
    state, coord, bboxIndex, atlas, resolveSettlementGeometry, ruralSiteBboxIndex, resolveRuralSiteGeometry,
  };
  if (coord.z < 7) return emptyCityLayers();
  const ruralCandidatesPart = cityTileLayersRuralCandidates(args);
  const { candidates, ruralCandidates } = ruralCandidatesPart;
  if (candidates.length === 0 && ruralCandidates.length === 0) return emptyCityLayers();
  const pushClippedPolyPart = cityTileLayersPushClippedPoly(args);
  for (const s of candidates) {
    cityTileLayersGeom(args, pushClippedPolyPart, s);
  }
  const cityTileLayersPart3Part = cityTileLayersCityTileLayersPart3(args, ruralCandidatesPart, pushClippedPolyPart);
  const {
    buildingFeats, detailFeats, groundFeats, microLabelFeats, railDetailFeats, railGroundFeats, railTrackFeats, shadowFeats,
    streetFeats, wallFeats, waterFeats,
  } = pushClippedPolyPart;
  return {
    polygons: {
      'city-ground': triangulateVtPolygons(groundFeats),
      'city-rail-ground': triangulateVtPolygons(railGroundFeats),
      'city-water': triangulateVtPolygons(waterFeats),
      'city-buildings': triangulateVtPolygons([...shadowFeats, ...buildingFeats]),
    },
    lines: {
      'city-streets': extrudeVtLines(streetFeats),
      'city-rail-tracks': extrudeVtLines(railTrackFeats),
      'city-walls': extrudeVtLines(wallFeats),
      'city-details': extrudeVtLines(detailFeats),
      'city-rail-details': extrudeVtLines(railDetailFeats),
    },
    symbols: {
      'city-micro-labels': layoutTileSymbols(microLabelFeats, atlas, coord.z),
    },
  };
}
