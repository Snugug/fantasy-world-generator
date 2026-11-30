import { haversineMeters } from '../det-geo.js';
import { detPow } from '../det-math.js';
import { MinHeap } from '../min-heap.js';
import type { CulturesAllocCultureId } from './alloc-culture-id.js';
import { cultureStepMultiplier } from './culture-step-multiplier.js';
import type { GenerateCulturesArgs } from './generate-cultures-args.js';
import {
  FOREST_BIOMES,
  HARD_BIOME_STYLES,
  inspectCellNeighborhood,
  isStyleBiomicallyPlausible,
  NICHE_ORDER,
} from './is-style-biomically-plausible.js';
import type { CulturesPinnedCultures } from './pinned-cultures.js';
import { isCellTooClose } from './score-cell-habitability.js';
import { deriveCultureType, scoreStyleEcologicalFit, selectNamebaseIdForStyle } from './score-style-ecological-fit.js';
import { type ArchitecturalStyle, BIOMES, type Culture, CULTURE_PALETTE, PIN_CULTURE } from '@fantasy-maps/core';

/**
 * Part of `generateCultures`: `cultureById`, `riverThreshold`, `majorRiverFlux`, `epoch1Cost`, `epoch1Owner`, `waterBudgetUsed` and what goes with them.
 */
