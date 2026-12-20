import { lonLatToMercatorNormalized, mercatorNormalizedToLonLat } from '@fantasy-maps/core';
import type { BuildWorldGeoJsonSourcesArgs } from './build-world-geo-json-sources-args.js';
import { buildPolityRealmLabels } from './compute-polity-label-anchors.js';
import { flatCoordsToLine, type Point2D } from './group-rings-into-polygons.js';
import type { WorldGeoJsonSourcesLandSeaRiverRoutes } from './land-sea-river-routes.js';

function buildTeleportationFeatures(
  state: BuildWorldGeoJsonSourcesArgs['state'],
  minLat: number,
  maxLat: number,
): GeoJSON.Feature[] {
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
  if (teleportHubIds.size === 0) return teleportationFeatures;

  const hubRingSegments = 27; // 27 segments + 1 closing vertex = 28-vertex closed LineString
  const radiusLat = 0.012 * (maxLat - minLat);
  for (const s of state.settlements) {
    if (!teleportHubIds.has(s.id)) continue;
    // The ring is a circle on the (Mercator) map, as tall as `radiusLat` either side of the hub.
    const [cx, cy] = lonLatToMercatorNormalized(s.lon, s.lat);
    const radius =
      (lonLatToMercatorNormalized(s.lon, s.lat - radiusLat)[1] -
        lonLatToMercatorNormalized(s.lon, s.lat + radiusLat)[1]) /
      2;
    const ringCoords: Array<Point2D> = [];
    for (let k = 0; k < hubRingSegments; k++) {
      const theta = (k / hubRingSegments) * Math.PI * 2;
      ringCoords.push(mercatorNormalizedToLonLat(cx + radius * Math.cos(theta), cy - radius * Math.sin(theta)));
    }
    ringCoords.push([ringCoords[0]![0], ringCoords[0]![1]]);
    teleportationFeatures.push({
      type: 'Feature',
      id: 200_000 + s.id,
      properties: { category: 8, scalarA: 1, scalarB: 1 },
      geometry: { type: 'LineString', coordinates: ringCoords },
    });
  }
  return teleportationFeatures;
}

function buildSettlementPointFeature(
  s: BuildWorldGeoJsonSourcesArgs['state']['settlements'][number],
): GeoJSON.Feature {
  const isCapital = s.administrativeTier === 'capital';
  const category = isCapital
    ? 4
    : s.administrativeTier === 'provincial'
      ? 3
      : s.administrativeTier === 'municipal'
        ? 2
        : 1;
  const minZoom = isCapital ? 0 : 4;
  const priority = isCapital
    ? 40
    : 20 + ((Math.imul(s.id, 2654435761) >>> 0) / 4294967296) * 0.99;
  return {
    type: 'Feature',
    id: s.id,
    properties: {
      name: s.name,
      tier: s.administrativeTier,
      population: s.population,
      category,
      minZoom,
      priority,
    },
    geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
  };
}

/**
 * Part of `buildWorldGeoJsonSources`: `airshipFeatures`, `teleportHubIds`, `teleportationFeatures`, `settlementPoints`, `polityLabelPoints`.
 */
export function worldGeoJsonSourcesSettlementPoints(
  args: BuildWorldGeoJsonSourcesArgs, landSeaRiverRoutesPart: WorldGeoJsonSourcesLandSeaRiverRoutes,
) {
  const { state } = args;
  const { maxLat, minLat } = landSeaRiverRoutesPart;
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
  const teleportationFeatures = buildTeleportationFeatures(state, minLat, maxLat);
  const settlementPoints = state.settlements.map(buildSettlementPointFeature);
  const polityLabelPoints = buildPolityRealmLabels(state);
  return { airshipFeatures, polityLabelPoints, settlementPoints, teleportationFeatures };
}

export type WorldGeoJsonSourcesSettlementPoints = ReturnType<typeof worldGeoJsonSourcesSettlementPoints>;
