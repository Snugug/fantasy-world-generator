// `buildPolityRealmLabels`, `WorldGeoJsonCollections`.
import type { WorldState } from '@fantasy-maps/core';
import { computePolityLabelAnchors } from './label-anchor-accel.js';

export function buildPolityRealmLabels(state: WorldState): GeoJSON.Feature[] {
  const anchors = computePolityLabelAnchors(state);
  const out: GeoJSON.Feature[] = [];
  for (const p of state.polities) {
    const coords = anchors.get(p.id);
    if (!coords) continue;
    out.push({
      type: 'Feature',
      id: 100_000 + p.id,
      properties: {
        name: p.name,
        category: 5,
        priority: 100,
        minZoom: 0,
      },
      geometry: {
        type: 'Point',
        coordinates: coords,
      },
    });
  }

  return out;
}

export interface WorldGeoJsonCollections {
  waterfalls: GeoJSON.FeatureCollection;
  'waterfall-labels': GeoJSON.FeatureCollection;
  routes: GeoJSON.FeatureCollection;
  rails: GeoJSON.FeatureCollection;
  'rail-services': GeoJSON.FeatureCollection;
  airships: GeoJSON.FeatureCollection;
  teleportation: GeoJSON.FeatureCollection;
  'country-labels': GeoJSON.FeatureCollection;
  'city-labels': GeoJSON.FeatureCollection;
  'mines-quarries': GeoJSON.FeatureCollection;
  'rural-sites': GeoJSON.FeatureCollection;
  volcanoes: GeoJSON.FeatureCollection;
  [key: string]: GeoJSON.FeatureCollection;
}
