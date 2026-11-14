import type { WorldState } from '@fantasy-maps/core';

function cellPolygonRing(state: WorldState, cellId: number): Array<[number, number]> {
  const { mesh } = state;
  const s = mesh.cellVertexOffsets[cellId]!;
  const e = mesh.cellVertexOffsets[cellId + 1]!;
  const ring: Array<[number, number]> = [];
  for (let i = s; i < e; i++) {
    const vid = mesh.cellVertexIds[i]!;
    ring.push([mesh.vertexLon[vid]!, mesh.vertexLat[vid]!]);
  }
  if (ring.length > 0) ring.push(ring[0]!);
  return ring;
}

function flatCoordsToLine(coords: Float32Array): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < coords.length; i += 2) {
    pts.push([coords[i]!, coords[i + 1]!]);
  }
  return pts;
}

export function buildWorldGeoJsonSources(
  state: WorldState,
): Record<string, GeoJSON.FeatureCollection> {
  const { mesh, cells } = state;

  const landmassFeatures: GeoJSON.Feature[] = state.landmassPolygons.map((ring, idx) => ({
    type: 'Feature',
    id: idx + 1,
    properties: { category: 1, scalarA: 1, scalarB: 0 },
    geometry: { type: 'Polygon', coordinates: [ring] },
  }));

  const lakeFeatures: GeoJSON.Feature[] = state.waterbodies
    .filter((w) => w.kind !== 'ocean')
    .flatMap((w) =>
      w.polygonRings.map((ring) => ({
        type: 'Feature' as const,
        id: w.id,
        properties: { category: 2, scalarA: w.surfaceElevationMeters, scalarB: 0 },
        geometry: { type: 'Polygon' as const, coordinates: [ring] },
      })),
    );

  const biomeFeatures: GeoJSON.Feature[] = [];
  const polityFeatures: GeoJSON.Feature[] = [];
  for (let c = 0; c < mesh.cellCount; c++) {
    if (cells.elevationMeters[c]! < 0) continue;
    const ring = cellPolygonRing(state, c);
    if (ring.length < 4) continue;

    biomeFeatures.push({
      type: 'Feature',
      id: c + 1,
      properties: {
        category: cells.biomeId[c]!,
        scalarA: cells.precipMm[c]!,
        scalarB: cells.tempMeanC[c]!,
      },
      geometry: { type: 'Polygon', coordinates: [ring] },
    });

    const pid = cells.polityId[c]!;
    if (pid > 0) {
      polityFeatures.push({
        type: 'Feature',
        id: pid,
        properties: { category: pid, scalarA: 1, scalarB: 0 },
        geometry: { type: 'Polygon', coordinates: [ring] },
      });
    }
  }

  // Polity border segments between land cells of differing polityId
  const borderFeatures: GeoJSON.Feature[] = [];
  let borderId = 1;
  for (let c = 0; c < mesh.cellCount; c++) {
    const pidA = cells.polityId[c]!;
    if (pidA === 0 || cells.elevationMeters[c]! < 0) continue;
    const ns = mesh.cellNeighborOffsets[c]!;
    const ne = mesh.cellNeighborOffsets[c + 1]!;
    const vs = mesh.cellVertexOffsets[c]!;
    const ve = mesh.cellVertexOffsets[c + 1]!;
    const vSet = new Set<number>();
    for (let k = vs; k < ve; k++) vSet.add(mesh.cellVertexIds[k]!);

    for (let i = ns; i < ne; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      const pidB = cells.polityId[nb]!;
      if ((pidB > 0 && nb <= c) || pidA === pidB || cells.elevationMeters[nb]! < 0) continue;
      const shared: number[] = [];
      const nvs = mesh.cellVertexOffsets[nb]!;
      const nve = mesh.cellVertexOffsets[nb + 1]!;
      for (let k = nvs; k < nve; k++) {
        const vid = mesh.cellVertexIds[k]!;
        if (vSet.has(vid)) shared.push(vid);
      }
      if (shared.length >= 2) {
        borderFeatures.push({
          type: 'Feature',
          id: borderId++,
          properties: { category: pidA, scalarA: pidB > 0 ? 2 : 1, scalarB: 0 },
          geometry: {
            type: 'LineString',
            coordinates: [
              [mesh.vertexLon[shared[0]!]!, mesh.vertexLat[shared[0]!]!],
              [mesh.vertexLon[shared[1]!]!, mesh.vertexLat[shared[1]!]!],
            ],
          },
        });
      }
    }
  }

  const riverFeatures: GeoJSON.Feature[] = state.rivers.map((r) => ({
    type: 'Feature',
    id: r.id,
    properties: {
      category: 1,
      scalarA: r.dischargeAtVertex[r.dischargeAtVertex.length - 1] ?? 10,
      scalarB: 0,
      name: r.name,
    },
    geometry: { type: 'LineString', coordinates: flatCoordsToLine(r.coordinates) },
  }));

  const routeFeatures: GeoJSON.Feature[] = state.routes.map((r) => {
    const surfaceCat = r.medium === 'sea' ? 4 : r.surface === 'paved-road' ? 3 : r.surface === 'unpaved-road' ? 2 : 1;
    return {
      type: 'Feature',
      id: r.id,
      properties: {
        category: surfaceCat,
        scalarA: r.traffic.trade + r.traffic.administrative,
        scalarB: r.medium === 'sea' ? 1 : 0,
      },
      geometry: { type: 'LineString', coordinates: flatCoordsToLine(r.coordinates) },
    };
  });

  const settlementFootprints: GeoJSON.Feature[] = state.settlements.map((s) => ({
    type: 'Feature',
    id: s.id,
    properties: {
      category: s.administrativeTier === 'capital' ? 4 : s.administrativeTier === 'provincial' ? 3 : s.administrativeTier === 'municipal' ? 2 : 1,
      scalarA: s.population,
      scalarB: s.economy.prosperity,
    },
    geometry: { type: 'Polygon', coordinates: [s.boundaryPolygon] },
  }));

  const settlementPoints: GeoJSON.Feature[] = state.settlements.map((s) => ({
    type: 'Feature',
    id: s.id,
    properties: {
      name: s.name,
      tier: s.administrativeTier,
      population: s.population,
      category: s.administrativeTier === 'capital' ? 4 : s.administrativeTier === 'provincial' ? 3 : s.administrativeTier === 'municipal' ? 2 : 1,
    },
    geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
  }));

  return {
    landmass: { type: 'FeatureCollection', features: landmassFeatures },
    coastlines: {
      type: 'FeatureCollection',
      features: state.landmassPolygons.map((ring, idx) => ({
        type: 'Feature',
        id: idx + 1,
        properties: { category: 1, scalarA: 1, scalarB: 0 },
        geometry: { type: 'LineString', coordinates: ring },
      })),
    },
    lakes: { type: 'FeatureCollection', features: lakeFeatures },
    biomes: { type: 'FeatureCollection', features: biomeFeatures },
    polities: { type: 'FeatureCollection', features: polityFeatures },
    borders: { type: 'FeatureCollection', features: borderFeatures },
    rivers: { type: 'FeatureCollection', features: riverFeatures },
    routes: { type: 'FeatureCollection', features: routeFeatures },
    settlements: { type: 'FeatureCollection', features: settlementFootprints },
    labels: { type: 'FeatureCollection', features: settlementPoints },
  };
}
