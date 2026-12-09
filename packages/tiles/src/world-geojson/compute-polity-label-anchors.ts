// `computePolityLabelAnchors`, `buildPolityRealmLabels`, `WorldGeoJsonCollections`.
import type { WorldState } from '@fantasy-maps/core';

/** Computes the exact interior label anchor [lon, lat] for each polity, matching rendered country labels. */
export function computePolityLabelAnchors(state: WorldState): Map<number, [number, number]> {
  const { mesh, cells, polities, settlements } = state;
  const anchors = new Map<number, [number, number]>();
  if (polities.length === 0 || mesh.cellCount === 0) return anchors;

  const n = mesh.cellCount;
  const borderDist = new Int16Array(n);
  borderDist.fill(-1);
  const queue = new Int32Array(n);
  let qHead = 0;
  let qTail = 0;

  const sumLon = new Map<number, number>();
  const sumLat = new Map<number, number>();
  const cellCounts = new Map<number, number>();

  for (let c = 0; c < n; c++) {
    const pid = cells.polityId[c]!;
    if (pid === 0 || cells.elevationMeters[c]! < 0) continue;

    sumLon.set(pid, (sumLon.get(pid) ?? 0) + mesh.cellLon[c]!);
    sumLat.set(pid, (sumLat.get(pid) ?? 0) + mesh.cellLat[c]!);
    cellCounts.set(pid, (cellCounts.get(pid) ?? 0) + 1);

    let isBorder = mesh.cellBoundaryFlags[c] === 1;
    if (!isBorder) {
      const ns = mesh.cellNeighborOffsets[c]!;
      const ne = mesh.cellNeighborOffsets[c + 1]!;
      for (let i = ns; i < ne; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (cells.polityId[nb] !== pid || cells.elevationMeters[nb]! < 0) {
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
    const pid = cells.polityId[cur]!;
    const nextDist = borderDist[cur]! + 1;
    const ns = mesh.cellNeighborOffsets[cur]!;
    const ne = mesh.cellNeighborOffsets[cur + 1]!;
    for (let i = ns; i < ne; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (borderDist[nb] === -1 && cells.polityId[nb] === pid && cells.elevationMeters[nb]! >= 0) {
        borderDist[nb] = nextDist;
        queue[qTail++] = nb;
      }
    }
  }

  const capitalById = new Map<number, { lon: number; lat: number }>();
  for (const s of settlements) {
    capitalById.set(s.id, { lon: s.lon, lat: s.lat });
  }

  const bestCellByPolity = new Map<number, { cellId: number; score: number }>();
  for (let c = 0; c < n; c++) {
    const pid = cells.polityId[c]!;
    if (pid === 0 || cells.elevationMeters[c]! < 0) continue;
    const cnt = cellCounts.get(pid) ?? 1;
    const meanLon = (sumLon.get(pid) ?? mesh.cellLon[c]!) / cnt;
    const meanLat = (sumLat.get(pid) ?? mesh.cellLat[c]!) / cnt;
    const distFromCentroid = Math.hypot(mesh.cellLon[c]! - meanLon, mesh.cellLat[c]! - meanLat);
    const depth = Math.max(1, borderDist[c]!);

    const polity = polities.find((p) => p.id === pid);
    const cap = polity ? capitalById.get(polity.capitalSettlementId) : undefined;
    const capDist = cap ? Math.hypot(mesh.cellLon[c]! - cap.lon, mesh.cellLat[c]! - cap.lat) : 99;
    const capPenalty = capDist < 0.55 ? (0.55 - capDist) * 2.2 : 0;

    const score = depth * 1.4 - distFromCentroid * 0.65 - capPenalty;
    const prev = bestCellByPolity.get(pid);
    if (!prev || score > prev.score) {
      bestCellByPolity.set(pid, { cellId: c, score });
    }
  }

  for (const p of polities) {
    const best = bestCellByPolity.get(p.id);
    if (!best) continue;
    anchors.set(p.id, [mesh.cellLon[best.cellId]!, mesh.cellLat[best.cellId]!]);
  }
  return anchors;
}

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
  'map-ocean': GeoJSON.FeatureCollection;
  landmass: GeoJSON.FeatureCollection;
  coastlines: GeoJSON.FeatureCollection;
  lakes: GeoJSON.FeatureCollection;
  biomes: GeoJSON.FeatureCollection;
  polities: GeoJSON.FeatureCollection;
  borders: GeoJSON.FeatureCollection;
  rivers: GeoJSON.FeatureCollection;
  waterfalls: GeoJSON.FeatureCollection;
  'waterfall-labels': GeoJSON.FeatureCollection;
  routes: GeoJSON.FeatureCollection;
  rails: GeoJSON.FeatureCollection;
  'rail-services': GeoJSON.FeatureCollection;
  airships: GeoJSON.FeatureCollection;
  teleportation: GeoJSON.FeatureCollection;
  'map-frame': GeoJSON.FeatureCollection;
  'country-labels': GeoJSON.FeatureCollection;
  'city-labels': GeoJSON.FeatureCollection;
  'mines-quarries': GeoJSON.FeatureCollection;
  'rural-sites': GeoJSON.FeatureCollection;
  volcanoes: GeoJSON.FeatureCollection;
  [key: string]: GeoJSON.FeatureCollection;
}
