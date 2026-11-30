import { buildVoronoiTopology } from './build-voronoi-topology.js';
import type { BuildWorldGeoJsonSourcesArgs } from './build-world-geo-json-sources-args.js';
import { extractSmoothedRegionGraph } from './extract-smoothed-region-graph.js';
import { appendInteriorCoastlineArcs, flatCoordsToLine, groupRingsIntoPolygons, type Point2D } from './group-rings-into-polygons.js';
import { deriveSeed } from '@fantasy-maps/core';

/** Part of `buildWorldGeoJsonSources`: `meta`, `mesh`, `cells`, `bounds`, `minLon`, `minLat` and what goes with them. */
export function worldGeoJsonSourcesLandSeaRiverRoutes(args: BuildWorldGeoJsonSourcesArgs) {
  const { state } = args;
  const { meta, mesh, cells } = state;
  const { bounds } = meta;
  const { minLon, minLat, maxLon, maxLat } = bounds;
  const epsLon = Math.max(1e-5, (maxLon - minLon) * 1e-4);
  const epsLat = Math.max(1e-5, (maxLat - minLat) * 1e-4);
  const frameRing: Array<Point2D> = [
    [minLon, minLat],
    [maxLon, minLat],
    [maxLon, maxLat],
    [minLon, maxLat],
    [minLon, minLat],
  ];
  const mapOceanFeatures: GeoJSON.Feature[] = [
    {
      type: 'Feature',
      id: 1,
      properties: { category: 0, scalarA: 0, scalarB: 0 },
      geometry: { type: 'Polygon', coordinates: [frameRing] },
    },
  ];
  const mapFrameFeatures: GeoJSON.Feature[] = [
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
  const landmassFeatures: GeoJSON.Feature[] = groupedLandmass.map((polyRings, idx) => ({
    type: 'Feature',
    id: idx + 1,
    properties: { category: 1, scalarA: 1, scalarB: 0 },
    geometry: { type: 'Polygon', coordinates: polyRings },
  }));
  const coastlineFeatures: GeoJSON.Feature[] = [];
  for (const ring of state.landmassPolygons) {
    appendInteriorCoastlineArcs(ring, bounds, epsLon, epsLat, 1, coastlineFeatures);
  }
  for (const w of state.waterbodies) {
    if (w.kind === 'ocean') continue;
    for (const ring of w.polygonRings) {
      appendInteriorCoastlineArcs(ring, bounds, epsLon, epsLat, 2, coastlineFeatures);
    }
  }
  const lakeFeatures: GeoJSON.Feature[] = state.waterbodies
    .filter((w) => w.kind !== 'ocean')
    .flatMap((w) =>
      groupRingsIntoPolygons(w.polygonRings).map((polyRings) => ({
        type: 'Feature' as const,
        id: w.id,
        properties: { category: 2, scalarA: w.surfaceElevationMeters, scalarB: 0 },
        geometry: { type: 'Polygon' as const, coordinates: polyRings },
      })),
    );
  // Shared Voronoi topological dissolution & chain smoothing for biomes, polities, and borders
  const topo = buildVoronoiTopology(state);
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
    (c) =>
      cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1 ? cells.biomeId[c]! + 1 : 0,
    deriveSeed(meta.worldSeed, 'tiles:biomes'),
  );
  const biomeFeatures: GeoJSON.Feature[] = [];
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
    (c) => (cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1 ? cells.polityId[c]! : 0),
    deriveSeed(meta.worldSeed, 'tiles:polities'),
  );
  const polityFeatures: GeoJSON.Feature[] = [];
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
  const borderFeatures: GeoJSON.Feature[] = [];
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
  const maxRiverReachVertices = 6;
  const riverReachStep = 4;
 // 4 original vertices + up to 2 segment-midpoint joins = <= 6 vertices per reach
  const riverFeatures: GeoJSON.Feature[] = [];
  const planetRadiusM = state.meta.planetRadiusMeters;
  const mouthExtendLatDeg = (380 / planetRadiusM) * (180 / Math.PI);
  for (const r of state.rivers) {
    const rawPts = flatCoordsToLine(r.coordinates);
    if (rawPts.length < 2) continue;
    // Extrapolate ocean/lake river mouths ~380m downstream along final tangent; hardware landmass
    // stencil (`test-mask`) clips the river razor-flush into the ocean/lake with zero dry-land gap!
    const pts: Array<Point2D> = rawPts.map((p): Point2D => [p[0], p[1]]);
    if (r.mouthWaterbodyId >= 0) {
      const pPrev = pts[pts.length - 2]!;
      const pLast = pts[pts.length - 1]!;
      const cosLat = Math.max(0.15, Math.cos((pLast[1] * Math.PI) / 180));
      const dLonM = (pLast[0] - pPrev[0]) * cosLat;
      const dLatM = pLast[1] - pPrev[1];
      const segNorm = Math.hypot(dLonM, dLatM);
      if (segNorm > 1e-9) {
        pts[pts.length - 1] = [
          pLast[0] + (dLonM / segNorm) * (mouthExtendLatDeg / cosLat),
          pLast[1] + (dLatM / segNorm) * mouthExtendLatDeg,
        ];
      }
    }
    if (pts.length <= maxRiverReachVertices) {
      const scalarB = r.dischargeAtVertex[0] ?? 0.6;
      const scalarA = r.dischargeAtVertex[pts.length - 1] ?? scalarB;
      riverFeatures.push({
        type: 'Feature',
        id: r.id,
        properties: { category: 1, scalarA, scalarB, isTaperedRiver: 1, name: r.name },
        geometry: { type: 'LineString', coordinates: pts },
      });
      continue;
    }
    // Split multi-reach rivers at straight segment MIDPOINTS instead of bend vertices so every
    // river bend gets a seamless mitered join (zero triangular pie-slice cracks on curves!)
    for (let startIdx = 0; startIdx < pts.length - 1; startIdx += riverReachStep) {
      const endIdx = Math.min(pts.length - 1, startIdx + riverReachStep);
      const isFirst = startIdx === 0;
      const isLast = endIdx === pts.length - 1;
      const coords: Array<Point2D> = [];
      let scalarB: number;
      let scalarA: number;
      if (isFirst) {
        coords.push(pts[0]!);
        scalarB = r.dischargeAtVertex[0] ?? 0.6;
      } else {
        const pPrev = pts[startIdx - 1]!;
        const pCur = pts[startIdx]!;
        coords.push([(pPrev[0] + pCur[0]) * 0.5, (pPrev[1] + pCur[1]) * 0.5]);
        const qPrev = r.dischargeAtVertex[startIdx - 1] ?? 0.6;
        const qCur = r.dischargeAtVertex[startIdx] ?? qPrev;
        scalarB = (qPrev + qCur) * 0.5;
      }
      const midStart = isFirst ? 1 : startIdx;
      const midEnd = isLast ? endIdx : endIdx - 1;
      for (let k = midStart; k <= midEnd; k++) {
        coords.push(pts[k]!);
      }
      if (isLast) {
        scalarA = r.dischargeAtVertex[endIdx] ?? scalarB;
      } else {
        const pPrev = pts[endIdx - 1]!;
        const pCur = pts[endIdx]!;
        coords.push([(pPrev[0] + pCur[0]) * 0.5, (pPrev[1] + pCur[1]) * 0.5]);
        const qPrev = r.dischargeAtVertex[endIdx - 1] ?? scalarB;
        const qCur = r.dischargeAtVertex[endIdx] ?? qPrev;
        scalarA = (qPrev + qCur) * 0.5;
      }
      if (coords.length < 2) continue;
      riverFeatures.push({
        type: 'Feature',
        id: r.id,
        properties: {
          category: 1,
          scalarA,
          scalarB,
          isTaperedRiver: 1,
          name: r.name,
        },
        geometry: {
          type: 'LineString',
          coordinates: coords,
        },
      });
    }
  }
  const quantPt = (p: Point2D): string =>
    `${Math.round(p[0] * 1e5)}:${Math.round(p[1] * 1e5)}`;
  // Deduplicate shared physical land-road segments in surface-priority order
  // (King's Road `paved-road` 3 -> `unpaved-road` 2 -> `trail` 1) so shared paved highways
  // render once without overlapping dashed unpaved lines on top!
  const seenLandSegments = new Set<string>();
  const seenSeaSegments = new Set<string>();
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
  };
}

export type WorldGeoJsonSourcesLandSeaRiverRoutes = ReturnType<typeof worldGeoJsonSourcesLandSeaRiverRoutes>;