export function culturesCultureById(
  args: GenerateCulturesArgs, pinnedCulturesPart: CulturesPinnedCultures, allocCultureIdPart: CulturesAllocCultureId,
) {
  const { state } = args;
  const { cells, dryLandMask, epochRng, mesh, meta, n } = pinnedCulturesPart;
  const {
    allocCultureId, cellSphereId, diagMeters, livingCultures, minorityNeeded, minoritySpacing, neighborhoods, nicheBuckets,
    placedOriginSet, placedOrigins, plannedOrigins, sphereById, spheres, startNicheIdx, stylePool, unpinnedDryCells,
  } = allocCultureIdPart;
  for (let m = 0; m < minorityNeeded; m++) {
    let chosenCell = -1;
    for (let offset = 0; offset < NICHE_ORDER.length && chosenCell === -1; offset++) {
      const niche = NICHE_ORDER[(startNicheIdx + m + offset) % NICHE_ORDER.length]!;
      const bucket = nicheBuckets[niche];
      if (bucket.length === 0) continue;
      for (const factor of [1.0, 0.65, 0.35, 0]) {
        const spacing = minoritySpacing * factor;
        for (const entry of bucket) {
          if (placedOriginSet.has(entry.cellId)) continue;
          if (isCellTooClose(mesh, entry.cellId, placedOrigins, spacing, meta.planetRadiusMeters)) {
            continue;
          }
          chosenCell = entry.cellId;
          break;
        }
        if (chosenCell !== -1) break;
      }
    }
    if (chosenCell === -1) {
      for (const factor of [0.65, 0.3, 0]) {
        const spacing = minoritySpacing * factor;
        for (const c of unpinnedDryCells) {
          if (placedOriginSet.has(c)) continue;
          if (isCellTooClose(mesh, c, placedOrigins, spacing, meta.planetRadiusMeters)) continue;
          chosenCell = c;
          break;
        }
        if (chosenCell !== -1) break;
      }
    }
    if (chosenCell !== -1) {
      placedOrigins.push(chosenCell);
      placedOriginSet.add(chosenCell);
      plannedOrigins.push({ cellId: chosenCell, isMajor: false });
    }
  }
  // Instantiate Early Settler living cultures inheriting macro sphere styles
  for (let i = 0; i < plannedOrigins.length; i++) {
    const { cellId, isMajor } = plannedOrigins[i]!;
    const hood = neighborhoods[cellId] ?? inspectCellNeighborhood(state, cellId);
    const sid = cellSphereId[cellId] || spheres[0]?.id || 1;
    const sphere = sphereById.get(sid) ?? spheres[0]!;
    let architecturalStyle: ArchitecturalStyle = sphere.architecturalStyle;

    // Enforce biome plausibility on inherited sphere styles, plus specialist ecological niche overrides
    const elev = cells.elevationMeters[cellId]!;
    const biome = BIOMES[cells.biomeId[cellId]!]!;
    const temp = cells.tempMeanC[cellId]!;
    const precip = cells.precipMm[cellId]!;
    const flux = cells.runoffFlux[cellId]!;
    const inheritedPlausible = isStyleBiomicallyPlausible(
      architecturalStyle,
      elev,
      biome,
      temp,
      precip,
      flux,
      hood,
    );
    const isSpecialistSite =
      !isMajor ||
      elev > 850 ||
      hood.maxRelief > 260 ||
      biome === 'alpine' ||
      biome === 'desert' ||
      biome === 'wetland' ||
      FOREST_BIOMES.has(biome) ||
      (hood.oceanNeighbors > 0 && hood.landNeighbors <= 2);

    if ((!inheritedPlausible || isSpecialistSite) && stylePool.length > 1) {
      const sphereFit = inheritedPlausible
        ? scoreStyleEcologicalFit(architecturalStyle, elev, biome, temp, precip, flux, hood)
        : -10;
      let bestAlt = architecturalStyle;
      let bestAltFit = -Infinity;
      for (const candidate of stylePool) {
        if (!isStyleBiomicallyPlausible(candidate, elev, biome, temp, precip, flux, hood)) {
          continue;
        }
        if (inheritedPlausible && candidate === architecturalStyle) continue;
        let fit = scoreStyleEcologicalFit(candidate, elev, biome, temp, precip, flux, hood);
        if (!isMajor && HARD_BIOME_STYLES.has(candidate)) fit += 0.45;
        if (fit > bestAltFit) {
          bestAltFit = fit;
          bestAlt = candidate;
        }
      }
      if (!inheritedPlausible && bestAltFit > -Infinity) {
        architecturalStyle = bestAlt;
      } else if (
        bestAlt !== architecturalStyle &&
        bestAltFit >= sphereFit + 0.75 &&
        epochRng.next() < (isMajor ? 0.3 : 0.55)
      ) {
        architecturalStyle = bestAlt;
      }
    }

    const cultureType = deriveCultureType(state, cellId, hood, architecturalStyle, epochRng);
    const namebaseId = selectNamebaseIdForStyle(state, architecturalStyle, epochRng);
    const expansionism = isMajor ? epochRng.range(1.15, 1.75) : epochRng.range(0.35, 0.65);
    const id = allocCultureId();

    livingCultures.push({
      id,
      name: '',
      status: 'living',
      sphereId: sid,
      primaryLanguageId: 0,
      namebaseId,
      architecturalStyle,
      cultureType,
      expansionism,
      colorHex: CULTURE_PALETTE[0]!,
      originCellId: cellId,
      pinned: false,
    });
  }
  // Pass 1: Early Settlers flood fill
  const cultureById = new Map<number, Culture>();
  for (const c of livingCultures) cultureById.set(c.id, c);
  const riverThreshold = Math.min(26, Math.max(9.5, 13.5 * detPow(Math.max(1, n) / 4000, -0.22)));
  const majorRiverFlux = riverThreshold * 1.5;
  const epoch1Cost = new Float64Array(n);
  epoch1Cost.fill(1e15);
  const epoch1Owner = new Uint16Array(n);
  const waterBudgetUsed = new Float64Array(n);
  const heap = new MinHeap();
  for (const culture of livingCultures) {
    const oc = culture.originCellId;
    if (oc < 0 || oc >= n || dryLandMask[oc] === 0) continue;
    const isPinnedOther =
      (cells.pinnedMask[oc]! & PIN_CULTURE) !== 0 &&
      cells.cultureId[oc]! > 0 &&
      cells.cultureId[oc] !== culture.id;
    if (isPinnedOther) continue;

    epoch1Cost[oc] = 0;
    epoch1Owner[oc] = culture.id;
    waterBudgetUsed[oc] = 0;
    if ((cells.pinnedMask[oc]! & PIN_CULTURE) === 0) {
      cells.cultureId[oc] = culture.id;
    }
    heap.push(oc, 0);
  }
  while (heap.size > 0) {
    const top = heap.pop()!;
    const currCell = top.id;
    const currCost = top.key;
    if (currCost > epoch1Cost[currCell]! + 1e-4) continue;

    const cid = epoch1Owner[currCell]!;
    const culture = cultureById.get(cid);
    if (!culture) continue;

    const maxWaterDist =
      culture.cultureType === 'naval' ? diagMeters * 0.48 : diagMeters * 0.16;
    const expFactor = Math.max(0.2, culture.expansionism);

    const s = mesh.cellNeighborOffsets[currCell]!;
    const e = mesh.cellNeighborOffsets[currCell + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      const isDryLand = dryLandMask[nb] === 1;
      if (isDryLand && (cells.pinnedMask[nb]! & PIN_CULTURE) !== 0) continue;

      const stepDist = haversineMeters(
        mesh.cellLon[currCell]!,
        mesh.cellLat[currCell]!,
        mesh.cellLon[nb]!,
        mesh.cellLat[nb]!,
        meta.planetRadiusMeters,
      );

      const nextWaterDist = isDryLand ? 0 : waterBudgetUsed[currCell]! + stepDist;
      if (!isDryLand && nextWaterDist > maxWaterDist) continue;

      const hoodTo = neighborhoods[nb] ?? inspectCellNeighborhood(state, nb);
      const mult = cultureStepMultiplier(
        state,
        culture.cultureType,
        currCell,
        nb,
        majorRiverFlux,
        hoodTo,
        culture.architecturalStyle,
      );
      const nextCost = currCost + (stepDist * mult) / expFactor;

      if (nextCost < epoch1Cost[nb]!) {
        epoch1Cost[nb] = nextCost;
        epoch1Owner[nb] = cid;
        waterBudgetUsed[nb] = nextWaterDist;
        if (isDryLand) {
          cells.cultureId[nb] = cid;
        }
        heap.push(nb, nextCost);
      }
    }
  }
  // Record Epoch 1 counts & max core costs per culture
  const epoch1Counts = new Map<number, number>();
  const epoch1MaxCost = new Map<number, number>();
  for (let c = 0; c < n; c++) {
    if (dryLandMask[c] === 0) continue;
    const cid = cells.cultureId[c]!;
    if (cid <= 0) continue;
    epoch1Counts.set(cid, (epoch1Counts.get(cid) ?? 0) + 1);
    const prevMax = epoch1MaxCost.get(cid) ?? 0;
    if (epoch1Cost[c]! < 1e14 && epoch1Cost[c]! > prevMax) {
      epoch1MaxCost.set(cid, epoch1Cost[c]!);
    }
  }
  // Pass 2: Expansion / Conquest Waves along low-friction corridors (producing refugia & subsumed cultures)
  const unpinnedLiving = livingCultures.filter((c) => !c.pinned);
  return { cultureById, epoch1Cost, epoch1Counts, epoch1MaxCost, unpinnedLiving };
}

export type CulturesCultureById = ReturnType<typeof culturesCultureById>;
