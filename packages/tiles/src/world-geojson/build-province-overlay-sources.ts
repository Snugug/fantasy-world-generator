// `computeRegionLabelAnchors`, `buildProvinceOverlaySources`.
import type { SubdivisionOverlaySources } from './build-share-overlay-geo-json-source.js';
import { buildVoronoiTopology } from './build-voronoi-topology.js';
import { computePolityLabelAnchors } from './compute-polity-label-anchors.js';
import { extractSmoothedRegionGraph } from './extract-smoothed-region-graph.js';
import type { Point2D, VoronoiTopology } from './group-rings-into-polygons.js';
import { getLakeFillOwner } from './lake-fill-owner.js';
import { deriveSeed, type WorldState } from '@fantasy-maps/core';

export function computeRegionLabelAnchors(
  state: WorldState,
  regionIdArr: Uint16Array,
  avoidPointsByRegion: ReadonlyMap<number, ReadonlyArray<[number, number]>>,
): Map<number, [number, number]> {
  const { meta, mesh, cells } = state;
  const anchors = new Map<number, [number, number]>();
  const n = mesh.cellCount;
  if (n === 0 || regionIdArr.length !== n) return anchors;

  const borderDist = new Int16Array(n);
  borderDist.fill(-1);
  const queue = new Int32Array(n);
  let qHead = 0;
  let qTail = 0;

  const sumLon = new Map<number, number>();
  const sumLat = new Map<number, number>();
  const cellCounts = new Map<number, number>();

  for (let c = 0; c < n; c++) {
    const rid = regionIdArr[c]!;
    if (rid === 0 || cells.elevationMeters[c]! < 0 || cells.waterbodyId[c] !== -1) continue;

    sumLon.set(rid, (sumLon.get(rid) ?? 0) + mesh.cellLon[c]!);
    sumLat.set(rid, (sumLat.get(rid) ?? 0) + mesh.cellLat[c]!);
    cellCounts.set(rid, (cellCounts.get(rid) ?? 0) + 1);

    let isBorder = mesh.cellBoundaryFlags[c] === 1;
    if (!isBorder) {
      const ns = mesh.cellNeighborOffsets[c]!;
      const ne = mesh.cellNeighborOffsets[c + 1]!;
      for (let i = ns; i < ne; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (
          regionIdArr[nb] !== rid ||
          cells.elevationMeters[nb]! < 0 ||
          cells.waterbodyId[nb] !== -1
        ) {
          isBorder = true;
          break;
        }
      }
    }
    if (isBorder) {
      borderDist[c] = 1;
      queue[qTail++] = c;
    }
  }

  while (qHead < qTail) {
    const cur = queue[qHead++]!;
    const rid = regionIdArr[cur]!;
    const nextDist = borderDist[cur]! + 1;
    const ns = mesh.cellNeighborOffsets[cur]!;
    const ne = mesh.cellNeighborOffsets[cur + 1]!;
    for (let i = ns; i < ne; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (
        borderDist[nb] === -1 &&
        regionIdArr[nb] === rid &&
        cells.elevationMeters[nb]! >= 0 &&
        cells.waterbodyId[nb] === -1
      ) {
        borderDist[nb] = nextDist;
        queue[qTail++] = nb;
      }
    }
  }

  const lonSpan = Math.max(1e-3, meta.bounds.maxLon - meta.bounds.minLon);
  const latSpan = Math.max(1e-3, meta.bounds.maxLat - meta.bounds.minLat);
  const avoidRadius = Math.max(0.08, Math.min(lonSpan, latSpan) * 0.028);

  const bestCellByRegion = new Map<number, { cellId: number; score: number }>();
  for (let c = 0; c < n; c++) {
    const rid = regionIdArr[c]!;
    if (rid === 0 || cells.elevationMeters[c]! < 0 || cells.waterbodyId[c] !== -1) continue;
    const cnt = cellCounts.get(rid) ?? 1;
    const cx = mesh.cellLon[c]!;
    const cy = mesh.cellLat[c]!;
    const meanLon = (sumLon.get(rid) ?? cx) / cnt;
    const meanLat = (sumLat.get(rid) ?? cy) / cnt;
    const distFromCentroid = Math.hypot(cx - meanLon, cy - meanLat);
    const depth = Math.max(1, borderDist[c]!);

    let avoidPenalty = 0;
    const avoidPts = avoidPointsByRegion.get(rid);
    if (avoidPts) {
      for (let i = 0; i < avoidPts.length; i++) {
        const pt = avoidPts[i]!;
        const d = Math.hypot(cx - pt[0], cy - pt[1]);
        if (d < avoidRadius) {
          avoidPenalty += ((avoidRadius - d) / avoidRadius) * 1.4;
        }
      }
    }

    const score = depth * 1.4 - distFromCentroid * 0.65 - avoidPenalty;
    const prev = bestCellByRegion.get(rid);
    if (!prev || score > prev.score) {
      bestCellByRegion.set(rid, { cellId: c, score });
    }
  }

  for (const [rid, best] of bestCellByRegion.entries()) {
    anchors.set(rid, [mesh.cellLon[best.cellId]!, mesh.cellLat[best.cellId]!]);
  }
  return anchors;
}

