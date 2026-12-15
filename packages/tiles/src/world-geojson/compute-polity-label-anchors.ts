// `computePolityLabelAnchors`, `buildPolityRealmLabels`, `WorldGeoJsonCollections`.
import type { WorldState } from '@fantasy-maps/core';

const polityLabelAnchorsCache = new WeakMap<WorldState, Map<number, [number, number]>>();

/** Computes the exact interior label anchor [lon, lat] for each polity, matching rendered country labels. */
export function computePolityLabelAnchors(state: WorldState): Map<number, [number, number]> {
  const cached = polityLabelAnchorsCache.get(state);
  if (cached) return cached;
  const { mesh, cells, polities, settlements } = state;
  const anchors = new Map<number, [number, number]>();
  if (polities.length === 0 || mesh.cellCount === 0) {
    polityLabelAnchorsCache.set(state, anchors);
    return anchors;
  }

  const n = mesh.cellCount;
  const borderDist = new Int16Array(n);
  borderDist.fill(-1);
  const queue = new Int32Array(n);
  let qHead = 0;
  let qTail = 0;

  let maxPid = 0;
  for (const p of polities) {
    if (p.id > maxPid) maxPid = p.id;
  }
  const sumLon = new Float64Array(maxPid + 1);
  const sumLat = new Float64Array(maxPid + 1);
  const cellCounts = new Int32Array(maxPid + 1);

  for (let c = 0; c < n; c++) {
    const pid = cells.polityId[c]!;
    if (pid === 0 || pid > maxPid || cells.elevationMeters[c]! < 0) continue;

    sumLon[pid] = sumLon[pid]! + mesh.cellLon[c]!;
    sumLat[pid] = sumLat[pid]! + mesh.cellLat[c]!;
    cellCounts[pid] = cellCounts[pid]! + 1;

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
  const meanLonByPid = new Float64Array(maxPid + 1);
  const meanLatByPid = new Float64Array(maxPid + 1);
  const capLonByPid = new Float64Array(maxPid + 1);
  const capLatByPid = new Float64Array(maxPid + 1);
  const hasCapByPid = new Uint8Array(maxPid + 1);
  for (const p of polities) {
    const cnt = cellCounts[p.id]!;
    if (cnt > 0) {
      meanLonByPid[p.id] = sumLon[p.id]! / cnt;
      meanLatByPid[p.id] = sumLat[p.id]! / cnt;
    }
    const cap = capitalById.get(p.capitalSettlementId);
    if (cap) {
      hasCapByPid[p.id] = 1;
      capLonByPid[p.id] = cap.lon;
      capLatByPid[p.id] = cap.lat;
    }
  }

  const bestCellByPid = new Int32Array(maxPid + 1);
  bestCellByPid.fill(-1);
  const bestScoreByPid = new Float64Array(maxPid + 1);
  bestScoreByPid.fill(-Infinity);

  for (let c = 0; c < n; c++) {
    const pid = cells.polityId[c]!;
    if (pid === 0 || pid > maxPid || cells.elevationMeters[c]! < 0) continue;
    const clon = mesh.cellLon[c]!;
    const clat = mesh.cellLat[c]!;
    const dxm = clon - meanLonByPid[pid]!;
    const dym = clat - meanLatByPid[pid]!;
    const distFromCentroid = Math.sqrt(dxm * dxm + dym * dym);
    const depth = borderDist[c]! > 1 ? borderDist[c]! : 1;

    let capPenalty = 0;
    if (hasCapByPid[pid] === 1) {
      const dxc = clon - capLonByPid[pid]!;
      const dyc = clat - capLatByPid[pid]!;
      const capDist = Math.sqrt(dxc * dxc + dyc * dyc);
      if (capDist < 0.55) capPenalty = (0.55 - capDist) * 2.2;
    }

    const score = depth * 1.4 - distFromCentroid * 0.65 - capPenalty;
    if (score > bestScoreByPid[pid]!) {
      bestScoreByPid[pid] = score;
      bestCellByPid[pid] = c;
    }
  }

  for (const p of polities) {
    const bestCell = bestCellByPid[p.id]!;
    if (bestCell < 0) continue;
    anchors.set(p.id, [mesh.cellLon[bestCell]!, mesh.cellLat[bestCell]!]);
  }
  polityLabelAnchorsCache.set(state, anchors);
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
