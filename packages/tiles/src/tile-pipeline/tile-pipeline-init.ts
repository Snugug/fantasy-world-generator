// Initialization helper for `TilePipeline` (supports full build and incremental transport reuse).
import type { WorldState } from '@fantasy-maps/core';
import geojsonvt from 'geojson-vt';
import {
  buildTransportGeoJsonSources,
  buildWorldGeoJsonSources,
  type WorldGeoJsonCollections,
} from '../world-geojson.js';
import { MACRO_TRANSIT_SOURCES, type TilePipelineInitOptions } from './collect-world-atlas-charset.js';
import { hasStaticVectorTileAccelerator } from './static-vector-accel.js';
import type { TilePipeline } from './tile-pipeline.js';

function createVtIndex(name: string, collection: GeoJSON.FeatureCollection): ReturnType<typeof geojsonvt> {
  return geojsonvt(collection, {
    maxZoom: 20,
    indexMaxZoom: 4,
    indexMaxPoints: 100_000,
    tolerance: 0.25,
    extent: 4096,
    buffer:
      name === 'country-labels' ||
      name === 'city-labels' ||
      name === 'waterfalls' ||
      name === 'routes' ||
      name === 'rails' ||
      name === 'rail-services'
        ? 1024
        : name === 'volcanoes' || name === 'rural-sites' || name === 'mines-quarries' || name === 'waterfall-labels'
          ? 512
          : 128,
    lineMetrics: true,
  });
}

export function initTilePipelineSourcesAndOverlays(
  pipeline: TilePipeline,
  state: WorldState,
  options?: TilePipelineInitOptions,
): WorldGeoJsonCollections {
  const prev = options?.reuseStaticFrom;
  if (prev) {
    const transport = buildTransportGeoJsonSources(state);
    const sources: WorldGeoJsonCollections = {
      ...prev.geoJsonSources,
      ...transport,
    };
    for (const [name, idx] of prev.vtIndexes) {
      if (!MACRO_TRANSIT_SOURCES.has(name)) {
        pipeline.vtIndexes.set(name, idx);
      }
    }
    for (const name of MACRO_TRANSIT_SOURCES) {
      const collection = sources[name as keyof WorldGeoJsonCollections];
      if (collection && collection.features.length > 0) {
        pipeline.vtIndexes.set(name, createVtIndex(name, collection));
      }
    }
    pipeline.religionsVtIndex = prev.religionsVtIndex;
    pipeline.languagesVtIndex = prev.languagesVtIndex;
    pipeline.culturesVtIndex = prev.culturesVtIndex;
    pipeline.provincesVt = prev.provincesVt;
    pipeline.municipalitiesVt = prev.municipalitiesVt;
    pipeline.volcanoesVtIndex = prev.volcanoesVtIndex;
    pipeline.seismicZonesVtIndex = prev.seismicZonesVtIndex;
    pipeline.faultLinesVtIndex = prev.faultLinesVtIndex;
    pipeline.cellsVtIndex = prev.cellsVtIndex;
    pipeline.landUseVtIndex = prev.landUseVtIndex;
    pipeline.ruralSitesVtIndex = prev.ruralSitesVtIndex;
    pipeline.naturalLandmarksVtIndex = prev.naturalLandmarksVtIndex;
    return sources;
  }

  const sources =
    options?.precomputedSources ??
    buildWorldGeoJsonSources(state, {
      skipRivers: true,
      skipStaticLayers: hasStaticVectorTileAccelerator(),
    });
  for (const [name, collection] of Object.entries(sources)) {
    // `rivers` is compiled directly from `state.rivers`, never from `vtIndexes`; empty collections need no index.
    if (name === 'rivers' || collection.features.length === 0) continue;
    pipeline.vtIndexes.set(name, createVtIndex(name, collection));
  }
  if (options?.religionsSource) pipeline.setReligionsSource(options.religionsSource);
  if (options?.languagesSource) pipeline.setLanguagesSource(options.languagesSource);
  if (options?.culturesSource) pipeline.setCulturesSource(options.culturesSource);
  if (options?.provincesSources) pipeline.setProvincesSources(options.provincesSources);
  if (options?.municipalitiesSources) pipeline.setMunicipalitiesSources(options.municipalitiesSources);
  if (options?.volcanoesSource) pipeline.setVolcanoesSource(options.volcanoesSource);
  if (options?.seismicZonesSource || options?.faultLinesSource) {
    pipeline.setSeismicSources(options.seismicZonesSource ?? null, options.faultLinesSource ?? null);
  }
  if (options?.cellsSource) pipeline.setCellsSource(options.cellsSource);
  if (options?.landUseSource || options?.ruralSitesSource) {
    pipeline.setLandUseSources(options.landUseSource ?? null, options.ruralSitesSource ?? null);
  }
  if (options?.naturalLandmarksSource) pipeline.setNaturalLandmarksSource(options.naturalLandmarksSource);
  return sources;
}
