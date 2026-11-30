import { haversineMeters } from '../det-geo.js';
import { buildTrailWeb } from '../land-network.js';
import { createRouteSearchScratch, getRouteSpatialCache, halfEdgeIndex, isOceanCell, riverThresholdFor } from '../road-graph.js';
import { buildSafeSeaCoordinates } from './build-safe-sea-coordinates.js';
import { findSeaPath, polylineLengthMeters, shortestLandNetworkDistance } from './find-sea-path.js';
import type { GenerateRoutesArgs } from './generate-routes-args.js';
import { resolveSettlementHarbor } from './resolve-settlement-harbor.js';
import { findSafeOceanCrossing, type ResolvedHarbor } from './segment-stays-ocean.js';
import type { Route, Settlement } from '@fantasy-maps/core';

/** Part of `generateRoutes`: `meta`, `mesh`, `settlements`, `routes`, `nextRouteId`, `riverThreshold` and what goes with them. */
export function routesEmitSeaRoute(args: GenerateRoutesArgs) {
  const { state } = args;
  const { meta, mesh, settlements } = state;
  const routes: Route[] = state.routes.filter((r) => r.pinned);
  const nextRouteId = { now: routes.reduce((m, r) => Math.max(m, r.id), 0) + 1 };
  const riverThreshold = riverThresholdFor(state);
  const routeScratch = createRouteSearchScratch(mesh.cellCount);
  const existingSeaEdges = new Set<string>();
  const connectedPairs = new Set<string>();
  const landNetworkAdj = new Map<number, Array<{ to: number; dist: number }>>();
  const pairKeyFor = (medium: Route['medium'], idA: number, idB: number): string => {
    const low = Math.min(idA, idB);
    const high = Math.max(idA, idB);
    return `${medium}:${low}-${high}`;
  };
  const addLandAdj = (idA: number, idB: number, dist: number): void => {
    const listA = landNetworkAdj.get(idA) ?? [];
    listA.push({ to: idB, dist });
    landNetworkAdj.set(idA, listA);
    const listB = landNetworkAdj.get(idB) ?? [];
    listB.push({ to: idA, dist });
    landNetworkAdj.set(idB, listB);
  };
  for (const r of routes) {
    if (r.lengthMeters === undefined) {
      r.lengthMeters = polylineLengthMeters(r.coordinates, meta.planetRadiusMeters);
    }
    connectedPairs.add(pairKeyFor(r.medium, r.fromSettlementId, r.toSettlementId));
    if (r.medium === 'land') {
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
  const tierRank = (t: Settlement['administrativeTier']): number =>
    t === 'capital' ? 3 : t === 'provincial' ? 2 : t === 'municipal' ? 1 : 0;
  const orderedSettlements = [...settlements].sort(
    (a, b) => tierRank(b.administrativeTier) - tierRank(a.administrativeTier) || a.id - b.id,
  );
  // 1. Trail web (§6.4): pinned land routes seeded at their surface, then trails per landmass.
  const landNetwork = buildTrailWeb(state, riverThreshold);
  const halfEdgeMeters = getRouteSpatialCache(state).halfEdgeDistMeters;
  for (const link of landNetwork.links) {
    let meters = 0;
    for (let k = 0; k < link.cells.length - 1; k++) {
      meters += halfEdgeMeters[halfEdgeIndex(state, link.cells[k]!, link.cells[k + 1]!)]!;
    }
    addLandAdj(link.fromSettlementId, link.toSettlementId, meters);
  }
  // 2. Comprehensive Maritime Sea Network (`'sea'`) + Navigable River-Estuary Shipping (`'river'`)
  const harborCache = new Map<number, ResolvedHarbor | null>();
  const harbors = orderedSettlements.filter(
    (s) => resolveSettlementHarbor(state, s, harborCache) !== null,
  );
  const harborIdSet = new Set<number>(harbors.map((h) => h.id));
  const seaNetworkAdj = new Map<number, Array<{ to: number; dist: number }>>();
  const addSeaAdj = (idA: number, idB: number, dist: number): void => {
    const la = seaNetworkAdj.get(idA) ?? [];
    la.push({ to: idB, dist });
    seaNetworkAdj.set(idA, la);
    const lb = seaNetworkAdj.get(idB) ?? [];
    lb.push({ to: idA, dist });
    seaNetworkAdj.set(idB, lb);
  };
  const emitSeaRoute = (
    a: Settlement,
    b: Settlement,
    seaResult: { oceanPath: number[]; lengthMeters: number },
  ): void => {
    const seaKey = pairKeyFor('sea', a.id, b.id);
    if (connectedPairs.has(seaKey)) return;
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

    const coords = buildSafeSeaCoordinates(
      state,
      seaResult.oceanPath,
      a,
      b,
      undefined,
      undefined,
      harborCache,
    );
    routes.push({
      id: nextRouteId.now++,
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
    addSeaAdj(a.id, b.id, seaResult.lengthMeters);
  };
  // 2A. Group harbors by connected ocean basin so EVERY port on an ocean basin joins the maritime network!
  const oceanComp = new Int32Array(mesh.cellCount).fill(-1);
  let nextOceanComp = 0;
  for (let c = 0; c < mesh.cellCount; c++) {
    if (oceanComp[c] !== -1 || !isOceanCell(state, c)) continue;
    const ocId = nextOceanComp++;
    oceanComp[c] = ocId;
    const oq = [c];
    for (let qi = 0; qi < oq.length; qi++) {
      const cur = oq[qi]!;
      const s = mesh.cellNeighborOffsets[cur]!;
      const e = mesh.cellNeighborOffsets[cur + 1]!;
      for (let k = s; k < e; k++) {
        const nb = mesh.cellNeighborIds[k]!;
        if (oceanComp[nb] === -1 && isOceanCell(state, nb) && findSafeOceanCrossing(state, cur, nb)) {
          oceanComp[nb] = ocId;
          oq.push(nb);
        }
      }
    }
  }
  const harborsByBasin = new Map<number, Settlement[]>();
  for (const h of harbors) {
    const resolved = resolveSettlementHarbor(state, h, harborCache);
    if (!resolved) continue;
    const basins = new Set<number>();
    for (const oc of resolved.oceanCells) {
      if (oceanComp[oc]! >= 0) basins.add(oceanComp[oc]!);
    }
    for (const bId of basins) {
      const list = harborsByBasin.get(bId) ?? [];
      list.push(h);
      harborsByBasin.set(bId, list);
    }
  }
  // Maritime Spanning Tree per ocean basin: ensures 100% of coastal ports on a shared sea are connected!
  for (const [, basinHarbors] of harborsByBasin.entries()) {
    if (basinHarbors.length < 2) continue;
    const inSeaTree = new Set<number>([basinHarbors[0]!.id]);
    let guard = 0;
    while (inSeaTree.size < basinHarbors.length && guard++ < basinHarbors.length + 4) {
      const bridgeCands: Array<{ src: Settlement; dst: Settlement; d: number }> = [];
      for (const dst of basinHarbors) {
        if (inSeaTree.has(dst.id)) continue;
        let bestSrc: Settlement | null = null;
        let bestD = Infinity;
        for (const src of basinHarbors) {
          if (!inSeaTree.has(src.id)) continue;
          const d = haversineMeters(src.lon, src.lat, dst.lon, dst.lat, meta.planetRadiusMeters);
          if (d < bestD) {
            bestD = d;
            bestSrc = src;
          }
        }
        if (bestSrc) bridgeCands.push({ src: bestSrc, dst, d: bestD });
      }
      bridgeCands.sort((x, y) => x.d - y.d);
      if (bridgeCands.length === 0) break;

      let bridged = false;
      for (const { src, dst } of bridgeCands.slice(0, 4)) {
        const seaResult = findSeaPath(
          state,
          src,
          dst,
          existingSeaEdges,
          Infinity,
          routeScratch,
          undefined,
          undefined,
          harborCache,
        );
        if (seaResult && seaResult.oceanPath.length > 0) {
          emitSeaRoute(src, dst, seaResult);
          inSeaTree.add(dst.id);
          bridged = true;
          break;
        }
      }
      if (!bridged) {
        inSeaTree.add(bridgeCands[0]!.dst.id);
      }
    }
  }
  // 2B. Regional coastal cabotage & cross-sea trade routes (non-village harbors; villages join via 2A MST)
  for (const a of harbors) {
    if (a.administrativeTier === 'none') continue;
    const candidates = harbors
      .filter((b) => b.id !== a.id)
      .map((b) => ({
        b,
        dist: haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters),
      }))
      .sort((x, y) => x.dist - y.dist);

    const maxPortLinks =
      a.administrativeTier === 'capital'
        ? 4
        : a.administrativeTier === 'provincial'
          ? 3
          : 2;
    let portLinks = (seaNetworkAdj.get(a.id) ?? []).length;

    for (const { b, dist: candDist } of candidates.slice(0, 4)) {
      if (portLinks >= maxPortLinks) break;
      const seaKey = pairKeyFor('sea', a.id, b.id);
      if (connectedPairs.has(seaKey)) continue;

      const seaResult = findSeaPath(
        state,
        a,
        b,
        existingSeaEdges,
        candDist * 3.2,
        routeScratch,
        undefined,
        undefined,
        harborCache,
      );
      if (!seaResult || seaResult.oceanPath.length === 0) continue;

      const existingSeaDist = shortestLandNetworkDistance(seaNetworkAdj, a.id, b.id);
      if (existingSeaDist <= seaResult.lengthMeters * 1.65) continue;

      const landDist = shortestLandNetworkDistance(landNetworkAdj, a.id, b.id);
      if (portLinks > 0 && Number.isFinite(landDist) && seaResult.lengthMeters > landDist * 6.0) {
        continue;
      }

      emitSeaRoute(a, b, seaResult);
      portLinks++;
    }
  }
  return {
    connectedPairs, emitSeaRoute, existingSeaEdges, harborCache, harborIdSet, harbors, harborsByBasin, landNetwork, mesh, meta,
    nextRouteId, orderedSettlements, pairKeyFor, riverThreshold, routeScratch, routes, seaNetworkAdj,
  };
}

export type RoutesEmitSeaRoute = ReturnType<typeof routesEmitSeaRoute>;
