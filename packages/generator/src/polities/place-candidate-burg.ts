import { isCellTooClose } from '../cultures.js';
import { generateBurgName, generateRiverName, generateVolcanoName } from '../naming.js';
import { findNearestCell } from '../voronoi-geom.js';
import { createStubSettlement } from './create-stub-settlement.js';
import { enforcePolityCultureMajority } from './enforce-polity-culture-majority.js';
import type { GenerateSettlementsAndPolitiesArgs } from './generate-settlements-and-polities-args.js';
import { isCoastalLandCell, resolveSettlementAnchor, terrainExpansionMultiplier } from './resolve-settlement-anchor.js';
import type { SettlementsAndPolitiesTryPlaceCapital } from './try-place-capital.js';
import {
  type AdministrativeTier,
  createPrng,
  deriveSeed,
  haversineMeters,
  isLivingCulture,
  PIN_POLITY,
  type Settlement,
} from '@fantasy-maps/core';

/**
 * Part of `generateSettlementsAndPolities`: `riverRng`, `usedRiverNames`, `habitableAreaFrac`, `baseTownSpacing`, `provincialCountByPolity`, `municipalCount` and what goes with them.
 */
export function settlementsAndPolitiesPlaceCandidateBurg(
  args: GenerateSettlementsAndPolitiesArgs, tryPlaceCapitalPart: SettlementsAndPolitiesTryPlaceCapital,
) {
  const { state } = args;
  const {
    bestCost, candidates, cells, diagMeters, dominantCultureByPolity, heap, isCityStateMap, majorRiverFlux, mesh, meta, n,
    nextSettlementId, ownerPolity, placedCellSet, placedCells, polities, resolveCultureNamebase, riverMouthByCell, rng, scores,
    settlements, targetSettlementCount, toponymRng, usedSettlementNames,
  } = tryPlaceCapitalPart;
  while (heap.size > 0) {
    const top = heap.pop()!;
    const currCell = top.id;
    const currCost = top.key;
    if (currCost > bestCost[currCell]! + 1e-4) continue;

    const pid = ownerPolity[currCell]!;
    const maxBudget = isCityStateMap.get(pid) ? diagMeters * 0.16 : diagMeters * 3.1;
    if (currCost > maxBudget) continue;

    const domCulture = dominantCultureByPolity.get(pid) ?? 0;
    const s = mesh.cellNeighborOffsets[currCell]!;
    const e = mesh.cellNeighborOffsets[currCell + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      const isDryLand = cells.elevationMeters[nb]! >= 0 && cells.waterbodyId[nb] === -1;
      if (isDryLand && (cells.pinnedMask[nb]! & PIN_POLITY) !== 0) continue;

      const stepDist = haversineMeters(
        mesh.cellLon[currCell]!,
        mesh.cellLat[currCell]!,
        mesh.cellLon[nb]!,
        mesh.cellLat[nb]!,
        meta.planetRadiusMeters,
      );
      let mult = terrainExpansionMultiplier(state, currCell, nb, majorRiverFlux);
      if (isDryLand && domCulture > 0) {
        const nbCulture = cells.cultureId[nb]!;
        if (nbCulture > 0) {
          mult *= nbCulture === domCulture ? 0.90 : 1.42;
        }
      }
      const nextCost = currCost + stepDist * mult;

      if (nextCost <= maxBudget && nextCost < bestCost[nb]!) {
        bestCost[nb] = nextCost;
        ownerPolity[nb] = pid;
        if (isDryLand) {
          cells.polityId[nb] = pid;
        }
        heap.push(nb, nextCost);
      }
    }
  }
  // Enforce > 50% primary culture share per unpinned polity around its capital core
  enforcePolityCultureMajority(state, polities, settlements, bestCost);
  // Assign culturally matched Markov river names post-culture spread using a decoupled PRNG
  const riverRng = createPrng(deriveSeed(meta.worldSeed, 'stage:river-names'));
  const usedRiverNames = new Set<string>(
    state.rivers.filter((r) => r.pinned).map((r) => r.name),
  );
  for (const river of state.rivers) {
    if (river.pinned || river.coordinates.length < 2) continue;
    const sampleIdx = river.coordinates.length >= 4 ? river.coordinates.length - 4 : 0;
    const riverCell = findNearestCell(
      mesh,
      river.coordinates[sampleIdx]!,
      river.coordinates[sampleIdx + 1]!,
      0,
    );
    let cultureId = cells.cultureId[riverCell]!;
    if (cultureId <= 0) {
      const midIdx = Math.floor(river.coordinates.length / 4) * 2;
      const midCell = findNearestCell(
        mesh,
        river.coordinates[midIdx]!,
        river.coordinates[midIdx + 1]!,
        riverCell,
      );
      cultureId = cells.cultureId[midCell]!;
    }
    if (cultureId <= 0) {
      cultureId = state.cultures.find(isLivingCulture)?.id ?? state.cultures[0]?.id ?? 0;
    }
    river.name = generateRiverName(resolveCultureNamebase(cultureId), riverRng, usedRiverNames);
  }
  // Assign culturally matched Markov volcano names post-culture spread using a decoupled PRNG
  const volcanoRng = createPrng(deriveSeed(meta.worldSeed, 'stage:volcano-names'));
  const usedVolcanoNames = new Set<string>();
  const fallbackVolcanoCultureId =
    state.cultures.find(isLivingCulture)?.id ?? state.cultures[0]?.id ?? 0;
  for (const volcano of state.volcanoes) {
    let cultureId =
      volcano.cellId >= 0 && volcano.cellId < n ? (cells.cultureId[volcano.cellId] ?? 0) : 0;
    if (cultureId <= 0 && volcano.cellId >= 0 && volcano.cellId < n) {
      const s = mesh.cellNeighborOffsets[volcano.cellId]!;
      const e = mesh.cellNeighborOffsets[volcano.cellId + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        const nbCulture = cells.cultureId[nb] ?? 0;
        if (nbCulture > 0) {
          cultureId = nbCulture;
          break;
        }
      }
    }
    if (cultureId <= 0 && settlements.length > 0) {
      let bestDist = Infinity;
      for (const s of settlements) {
        const d = (s.lon - volcano.lon) ** 2 + (s.lat - volcano.lat) ** 2;
        if (d < bestDist) {
          bestDist = d;
          cultureId = s.cultureId;
        }
      }
    }
    if (cultureId <= 0) {
      cultureId = fallbackVolcanoCultureId;
    }
    volcano.name = generateVolcanoName(
      resolveCultureNamebase(cultureId),
      volcano.kind,
      volcanoRng,
      usedVolcanoNames,
    );
  }
  // 3. Place secondary settlements (provincial -> municipal -> none) with adaptive landmass spacing
  //    AND dedicated Christaller agricultural market-town distribution across fertile inland plains/savannas
  const habitableAreaFrac = Math.sqrt(Math.max(0.06, candidates.length / Math.max(1, n)));
  const baseTownSpacing =
    (diagMeters * habitableAreaFrac) /
    Math.max(8, Math.sqrt(Math.max(1, targetSettlementCount)) * 1.85);
  const provincialCountByPolity = new Map<number, number>();
  let municipalCount = 0;
  for (const s of settlements) {
    if (s.administrativeTier === 'provincial') {
      provincialCountByPolity.set(s.polityId, (provincialCountByPolity.get(s.polityId) ?? 0) + 1);
    } else if (s.administrativeTier === 'municipal') {
      municipalCount++;
    }
  }
  const maxProvincialsPerPolity = Math.min(
    6,
    Math.max(3, Math.round((targetSettlementCount / Math.max(1, polities.length)) * 0.085)),
  );
  const maxMunicipalsTotal = Math.max(polities.length * 3, Math.round(targetSettlementCount * 0.34));
  const capitalBySettlementId = new Map<number, Settlement>(settlements.map((s) => [s.id, s]));
  const capitalIsCoastalByPolity = new Map<number, boolean>();
  for (const p of polities) {
    const cap = capitalBySettlementId.get(p.capitalSettlementId);
    if (cap) {
      capitalIsCoastalByPolity.set(p.id, isCoastalLandCell(state, cap.cellId));
    }
  }
  const coastalProvCountByPolity = new Map<number, number>();
  for (const s of settlements) {
    if (s.administrativeTier === 'provincial' && isCoastalLandCell(state, s.cellId)) {
      coastalProvCountByPolity.set(s.polityId, (coastalProvCountByPolity.get(s.polityId) ?? 0) + 1);
    }
  }
  const top40HabThreshold =
    candidates.length > 0
      ? scores[candidates[Math.min(candidates.length - 1, Math.floor(candidates.length * 0.4))]!]!
      : 0;
  const fallbackLivingCultureId =
    state.cultures.find(isLivingCulture)?.id ?? state.cultures[0]?.id ?? 0;
  const placeCandidateBurg = (c: number): void => {
    const [lon, lat] = resolveSettlementAnchor(state, c, riverMouthByCell);
    const pid = cells.polityId[c]!;
    const provCount = provincialCountByPolity.get(pid) ?? 0;
    const cIsCoastal = isCoastalLandCell(state, c);
    const coastalProvCount = coastalProvCountByPolity.get(pid) ?? 0;
    const maxCoastalProv = capitalIsCoastalByPolity.get(pid) ? 1 : 2;
    let tier: AdministrativeTier = 'none';
    if (
      pid > 0 &&
      provCount < maxProvincialsPerPolity &&
      scores[c]! > 0.65 &&
      (!cIsCoastal || coastalProvCount < maxCoastalProv)
    ) {
      tier = 'provincial';
      provincialCountByPolity.set(pid, provCount + 1);
      if (cIsCoastal) {
        coastalProvCountByPolity.set(pid, coastalProvCount + 1);
      }
    } else if (municipalCount < maxMunicipalsTotal && scores[c]! > 0.52) {
      tier = 'municipal';
      municipalCount++;
    }

    const burgCultureId = cells.cultureId[c]!;
    const subCid = cells.substrateCultureId[c]!;
    const subStr = cells.substrateStrength[c]!;
    const useSubstrateToponym =
      subCid > 0 &&
      subStr >= 150 &&
      (tier === 'provincial' || scores[c]! >= top40HabThreshold) &&
      toponymRng.next() < 0.55;
    const burgNamebase = resolveCultureNamebase(
      useSubstrateToponym
        ? subCid
        : burgCultureId > 0
          ? burgCultureId
          : fallbackLivingCultureId,
    );
    const burgName = generateBurgName(burgNamebase, rng, usedSettlementNames);

    placedCells.push(c);
    placedCellSet.add(c);
    settlements.push(
      createStubSettlement(
        nextSettlementId.now++,
        burgName,
        c,
        lon,
        lat,
        pid,
        burgCultureId,
        meta.worldSeed,
        tier,
      ),
    );
  };
  // Stage 3A: Sparse regional hubs followed by interior agricultural market-towns (non-river, non-coast)
  if (settlements.length < targetSettlementCount) {
    const spacing0 = baseTownSpacing * 0.95;
    for (const c of candidates) {
      if (settlements.length >= targetSettlementCount) break;
      if (placedCellSet.has(c)) continue;
      if (isCellTooClose(mesh, c, placedCells, spacing0, meta.planetRadiusMeters)) continue;
      placeCandidateBurg(c);
    }
  }
  const hinterlandCap = Math.floor(targetSettlementCount * 0.78);
  if (settlements.length < hinterlandCap) {
    const marketSpacing = baseTownSpacing * 0.74;
    for (const c of candidates) {
      if (settlements.length >= hinterlandCap) break;
      if (placedCellSet.has(c)) continue;
      if (scores[c]! < 0.58 || cells.runoffFlux[c]! >= 8 || isCoastalLandCell(state, c)) continue;
      if (isCellTooClose(mesh, c, placedCells, marketSpacing, meta.planetRadiusMeters)) continue;
      placeCandidateBurg(c);
    }
  }
  // Stage 3B: Relax spacing to fill out exact targetSettlementCount
  for (const factor of [0.72, 0.52, 0.36, 0.22, 0.12, 0.06]) {
    if (settlements.length >= targetSettlementCount) break;
    const spacing = baseTownSpacing * factor;
    for (const c of candidates) {
      if (settlements.length >= targetSettlementCount) break;
      if (placedCellSet.has(c)) continue;
      if (isCellTooClose(mesh, c, placedCells, spacing, meta.planetRadiusMeters)) continue;
      placeCandidateBurg(c);
    }
  }
  // Guarantee major interior river/savanna/agricultural towns achieve `'provincial'` status
  // so kingdoms aren't governed exclusively from coastal ports.
  const settlementsByPolityId = new Map<number, Settlement[]>();
  for (const s of settlements) {
    if (s.polityId <= 0) continue;
    let list = settlementsByPolityId.get(s.polityId);
    if (!list) {
      list = [];
      settlementsByPolityId.set(s.polityId, list);
    }
    list.push(s);
  }
  return { baseTownSpacing, maxProvincialsPerPolity, settlementsByPolityId };
}

export type SettlementsAndPolitiesPlaceCandidateBurg = ReturnType<typeof settlementsAndPolitiesPlaceCandidateBurg>;
