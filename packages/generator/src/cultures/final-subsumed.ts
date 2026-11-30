import { haversineMeters } from '../det-geo.js';
import { MinHeap } from '../min-heap.js';
import type { CulturesAllocCultureId } from './alloc-culture-id.js';
import type { CulturesCultureById } from './culture-by-id.js';
import type { GenerateCulturesArgs } from './generate-cultures-args.js';
import { HARD_BIOME_STYLES, inspectCellNeighborhood, isStyleBiomicallyPlausible } from './is-style-biomically-plausible.js';
import type { CulturesPinnedCultures } from './pinned-cultures.js';
import { isCellTooClose } from './score-cell-habitability.js';
import { isRefugiumCell } from './score-style-ecological-fit.js';
import { BIOMES, type Culture, isLivingCulture, PIN_CULTURE } from '@fantasy-maps/core';

/**
 * Part of `generateCultures`: `finalLiving`, `finalSubsumed`, `finalExtinct`, `livingIdSet`, `hasUnclaimedDryLand`, `allCultures` and what goes with them.
 */
export function culturesFinalSubsumed(
  args: GenerateCulturesArgs, pinnedCulturesPart: CulturesPinnedCultures, allocCultureIdPart: CulturesAllocCultureId,
  cultureByIdPart: CulturesCultureById,
) {
  const { state } = args;
  const { cells, dryLandMask, mesh, meta, n } = pinnedCulturesPart;
  const {
    diagMeters, extinctCultures, habitability, livingCultures, majorCount, neighborhoods, pinnedNonLiving, unpinnedDryCells,
  } = allocCultureIdPart;
  const { cultureById, epoch1Cost, epoch1Counts, epoch1MaxCost, unpinnedLiving } = cultureByIdPart;
  if (unpinnedLiving.length >= 3) {
    const waveCount = majorCount <= 5 ? 1 : majorCount <= 11 ? 2 : 3;
    const waveCandidates = [...unpinnedLiving].sort((a, b) => {
      const aPen = HARD_BIOME_STYLES.has(a.architecturalStyle) ? -0.9 : 0;
      const bPen = HARD_BIOME_STYLES.has(b.architecturalStyle) ? -0.9 : 0;
      return (
        b.expansionism +
        bPen +
        habitability[b.originCellId]! * 0.5 -
        (a.expansionism + aPen + habitability[a.originCellId]! * 0.5) || a.id - b.id
      );
    });
    const waveConquerors: Culture[] = [];
    const waveOrigins: number[] = [];
    for (const cand of waveCandidates) {
      if (waveConquerors.length >= waveCount) break;
      if (
        isCellTooClose(
          mesh,
          cand.originCellId,
          waveOrigins,
          diagMeters * 0.25,
          meta.planetRadiusMeters,
        )
      ) {
        continue;
      }
      waveConquerors.push(cand);
      waveOrigins.push(cand.originCellId);
    }

    const waveConquerorSet = new Set(waveConquerors.map((w) => w.id));
    const takenByMap = new Map<number, Map<number, number>>();

    if (waveConquerors.length > 0) {
      const waveCost = new Float64Array(n);
      waveCost.fill(1e15);
      const waveOwner = new Uint16Array(n);
      const waveHeap = new MinHeap();
      // Regional basin conquest radius (accounts for lowland mobility ~0.75 / expFactor ~1.8)
      const waveBudget = diagMeters * 0.085;

      for (const conq of waveConquerors) {
        const oc = conq.originCellId;
        if (oc < 0 || oc >= n || dryLandMask[oc] === 0) continue;
        waveCost[oc] = 0;
        waveOwner[oc] = conq.id;
        waveHeap.push(oc, 0);
      }

      while (waveHeap.size > 0) {
        const top = waveHeap.pop()!;
        const curr = top.id;
        if (top.key > waveCost[curr]! + 1e-4) continue;

        const conqId = waveOwner[curr]!;
        const conq = cultureById.get(conqId)!;
        const expFactor = Math.max(0.5, conq.expansionism * 1.25);

        const s = mesh.cellNeighborOffsets[curr]!;
        const e = mesh.cellNeighborOffsets[curr + 1]!;
        for (let i = s; i < e; i++) {
          const nb = mesh.cellNeighborIds[i]!;
          const isDry = dryLandMask[nb] === 1;
          if (!isDry && cells.waterbodyId[nb] !== 0) continue;
          if (isDry && (cells.pinnedMask[nb]! & PIN_CULTURE) !== 0) continue;

          const step = haversineMeters(
            mesh.cellLon[curr]!,
            mesh.cellLat[curr]!,
            mesh.cellLon[nb]!,
            mesh.cellLat[nb]!,
            meta.planetRadiusMeters,
          );
          const hoodTo = neighborhoods[nb] ?? inspectCellNeighborhood(state, nb);
          let mult: number;
          if (!isDry) {
            mult = conq.cultureType === 'naval' ? 1.5 : 4.5;
          } else if (isRefugiumCell(state, nb, hoodTo)) {
            const elev = cells.elevationMeters[nb]!;
            mult = elev > 950 || hoodTo.maxRelief > 280 ? 4.2 : 2.9;
          } else {
            mult = cells.runoffFlux[nb]! >= 6 || hoodTo.oceanNeighbors > 0 ? 0.68 : 0.82;
          }
          if (
            isDry &&
            HARD_BIOME_STYLES.has(conq.architecturalStyle) &&
            !isStyleBiomicallyPlausible(
              conq.architecturalStyle,
              cells.elevationMeters[nb]!,
              BIOMES[cells.biomeId[nb]!]!,
              cells.tempMeanC[nb]!,
              cells.precipMm[nb]!,
              cells.runoffFlux[nb]!,
              hoodTo,
            )
          ) {
            mult *= 3.8;
          }

          const nextCost = top.key + (step * mult) / expFactor;
          if (nextCost <= waveBudget && nextCost < waveCost[nb]!) {
            waveCost[nb] = nextCost;
            waveOwner[nb] = conqId;
            if (isDry) {
              const prevCid = cells.cultureId[nb]!;
              const prevCulture = prevCid > 0 ? cultureById.get(prevCid) : undefined;
              if (
                prevCid > 0 &&
                prevCid !== conqId &&
                prevCulture &&
                !prevCulture.pinned &&
                !waveConquerorSet.has(prevCid)
              ) {
                const maxPrev = Math.max(1, epoch1MaxCost.get(prevCid) ?? diagMeters * 0.2);
                const closeness = Math.max(0, 1 - Math.min(1, epoch1Cost[nb]! / maxPrev));
                const subStrength = Math.round(110 + closeness * 125);
                if (subStrength > cells.substrateStrength[nb]!) {
                  cells.substrateCultureId[nb] = prevCid;
                  cells.substrateStrength[nb] = subStrength;
                }
                cells.cultureId[nb] = conqId;
                let byConq = takenByMap.get(prevCid);
                if (!byConq) {
                  byConq = new Map<number, number>();
                  takenByMap.set(prevCid, byConq);
                }
                byConq.set(conqId, (byConq.get(conqId) ?? 0) + 1);
              }
            }
            waveHeap.push(nb, nextCost);
          }
        }
      }
    }

    // Subsumption vs Refugium classification
    const postWaveCounts = new Map<number, number>();
    for (let c = 0; c < n; c++) {
      if (dryLandMask[c] === 0) continue;
      const cid = cells.cultureId[c]!;
      if (cid > 0) postWaveCounts.set(cid, (postWaveCounts.get(cid) ?? 0) + 1);
    }

    let remainingLivingCount = livingCultures.length;
    const minLivingFloor = Math.max(2, Math.min(majorCount, Math.ceil(livingCultures.length * 0.7)));
    for (const c of livingCultures) {
      if (c.pinned || remainingLivingCount <= minLivingFloor) continue;
      const before = epoch1Counts.get(c.id) ?? 0;
      const after = postWaveCounts.get(c.id) ?? 0;
      const takenBy = takenByMap.get(c.id);
      if (!takenBy || before === 0 || after >= before) continue;

      if (after < 8 && after < before * 0.15) {
        let domConqId = 0;
        let domTaken = -1;
        for (const [conqId, cnt] of takenBy.entries()) {
          if (cnt > domTaken || (cnt === domTaken && conqId < domConqId)) {
            domTaken = cnt;
            domConqId = conqId;
          }
        }
        if (domConqId > 0) {
          c.status = 'subsumed';
          c.subsumedByCultureId = domConqId;
          remainingLivingCount--;
          for (let cell = 0; cell < n; cell++) {
            if (
              dryLandMask[cell] === 1 &&
              (cells.pinnedMask[cell]! & PIN_CULTURE) === 0 &&
              cells.cultureId[cell] === c.id
            ) {
              cells.cultureId[cell] = domConqId;
              if (155 > cells.substrateStrength[cell]!) {
                cells.substrateCultureId[cell] = c.id;
                cells.substrateStrength[cell] = 155;
              }
            }
          }
        }
      }
    }
  }
  // Separate final living, subsumed, and extinct cultures (living-first ordering!)
  const finalLiving = livingCultures.filter(isLivingCulture);
  const finalSubsumed = [
    ...livingCultures.filter((c) => c.status === 'subsumed'),
    ...pinnedNonLiving.filter((c) => c.status === 'subsumed'),
  ];
  const finalExtinct = [
    ...pinnedNonLiving.filter((c) => c.status === 'extinct'),
    ...extinctCultures,
  ];
  const livingIdSet = new Set(finalLiving.map((c) => c.id));
  // 4. Nearest-living-culture fallback so 100% of unpinned dry-land cells carry a living culture
  let hasUnclaimedDryLand = false;
  for (let c = 0; c < n; c++) {
    if (
      dryLandMask[c] === 1 &&
      (cells.pinnedMask[c]! & PIN_CULTURE) === 0 &&
      !livingIdSet.has(cells.cultureId[c]!)
    ) {
      cells.cultureId[c] = 0;
      hasUnclaimedDryLand = true;
    }
  }
  if (hasUnclaimedDryLand && finalLiving.length > 0) {
    const fallbackDist = new Float64Array(n);
    fallbackDist.fill(1e15);
    const fallbackOwner = new Uint16Array(n);
    const fallbackHeap = new MinHeap();

    for (let c = 0; c < n; c++) {
      if (dryLandMask[c] === 0) continue;
      const cid = cells.cultureId[c]!;
      if (livingIdSet.has(cid)) {
        fallbackDist[c] = 0;
        fallbackOwner[c] = cid;
        fallbackHeap.push(c, 0);
      }
    }

    if (fallbackHeap.size === 0 && unpinnedDryCells.length > 0) {
      const seedCell = unpinnedDryCells[0]!;
      const fallbackId = finalLiving[0]!.id;
      fallbackDist[seedCell] = 0;
      fallbackOwner[seedCell] = fallbackId;
      cells.cultureId[seedCell] = fallbackId;
      fallbackHeap.push(seedCell, 0);
    }

    while (fallbackHeap.size > 0) {
      const top = fallbackHeap.pop()!;
      const currCell = top.id;
      if (top.key > fallbackDist[currCell]! + 1e-4) continue;
      const cid = fallbackOwner[currCell]!;
      const s = mesh.cellNeighborOffsets[currCell]!;
      const e = mesh.cellNeighborOffsets[currCell + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        const stepDist = haversineMeters(
          mesh.cellLon[currCell]!,
          mesh.cellLat[currCell]!,
          mesh.cellLon[nb]!,
          mesh.cellLat[nb]!,
          meta.planetRadiusMeters,
        );
        const nextDist = top.key + stepDist;
        if (nextDist < fallbackDist[nb]!) {
          fallbackDist[nb] = nextDist;
          fallbackOwner[nb] = cid;
          if (
            dryLandMask[nb] === 1 &&
            (cells.pinnedMask[nb]! & PIN_CULTURE) === 0 &&
            cells.cultureId[nb] === 0
          ) {
            cells.cultureId[nb] = cid;
          }
          fallbackHeap.push(nb, nextDist);
        }
      }
    }
  }
  const allCultures: Culture[] = [...finalLiving, ...finalSubsumed, ...finalExtinct];
  // 5. Assign 16-slot CULTURE_PALETTE living-first (minimizing adjacent living collisions)
  const livingAdj = new Map<number, Set<number>>();
  return { allCultures, finalExtinct, finalLiving, finalSubsumed, livingAdj, livingIdSet };
}

export type CulturesFinalSubsumed = ReturnType<typeof culturesFinalSubsumed>;
