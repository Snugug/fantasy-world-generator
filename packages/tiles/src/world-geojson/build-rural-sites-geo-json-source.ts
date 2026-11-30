// `buildRuralSitesGeoJsonSource`.
import type { WorldState } from '@fantasy-maps/core';

/**
 * Lazily builds the Countryside Rural Sites point GeoJSON source (0 ms overhead when off).
 * Categories: `40` agriculture, `41` orchard, `42` livestock, `43` mining/quarry/salt, `44` industry.
 */
export function buildRuralSitesGeoJsonSource(state: WorldState): GeoJSON.FeatureCollection {
  const sites = state.ruralSites;
  if (!sites || sites.length === 0) {
    return { type: 'FeatureCollection', features: [] };
  }
  const catOf = (cat: string): number => {
    switch (cat) {
      case 'agriculture':
        return 40;
      case 'orchard':
        return 41;
      case 'livestock':
        return 42;
      case 'mining':
        return 43;
      default:
        return 44;
    }
  };
  const features: GeoJSON.Feature[] = sites
    .filter((s) => s.category !== 'mining')
    .map((s) => {
    const cat = catOf(s.category);
    const isIndustrial = s.category === 'industry';
    return {
      type: 'Feature',
      id: 600_000 + s.id,
      properties: {
        name: s.name,
        kind: s.kind,
        category: cat,
        priority: isIndustrial ? 65 : 45,
        minZoom: isIndustrial ? 4 : 5,
      },
      geometry: {
        type: 'Point',
        coordinates: [s.lon, s.lat],
      },
    };
  });
  return { type: 'FeatureCollection', features };
}
