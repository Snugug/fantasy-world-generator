// Incremental transport-only GeoJSON builder used when staged transport planning completes,
// avoiding full Voronoi/biome/polity/coastline/river GeoJSON reconstruction.
import type { WorldState } from '@fantasy-maps/core';
import type { BuildWorldGeoJsonSourcesArgs } from './build-world-geo-json-sources-args.js';
import { flatCoordsToLine, type Point2D } from './group-rings-into-polygons.js';
import type { WorldGeoJsonSourcesLandSeaRiverRoutes } from './land-sea-river-routes.js';
import { worldGeoJsonSourcesRailServiceFeatures } from './rail-service-features.js';
import { worldGeoJsonSourcesStep3 } from './step3.js';

export interface TransportGeoJsonCollections {
  routes: GeoJSON.FeatureCollection;
  rails: GeoJSON.FeatureCollection;
  'rail-services': GeoJSON.FeatureCollection;
  airships: GeoJSON.FeatureCollection;
  teleportation: GeoJSON.FeatureCollection;
}

export function buildTransportGeoJsonSources(state: WorldState): TransportGeoJsonCollections {
  const { meta } = state;
  const { minLat, maxLat } = meta.bounds;
  const quantPt = (p: Point2D): number =>
    (Math.round(p[0] * 1e5) + 20_000_000) * 25_000_000 + (Math.round(p[1] * 1e5) + 10_000_000);
  const seenLandSegments = new Map<number, number | number[]>();
  const seenSeaSegments = new Map<number, number | number[]>();
  const routeFeatures: GeoJSON.Feature[] = [];
  const allSurfaceRoutes = state.ruralRoutes?.length
    ? [...state.routes, ...state.ruralRoutes]
    : state.routes;
  const landSeaRiverRoutes = allSurfaceRoutes
    .filter((r) => r.medium === 'land' || r.medium === 'sea' || r.medium === 'river')
    .map((r) => {
      const surfaceCat =
        r.medium === 'sea' || r.medium === 'river'
          ? 4
          : r.surface === 'paved-road'
            ? 3
            : r.surface === 'unpaved-road'
              ? 2
              : 1;
      return { r, surfaceCat };
    })
    .sort((a, b) => b.surfaceCat - a.surfaceCat || a.r.id - b.r.id);

  const partial = {
    landSeaRiverRoutes,
    maxLat,
    meta,
    minLat,
    quantPt,
    routeFeatures,
    seenLandSegments,
    seenSeaSegments,
  } as unknown as WorldGeoJsonSourcesLandSeaRiverRoutes;

  const args: BuildWorldGeoJsonSourcesArgs = { state };
  const railPart = worldGeoJsonSourcesRailServiceFeatures(args, partial);
  worldGeoJsonSourcesStep3(args, railPart);

  const airshipFeatures: GeoJSON.Feature[] = state.routes
    .filter((r) => r.medium === 'airship')
    .map((r) => ({
      type: 'Feature',
      id: r.id,
      properties: {
        category: 6,
        scalarA: r.traffic.trade + r.traffic.administrative,
        scalarB: 0,
      },
      geometry: { type: 'LineString', coordinates: flatCoordsToLine(r.coordinates) },
    }));

  const teleportHubIds = new Set<number>();
  const teleportationFeatures: GeoJSON.Feature[] = [];
  for (const r of state.routes) {
    if (r.medium !== 'teleportation') continue;
    teleportHubIds.add(r.fromSettlementId);
    teleportHubIds.add(r.toSettlementId);
    teleportationFeatures.push({
      type: 'Feature',
      id: r.id,
      properties: {
        category: 7,
        scalarA: r.traffic.trade + r.traffic.administrative,
        scalarB: 0,
      },
      geometry: { type: 'LineString', coordinates: flatCoordsToLine(r.coordinates) },
    });
  }
  if (teleportHubIds.size > 0) {
    const hubRingSegments = 27;
    const radiusLat = 0.012 * (maxLat - minLat);
    for (const s of state.settlements) {
      if (!teleportHubIds.has(s.id)) continue;
      const cosLat = Math.max(0.15, Math.cos((s.lat * Math.PI) / 180));
      const radiusLon = radiusLat / cosLat;
      const ringCoords: Array<Point2D> = [];
      for (let k = 0; k < hubRingSegments; k++) {
        const theta = (k / hubRingSegments) * Math.PI * 2;
        ringCoords.push([s.lon + radiusLon * Math.cos(theta), s.lat + radiusLat * Math.sin(theta)]);
      }
      ringCoords.push([ringCoords[0]![0], ringCoords[0]![1]]);
      teleportationFeatures.push({
        type: 'Feature',
        id: 200_000 + s.id,
        properties: { category: 8, scalarA: 1, scalarB: 1 },
        geometry: { type: 'LineString', coordinates: ringCoords },
      });
    }
  }

  return {
    routes: { type: 'FeatureCollection', features: routeFeatures },
    rails: { type: 'FeatureCollection', features: railPart.railFeatures },
    'rail-services': { type: 'FeatureCollection', features: railPart.railServiceFeatures },
    airships: { type: 'FeatureCollection', features: airshipFeatures },
    teleportation: { type: 'FeatureCollection', features: teleportationFeatures },
  };
}
