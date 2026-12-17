import type { BuildWorldGeoJsonSourcesArgs } from './build-world-geo-json-sources-args.js';
import { buildWaterfallFeatures } from './emit-waterfalls.js';
import type { Point2D } from './group-rings-into-polygons.js';

/** Part of `buildWorldGeoJsonSources`: waterfalls and the land, sea and river routes, deduplicated by surface. */
export function worldGeoJsonSourcesLandSeaRiverRoutes(args: BuildWorldGeoJsonSourcesArgs) {
  const { state } = args;
  const { meta } = state;
  const { minLat, maxLat } = meta.bounds;
  const { bars: waterfallFeatures, labels: waterfallLabelFeatures } = buildWaterfallFeatures(
    state.waterfalls,
    state.rivers,
    meta.planetRadiusMeters,
  );
  const quantPt = (p: Point2D): number =>
    (Math.round(p[0] * 1e5) + 20_000_000) * 25_000_000 + (Math.round(p[1] * 1e5) + 10_000_000);
  // Deduplicate shared physical land-road segments in surface-priority order
  // (King's Road `paved-road` 3 -> `unpaved-road` 2 -> `trail` 1) so shared paved highways
  // render once without overlapping dashed unpaved lines on top!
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
  return {
    landSeaRiverRoutes, maxLat, meta, minLat, quantPt, routeFeatures, seenLandSegments, seenSeaSegments, waterfallFeatures,
    waterfallLabelFeatures,
  };
}

export type WorldGeoJsonSourcesLandSeaRiverRoutes = ReturnType<typeof worldGeoJsonSourcesLandSeaRiverRoutes>;
