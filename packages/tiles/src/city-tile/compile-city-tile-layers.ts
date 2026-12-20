// `compileCityTileLayers`.
import { extrudeVtLines } from '../line-buffer.js';
import { triangulateVtPolygons } from '../polygon-buffer.js';
import type { SdfGlyphAtlas } from '../sdf-atlas.js';
import { layoutTileSymbols } from '../symbol-buffer.js';
import { createCityFeatureSink } from './city-feature-sink.js';
import type { RuralSiteBBoxIndex, SettlementBBoxIndex } from './clip-polygon-to-rect.js';
import { type CityCompiledTileLayers, emptyCityLayers } from './clip-polyline-to-rect.js';
import type { CompileCityTileLayersArgs } from './compile-city-tile-layers-args.js';
import { emitRuralSites, emitSettlementMicroLabels, emitSettlementPeriUrbanBelt } from './emit-peri-urban-and-rural-sites.js';
import { emitSettlementBuildings, emitSettlementLandmarks } from './emit-settlement-buildings.js';
import { emitSettlementFortNodes, emitSettlementWalls } from './emit-settlement-fortifications.js';
import { emitSettlementGroundAreas, emitSettlementWaterAreas, emitSettlementWaterLines } from './emit-settlement-ground-and-water.js';
import { emitSettlementRailTracks, emitSettlementStreets } from './emit-settlement-streets.js';
import { settlementTileFrame } from './settlement-tile-frame.js';
import { sortRailTracksByDrawOrder, sortStreetsByDrawOrder } from './sort-city-line-layers.js';
import {
  type RuralSite,
  type RuralSiteGeometryResolver,
  type Settlement,
  type SettlementGeometryResolver,
  type TileCoord,
  tileXYToBounds,
  type WorldState,
} from '@fantasy-maps/core';

/** The settlements and (from zoom 9, when they can be resolved) rural sites whose bounds are near the tile. */
function cityTileCandidates(args: CompileCityTileLayersArgs): { candidates: Settlement[]; ruralCandidates: RuralSite[] } {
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
  const { candidates, ruralCandidates } = cityTileCandidates(args);
  if (candidates.length === 0 && ruralCandidates.length === 0) return emptyCityLayers();
  const sink = createCityFeatureSink(state, coord);
  for (const s of candidates) {
    const frame = settlementTileFrame(args, sink, s);
    if (!frame) continue;
    emitSettlementGroundAreas(frame);
    emitSettlementWaterAreas(frame);
    emitSettlementWaterLines(frame);
    emitSettlementStreets(frame);
    emitSettlementRailTracks(frame);
    emitSettlementWalls(frame);
    emitSettlementFortNodes(frame);
    emitSettlementBuildings(frame);
    emitSettlementLandmarks(frame);
    emitSettlementPeriUrbanBelt(frame);
    emitSettlementMicroLabels(frame);
  }
  emitRuralSites(args, sink, ruralCandidates);
  sortStreetsByDrawOrder(sink.streetFeats);
  sortRailTracksByDrawOrder(sink.railTrackFeats);
  return {
    polygons: {
      'city-ground': triangulateVtPolygons(sink.groundFeats),
      'city-rail-ground': triangulateVtPolygons(sink.railGroundFeats),
      'city-water': triangulateVtPolygons(sink.waterFeats),
      'city-buildings': triangulateVtPolygons([...sink.shadowFeats, ...sink.buildingFeats]),
    },
    lines: {
      'city-streets': extrudeVtLines(sink.streetFeats),
      'city-rail-tracks': extrudeVtLines(sink.railTrackFeats),
      'city-walls': extrudeVtLines(sink.wallFeats),
      'city-details': extrudeVtLines(sink.detailFeats),
      'city-rail-details': extrudeVtLines(sink.railDetailFeats),
    },
    symbols: {
      'city-micro-labels': layoutTileSymbols(sink.microLabelFeats, atlas, coord.z),
    },
  };
}
