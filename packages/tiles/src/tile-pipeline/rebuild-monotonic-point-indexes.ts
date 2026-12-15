// `MONOTONIC_POINT_SOURCES`, `rebuildMonotonicPointIndexes`, `compileTilePointSymbolLayers`.
import {
  applyMonotonicIconZooms,
  layoutPointSymbolLayers,
  type MonotonicPointSourceInput,
  type PointSymbolLayerInput,
  type SymbolGpuBuffers,
} from '../symbol-buffer.js';
import type { TilePipeline } from './tile-pipeline.js';
import type { TileCoord } from '@fantasy-maps/core';
import geojsonvt from 'geojson-vt';

export const MONOTONIC_POINT_SOURCES = new Set([
  'city-labels',
  'volcanoes',
  'waterfall-labels',
  'mines-quarries',
  'rural-sites',
]);

function indexPointCollection(
  collection: GeoJSON.FeatureCollection,
  buffer: number,
): ReturnType<typeof geojsonvt> {
  return geojsonvt(collection, {
    maxZoom: 20,
    indexMaxZoom: 7,
    indexMaxPoints: 200_000,
    tolerance: 0.25,
    extent: 4096,
    buffer,
    lineMetrics: false,
  });
}

/**
 * Re-runs the global zoom-monotonic icon visibility pass across all active point layers
 * (`city-labels`, `volcanoes`, `natural-landmarks`, `mines-quarries`, `rural-sites`) and
 * rebuilds their vector-tile indexes so no icon ever pops out as the user zooms in.
 */
export function rebuildMonotonicPointIndexes(self: TilePipeline): void {
  const inputs: MonotonicPointSourceInput[] = [
    { name: 'city-labels', collection: self.geoJsonSources['city-labels'] },
    { name: 'volcanoes', collection: self.volcanoesSourceOverride ?? self.geoJsonSources.volcanoes },
    { name: 'waterfall-labels', collection: self.geoJsonSources['waterfall-labels'] },
  ];
  if (self.naturalLandmarksSource && self.naturalLandmarksSource.features.length > 0) {
    inputs.push({ name: 'natural-landmarks', collection: self.naturalLandmarksSource });
  }
  inputs.push(
    { name: 'mines-quarries', collection: self.geoJsonSources['mines-quarries'] },
    {
      name: 'rural-sites',
      collection: self.ruralSitesSourceOverride ?? self.geoJsonSources['rural-sites'],
    },
  );

  const solved = applyMonotonicIconZooms(inputs);

  self.vtIndexes.set('city-labels', indexPointCollection(solved.get('city-labels')!, 1024));

  const solvedVolcanoes = solved.get('volcanoes')!;
  const volcanoesIdx = indexPointCollection(solvedVolcanoes, 1024);
  self.vtIndexes.set('volcanoes', volcanoesIdx);
  self.volcanoesVtIndex =
    self.volcanoesSourceOverride && solvedVolcanoes.features.length > 0 ? volcanoesIdx : null;

  const solvedWaterfalls = solved.get('waterfall-labels');
  if (solvedWaterfalls && solvedWaterfalls.features.length > 0) {
    self.vtIndexes.set('waterfall-labels', indexPointCollection(solvedWaterfalls, 1024));
  } else {
    self.vtIndexes.delete('waterfall-labels');
  }

  const solvedNatural = solved.get('natural-landmarks');
  self.naturalLandmarksVtIndex =
    solvedNatural && solvedNatural.features.length > 0
      ? indexPointCollection(solvedNatural, 1024)
      : null;

  self.vtIndexes.set('mines-quarries', indexPointCollection(solved.get('mines-quarries')!, 1024));

  const solvedRural = solved.get('rural-sites')!;
  const ruralIdx = indexPointCollection(solvedRural, 1024);
  self.vtIndexes.set('rural-sites', ruralIdx);
  self.ruralSitesVtIndex =
    self.ruralSitesSourceOverride && solvedRural.features.length > 0 ? ruralIdx : null;
}

/** Compiles all active point symbol layers for `coord` using one shared monotonic layout pass. */
export function compileTilePointSymbolLayers(
  self: TilePipeline,
  coord: TileCoord,
): Record<string, SymbolGpuBuffers> {
  const pointLayers: PointSymbolLayerInput[] = [
    { name: 'city-labels', features: self.getSourceFeatures(null, 'city-labels', coord) },
    { name: 'volcanoes', features: self.getSourceFeatures(self.volcanoesVtIndex, 'volcanoes', coord) },
    { name: 'waterfall-labels', features: self.getSourceFeatures(null, 'waterfall-labels', coord) },
  ];
  if (self.naturalLandmarksVtIndex) {
    pointLayers.push({
      name: 'natural-landmarks',
      features: self.getSourceFeatures(self.naturalLandmarksVtIndex, undefined, coord),
    });
  }
  pointLayers.push(
    { name: 'mines-quarries', features: self.getSourceFeatures(null, 'mines-quarries', coord) },
    { name: 'rural-sites', features: self.getSourceFeatures(self.ruralSitesVtIndex, 'rural-sites', coord) },
  );
  return layoutPointSymbolLayers(pointLayers, self.glyphAtlas, coord.z);
}
