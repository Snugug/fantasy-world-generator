import { buildVoronoiTopology } from './build-voronoi-topology.js';
import type { BuildWorldGeoJsonSourcesArgs } from './build-world-geo-json-sources-args.js';
import { clipCoastlineMouths } from './clip-coastline-mouths.js';
import { buildRiverLineFeatures, buildWaterfallFeatures } from './emit-rivers-and-waterfalls.js';
import { extractSmoothedRegionGraph } from './extract-smoothed-region-graph.js';
import { appendInteriorCoastlineArcs, groupRingsIntoPolygons, type Point2D } from './group-rings-into-polygons.js';
import { getLakeFillOwner } from './lake-fill-owner.js';
import { deriveSeed } from '@fantasy-maps/core';

/** Part of `buildWorldGeoJsonSources`: `meta`, `mesh`, `cells`, `bounds`, `minLon`, `minLat` and what goes with them. */
export function worldGeoJsonSourcesLandSeaRiverRoutes(args: BuildWorldGeoJsonSourcesArgs) {
  const { state } = args;
  const { meta, mesh, cells } = state;
  const { bounds } = meta;
  const { minLon, minLat, maxLon, maxLat } = bounds;
  let mapOceanFeatures: GeoJSON.Feature[] = [];
  let mapFrameFeatures: GeoJSON.Feature[] = [];
  let landmassFeatures: GeoJSON.Feature[] = [];
  let coastlineFeatures: GeoJSON.Feature[] = [];
  let lakeFeatures: GeoJSON.Feature[] = [];
  let biomeFeatures: GeoJSON.Feature[] = [];
  let polityFeatures: GeoJSON.Feature[] = [];
  let borderFeatures: GeoJSON.Feature[] = [];

  if (!args.skipStaticLayers) {
    const epsLon = Math.max(1e-5, (maxLon - minLon) * 1e-4);
    const epsLat = Math.max(1e-5, (maxLat - minLat) * 1e-4);
    const frameRing: Array<Point2D> = [
      [minLon, minLat],
      [maxLon, minLat],
      [maxLon, maxLat],
      [minLon, maxLat],
      [minLon, minLat],
    ];
    mapOceanFeatures = [
      {
        type: 'Feature',
        id: 1,
        properties: { category: 0, scalarA: 0, scalarB: 0 },
        geometry: { type: 'Polygon', coordinates: [frameRing] },
      },
    ];
    mapFrameFeatures = [
      {
        type: 'Feature',
        id: 1,
        properties: { category: 1, scalarA: 1, scalarB: 0 },
        geometry: {
          type: 'LineString',
          coordinates: frameRing.map((p): Point2D => [p[0], p[1]]),
        },
      },
    ];
    const groupedLandmass = groupRingsIntoPolygons(state.landmassPolygons);
    landmassFeatures = groupedLandmass.map((polyRings, idx) => ({
      type: 'Feature',
      id: idx + 1,
      properties: { category: 1, scalarA: 1, scalarB: 0 },
      geometry: { type: 'Polygon', coordinates: polyRings },
    }));
    const rawCoastlineFeatures: GeoJSON.Feature[] = [];
    for (const ring of state.landmassPolygons) {
      appendInteriorCoastlineArcs(ring, bounds, epsLon, epsLat, 1, rawCoastlineFeatures);
    }
    for (const w of state.waterbodies) {
      if (w.kind === 'ocean') continue;
      const isSalt = w.kind === 'saltwater-lake';
      const lakeCat = isSalt ? 3 : 2;
      const lakeSal = isSalt ? 1 : 0;
      for (const ring of w.polygonRings) {
        appendInteriorCoastlineArcs(ring, bounds, epsLon, epsLat, lakeCat, rawCoastlineFeatures, lakeSal);
      }
    }
    coastlineFeatures = clipCoastlineMouths(rawCoastlineFeatures, state.rivers, meta.planetRadiusMeters);
    lakeFeatures = state.waterbodies
      .filter((w) => w.kind !== 'ocean')
      .flatMap((w) => {
        const isSalt = w.kind === 'saltwater-lake';
        return groupRingsIntoPolygons(w.polygonRings).map((polyRings) => ({
          type: 'Feature' as const,
          id: w.id,
          properties: {
            category: isSalt ? 3 : 2,
            scalarA: w.surfaceElevationMeters,
            scalarB: isSalt ? 1 : 0,
          },
          geometry: { type: 'Polygon' as const, coordinates: polyRings },
        }));
      });
    // Shared Voronoi topological dissolution & chain smoothing for biomes, polities, and borders
    const topo = buildVoronoiTopology(state);
    const fillOwner = getLakeFillOwner(state);
    const biomePrecipSum = new Float64Array(32);
    const biomeTempSum = new Float64Array(32);
    const biomeCellCount = new Uint32Array(32);
    for (let c = 0; c < mesh.cellCount; c++) {
      if (cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1) {
        const b = cells.biomeId[c]!;
        biomePrecipSum[b] = biomePrecipSum[b]! + cells.precipMm[c]!;
        biomeTempSum[b] = biomeTempSum[b]! + cells.tempMeanC[c]!;
        biomeCellCount[b] = biomeCellCount[b]! + 1;
      }
    }
    const biomeGraph = extractSmoothedRegionGraph(
      state,
      topo,
      (c) => {
        const src = fillOwner[c]!;
        return src >= 0 ? cells.biomeId[src]! + 1 : 0;
      },
      deriveSeed(meta.worldSeed, 'tiles:biomes'),
    );
    const sortedBiomeRegs = Array.from(biomeGraph.polygonsByRegion.keys()).sort((a, b) => a - b);
    for (const reg of sortedBiomeRegs) {
      const biomeId = reg - 1;
      const cnt = Math.max(1, biomeCellCount[biomeId]!);
      const meanPrecip = biomePrecipSum[biomeId]! / cnt;
      const meanTemp = biomeTempSum[biomeId]! / cnt;
      for (const polyRings of biomeGraph.polygonsByRegion.get(reg)!) {
        biomeFeatures.push({
          type: 'Feature',
          id: biomeFeatures.length + 1,
          properties: { category: biomeId, scalarA: meanPrecip, scalarB: meanTemp },
          geometry: { type: 'Polygon', coordinates: polyRings },
        });
      }
    }
    const polityGraph = extractSmoothedRegionGraph(
      state,
      topo,
      (c) => {
        const src = fillOwner[c]!;
        return src >= 0 ? cells.polityId[src]! : 0;
      },
      deriveSeed(meta.worldSeed, 'tiles:polities'),
    );
    const sortedPolityRegs = Array.from(polityGraph.polygonsByRegion.keys()).sort((a, b) => a - b);
    for (const pid of sortedPolityRegs) {
      for (const polyRings of polityGraph.polygonsByRegion.get(pid)!) {
        polityFeatures.push({
          type: 'Feature',
          id: pid,
          properties: { category: pid, scalarA: 1, scalarB: 0 },
          geometry: { type: 'Polygon', coordinates: polyRings },
        });
      }
    }
    for (const ch of polityGraph.chains) {
      if (!ch.isLandBorder) continue;
      if (ch.regLeft === 0 && ch.regRight === 0) continue;
      if (ch.pts.length < 2) continue;
      const pidA = ch.regLeft > 0 ? ch.regLeft : ch.regRight;
      const isInterPolity = ch.regLeft > 0 && ch.regRight > 0;
      borderFeatures.push({
        type: 'Feature',
        id: borderFeatures.length + 1,
        properties: { category: pidA, scalarA: isInterPolity ? 2 : 1, scalarB: 0 },
        geometry: {
          type: 'LineString',
          coordinates: ch.pts.map((p): Point2D => [p[0], p[1]]),
        },
      });
    }
  }
  const riverFeatures = args.skipRivers ? [] : buildRiverLineFeatures(state);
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
    biomeFeatures, borderFeatures, coastlineFeatures, lakeFeatures, landSeaRiverRoutes, landmassFeatures, mapFrameFeatures,
    mapOceanFeatures, maxLat, meta, minLat, polityFeatures, quantPt, riverFeatures, routeFeatures, seenLandSegments, seenSeaSegments,
    waterfallFeatures, waterfallLabelFeatures,
  };
}

export type WorldGeoJsonSourcesLandSeaRiverRoutes = ReturnType<typeof worldGeoJsonSourcesLandSeaRiverRoutes>;
