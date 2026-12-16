// Initialization helper for `TilePipeline` (supports full build and incremental transport reuse).
import type { WorldState } from '@fantasy-maps/core';
import geojsonvt from 'geojson-vt';
import {
  buildTransportGeoJsonSources,
  buildWorldGeoJsonSources,
  type WorldGeoJsonCollections,
} from '../world-geojson.js';
import { MACRO_TRANSIT_SOURCES, type TilePipelineInitOptions } from './collect-world-atlas-charset.js';
import { MONOTONIC_POINT_SOURCES } from './rebuild-monotonic-point-indexes.js';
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

/** Reuses the static layer indexes and overlays of `prev`, rebuilding only the transport layers. */
function reuseStaticSources(
  pipeline: TilePipeline,
  state: WorldState,
  prev: NonNullable<TilePipelineInitOptions['reuseStaticFrom']>,
): WorldGeoJsonCollections {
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
  pipeline.volcanoesSourceOverride = prev.volcanoesSourceOverride;
  pipeline.seismicZonesVtIndex = prev.seismicZonesVtIndex;
  pipeline.faultLinesVtIndex = prev.faultLinesVtIndex;
  pipeline.cellsVtIndex = prev.cellsVtIndex;
  pipeline.landUseVtIndex = prev.landUseVtIndex;
  pipeline.ruralSitesVtIndex = prev.ruralSitesVtIndex;
  pipeline.ruralSitesSourceOverride = prev.ruralSitesSourceOverride;
  pipeline.naturalLandmarksVtIndex = prev.naturalLandmarksVtIndex;
  pipeline.naturalLandmarksSource = prev.naturalLandmarksSource;
  return sources;
}

export function initTilePipelineSourcesAndOverlays(
  pipeline: TilePipeline,
  state: WorldState,
  options?: TilePipelineInitOptions,
): WorldGeoJsonCollections {
  const prev = options?.reuseStaticFrom;
  if (prev) return reuseStaticSources(pipeline, state, prev);

  const sources = options?.precomputedSources ?? buildWorldGeoJsonSources(state);
  for (const [name, collection] of Object.entries(sources)) {
    // Monotonic point layers are indexed together below.
    if (MONOTONIC_POINT_SOURCES.has(name) || collection.features.length === 0) continue;
    pipeline.vtIndexes.set(name, createVtIndex(name, collection));
  }
  if (options?.religionsSource) pipeline.setReligionsSource(options.religionsSource);
  if (options?.languagesSource) pipeline.setLanguagesSource(options.languagesSource);
  if (options?.culturesSource) pipeline.setCulturesSource(options.culturesSource);
  if (options?.provincesSources) pipeline.setProvincesSources(options.provincesSources);
  if (options?.municipalitiesSources) pipeline.setMunicipalitiesSources(options.municipalitiesSources);
  if (options?.volcanoesSource && options.volcanoesSource.features.length > 0) {
    pipeline.volcanoesSourceOverride = options.volcanoesSource;
  }
  if (options?.seismicZonesSource || options?.faultLinesSource) {
    pipeline.setSeismicSources(options.seismicZonesSource ?? null, options.faultLinesSource ?? null);
  }
  if (options?.cellsSource) pipeline.setCellsSource(options.cellsSource);
  if (options?.landUseSource) pipeline.setLandUseSources(options.landUseSource, null);
  if (options?.ruralSitesSource && options.ruralSitesSource.features.length > 0) {
    pipeline.ruralSitesSourceOverride = options.ruralSitesSource;
  }
  if (options?.naturalLandmarksSource && options.naturalLandmarksSource.features.length > 0) {
    pipeline.naturalLandmarksSource = options.naturalLandmarksSource;
  }
  return sources;
}
