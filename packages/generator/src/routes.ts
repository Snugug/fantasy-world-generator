import {
  haversineMeters,
  type LandRouteSurface,
  type Route,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { MinHeap } from './min-heap.js';
import { findNearestCell, getSharedVoronoiEdge } from './voronoi-geom.js';

function isDryLandCell(state: WorldState, c: number): boolean {
  return state.cells.elevationMeters[c]! >= 0 && state.cells.waterbodyId[c] === -1;
}

function isOceanCell(state: WorldState, c: number): boolean {
  return state.cells.waterbodyId[c] === 0 && state.cells.elevationMeters[c]! < 0;
}

function segmentStaysDryLand(
  state: WorldState,
  p0: [number, number],
  p1: [number, number],
  hintCell: number,
): boolean {
  const x0 = Math.fround(p0[0]);
  const y0 = Math.fround(p0[1]);
  const x1 = Math.fround(p1[0]);
  const y1 = Math.fround(p1[1]);
  let hint = hintCell;
  for (let s = 0; s <= 16; s++) {
    const t = s / 16;
    const lon = x0 + (x1 - x0) * t;
    const lat = y0 + (y1 - y0) * t;
    hint = findNearestCell(state.mesh, lon, lat, hint);
    if (!isDryLandCell(state, hint)) return false;
  }
  return true;
}

function segmentStaysOcean(
  state: WorldState,
  p0: [number, number],
  p1: [number, number],
  hintCell: number,
): boolean {
  const x0 = Math.fround(p0[0]);
  const y0 = Math.fround(p0[1]);
  const x1 = Math.fround(p1[0]);
  const y1 = Math.fround(p1[1]);
  let hint = hintCell;
  for (let s = 0; s <= 16; s++) {
    const t = s / 16;
    const lon = x0 + (x1 - x0) * t;
    const lat = y0 + (y1 - y0) * t;
    hint = findNearestCell(state.mesh, lon, lat, hint);
    if (!isOceanCell(state, hint)) return false;
  }
  return true;
}

function findSafeSharedLandCrossing(
  state: WorldState,
  u: number,
  v: number,
  pU: [number, number],
  pV: [number, number],
): [number, number] | null {
  if (segmentStaysDryLand(state, pU, pV, u)) {
    return null; // Direct center-to-center segment is already 100% dry land
  }
  const edge = getSharedVoronoiEdge(state.mesh, u, v);
  if (!edge) return null;

  // Test candidate points along the shared Voronoi edge (away from coastal triple-junction endpoints)
  for (const alpha of [0.5, 0.35, 0.65, 0.2, 0.8, 0.1, 0.9]) {
    const cand: [number, number] = [
      Math.fround(edge.v0[0] + (edge.v1[0] - edge.v0[0]) * alpha),
      Math.fround(edge.v0[1] + (edge.v1[1] - edge.v0[1]) * alpha),
    ];
    if (
      segmentStaysDryLand(state, pU, cand, u) &&
      segmentStaysDryLand(state, cand, pV, v)
    ) {
      return cand;
    }
  }
  return [Math.fround(edge.midpoint[0]), Math.fround(edge.midpoint[1])];
}

function buildSafeLandCoordinates(
  state: WorldState,
  cellPath: number[],
  fromSettlement: Settlement,
  toSettlement: Settlement,
): Float32Array {
  const { mesh } = state;
  const cellPt = (idx: number): [number, number] => {
    if (idx === 0) return [Math.fround(fromSettlement.lon), Math.fround(fromSettlement.lat)];
    if (idx === cellPath.length - 1) return [Math.fround(toSettlement.lon), Math.fround(toSettlement.lat)];
    const c = cellPath[idx]!;
    return [mesh.cellLon[c]!, mesh.cellLat[c]!];
  };

  const backbone: Array<{ pt: [number, number]; hint: number }> = [
    { pt: cellPt(0), hint: cellPath[0]! },
  ];

  for (let i = 0; i < cellPath.length - 1; i++) {
    const u = cellPath[i]!;
    const v = cellPath[i + 1]!;
    const pU = cellPt(i);
    const pV = cellPt(i + 1);
    const via = findSafeSharedLandCrossing(state, u, v, pU, pV);
    if (via) {
      backbone.push({ pt: via, hint: u });
    }
    backbone.push({ pt: pV, hint: v });
  }

  if (backbone.length <= 2) {
    return Float32Array.from(backbone.flatMap((b) => b.pt));
  }

  // Gentle 1-pass Chaikin corner-cutting where shortcuts remain strictly on dry land
  const smoothed: Array<[number, number]> = [backbone[0]!.pt];
  for (let i = 1; i < backbone.length - 1; i++) {
    const prev = smoothed[smoothed.length - 1]!;
    const curr = backbone[i]!.pt;
    const next = backbone[i + 1]!.pt;
    const hint = backbone[i]!.hint;

    const q0: [number, number] = [
      Math.fround(0.75 * prev[0] + 0.25 * curr[0]),
      Math.fround(0.75 * prev[1] + 0.25 * curr[1]),
    ];
    const q1: [number, number] = [
      Math.fround(0.75 * curr[0] + 0.25 * next[0]),
      Math.fround(0.75 * curr[1] + 0.25 * next[1]),
    ];

    if (
      segmentStaysDryLand(state, prev, q0, hint) &&
      segmentStaysDryLand(state, q0, q1, hint) &&
      segmentStaysDryLand(state, q1, next, hint)
    ) {
      smoothed.push(q0, q1);
    } else {
      smoothed.push(curr);
    }
  }
  smoothed.push(backbone[backbone.length - 1]!.pt);

  return Float32Array.from(smoothed.flat());
}

function buildSafeSeaCoordinates(
  state: WorldState,
  oceanPath: number[],
  fromSettlement: Settlement,
  toSettlement: Settlement,
): Float32Array {
  const { mesh } = state;
  const firstOcean = oceanPath[0]!;
  const lastOcean = oceanPath[oceanPath.length - 1]!;

  const startEdge = getSharedVoronoiEdge(mesh, fromSettlement.cellId, firstOcean);
  const endEdge = getSharedVoronoiEdge(mesh, lastOcean, toSettlement.cellId);

  const firstCenter: [number, number] = [mesh.cellLon[firstOcean]!, mesh.cellLat[firstOcean]!];
  const lastCenter: [number, number] = [mesh.cellLon[lastOcean]!, mesh.cellLat[lastOcean]!];

  const startCoast: [number, number] = startEdge
    ? [
        startEdge.midpoint[0] * 0.96 + firstCenter[0] * 0.04,
        startEdge.midpoint[1] * 0.96 + firstCenter[1] * 0.04,
      ]
    : firstCenter;

  const endCoast: [number, number] = endEdge
    ? [
        endEdge.midpoint[0] * 0.96 + lastCenter[0] * 0.04,
        endEdge.midpoint[1] * 0.96 + lastCenter[1] * 0.04,
      ]
    : lastCenter;

  let oceanPts: Array<{ pt: [number, number]; hint: number }> = [
    { pt: startCoast, hint: firstOcean },
    { pt: firstCenter, hint: firstOcean },
  ];

  for (let i = 0; i < oceanPath.length - 1; i++) {
    const u = oceanPath[i]!;
    const v = oceanPath[i + 1]!;
    const edge = getSharedVoronoiEdge(mesh, u, v);
    if (edge) {
      oceanPts.push({ pt: edge.midpoint, hint: u });
    }
    oceanPts.push({ pt: [mesh.cellLon[v]!, mesh.cellLat[v]!], hint: v });
  }
  oceanPts.push({ pt: endCoast, hint: lastOcean });

  // 2 passes of ocean-verified Chaikin corner-cutting on interior ocean waypoints
  for (let pass = 0; pass < 2; pass++) {
    if (oceanPts.length <= 2) break;
    const nextOceanPts: Array<{ pt: [number, number]; hint: number }> = [oceanPts[0]!];
    for (let i = 1; i < oceanPts.length - 1; i++) {
      const prev = nextOceanPts[nextOceanPts.length - 1]!;
      const curr = oceanPts[i]!;
      const next = oceanPts[i + 1]!;

      const q0: [number, number] = [
        0.75 * prev.pt[0] + 0.25 * curr.pt[0],
        0.75 * prev.pt[1] + 0.25 * curr.pt[1],
      ];
      const q1: [number, number] = [
        0.75 * curr.pt[0] + 0.25 * next.pt[0],
        0.75 * curr.pt[1] + 0.25 * next.pt[1],
      ];

      if (
        segmentStaysOcean(state, prev.pt, q0, curr.hint) &&
        segmentStaysOcean(state, q0, q1, curr.hint) &&
        segmentStaysOcean(state, q1, next.pt, next.hint)
      ) {
        nextOceanPts.push({ pt: q0, hint: curr.hint }, { pt: q1, hint: curr.hint });
      } else {
        nextOceanPts.push(curr);
      }
    }
    nextOceanPts.push(oceanPts[oceanPts.length - 1]!);
    oceanPts = nextOceanPts;
  }

  const fullCoords: number[] = [fromSettlement.lon, fromSettlement.lat];
  for (const item of oceanPts) {
    fullCoords.push(item.pt[0], item.pt[1]);
  }
  fullCoords.push(toSettlement.lon, toSettlement.lat);

  return Float32Array.from(fullCoords);
}

function findLandPath(
  state: WorldState,
  startCell: number,
  goalCell: number,
  existingRoadEdges: Set<string>,
  riverThreshold: number,
): number[] | null {
  const { meta, mesh, cells } = state;
  if (!isDryLandCell(state, startCell) || !isDryLandCell(state, goalCell)) return null;
  if (startCell === goalCell) return null;

  const n = mesh.cellCount;
  const gScore = new Float64Array(n);
  gScore.fill(Infinity);
  const cameFrom = new Int32Array(n);
  cameFrom.fill(-1);
  const closed = new Uint8Array(n);

  gScore[startCell] = 0;
  const open = new MinHeap();
  open.push(startCell, 0);

  const goalLon = mesh.cellLon[goalCell]!;
  const goalLat = mesh.cellLat[goalCell]!;

  while (open.size > 0) {
    const top = open.pop()!;
    const cur = top.id;

    if (cur === goalCell) {
      const path = [goalCell];
      let step = goalCell;
      while (cameFrom[step] !== -1) {
        step = cameFrom[step]!;
        path.push(step);
      }
      path.reverse();
      return path;
    }

    if (closed[cur]) continue;
    closed[cur] = 1;

    const curG = gScore[cur]!;
    const s = mesh.cellNeighborOffsets[cur]!;
    const e = mesh.cellNeighborOffsets[cur + 1]!;

    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (closed[nb]) continue;
      if (!isDryLandCell(state, nb)) continue;
      if (!getSharedVoronoiEdge(mesh, cur, nb)) continue;

      const dist = haversineMeters(
        mesh.cellLon[cur]!,
        mesh.cellLat[cur]!,
        mesh.cellLon[nb]!,
        mesh.cellLat[nb]!,
        meta.planetRadiusMeters,
      );
      const elev = Math.max(cells.elevationMeters[cur]!, cells.elevationMeters[nb]!);
      const elevPenalty = elev > 700 ? 1 + Math.pow((elev - 700) / 300, 2.4) : 1.0;
      const slope =
        Math.abs(cells.elevationMeters[nb]! - cells.elevationMeters[cur]!) / Math.max(100, dist);
      const slopePenalty = 1 + slope * 160;
      const riverPenalty = cells.runoffFlux[nb]! > riverThreshold ? 3.2 : 1.0;
      const borderPenalty = cells.polityId[nb] !== cells.polityId[cur] ? 1.25 : 1.0;
      const edgeKey = cur < nb ? `${cur}:${nb}` : `${nb}:${cur}`;
      const trunkDiscount = existingRoadEdges.has(edgeKey) ? 0.22 : 1.0;

      const tentativeG =
        curG + dist * elevPenalty * slopePenalty * riverPenalty * borderPenalty * trunkDiscount;
      if (tentativeG < gScore[nb]!) {
        cameFrom[nb] = cur;
        gScore[nb] = tentativeG;
        const h =
          haversineMeters(
            mesh.cellLon[nb]!,
            mesh.cellLat[nb]!,
            goalLon,
            goalLat,
            meta.planetRadiusMeters,
          ) * 0.2;
        open.push(nb, tentativeG + h);
      }
    }
  }

  return null;
}

