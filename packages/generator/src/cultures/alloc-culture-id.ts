import { haversineMeters } from '../det-geo.js';
import { detExp } from '../det-math.js';
import { MinHeap } from '../min-heap.js';
import { buildArchitecturalSpheres } from './build-architectural-spheres.js';
import type { GenerateCulturesArgs } from './generate-cultures-args.js';
import {
  ANCIENT_MONUMENTAL_STYLES,
  type CellNeighborhood,
  type EcologicalNiche,
  FOREST_BIOMES,
  HARD_BIOME_STYLES,
  inspectCellNeighborhood,
  isStyleBiomicallyPlausible,
  NICHE_ORDER,
} from './is-style-biomically-plausible.js';
import type { CulturesPinnedCultures } from './pinned-cultures.js';
import { isCellTooClose, scoreCellHabitability } from './score-cell-habitability.js';
import { deriveCultureType, scoreRegionalEcologicalFit, selectNamebaseIdForStyle } from './score-style-ecological-fit.js';
import {
  type ArchitecturalStyle,
  BIOMES,
  type Culture,
  CULTURE_PALETTE,
  DEFAULT_MAP_WIDTH_KM,
  DEFAULT_WORLD_TONE,
  getStylesForTone,
  isLivingCulture,
  PIN_CULTURE,
} from '@fantasy-maps/core';

/**
 * Part of `generateCultures`: `nextCultureId`, `allocCultureId`, `habitability`, `neighborhoods`, `unpinnedDryCells`, `diagMeters` and what goes with them.
 */
