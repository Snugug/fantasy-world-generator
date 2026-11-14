import { haversineMeters, type LandRouteSurface, type Route, type WorldState } from '@fantasy-maps/core';

function findLandPath(
  state: WorldState,
  startCell: number,
  goalCell: number,
  existingRoadEdges: Set<string>,
): number[] | null {
  const { meta, mesh, cells } = state;
  const gScore = new Map<number, number>([[startCell, 0]]);
  const cameFrom = new Map<number, number>();
  const open: Array<{ cell: number; f: number }> = [{ cell: startCell, f: 0 }];
  const closed = new Set<number>();

  const goalLon = mesh.cellLon[goalCell]!;
  const goalLat = mesh.cellLat[goalCell]!;

  while (open.length > 0) {
    let bestIdx = 0;
    for (let i = 1; i < open.length; i++) {
      if (open[i]!.f < open[bestIdx]!.f) bestIdx = i;
    }
    const current = open[bestIdx]!;
    open[bestIdx] = open[open.length - 1]!;
    open.pop();

    if (current.cell === goalCell) {
      const path = [goalCell];
      let cur = goalCell;
      while (cameFrom.has(cur)) {
        cur = cameFrom.get(cur)!;
        path.push(cur);
      }
      path.reverse();
      return path;
    }

    if (closed.has(current.cell)) continue;
    closed.add(current.cell);

    const curG = gScore.get(current.cell)!;
    const s = mesh.cellNeighborOffsets[current.cell]!;
    const e = mesh.cellNeighborOffsets[current.cell + 1]!;

    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (closed.has(nb)) continue;
      if (cells.elevationMeters[nb]! < 0 || cells.waterbodyId[nb]! >= 0) continue;

      const dist = haversineMeters(
        mesh.cellLon[current.cell]!,
        mesh.cellLat[current.cell]!,
        mesh.cellLon[nb]!,
        mesh.cellLat[nb]!,
        meta.planetRadiusMeters,
      );
      const slope = Math.abs(cells.elevationMeters[nb]! - cells.elevationMeters[current.cell]!) / Math.max(100, dist);
      const riverPenalty = cells.runoffFlux[nb]! > 15 ? 1.55 : 1.0;
      const borderPenalty = cells.polityId[nb] !== cells.polityId[current.cell] ? 1.25 : 1.0;
      const edgeKey = current.cell < nb ? `${current.cell}:${nb}` : `${nb}:${current.cell}`;
      const trunkDiscount = existingRoadEdges.has(edgeKey) ? 0.38 : 1.0;

      const tentativeG = curG + dist * (1 + slope * 18) * riverPenalty * borderPenalty * trunkDiscount;
      if (tentativeG < (gScore.get(nb) ?? 1e15)) {
        cameFrom.set(nb, current.cell);
        gScore.set(nb, tentativeG);
        const h = haversineMeters(mesh.cellLon[nb]!, mesh.cellLat[nb]!, goalLon, goalLat, meta.planetRadiusMeters) * 0.35;
        open.push({ cell: nb, f: tentativeG + h });
      }
    }
  }

  return null;
}

export function generateRoutes(state: WorldState): void {
  const { meta, mesh, settlements } = state;
  const routes: Route[] = state.routes.filter((r) => r.pinned);
  let nextRouteId = routes.reduce((m, r) => Math.max(m, r.id), 0) + 1;

  const existingRoadEdges = new Set<string>();
  const connectedPairs = new Set<string>();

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
    }
  }

  // Connect each settlement to its 2 nearest reachable neighbors + capitals to provincial seats
  for (const a of settlements) {
    const sorted = settlements
      .filter((b) => b.id !== a.id)
      .map((b) => ({
        b,
        dist: haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters),
      }))
      .sort((x, y) => x.dist - y.dist);

    const maxLinks = a.administrativeTier === 'capital' ? 4 : a.administrativeTier === 'provincial' ? 3 : 2;
    let built = 0;

    for (const { b } of sorted) {
      if (built >= maxLinks) break;
      const pairKey = a.id < b.id ? `${a.id}-${b.id}` : `${b.id}-${a.id}`;
      if (connectedPairs.has(pairKey)) {
        built++;
        continue;
      }

      const cellPath = findLandPath(state, a.cellId, b.cellId, existingRoadEdges);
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

      const coords = new Float32Array(cellPath.length * 2);
      for (let i = 0; i < cellPath.length; i++) {
        const cid = cellPath[i]!;
        coords[i * 2] = mesh.cellLon[cid]!;
        coords[i * 2 + 1] = mesh.cellLat[cid]!;
      }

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

  // Add coastal sea routes between harbor-capable coastal settlements
  const coastal = settlements.filter((s) => {
    const start = mesh.cellNeighborOffsets[s.cellId]!;
    const end = mesh.cellNeighborOffsets[s.cellId + 1]!;
    for (let i = start; i < end; i++) {
      if (state.cells.waterbodyId[mesh.cellNeighborIds[i]!] === 0) return true;
    }
    return false;
  });

  for (let i = 0; i < coastal.length && i < 8; i++) {
    const a = coastal[i]!;
    const b = coastal[(i + 1) % coastal.length]!;
    if (!b || a.id === b.id) continue;
    const pairKey = a.id < b.id ? `sea:${a.id}-${b.id}` : `sea:${b.id}-${a.id}`;
    if (connectedPairs.has(pairKey)) continue;
    connectedPairs.add(pairKey);

    const midLon = (a.lon + b.lon) * 0.5;
    const midLat = (a.lat + b.lat) * 0.5;
    routes.push({
      id: nextRouteId++,
      medium: 'sea',
      surface: null,
      cellPath: new Uint32Array([a.cellId, b.cellId]),
      coordinates: Float32Array.from([a.lon, a.lat, midLon, midLat, b.lon, b.lat]),
      fromSettlementId: a.id,
      toSettlementId: b.id,
      traffic: { trade: 0.8, administrative: 0.2, pilgrimage: 0.2, military: 0.25 },
      pinned: false,
    });
  }

  state.routes = routes;
}
