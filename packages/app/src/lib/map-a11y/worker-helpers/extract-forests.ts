// Physical-geography forest tract segmentation and geodesic/topographic Voronoi subdivision.
import { BIOMES, haversineMeters, type WorldState } from '@fantasy-maps/core';
import {
  computeRingsAreaKm2,
  computeRingsBounds,
  extractCellsBoundaryRings,
} from './boundary-rings.js';
import { buildMajorRiverForestBankIndex } from './forest-river-bank.js';
import {
  type DeferredForest,
  type NaturalLandmarkContext,
  popHeap,
  pushHeap,
  type SacredCandidate,
} from './natural-landmark-types.js';

export function extractForestTracts(
  state: WorldState,
  ctx: NaturalLandmarkContext,
  sacredCandidates: SacredCandidate[],
): DeferredForest[] {
  const { mesh, cells, meta } = state;
  const pendingForests: DeferredForest[] = [];
  if (!ctx.hasNeighbors || mesh.cellCount <= 0) return pendingForests;

  const cellCount = mesh.cellCount;
  const { isForestCell, majorRivers, bankRiverId, bankSide, namedRiverIdx } =
    buildMajorRiverForestBankIndex(state, ctx);

  const crossesMajorRiver = (u: number, v: number): boolean => {
    const ru = bankRiverId[u]!;
    return ru !== 0 && ru === bankRiverId[v]! && bankSide[u] !== bankSide[v];
  };

  const reliefTier = (c: number): number => ((cells.elevationMeters[c] ?? 0) >= 550 ? 1 : 0);
  const visited = new Uint8Array(cellCount);
  const rawComponents: number[][] = [];

  for (let c = 0; c < cellCount; c++) {
    if (visited[c] || !isForestCell[c]) continue;

    const bId = cells.biomeId[c]!;
    const rTier = reliefTier(c);

    const comp: number[] = [c];
    visited[c] = 1;
    for (let head = 0; head < comp.length; head++) {
      const cur = comp[head]!;
      const s = mesh.cellNeighborOffsets[cur]!;
      const e = mesh.cellNeighborOffsets[cur + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (visited[nb]) continue;
        if ((cells.elevationMeters[nb] ?? -1) < 0 || (cells.waterbodyId[nb] ?? -1) !== -1) continue;
        if (cells.biomeId[nb] !== bId) continue;
        if (reliefTier(nb) !== rTier) continue;
        if (crossesMajorRiver(cur, nb)) continue;
        visited[nb] = 1;
        comp.push(nb);
      }
    }
    if (comp.length >= ctx.minForestCells) {
      rawComponents.push(comp);
    }
  }

  const finalTracts: number[][] = [];
  for (const comp of rawComponents) {
    if (comp.length <= ctx.maxForestCells) {
      finalTracts.push(comp);
      continue;
    }

    const compSet = new Set(comp);
    const k = Math.max(2, Math.round(comp.length / ctx.targetForestCells));
    const seeds: number[] = [comp[Math.floor(ctx.rng.next() * comp.length)]!];
    while (seeds.length < k) {
      let bestCell = -1;
      let bestMinD2 = -1;
      for (const c of comp) {
        let minD2 = Infinity;
        const cx = mesh.cellLon[c]!;
        const cy = mesh.cellLat[c]!;
        for (const sd of seeds) {
          const d2 = (cx - mesh.cellLon[sd]!) ** 2 + (cy - mesh.cellLat[sd]!) ** 2;
          if (d2 < minD2) minD2 = d2;
        }
        if (minD2 > bestMinD2) {
          bestMinD2 = minD2;
          bestCell = c;
        }
      }
      if (bestCell < 0 || seeds.includes(bestCell)) break;
      seeds.push(bestCell);
    }

    const seedWeights = seeds.map(() => 0.72 + ctx.rng.next() * 0.65);
    const assigned = new Map<number, number>();
    const bestCost = new Map<number, number>();
    const heap: Array<{ cell: number; seedIdx: number; cost: number }> = [];
    for (let si = 0; si < seeds.length; si++) {
      const sc = seeds[si]!;
      bestCost.set(sc, 0);
      pushHeap(heap, { cell: sc, seedIdx: si, cost: 0 });
    }

    while (heap.length > 0) {
      const cur = popHeap(heap)!;
      if (assigned.has(cur.cell)) continue;
      assigned.set(cur.cell, cur.seedIdx);

      const u = cur.cell;
      const uLon = mesh.cellLon[u]!;
      const uLat = mesh.cellLat[u]!;
      const uElev = cells.elevationMeters[u] ?? 0;
      const s = mesh.cellNeighborOffsets[u]!;
      const e = mesh.cellNeighborOffsets[u + 1]!;
      for (let i = s; i < e; i++) {
        const v = mesh.cellNeighborIds[i]!;
        if (!compSet.has(v) || assigned.has(v)) continue;
        const distKm = Math.max(
          ctx.approxCellSpacingKm * 0.3,
          haversineMeters(uLon, uLat, mesh.cellLon[v]!, mesh.cellLat[v]!, ctx.planetR) / 1000,
        );
        const elevPenalty = 1 + 2.5 * (Math.abs(uElev - (cells.elevationMeters[v] ?? 0)) / 250);
        const nextCost = cur.cost + distKm * elevPenalty * seedWeights[cur.seedIdx]!;
        if (nextCost < (bestCost.get(v) ?? Infinity)) {
          bestCost.set(v, nextCost);
          pushHeap(heap, { cell: v, seedIdx: cur.seedIdx, cost: nextCost });
        }
      }
    }

    const buckets = Array.from({ length: seeds.length }, () => [] as number[]);
    for (const c of comp) {
      const idx = assigned.get(c) ?? 0;
      buckets[idx]!.push(c);
    }

    const activeIds = new Set<number>(
      buckets.map((_, i) => i).filter((i) => buckets[i]!.length > 0),
    );
    let mergedAny = true;
    while (mergedAny && activeIds.size > 1) {
      mergedAny = false;
      for (const tid of Array.from(activeIds)) {
        if (!activeIds.has(tid) || buckets[tid]!.length >= ctx.minForestCells) continue;
        const borderCounts = new Map<number, number>();
        for (const u of buckets[tid]!) {
          const s = mesh.cellNeighborOffsets[u]!;
          const e = mesh.cellNeighborOffsets[u + 1]!;
          for (let i = s; i < e; i++) {
            const nb = mesh.cellNeighborIds[i]!;
            const nbTid = assigned.get(nb);
            if (nbTid !== undefined && nbTid !== tid && activeIds.has(nbTid)) {
              borderCounts.set(nbTid, (borderCounts.get(nbTid) ?? 0) + 1);
            }
          }
        }
        let bestTarget = -1;
        let bestEdges = -1;
        for (const [candTid, cnt] of borderCounts) {
          if (cnt > bestEdges) {
            bestEdges = cnt;
            bestTarget = candTid;
          }
        }
        if (bestTarget >= 0) {
          for (const c of buckets[tid]!) {
            assigned.set(c, bestTarget);
            buckets[bestTarget]!.push(c);
          }
          buckets[tid] = [];
          activeIds.delete(tid);
          mergedAny = true;
        }
      }
    }

    for (const tid of activeIds) {
      if (buckets[tid]!.length >= ctx.minForestCells) {
        finalTracts.push(buckets[tid]!);
      }
    }
  }

  const usedRiverPrefixes = new Set<string>();
  for (const tract of finalTracts) {
    let sumLon = 0;
    let sumLat = 0;
    let sumElev = 0;
    for (const c of tract) {
      sumLon += mesh.cellLon[c]!;
      sumLat += mesh.cellLat[c]!;
      sumElev += cells.elevationMeters[c] ?? 0;
    }
    const meanLon = sumLon / tract.length;
    const meanLat = sumLat / tract.length;
    const meanElev = sumElev / tract.length;

    let bestOpen: { c: number; d: number } | null = null;
    let bestUnoccupied: { c: number; d: number } | null = null;
    let bestAny: { c: number; d: number } | null = null;
    for (const c of tract) {
      const d = (mesh.cellLon[c]! - meanLon) ** 2 + (mesh.cellLat[c]! - meanLat) ** 2;
      if (!bestAny || d < bestAny.d) bestAny = { c, d };
      if (!ctx.occupiedPointCells.has(c)) {
        if (!bestUnoccupied || d < bestUnoccupied.d) bestUnoccupied = { c, d };
        if (!ctx.nearOccupiedCells.has(c) && (!bestOpen || d < bestOpen.d)) bestOpen = { c, d };
      }
    }
    const centerCell = (bestOpen ?? bestUnoccupied ?? bestAny)?.c ?? tract[0]!;
    const biome = BIOMES[cells.biomeId[centerCell]!] ?? 'temperate-deciduous-forest';

    let riverStem: string | null = null;
    const riverCounts = new Map<string, number>();
    for (const c of tract) {
      const rIdx = namedRiverIdx[c]!;
      if (rIdx >= 0) {
        const rn = majorRivers[rIdx]!.name;
        if (rn) riverCounts.set(rn, (riverCounts.get(rn) ?? 0) + 1);
      }
    }
    if (riverCounts.size > 0) {
      const bestRiver = Array.from(riverCounts.entries()).sort((a, b) => b[1] - a[1])[0]![0];
      const stem = bestRiver.replace(/\s+(River|Brook|Creek|Stream)$/i, '').trim();
      if (stem.length >= 3 && !usedRiverPrefixes.has(stem)) {
        usedRiverPrefixes.add(stem);
        riverStem = stem;
      }
    }

    const word = riverStem ?? ctx.pickWord(centerCell, meanLon, meanLat);
    const tractPolityVals = tract.map((c) => cells.polityId[c] ?? 0);
    const pid = ctx.majorityOwner(tractPolityVals);
    const polityIds = ctx.overlappingPolities(tractPolityVals);
    const ownerCells = pid > 0 ? tract.filter((c) => (cells.polityId[c] ?? 0) === pid) : [];
    const provId = pid > 0 ? ctx.majorityPositive(ownerCells.map((c) => cells.provinceId[c] ?? 0)) : 0;
    const muniId =
      pid > 0 ? ctx.majorityPositive(ownerCells.map((c) => cells.municipalityId?.[c] ?? 0)) : 0;
    const outlines = extractCellsBoundaryRings(mesh, tract, meta.bounds);
    const bounds = computeRingsBounds(outlines);
    const measuredArea = outlines.length > 0 ? computeRingsAreaKm2(outlines, ctx.planetR) : 0;
    const areaKm2 =
      measuredArea > 0
        ? Math.max(1, Math.round(measuredArea))
        : Math.round(tract.length * ctx.avgCellAreaKm2);

    const deferred: DeferredForest = {
      id: `forest:${centerCell}`,
      centerCell,
      tract,
      word,
      biome,
      meanElev,
      pid,
      ...(polityIds.length > 0 ? { polityIds } : {}),
      provId,
      muniId,
      outlines,
      bounds,
      areaKm2,
      prominence: tract.length * 40,
    };
    pendingForests.push(deferred);
    sacredCandidates.push({
      id: deferred.id,
      kind: 'forest',
      lon: mesh.cellLon[centerCell]!,
      lat: mesh.cellLat[centerCell]!,
      primaryCellId: centerCell,
      cellIds: tract,
      elevationMeters: Math.round(meanElev),
      areaKm2,
      ref: deferred,
    });
  }

  return pendingForests;
}
