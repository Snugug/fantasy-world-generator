import { generateCultures, isCellTooClose, scoreCellHabitability } from '../cultures.js';
import { resolveCultureLanguageNamebase } from '../languages.js';
import { MinHeap } from '../min-heap.js';
import { cloneBuiltInNamebases } from '../namebases.js';
import { generateBurgName, generatePolityName } from '../naming.js';
import { findNearestCell } from '../voronoi-geom.js';
import { createStubSettlement } from './create-stub-settlement.js';
import type { GenerateSettlementsAndPolitiesArgs } from './generate-settlements-and-polities-args.js';
import { computeAutoSettlementCount, isCoastalLandCell, PALETTE, REGIMES, resolveSettlementAnchor } from './resolve-settlement-anchor.js';
import {
  createPrng,
  deriveSeed,
  haversineMeters,
  isLivingCulture,
  type Namebase,
  PIN_POLITY,
  type Polity,
  type Settlement,
} from '@fantasy-maps/core';

/** Part of `generateSettlementsAndPolities`: `meta`, `mesh`, `cells`, `rng`, `toponymRng`, `n` and what goes with them. */
export function settlementsAndPolitiesTryPlaceCapital(args: GenerateSettlementsAndPolitiesArgs) {
  const { state } = args;
  if (state.namebases.length === 0) {
    state.namebases = cloneBuiltInNamebases();
  }
  if (state.cultures.length === 0) {
    generateCultures(state);
  }
  const { meta, mesh, cells } = state;
  const rng = createPrng(deriveSeed(meta.worldSeed, 'stage:polities'));
  const toponymRng = createPrng(deriveSeed(meta.worldSeed, 'stage:polities:toponyms'));
  const n = mesh.cellCount;
  const resolveCultureNamebase = (cultureId: number): Namebase =>
    resolveCultureLanguageNamebase(state, cultureId);
  const scores = new Float32Array(n);
  const candidates: number[] = [];
  for (let c = 0; c < n; c++) {
    scores[c] = scoreCellHabitability(state, c);
    if (scores[c]! > 0.12) candidates.push(c);
  }
  candidates.sort((a, b) => {
    const diff = scores[b]! - scores[a]!;
    return diff !== 0 ? diff : a - b;
  });
  const diagMeters = haversineMeters(
    meta.bounds.minLon,
    meta.bounds.minLat,
    meta.bounds.maxLon,
    meta.bounds.maxLat,
    meta.planetRadiusMeters,
  );
  const capSpacing = diagMeters / Math.max(3, meta.params.polityCount * 1.35);
  const targetSettlementCount =
    meta.params.settlementCount === 'auto'
      ? computeAutoSettlementCount(state, candidates.length)
      : Math.min(candidates.length, Math.max(0, Math.round(meta.params.settlementCount)));
  const placedCells: number[] = [];
  const placedCellSet = new Set<number>();
  const settlements: Settlement[] = state.settlements.filter((s) => s.pinned);
  const polities: Polity[] = state.polities.filter((p) => p.pinned);
  for (const s of settlements) {
    placedCells.push(s.cellId);
    placedCellSet.add(s.cellId);
  }
  const usedSettlementNames = new Set<string>(settlements.map((s) => s.name));
  const usedPolityNames = new Set<string>(polities.map((p) => p.name));
  const nextSettlementId = { now: settlements.reduce((m, s) => Math.max(m, s.id), 0) + 1 };
  let nextPolityId = polities.reduce((m, p) => Math.max(m, p.id), 0) + 1;
  // Map coastal cells that host an ocean river mouth -> exact mouth coordinates for estuary snapping
  const riverMouthByCell = new Map<number, [number, number]>();
  for (const river of state.rivers) {
    if (river.mouthWaterbodyId !== 0 || river.coordinates.length < 4) continue;
    const len = river.coordinates.length;
    const mx = river.coordinates[len - 2]!;
    const my = river.coordinates[len - 1]!;
    const px = river.coordinates[len - 4]!;
    const py = river.coordinates[len - 3]!;
    const cPre = findNearestCell(mesh, px, py, 0);
    if (isCoastalLandCell(state, cPre) && !riverMouthByCell.has(cPre)) {
      riverMouthByCell.set(cPre, [mx, my]);
    }
  }
  // 1. Place Polity Capitals, anchored in distinct cultural heartlands where possible
  let cityStateCount = 0;
  const targetCapitals = Math.min(
    meta.params.polityCount,
    Math.max(1, Math.floor(candidates.length / 8)),
  );
  const usedCapitalCultures = new Set<number>();
  for (const p of polities) {
    if (p.dominantCultureId > 0) {
      usedCapitalCultures.add(p.dominantCultureId);
    } else {
      const cap = settlements.find((s) => s.id === p.capitalSettlementId);
      if (cap && cells.cultureId[cap.cellId]! > 0) {
        usedCapitalCultures.add(cells.cultureId[cap.cellId]!);
      }
    }
  }
  const tryPlaceCapital = (
    c: number,
    spacing: number,
    requireDistinctCulture: boolean,
  ): boolean => {
    if (placedCellSet.has(c)) return false;
    const cellCulture = cells.cultureId[c]!;
    if (requireDistinctCulture && (cellCulture <= 0 || usedCapitalCultures.has(cellCulture))) {
      return false;
    }
    if (isCellTooClose(mesh, c, placedCells, spacing, meta.planetRadiusMeters)) return false;

    const [lon, lat] = resolveSettlementAnchor(state, c, riverMouthByCell);
    const sid = nextSettlementId.now++;
    const pid = nextPolityId++;
    const firstLivingCultureId =
      state.cultures.find(isLivingCulture)?.id ?? state.cultures[0]?.id ?? 0;
    const dominantCultureId = cellCulture > 0 ? cellCulture : firstLivingCultureId;
    const subCid = cells.substrateCultureId[c]!;
    const subStr = cells.substrateStrength[c]!;
    const useSubstrateToponym =
      subCid > 0 && subStr >= 150 && toponymRng.next() < 0.55;
    const capNamebase = resolveCultureNamebase(dominantCultureId);
    const burgToponymBase = useSubstrateToponym
      ? resolveCultureNamebase(subCid)
      : capNamebase;
    const capName = generateBurgName(burgToponymBase, rng, usedSettlementNames);
    const regime = rng.pick(REGIMES);
    const isCityState =
      regime === 'oligarchy' &&
      cityStateCount === 0 &&
      targetCapitals >= 5 &&
      rng.next() < 0.25;
    if (isCityState) cityStateCount++;

    if (dominantCultureId > 0) {
      usedCapitalCultures.add(dominantCultureId);
    }

    const { name: polityName } = generatePolityName(capNamebase, regime, capName, rng, {
      isCityState,
      usedNames: usedPolityNames,
    });

    placedCells.push(c);
    placedCellSet.add(c);
    settlements.push(
      createStubSettlement(sid, capName, c, lon, lat, pid, cellCulture, meta.worldSeed, 'capital'),
    );
    polities.push({
      id: pid,
      name: polityName,
      colorHex: PALETTE[(pid - 1) % PALETTE.length]!,
      sovereignty: 'sovereign',
      suzerainPolityId: null,
      regime,
      capitalSettlementId: sid,
      dominantCultureId,
      officialLanguageIds: [],
      officialReligionIds: [],
      stateReligionId: null,
      pinned: false,
    });
    return true;
  };
  const maxNeighborElev = (c: number): number => {
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    let m = cells.elevationMeters[c]!;
    for (let i = s; i < e; i++) {
      const ne = cells.elevationMeters[mesh.cellNeighborIds[i]!]!;
      if (ne > m) m = ne;
    }
    return m;
  };
  while (polities.length < targetCapitals) {
    let placed = false;
    if (polities.length % 3 === 1) {
      for (const c of candidates) {
        if (
          !isCoastalLandCell(state, c) &&
          cells.elevationMeters[c]! <= 350 &&
          maxNeighborElev(c) <= 500 &&
          scores[c]! >= 0.95 &&
          tryPlaceCapital(c, capSpacing, true)
        ) {
          placed = true;
          break;
        }
      }
    }
    if (!placed) {
      for (const c of candidates) {
        if (tryPlaceCapital(c, capSpacing, true)) {
          placed = true;
          break;
        }
      }
    }
    if (!placed) break;
  }
  if (polities.length < targetCapitals) {
    for (const c of candidates) {
      if (polities.length >= targetCapitals) break;
      tryPlaceCapital(c, capSpacing, false);
    }
  }
  if (polities.length < targetCapitals) {
    for (const c of candidates) {
      if (polities.length >= targetCapitals) break;
      tryPlaceCapital(c, capSpacing * 0.6, false);
    }
  }
  // Optional vassal relation when >= 5 polities exist
  if (polities.length >= 5) {
    const vassal = polities[polities.length - 1]!;
    const suzerain = polities[0]!;
    if (!vassal.pinned) {
      vassal.sovereignty = 'vassal';
      vassal.suzerainPolityId = suzerain.id;
    }
  }
  // 2. Dijkstra territory expansion from capitals (respecting PIN_POLITY & modulating by culture)
  const riverThreshold = Math.min(26, Math.max(9.5, 13.5 * Math.pow(n / 4000, -0.22)));
  const majorRiverFlux = riverThreshold * 1.5;
  const bestCost = new Float64Array(n);
  bestCost.fill(1e15);
  const ownerPolity = new Uint16Array(n);
  const isCityStateMap = new Map<number, boolean>();
  const dominantCultureByPolity = new Map<number, number>();
  for (const p of polities) {
    isCityStateMap.set(p.id, p.name.startsWith('Free City'));
    dominantCultureByPolity.set(p.id, p.dominantCultureId);
  }
  for (let c = 0; c < n; c++) {
    if ((cells.pinnedMask[c]! & PIN_POLITY) === 0) {
      cells.polityId[c] = 0;
    }
  }
  const heap = new MinHeap();
  for (const polity of polities) {
    const cap = settlements.find((s) => s.id === polity.capitalSettlementId);
    if (!cap) continue;
    bestCost[cap.cellId] = 0;
    ownerPolity[cap.cellId] = polity.id;
    if ((cells.pinnedMask[cap.cellId]! & PIN_POLITY) === 0) {
      cells.polityId[cap.cellId] = polity.id;
    }
    heap.push(cap.cellId, 0);
  }
  return {
    bestCost, candidates, cells, diagMeters, dominantCultureByPolity, heap, isCityStateMap, majorRiverFlux, maxNeighborElev, mesh, meta,
    n, nextSettlementId, ownerPolity, placedCellSet, placedCells, polities, resolveCultureNamebase, riverMouthByCell, rng, scores,
    settlements, targetSettlementCount, toponymRng, usedSettlementNames,
  };
}

export type SettlementsAndPolitiesTryPlaceCapital = ReturnType<typeof settlementsAndPolitiesTryPlaceCapital>;
