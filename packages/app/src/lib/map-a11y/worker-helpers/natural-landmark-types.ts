// Shared types, min-heap, naming PRNG, and ownership helpers for natural landmark extraction.
import {
  createPrng,
  deriveSeed,
  haversineMeters,
  type Biome,
  type GeoBounds,
  type WorldState,
} from '@fantasy-maps/core';
import { generateMarkovWordForWorld } from '@fantasy-maps/worldgen';

export const FOREST_BIOMES = new Set<Biome>([
  'boreal-forest',
  'temperate-rainforest',
  'temperate-deciduous-forest',
  'tropical-seasonal-forest',
  'tropical-rainforest',
]);

export interface SacredCandidate {
  id: string;
  kind: 'lake' | 'peak' | 'forest' | 'volcano';
  lon: number;
  lat: number;
  primaryCellId: number;
  cellIds: readonly number[];
  elevationMeters: number;
  areaKm2: number;
  isActiveVolcano?: boolean;
  ref: { sacredReligionId?: number; sacredReligionIds?: number[]; prominence: number } | null;
  volcanoId?: number;
}

export interface DeferredForest {
  id: string;
  centerCell: number;
  tract: number[];
  word: string;
  biome: Biome;
  meanElev: number;
  pid: number;
  polityIds?: number[];
  provId: number;
  muniId: number;
  outlines: number[][];
  bounds: GeoBounds | undefined;
  areaKm2: number;
  prominence: number;
  sacredReligionId?: number;
  sacredReligionIds?: number[];
}

/** Min-heap helper for fast multi-source geodesic/topographic Voronoi subdivision inside large forests. */
export function pushHeap(
  heap: Array<{ cell: number; seedIdx: number; cost: number }>,
  item: { cell: number; seedIdx: number; cost: number },
): void {
  heap.push(item);
  let i = heap.length - 1;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (heap[p]!.cost <= heap[i]!.cost) break;
    const tmp = heap[p]!;
    heap[p] = heap[i]!;
    heap[i] = tmp;
    i = p;
  }
}

export function popHeap(
  heap: Array<{ cell: number; seedIdx: number; cost: number }>,
): { cell: number; seedIdx: number; cost: number } | undefined {
  const top = heap[0];
  const last = heap.pop();
  if (heap.length > 0 && last) {
    heap[0] = last;
    let i = 0;
    const n = heap.length;
    while (true) {
      let best = i;
      const l = i * 2 + 1;
      const r = l + 1;
      if (l < n && heap[l]!.cost < heap[best]!.cost) best = l;
      if (r < n && heap[r]!.cost < heap[best]!.cost) best = r;
      if (best === i) break;
      const tmp = heap[i]!;
      heap[i] = heap[best]!;
      heap[best] = tmp;
      i = best;
    }
  }
  return top;
}