export function culturesAllocCultureId(args: GenerateCulturesArgs, pinnedCulturesPart: CulturesPinnedCultures) {
  const { state } = args;
  const { cells, dryLandCount, dryLandMask, epochRng, mesh, meta, n, pinnedCultures, reservedIds, sphereRng } = pinnedCulturesPart;
  let nextCultureId = 1;
  const allocCultureId = (): number => {
    while (reservedIds.has(nextCultureId)) nextCultureId++;
    reservedIds.add(nextCultureId);
    return nextCultureId++;
  };
  const habitability = new Float32Array(n);
  const neighborhoods = new Array<CellNeighborhood | undefined>(n);
  const unpinnedDryCells: number[] = [];
  for (let c = 0; c < n; c++) {
    if (dryLandMask[c] === 0) continue;
    habitability[c] = scoreCellHabitability(state, c);
    neighborhoods[c] = inspectCellNeighborhood(state, c);
    if ((cells.pinnedMask[c]! & PIN_CULTURE) === 0) {
      unpinnedDryCells.push(c);
    }
  }
  unpinnedDryCells.sort((a, b) => {
    const diff = habitability[b]! - habitability[a]!;
    return diff !== 0 ? diff : a - b;
  });
  const diagMeters = haversineMeters(
    meta.bounds.minLon,
    meta.bounds.minLat,
    meta.bounds.maxLon,
    meta.bounds.maxLat,
    meta.planetRadiusMeters,
  );
  const mapWidthKm = meta.params.mapWidthKm ?? DEFAULT_MAP_WIDTH_KM;
  const stylePool = getStylesForTone(meta.params.worldTone ?? DEFAULT_WORLD_TONE);
  // 1. Macro Architectural Spheres (2-5 per map)
  const { spheres, cellSphereId } = buildArchitecturalSpheres(
    state,
    dryLandMask,
    habitability,
    neighborhoods,
    unpinnedDryCells,
    diagMeters,
    stylePool,
    sphereRng,
  );
  state.architecturalSpheres = spheres;
  const sphereById = new Map(spheres.map((sp) => [sp.id, sp]));
  // 2. Epoch 0 — Extinct Precursors (0-2 per map) & Ward-Perkins survival gradient
  const extinctCultures: Culture[] = [];
  let extinctTarget = 0;
  if (mapWidthKm >= 900 && meta.params.polityCount >= 3 && dryLandCount.now >= 250) {
    extinctTarget =
      mapWidthKm >= 4_500 && meta.params.polityCount >= 8 && dryLandCount.now >= 800 ? 2 : 1;
  }
  const extinctOrigins: number[] = [];
  const extinctSpacing = diagMeters * 0.34;
  for (let k = 0; k < extinctTarget; k++) {
    let origin = -1;
    for (const factor of [1.0, 0.6, 0.25, 0]) {
      for (const c of unpinnedDryCells) {
        if (habitability[c]! < 0.45 && factor > 0) break;
        if (isCellTooClose(mesh, c, extinctOrigins, extinctSpacing * factor, meta.planetRadiusMeters)) {
          continue;
        }
        origin = c;
        break;
      }
      if (origin !== -1) break;
    }
    if (origin === -1) break;
    extinctOrigins.push(origin);

    const sphereStyle = sphereById.get(cellSphereId[origin]!)?.architecturalStyle;
    const oElev = cells.elevationMeters[origin]!;
    const oBiome = BIOMES[cells.biomeId[origin]!]!;
    const oTemp = cells.tempMeanC[origin]!;
    const oPrecip = cells.precipMm[origin]!;
    const oFlux = cells.runoffFlux[origin]!;
    const oHood = neighborhoods[origin] ?? inspectCellNeighborhood(state, origin);
    let bestStyle: ArchitecturalStyle = stylePool[0]!;
    let bestScore = -Infinity;
    for (const style of stylePool) {
      let score = scoreRegionalEcologicalFit(state, style, origin, dryLandMask, neighborhoods);
      if (
        HARD_BIOME_STYLES.has(style) &&
        !isStyleBiomicallyPlausible(style, oElev, oBiome, oTemp, oPrecip, oFlux, oHood)
      ) {
        score -= 5.0;
      }
      if (stylePool.length > 1 && style === sphereStyle) score -= 4.0;
      if (ANCIENT_MONUMENTAL_STYLES.has(style)) score += 0.5;
      score += epochRng.range(0, 0.5);
      if (score > bestScore) {
        bestScore = score;
        bestStyle = style;
      }
    }

    const hood = neighborhoods[origin] ?? inspectCellNeighborhood(state, origin);
    const cultureType = deriveCultureType(state, origin, hood, bestStyle, epochRng);
    const namebaseId = selectNamebaseIdForStyle(state, bestStyle, epochRng);
    const id = allocCultureId();
    const precursor: Culture = {
      id,
      name: '',
      status: 'extinct',
      sphereId: cellSphereId[origin] || undefined,
      primaryLanguageId: 0,
      namebaseId,
      architecturalStyle: bestStyle,
      cultureType,
      expansionism: epochRng.range(1.1, 1.5),
      colorHex: CULTURE_PALETTE[0]!,
      originCellId: origin,
      pinned: false,
    };
    extinctCultures.push(precursor);

    // Bounded Ward-Perkins core-to-frontier expansion
    const maxCost = diagMeters * epochRng.range(0.15, 0.22);
    const dist = new Float64Array(n);
    dist.fill(1e15);
    const pHeap = new MinHeap();
    dist[origin] = 0;
    pHeap.push(origin, 0);

    while (pHeap.size > 0) {
      const top = pHeap.pop()!;
      const curr = top.id;
      if (top.key > dist[curr]! + 1e-4) continue;
      if (dryLandMask[curr] === 1 && (cells.pinnedMask[curr]! & PIN_CULTURE) === 0) {
        const norm = Math.min(1, top.key / Math.max(1, maxCost));
        const strength = Math.max(36, Math.min(255, Math.round(255 * detExp(-1.85 * norm * norm))));
        if (strength > cells.substrateStrength[curr]!) {
          cells.substrateCultureId[curr] = precursor.id;
          cells.substrateStrength[curr] = strength;
        }
      }

      const s = mesh.cellNeighborOffsets[curr]!;
      const e = mesh.cellNeighborOffsets[curr + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (dryLandMask[nb] === 0 && cells.waterbodyId[nb] !== 0) continue;
        const step = haversineMeters(
          mesh.cellLon[curr]!,
          mesh.cellLat[curr]!,
          mesh.cellLon[nb]!,
          mesh.cellLat[nb]!,
          meta.planetRadiusMeters,
        );
        const mult =
          dryLandMask[nb] === 1
            ? cells.elevationMeters[nb]! > 850
              ? 2.2
              : cells.runoffFlux[nb]! > 6
                ? 0.85
                : 1.0
            : 2.8;
        const nextCost = top.key + step * mult;
        if (nextCost <= maxCost && nextCost < dist[nb]!) {
          dist[nb] = nextCost;
          pHeap.push(nb, nextCost);
        }
      }
    }
  }
  // 3. Epoch 1 — Living Peoples, Expansion/Conquest Waves & Refugia
  const livingCultures: Culture[] = pinnedCultures.filter(isLivingCulture);
  const pinnedNonLiving: Culture[] = pinnedCultures.filter((c) => !isLivingCulture(c));
  const majorCount = Math.max(1, meta.params.polityCount);
  const minorityCount = Math.max(2, Math.ceil(majorCount * 0.5));
  const targetTotalCount = majorCount + minorityCount;
  const placedOrigins: number[] = [];
  const placedOriginSet = new Set<number>();
  for (const pc of livingCultures) {
    if (pc.originCellId >= 0 && pc.originCellId < n && dryLandMask[pc.originCellId] === 1) {
      placedOrigins.push(pc.originCellId);
      placedOriginSet.add(pc.originCellId);
    }
  }
  const majorNeeded = Math.max(0, majorCount - livingCultures.length);
  const minorityNeeded = Math.max(0, targetTotalCount - livingCultures.length - majorNeeded);
  const plannedOrigins: Array<{ cellId: number; isMajor: boolean }> = [];
  const majorSpacing = diagMeters / Math.max(2.5, majorCount * 1.15);
  for (const factor of [1.0, 0.7, 0.45, 0.25, 0]) {
    if (plannedOrigins.length >= majorNeeded) break;
    const spacing = majorSpacing * factor;
    for (const c of unpinnedDryCells) {
      if (plannedOrigins.length >= majorNeeded) break;
      if (placedOriginSet.has(c)) continue;
      if (factor > 0 && habitability[c]! <= 0.12) break;
      if (isCellTooClose(mesh, c, placedOrigins, spacing, meta.planetRadiusMeters)) continue;
      placedOrigins.push(c);
      placedOriginSet.add(c);
      plannedOrigins.push({ cellId: c, isMajor: true });
    }
  }
  const nicheBuckets: Record<EcologicalNiche, Array<{ cellId: number; score: number }>> = {
    mountain: [],
    forest: [],
    'coast-wetland': [],
    arid: [],
    grassland: [],
  };
  for (const c of unpinnedDryCells) {
    if (placedOriginSet.has(c)) continue;
    const hood = neighborhoods[c]!;
    const elev = cells.elevationMeters[c]!;
    const biome = BIOMES[cells.biomeId[c]!]!;
    const flux = cells.runoffFlux[c]!;
    const hab = habitability[c]!;

    if (elev > 800 || hood.maxRelief > 240 || biome === 'alpine') {
      nicheBuckets.mountain.push({
        cellId: c,
        score: hab + (elev > 900 ? 0.55 : 0.25) + Math.min(0.8, hood.maxRelief / 400),
      });
    } else if (FOREST_BIOMES.has(biome)) {
      nicheBuckets.forest.push({
        cellId: c,
        score: hab + Math.min(0.6, cells.precipMm[c]! / 2000),
      });
    } else if (hood.oceanNeighbors > 0 || biome === 'wetland') {
      const isIsland = hood.oceanNeighbors > 0 && hood.landNeighbors <= 2;
      nicheBuckets['coast-wetland'].push({
        cellId: c,
        score: hab + (isIsland ? 0.65 : 0.2) + (biome === 'wetland' ? 0.5 : 0),
      });
    } else if (biome === 'desert' || biome === 'savanna' || biome === 'mediterranean-scrub') {
      nicheBuckets.arid.push({ cellId: c, score: hab + (flux > 3 ? 0.45 : 0.15) });
    } else if (biome === 'temperate-grassland' || biome === 'tundra') {
      nicheBuckets.grassland.push({ cellId: c, score: hab + (hood.oceanNeighbors === 0 ? 0.35 : 0.1) });
    }
  }
  for (const niche of NICHE_ORDER) {
    nicheBuckets[niche].sort((a, b) => (b.score !== a.score ? b.score - a.score : a.cellId - b.cellId));
  }
  const minoritySpacing = diagMeters / Math.max(4, targetTotalCount * 1.4);
  const startNicheIdx = epochRng.int(0, NICHE_ORDER.length - 1);
  return {
    allocCultureId, cellSphereId, diagMeters, extinctCultures, habitability, livingCultures, majorCount, minorityNeeded, minoritySpacing,
    neighborhoods, nicheBuckets, pinnedNonLiving, placedOriginSet, placedOrigins, plannedOrigins, sphereById, spheres, startNicheIdx,
    stylePool, unpinnedDryCells,
  };
}

export type CulturesAllocCultureId = ReturnType<typeof culturesAllocCultureId>;
