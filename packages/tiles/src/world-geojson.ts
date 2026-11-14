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

function signedLonLatArea(ring: ReadonlyArray<[number, number]>): number {
  let area = 0;
  for (let i = 0, len = ring.length, j = len - 1; i < len; j = i++) {
    area += ring[j]![0] * ring[i]![1] - ring[i]![0] * ring[j]![1];
  }
  return area * 0.5;
}

function pointInRing(px: number, py: number, ring: ReadonlyArray<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function normalizeClosedRing(
  raw: ReadonlyArray<[number, number]>,
  wantCcw: boolean,
): Array<[number, number]> {
  const ring: Array<[number, number]> = raw.map((p) => [p[0], p[1]]);
  if (ring.length >= 2) {
    const first = ring[0]!;
    const last = ring[ring.length - 1]!;
    if (first[0] !== last[0] || first[1] !== last[1]) {
      ring.push([first[0], first[1]]);
    }
  }
  const area = signedLonLatArea(ring);
  if ((area > 0) !== wantCcw) {
    ring.reverse();
  }
  return ring;
}

export function groupRingsIntoPolygons(
  rings: ReadonlyArray<ReadonlyArray<[number, number]>>,
): Array<Array<Array<[number, number]>>> {
  interface RingInfo {
    ring: ReadonlyArray<[number, number]>;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    absArea: number;
  }

  const infos: RingInfo[] = [];
  for (const ring of rings) {
    if (ring.length < 4) continue;
    const absArea = Math.abs(signedLonLatArea(ring));
    if (absArea < 1e-14) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of ring) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    infos.push({ ring, minX, minY, maxX, maxY, absArea });
  }

  if (infos.length === 0) return [];
  if (infos.length === 1) return [[normalizeClosedRing(infos[0]!.ring, true)]];

  const contains = (outerIdx: number, innerIdx: number): boolean => {
    const outer = infos[outerIdx]!;
    const inner = infos[innerIdx]!;
    if (outer.absArea <= inner.absArea) return false;
    if (
      inner.minX < outer.minX ||
      inner.maxX > outer.maxX ||
      inner.minY < outer.minY ||
      inner.maxY > outer.maxY
    ) {
      return false;
    }
    const openLen = Math.max(1, inner.ring.length - 1);
    const i0 = 0;
    const i1 = Math.floor(openLen / 3);
    const i2 = Math.floor((2 * openLen) / 3);
    let votes = 0;
    if (pointInRing(inner.ring[i0]![0], inner.ring[i0]![1], outer.ring)) votes++;
    if (pointInRing(inner.ring[i1]![0], inner.ring[i1]![1], outer.ring)) votes++;
    if (pointInRing(inner.ring[i2]![0], inner.ring[i2]![1], outer.ring)) votes++;
    return votes >= 2;
  };

  const depths = new Int32Array(infos.length);
  for (let i = 0; i < infos.length; i++) {
    let d = 0;
    for (let j = 0; j < infos.length; j++) {
      if (i !== j && contains(j, i)) d++;
    }
    depths[i] = d;
  }

  const outerPolyByIdx = new Map<number, Array<Array<[number, number]>>>();
  const polygons: Array<Array<Array<[number, number]>>> = [];

  for (let i = 0; i < infos.length; i++) {
    if (depths[i]! % 2 === 0) {
      const poly: Array<Array<[number, number]>> = [normalizeClosedRing(infos[i]!.ring, true)];
      outerPolyByIdx.set(i, poly);
      polygons.push(poly);
    }
  }

  for (let i = 0; i < infos.length; i++) {
    if (depths[i]! % 2 === 1) {
      let bestOuter = -1;
      let bestArea = Infinity;
      for (let j = 0; j < infos.length; j++) {
        if (depths[j]! % 2 === 0 && contains(j, i) && infos[j]!.absArea < bestArea) {
          bestArea = infos[j]!.absArea;
          bestOuter = j;
        }
      }
      if (bestOuter >= 0) {
        outerPolyByIdx.get(bestOuter)!.push(normalizeClosedRing(infos[i]!.ring, false));
      } else {
        polygons.push([normalizeClosedRing(infos[i]!.ring, true)]);
      }
    }
  }

  return polygons;
}

function buildPolityRealmLabels(state: WorldState): GeoJSON.Feature[] {
  const { mesh, cells, polities, settlements } = state;
  if (polities.length === 0 || mesh.cellCount === 0) return [];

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

  const out: GeoJSON.Feature[] = [];
  for (const p of polities) {
    const best = bestCellByPolity.get(p.id);
    if (!best) continue;
    out.push({
      type: 'Feature',
      id: 100_000 + p.id,
      properties: {
        name: p.name,
        category: 5,
        priority: 100,
        minZoom: 0,
        maxZoom: 7.5,
      },
      geometry: {
        type: 'Point',
        coordinates: [mesh.cellLon[best.cellId]!, mesh.cellLat[best.cellId]!],
      },
    });
  }

  return out;
}

export function buildWorldGeoJsonSources(
  state: WorldState,
): Record<string, GeoJSON.FeatureCollection> {
  const { mesh, cells } = state;

  const groupedLandmass = groupRingsIntoPolygons(state.landmassPolygons);
  const landmassFeatures: GeoJSON.Feature[] = groupedLandmass.map((polyRings, idx) => ({
    type: 'Feature',
    id: idx + 1,
    properties: { category: 1, scalarA: 1, scalarB: 0 },
    geometry: { type: 'Polygon', coordinates: polyRings },
  }));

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
      scalarA: r.dischargeAtVertex[r.dischargeAtVertex.length - 1] ?? 12,
      scalarB: r.dischargeAtVertex[0] ?? 0.6,
      isTaperedRiver: 1,
      name: r.name,
    },
    geometry: { type: 'LineString', coordinates: flatCoordsToLine(r.coordinates) },
  }));

  const routeFeatures: GeoJSON.Feature[] = state.routes.map((r) => {
    const surfaceCat =
      r.medium === 'sea'
        ? 4
        : r.surface === 'paved-road'
          ? 3
          : r.surface === 'unpaved-road'
            ? 2
            : 1;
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
      category:
        s.administrativeTier === 'capital'
          ? 4
          : s.administrativeTier === 'provincial'
            ? 3
            : s.administrativeTier === 'municipal'
              ? 2
              : 1,
      scalarA: s.population,
      scalarB: s.economy.prosperity,
    },
    geometry: { type: 'Polygon', coordinates: [s.boundaryPolygon] },
  }));

  const settlementPoints: GeoJSON.Feature[] = state.settlements.map((s) => {
    const category =
      s.administrativeTier === 'capital'
        ? 4
        : s.administrativeTier === 'provincial'
          ? 3
          : s.administrativeTier === 'municipal'
            ? 2
            : 1;
    return {
      type: 'Feature',
      id: s.id,
      properties: {
        name: s.name,
        tier: s.administrativeTier,
        population: s.population,
        category,
        priority: category * 10 + Math.min(9, Math.log10(Math.max(1, s.population))),
      },
      geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
    };
  });

  const polityLabelPoints = buildPolityRealmLabels(state);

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
    labels: {
      type: 'FeatureCollection',
      features: [...polityLabelPoints, ...settlementPoints],
    },
  };
}