function getAdjacentOceanCells(state: WorldState, landCell: number): number[] {
  const { mesh } = state;
  const out: number[] = [];
  const s = mesh.cellNeighborOffsets[landCell]!;
  const e = mesh.cellNeighborOffsets[landCell + 1]!;
  for (let i = s; i < e; i++) {
    const nb = mesh.cellNeighborIds[i]!;
    if (isOceanCell(state, nb) && getSharedVoronoiEdge(mesh, landCell, nb) !== null) {
      out.push(nb);
    }
  }
  return out;
}

function findSeaPath(
  state: WorldState,
  fromSettlement: Settlement,
  toSettlement: Settlement,
  existingSeaEdges: Set<string>,
): { oceanPath: number[]; lengthMeters: number } | null {
  const { meta, mesh, cells } = state;
  const startOceans = getAdjacentOceanCells(state, fromSettlement.cellId);
  const goalOceans = getAdjacentOceanCells(state, toSettlement.cellId);
  if (startOceans.length === 0 || goalOceans.length === 0) return null;

  const goalSet = new Set<number>(goalOceans);
  const n = mesh.cellCount;
  const gScore = new Float64Array(n);
  gScore.fill(Infinity);
  const rawMeters = new Float64Array(n);
  rawMeters.fill(Infinity);
  const cameFrom = new Int32Array(n);
  cameFrom.fill(-1);
  const closed = new Uint8Array(n);

  const open = new MinHeap();
  for (const sc of startOceans) {
    const entryDist = haversineMeters(
      fromSettlement.lon,
      fromSettlement.lat,
      mesh.cellLon[sc]!,
      mesh.cellLat[sc]!,
      meta.planetRadiusMeters,
    );
    gScore[sc] = entryDist * 0.5;
    rawMeters[sc] = entryDist;
    open.push(sc, gScore[sc]!);
  }

  while (open.size > 0) {
    const top = open.pop()!;
    const cur = top.id;

    if (goalSet.has(cur)) {
      const oceanPath = [cur];
      let step = cur;
      while (cameFrom[step] !== -1) {
        step = cameFrom[step]!;
        oceanPath.push(step);
      }
      oceanPath.reverse();
      const exitDist = haversineMeters(
        mesh.cellLon[cur]!,
        mesh.cellLat[cur]!,
        toSettlement.lon,
        toSettlement.lat,
        meta.planetRadiusMeters,
      );
      return { oceanPath, lengthMeters: rawMeters[cur]! + exitDist };
    }

    if (closed[cur]) continue;
    closed[cur] = 1;

    const curG = gScore[cur]!;
    const curM = rawMeters[cur]!;
    const s = mesh.cellNeighborOffsets[cur]!;
    const e = mesh.cellNeighborOffsets[cur + 1]!;

    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (closed[nb]) continue;
      if (!isOceanCell(state, nb)) continue;
      if (!getSharedVoronoiEdge(mesh, cur, nb)) continue;

      const dist = haversineMeters(
        mesh.cellLon[cur]!,
        mesh.cellLat[cur]!,
        mesh.cellLon[nb]!,
        mesh.cellLat[nb]!,
        meta.planetRadiusMeters,
      );
      const shelfDiscount = cells.elevationMeters[nb]! > -600 ? 0.85 : 1.0;
      const edgeKey = cur < nb ? `${cur}:${nb}` : `${nb}:${cur}`;
      const laneDiscount = existingSeaEdges.has(edgeKey) ? 0.3 : 1.0;

      const tentativeG = curG + dist * shelfDiscount * laneDiscount;
      if (tentativeG < gScore[nb]!) {
        cameFrom[nb] = cur;
        gScore[nb] = tentativeG;
        rawMeters[nb] = curM + dist;
        const h =
          haversineMeters(
            mesh.cellLon[nb]!,
            mesh.cellLat[nb]!,
            toSettlement.lon,
            toSettlement.lat,
            meta.planetRadiusMeters,
          ) * 0.24;
        open.push(nb, tentativeG + h);
      }
    }
  }

  return null;
}