/**
 * Standalone on-demand GeoJSON builder for the Provinces overlay (tonal polygons, strictly internal
 * intra-polity borders, and interior uppercase labels). Intentionally NOT called by
 * `buildWorldGeoJsonSources` so cold loads pay 0 ms while hidden.
 */
export function buildProvinceOverlaySources(
  state: WorldState,
  prebuiltTopo?: VoronoiTopology,
): SubdivisionOverlaySources {
  const { meta, mesh, cells } = state;
  const provinces = state.provinces ?? [];
  if (provinces.length === 0 || mesh.cellCount === 0) {
    return {
      polygons: { type: 'FeatureCollection', features: [] },
      borders: { type: 'FeatureCollection', features: [] },
      labels: { type: 'FeatureCollection', features: [] },
    };
  }

  const provById = new Map<number, (typeof provinces)[number]>();
  for (const p of provinces) provById.set(p.id, p);

  const topo = prebuiltTopo ?? buildVoronoiTopology(state);
  const fillOwner = getLakeFillOwner(state);
  const graph = extractSmoothedRegionGraph(
    state,
    topo,
    (c) => {
      const src = fillOwner[c]!;
      return src >= 0 ? cells.provinceId[src]! : 0;
    },
    deriveSeed(meta.worldSeed, 'tiles:polities'),
  );

  const polygonFeatures: GeoJSON.Feature[] = [];
  const sortedRegs = Array.from(graph.polygonsByRegion.keys()).sort((a, b) => a - b);
  for (const provId of sortedRegs) {
    const prov = provById.get(provId);
    if (!prov) continue;
    for (const polyRings of graph.polygonsByRegion.get(provId)!) {
      polygonFeatures.push({
        type: 'Feature',
        id: provId,
        properties: { category: prov.polityId, scalarA: prov.tintIndex, scalarB: prov.id },
        geometry: { type: 'Polygon', coordinates: polyRings },
      });
    }
  }

  // Strictly internal intra-polity borders only (never double-draw national borders)
  const borderFeatures: GeoJSON.Feature[] = [];
  for (const ch of graph.chains) {
    if (!ch.isLandBorder) continue;
    if (ch.regLeft <= 0 || ch.regRight <= 0) continue;
    if (ch.pts.length < 2) continue;
    const pLeft = provById.get(ch.regLeft);
    const pRight = provById.get(ch.regRight);
    if (!pLeft || !pRight || pLeft.polityId !== pRight.polityId) continue;
    borderFeatures.push({
      type: 'Feature',
      id: borderFeatures.length + 1,
      properties: { category: pLeft.polityId, scalarA: 1, scalarB: 0 },
      geometry: {
        type: 'LineString',
        coordinates: ch.pts.map((p): Point2D => [p[0], p[1]]),
      },
    });
  }

  const realmAnchors = computePolityLabelAnchors(state);
  const avoidByProv = new Map<number, Array<[number, number]>>();
  for (const p of provinces) {
    const pts: Array<[number, number]> = [];
    const realmPt = realmAnchors.get(p.polityId);
    if (realmPt) pts.push(realmPt);
    avoidByProv.set(p.id, pts);
  }
  for (const s of state.settlements) {
    const provId = s.provinceId ?? cells.provinceId[s.cellId] ?? 0;
    if (provId > 0) {
      avoidByProv.get(provId)?.push([s.lon, s.lat]);
    }
  }

  const anchors = computeRegionLabelAnchors(state, cells.provinceId, avoidByProv);
  const labelFeatures: GeoJSON.Feature[] = [];
  for (const p of provinces) {
    const coords = anchors.get(p.id);
    if (!coords) continue;
    labelFeatures.push({
      type: 'Feature',
      id: 300_000 + p.id,
      properties: {
        name: p.name,
        category: 6,
        priority: 60,
        minZoom: 4,
      },
      geometry: { type: 'Point', coordinates: coords },
    });
  }

  return {
    polygons: { type: 'FeatureCollection', features: polygonFeatures },
    borders: { type: 'FeatureCollection', features: borderFeatures },
    labels: { type: 'FeatureCollection', features: labelFeatures },
  };
}