export function createNaturalLandmarkContext(state: WorldState) {
  const { mesh, cells, meta } = state;
  const rng = createPrng(deriveSeed(meta.worldSeed, 'natural-landmarks'));
  const cultureById = new Map((state.cultures ?? []).map((c) => [c.id, c]));
  const namebaseById = new Map((state.namebases ?? []).map((nb) => [nb.id, nb]));
  const defaultNamebase = (state.namebases ?? [])[0];
  const livingSettlements = (state.settlements ?? []).filter((s) => s.cultureId > 0);
  const settlementById = new Map((state.settlements ?? []).map((s) => [s.id, s]));
  const hasNeighbors = Boolean(mesh.cellNeighborOffsets && mesh.cellNeighborIds);
  const occupiedPointCells = new Set<number>();
  for (const s of state.settlements ?? []) occupiedPointCells.add(s.cellId);
  for (const rs of state.ruralSites ?? []) occupiedPointCells.add(rs.cellId);
  for (const v of state.volcanoes ?? []) occupiedPointCells.add(v.cellId);
  const nearOccupiedCells = new Set<number>();
  if (hasNeighbors) {
    for (const oc of occupiedPointCells) {
      if (oc < 0 || oc >= mesh.cellCount) continue;
      const s = mesh.cellNeighborOffsets[oc]!;
      const e = mesh.cellNeighborOffsets[oc + 1]!;
      for (let i = s; i < e; i++) nearOccupiedCells.add(mesh.cellNeighborIds[i]!);
    }
  }

  const minLon = meta.bounds?.minLon ?? -180;
  const maxLon = meta.bounds?.maxLon ?? 180;
  const minLat = meta.bounds?.minLat ?? -90;
  const maxLat = meta.bounds?.maxLat ?? 90;
  const midLon = (minLon + maxLon) * 0.5;
  const midLat = (minLat + maxLat) * 0.5;
  const planetR = meta.planetRadiusMeters ?? 6_371_000;
  const widthKm = Math.max(10, haversineMeters(minLon, midLat, maxLon, midLat, planetR) / 1000);
  const heightKm = Math.max(10, haversineMeters(midLon, minLat, midLon, maxLat, planetR) / 1000);
  const avgCellAreaKm2 = Math.max(10, (widthKm * heightKm) / Math.max(1, mesh.cellCount));
  const approxCellSpacingKm = Math.sqrt(avgCellAreaKm2);
  const minForestCells = Math.max(2, Math.round(450 / avgCellAreaKm2));
  const targetForestCells = Math.max(3, Math.round(5_500 / avgCellAreaKm2));
  const maxForestCells = Math.max(6, Math.round(9_500 / avgCellAreaKm2));

  const usedWords = new Set<string>();
  const usedNames = new Set<string>((state.volcanoes ?? []).map((v) => v.name));

  const prioritizeCandidate = (
    candidates: readonly string[],
    weights?: readonly number[],
  ): string[] => {
    if (candidates.length <= 1) return [...candidates];
    let idx = 0;
    if (weights && weights.length === candidates.length) {
      let total = 0;
      for (const w of weights) total += w;
      let r = rng.next() * total;
      for (let i = 0; i < weights.length; i++) {
        r -= weights[i]!;
        if (r <= 0) {
          idx = i;
          break;
        }
      }
    } else {
      idx = Math.floor(rng.next() * candidates.length);
    }
    return [candidates[idx]!, ...candidates.filter((_, i) => i !== idx)];
  };

  const pickWord = (cellId: number, fallbackLon?: number, fallbackLat?: number): string => {
    let cid = cellId >= 0 && cellId < mesh.cellCount ? (cells.cultureId[cellId] ?? 0) : 0;
    if (cid <= 0 && livingSettlements.length > 0) {
      const qLon =
        fallbackLon ?? (cellId >= 0 && cellId < mesh.cellCount ? mesh.cellLon[cellId]! : midLon);
      const qLat =
        fallbackLat ?? (cellId >= 0 && cellId < mesh.cellCount ? mesh.cellLat[cellId]! : midLat);
      let bestD = Infinity;
      for (const s of livingSettlements) {
        const d = (s.lon - qLon) ** 2 + (s.lat - qLat) ** 2;
        if (d < bestD) {
          bestD = d;
          cid = s.cultureId;
        }
      }
    }
    const nbId = cultureById.get(cid)?.namebaseId;
    const nb = (nbId ? namebaseById.get(nbId) : undefined) ?? defaultNamebase;
    if (!nb) return `Land${usedWords.size + 1}`;
    return generateMarkovWordForWorld(state, nb, rng, usedWords);
  };

  const makeUniqueName = (candidates: string[]): string => {
    for (const c of candidates) {
      if (!usedNames.has(c)) {
        usedNames.add(c);
        return c;
      }
    }
    const base = candidates[0]!;
    let idx = 2;
    while (usedNames.has(`${base} ${idx}`)) idx++;
    const resolved = `${base} ${idx}`;
    usedNames.add(resolved);
    return resolved;
  };

  const majorityPositive = (vals: number[]): number => {
    const counts = new Map<number, number>();
    let best = 0;
    let bestCount = 0;
    for (const v of vals) {
      if (v <= 0) continue;
      const next = (counts.get(v) ?? 0) + 1;
      counts.set(v, next);
      if (next > bestCount) {
        bestCount = next;
        best = v;
      }
    }
    return best;
  };

  const majorityOwner = (vals: number[]): number => {
    const counts = new Map<number, number>();
    for (const v of vals) counts.set(v, (counts.get(v) ?? 0) + 1);
    let best = 0;
    let bestCount = -1;
    for (const [id, cnt] of counts) {
      if (cnt > bestCount || (cnt === bestCount && id > 0 && (best === 0 || id < best))) {
        best = id;
        bestCount = cnt;
      }
    }
    return best;
  };

  const overlappingPolities = (vals: number[]): number[] => {
    const counts = new Map<number, number>();
    for (const v of vals) {
      if (v > 0) counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    const minCells = Math.max(1, Math.ceil(vals.length * 0.15));
    return Array.from(counts.entries())
      .filter(([, cnt]) => cnt >= minCells)
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .map(([id]) => id);
  };

  return {
    rng,
    settlementById,
    hasNeighbors,
    occupiedPointCells,
    nearOccupiedCells,
    minLon,
    maxLon,
    minLat,
    maxLat,
    planetR,
    widthKm,
    avgCellAreaKm2,
    approxCellSpacingKm,
    minForestCells,
    targetForestCells,
    maxForestCells,
    prioritizeCandidate,
    pickWord,
    makeUniqueName,
    majorityPositive,
    majorityOwner,
    overlappingPolities,
  };
}

export type NaturalLandmarkContext = ReturnType<typeof createNaturalLandmarkContext>;