function polylineLengthMeters(coords: Float32Array, radiusMeters: number): number {
  let sum = 0;
  for (let i = 0; i < coords.length - 2; i += 2) {
    sum += haversineMeters(
      coords[i]!,
      coords[i + 1]!,
      coords[i + 2]!,
      coords[i + 3]!,
      radiusMeters,
    );
  }
  return sum;
}

function shortestLandNetworkDistance(
  adj: Map<number, Array<{ to: number; dist: number }>>,
  fromId: number,
  toId: number,
): number {
  const distMap = new Map<number, number>([[fromId, 0]]);
  const heap = new MinHeap();
  heap.push(fromId, 0);

  while (heap.size > 0) {
    const top = heap.pop()!;
    if (top.id === toId) return top.key;
    if (top.key > (distMap.get(top.id) ?? Infinity) + 1e-3) continue;
    const links = adj.get(top.id);
    if (!links) continue;
    for (const link of links) {
      const next = top.key + link.dist;
      if (next < (distMap.get(link.to) ?? Infinity)) {
        distMap.set(link.to, next);
        heap.push(link.to, next);
      }
    }
  }
  return Infinity;
}

export function generateRoutes(state: WorldState): void {
  const { meta, mesh, settlements } = state;
  const routes: Route[] = state.routes.filter((r) => r.pinned);
  let nextRouteId = routes.reduce((m, r) => Math.max(m, r.id), 0) + 1;

  const riverThreshold =
    Math.min(26, Math.max(9.5, 13.5 * Math.pow(mesh.cellCount / 4000, -0.22))) * 1.5;

  const existingRoadEdges = new Set<string>();
  const existingSeaEdges = new Set<string>();
  const connectedPairs = new Set<string>();
  const landNetworkAdj = new Map<number, Array<{ to: number; dist: number }>>();

  const addLandAdj = (idA: number, idB: number, dist: number): void => {
    const listA = landNetworkAdj.get(idA) ?? [];
    listA.push({ to: idB, dist });
    landNetworkAdj.set(idA, listA);
    const listB = landNetworkAdj.get(idB) ?? [];
    listB.push({ to: idA, dist });
    landNetworkAdj.set(idB, listB);
  };

  for (const r of routes) {
    const low = Math.min(r.fromSettlementId, r.toSettlementId);
    const high = Math.max(r.fromSettlementId, r.toSettlementId);
    connectedPairs.add(r.medium === 'sea' ? `sea:${low}-${high}` : `${low}-${high}`);
    if (r.medium === 'land') {
      for (let i = 0; i < r.cellPath.length - 1; i++) {
        const u = r.cellPath[i]!;
        const v = r.cellPath[i + 1]!;
        existingRoadEdges.add(u < v ? `${u}:${v}` : `${v}:${u}`);
      }
      addLandAdj(
        r.fromSettlementId,
        r.toSettlementId,
        polylineLengthMeters(r.coordinates, meta.planetRadiusMeters),
      );
    } else if (r.medium === 'sea') {
      for (let i = 1; i < r.cellPath.length - 2; i++) {
        const u = r.cellPath[i]!;
        const v = r.cellPath[i + 1]!;
        existingSeaEdges.add(u < v ? `${u}:${v}` : `${v}:${u}`);
      }
    }
  }

  // 1. Land road network with strong valley/pass trunk bundling
  // Process capitals & provincial seats first so primary royal highways establish trunks
  const tierRank = (t: Settlement['administrativeTier']): number =>
    t === 'capital' ? 3 : t === 'provincial' ? 2 : t === 'municipal' ? 1 : 0;
  const orderedSettlements = [...settlements].sort(
    (a, b) => tierRank(b.administrativeTier) - tierRank(a.administrativeTier) || a.id - b.id,
  );

  for (const a of orderedSettlements) {
    const sorted = settlements
      .filter((b) => b.id !== a.id)
      .map((b) => ({
        b,
        dist: haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters),
      }))
      .sort((x, y) => x.dist - y.dist);

    const maxLinks =
      a.administrativeTier === 'capital' ? 4 : a.administrativeTier === 'provincial' ? 3 : 2;
    let built = 0;

    for (const { b } of sorted) {
      if (built >= maxLinks) break;
      const pairKey = a.id < b.id ? `${a.id}-${b.id}` : `${b.id}-${a.id}`;
      if (connectedPairs.has(pairKey)) {
        built++;
        continue;
      }

      const cellPath = findLandPath(state, a.cellId, b.cellId, existingRoadEdges, riverThreshold);
      if (!cellPath || cellPath.length < 2) continue;

      for (let i = 0; i < cellPath.length - 1; i++) {
        const u = cellPath[i]!;
        const v = cellPath[i + 1]!;
        existingRoadEdges.add(u < v ? `${u}:${v}` : `${v}:${u}`);
      }

      const isMajor =
        (a.administrativeTier === 'capital' || a.administrativeTier === 'provincial') &&
        (b.administrativeTier === 'capital' || b.administrativeTier === 'provincial');
      const surface: LandRouteSurface = isMajor
        ? 'paved-road'
        : a.administrativeTier !== 'none' && b.administrativeTier !== 'none'
          ? 'unpaved-road'
          : 'trail';

      const coords = buildSafeLandCoordinates(state, cellPath, a, b);
      const roadLen = polylineLengthMeters(coords, meta.planetRadiusMeters);
      addLandAdj(a.id, b.id, roadLen);

      const samePolity = a.polityId > 0 && a.polityId === b.polityId;
      routes.push({
        id: nextRouteId++,
        medium: 'land',
        surface,
        cellPath: Uint32Array.from(cellPath),
        coordinates: coords,
        fromSettlementId: a.id,
        toSettlementId: b.id,
        traffic: {
          trade: isMajor ? 0.85 : 0.4,
          administrative: samePolity && isMajor ? 0.9 : samePolity ? 0.35 : 0.05,
          pilgrimage: 0.25,
          military: isMajor ? 0.55 : 0.15,
        },
        pinned: false,
      });

      connectedPairs.add(pairKey);
      built++;
    }
  }

  // 2. Authentic Ocean A* Sea Lanes between harbor-capable coastal settlements
  const harbors = orderedSettlements.filter((s) => getAdjacentOceanCells(state, s.cellId).length > 0);
  let seaRouteCount = 0;
  const maxSeaRoutes = 10;

  for (let i = 0; i < harbors.length && seaRouteCount < maxSeaRoutes; i++) {
    const a = harbors[i]!;
    const candidates = harbors
      .filter((b) => b.id !== a.id)
      .map((b) => ({
        b,
        dist: haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters),
      }))
      .sort((x, y) => x.dist - y.dist);

    let portLinks = 0;
    const maxPortLinks = a.administrativeTier === 'capital' ? 2 : 1;

    for (const { b } of candidates) {
      if (portLinks >= maxPortLinks || seaRouteCount >= maxSeaRoutes) break;
      const seaKey = a.id < b.id ? `sea:${a.id}-${b.id}` : `sea:${b.id}-${a.id}`;
      if (connectedPairs.has(seaKey)) {
        portLinks++;
        continue;
      }

      const seaResult = findSeaPath(state, a, b, existingSeaEdges);
      if (!seaResult || seaResult.oceanPath.length === 0) continue;

      // Skip absurd maritime detours around an entire continent when a short overland road already connects them
      const landDist = shortestLandNetworkDistance(landNetworkAdj, a.id, b.id);
      if (Number.isFinite(landDist) && seaResult.lengthMeters > landDist * 4.0) {
        continue;
      }

      for (let k = 0; k < seaResult.oceanPath.length - 1; k++) {
        const u = seaResult.oceanPath[k]!;
        const v = seaResult.oceanPath[k + 1]!;
        existingSeaEdges.add(u < v ? `${u}:${v}` : `${v}:${u}`);
      }

      const seaCellPath = new Uint32Array(seaResult.oceanPath.length + 2);
      seaCellPath[0] = a.cellId;
      for (let k = 0; k < seaResult.oceanPath.length; k++) {
        seaCellPath[k + 1] = seaResult.oceanPath[k]!;
      }
      seaCellPath[seaCellPath.length - 1] = b.cellId;

      const coords = buildSafeSeaCoordinates(state, seaResult.oceanPath, a, b);

      routes.push({
        id: nextRouteId++,
        medium: 'sea',
        surface: null,
        cellPath: seaCellPath,
        coordinates: coords,
        fromSettlementId: a.id,
        toSettlementId: b.id,
        traffic: { trade: 0.85, administrative: 0.25, pilgrimage: 0.2, military: 0.25 },
        pinned: false,
      });

      connectedPairs.add(seaKey);
      portLinks++;
      seaRouteCount++;
    }
  }

  state.routes = routes;
}
