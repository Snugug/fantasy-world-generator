// `buildWorldGeoJsonSources`.
import { buildVolcanoesGeoJsonSource } from './build-municipality-overlay-sources.js';
import { buildRuralSitesGeoJsonSource } from './build-rural-sites-geo-json-source.js';
import type { BuildWorldGeoJsonSourcesArgs } from './build-world-geo-json-sources-args.js';
import type { WorldGeoJsonCollections } from './compute-polity-label-anchors.js';
import { worldGeoJsonSourcesLandSeaRiverRoutes } from './land-sea-river-routes.js';
import { snapToTrack, worldGeoJsonSourcesRailServiceFeatures } from './rail-service-features.js';
import { worldGeoJsonSourcesSettlementPoints } from './settlement-points.js';
import { worldGeoJsonSourcesStep3 } from './step3.js';
import type { WorldState } from '@fantasy-maps/core';

/**
 * The GeoJSON sources the tile pipeline cuts with geojson-vt. The static layers (sea, land,
 * coastlines, lakes, biomes, countries, borders, map frame) and rivers are compiled per tile in
 * Rust (`compileTileBundleWasm`), so they are not here.
 */
export function buildWorldGeoJsonSources(state: WorldState): WorldGeoJsonCollections {
  const args: BuildWorldGeoJsonSourcesArgs = { state };
  const landSeaRiverRoutesPart = worldGeoJsonSourcesLandSeaRiverRoutes(args);
  const railServiceFeaturesPart = worldGeoJsonSourcesRailServiceFeatures(args, landSeaRiverRoutesPart);
  const step3Part = worldGeoJsonSourcesStep3(args, railServiceFeaturesPart);
  const settlementPointsPart = worldGeoJsonSourcesSettlementPoints(args, landSeaRiverRoutesPart);
  const { routeFeatures, waterfallFeatures, waterfallLabelFeatures } = landSeaRiverRoutesPart;
  const { onTrack, railFeatures, railServiceFeatures } = railServiceFeaturesPart;
  snapToTrack(railServiceFeatures, onTrack);
  const { airshipFeatures, polityLabelPoints, settlementPoints, teleportationFeatures } = settlementPointsPart;
  return {
    waterfalls: { type: 'FeatureCollection', features: waterfallFeatures },
    'waterfall-labels': { type: 'FeatureCollection', features: waterfallLabelFeatures },
    routes: { type: 'FeatureCollection', features: routeFeatures },
    rails: { type: 'FeatureCollection', features: railFeatures },
    'rail-services': { type: 'FeatureCollection', features: railServiceFeatures },
    airships: { type: 'FeatureCollection', features: airshipFeatures },
    teleportation: { type: 'FeatureCollection', features: teleportationFeatures },
    'country-labels': {
      type: 'FeatureCollection',
      features: polityLabelPoints,
    },
    'city-labels': {
      type: 'FeatureCollection',
      features: settlementPoints,
    },
    'mines-quarries': {
      type: 'FeatureCollection',
      features: (state.ruralSites ?? [])
        .filter((s) => s.category === 'mining')
        .map((s) => ({
          type: 'Feature' as const,
          id: 600_000 + s.id,
          properties: {
            name: s.name,
            kind: s.kind,
            category: 43,
            priority: s.kind === 'mine' ? 76 : 68,
            minZoom: 4,
          },
          geometry: {
            type: 'Point' as const,
            coordinates: [s.lon, s.lat],
          },
        })),
    },
    'rural-sites': buildRuralSitesGeoJsonSource(state),
    volcanoes: buildVolcanoesGeoJsonSource(state),
  };
}
