import { BIOMES, type Biome, PIN_BIOME, type WorldState } from '@fantasy-maps/core';

const BIOME_INDEX: Record<Biome, number> = Object.fromEntries(
  BIOMES.map((b, idx) => [b, idx]),
) as Record<Biome, number>;

const OCEAN_IDX = BIOME_INDEX['ocean'];
const LAKE_IDX = BIOME_INDEX['lake'];
const ICE_IDX = BIOME_INDEX['ice'];
const TUNDRA_IDX = BIOME_INDEX['tundra'];
const ALPINE_IDX = BIOME_INDEX['alpine'];
const WETLAND_IDX = BIOME_INDEX['wetland'];

export function classifyWhittakerBiome(
  tempMeanC: number,
  precipMm: number,
  elevationMeters: number,
  runoffFlux: number,
  isLake: boolean,
): number {
  if (elevationMeters < 0) return OCEAN_IDX;
  if (isLake) return LAKE_IDX;

  // Glacial / Polar Ice
  if (tempMeanC < -4.5 || (elevationMeters > 3100 && tempMeanC < -1.0)) {
    return ICE_IDX;
  }

  // Above Climatic Treeline ('alpine' / 'tundra' / high-montane cloud belt)
  if (elevationMeters > 2450 && tempMeanC < 5.5) return ALPINE_IDX;
  if (tempMeanC < 3.5) {
    return elevationMeters > 2350 ? ALPINE_IDX : TUNDRA_IDX;
  }
  if (elevationMeters >= 1750 && tempMeanC < 7.5) {
    return elevationMeters > 2450 ? ALPINE_IDX : TUNDRA_IDX;
  }
  if (elevationMeters >= 1650 && tempMeanC < 7.0) {
    return TUNDRA_IDX;
  }
  if (elevationMeters > 2700) {
    return precipMm < 350 ? TUNDRA_IDX : ALPINE_IDX;
  }
  if (elevationMeters >= 2000) {
    if (tempMeanC >= 9.5 && precipMm > 1400) return BIOME_INDEX['temperate-rainforest'];
    return precipMm > 1100 ? BIOME_INDEX['boreal-forest'] : TUNDRA_IDX;
  }

  // Wetlands
  if (elevationMeters < 180 && runoffFlux > 28 && precipMm > 500 && tempMeanC >= 3.5) {
    return WETLAND_IDX;
  }

  // Boreal / Montane Conifer Belt
  if (tempMeanC < 8.0) {
    return precipMm < 280
      ? elevationMeters >= 1100
        ? TUNDRA_IDX
        : BIOME_INDEX['temperate-grassland']
      : BIOME_INDEX['boreal-forest'];
  }
  if (elevationMeters >= 1250 && tempMeanC < 11.5) {
    return precipMm < 260 ? TUNDRA_IDX : BIOME_INDEX['boreal-forest'];
  }

  // Alluvial / riparian groundwater moisture bonus along perennial river corridors
  const riparianBonus =
    runoffFlux > 6 ? Math.min(165, (Math.sqrt(runoffFlux) - Math.sqrt(6)) * 28) : 0;
  const effPrecip = precipMm + riparianBonus;

  // Köppen-Whittaker PET aridity boundary for true desert (BW) vs semi-arid steppe/savanna (BS)
  const desertThresholdMm = Math.min(210, 82 + 5.2 * Math.max(0, tempMeanC));

  // Temperate & Cool-Subtropical (8.0 <= tempMeanC < 19.5)
  if (tempMeanC < 19.5) {
    if (effPrecip < desertThresholdMm) return BIOME_INDEX['desert'];
    if (effPrecip < 500) return BIOME_INDEX['temperate-grassland'];
    if (effPrecip < 820 && tempMeanC > 12) return BIOME_INDEX['mediterranean-scrub'];
    if (effPrecip > 1800) return BIOME_INDEX['temperate-rainforest'];
    return BIOME_INDEX['temperate-deciduous-forest'];
  }

  // Warm Subtropical / Tropical (>= 19.5°C)
  if (effPrecip < desertThresholdMm) return BIOME_INDEX['desert'];
  if (effPrecip < 860) return BIOME_INDEX['savanna'];
  if (effPrecip < 1780) return BIOME_INDEX['tropical-seasonal-forest'];
  return BIOME_INDEX['tropical-rainforest'];
}

export function generateBiomes(state: WorldState): void {
  const { mesh, cells } = state;
  const n = mesh.cellCount;

  for (let c = 0; c < n; c++) {
    if ((cells.pinnedMask[c]! & PIN_BIOME) !== 0) continue;
    const isLake = cells.waterbodyId[c]! >= 1;
    cells.biomeId[c] = classifyWhittakerBiome(
      cells.tempMeanC[c]!,
      cells.precipMm[c]!,
      cells.elevationMeters[c]!,
      cells.runoffFlux[c]!,
      isLake,
    );
  }

  // 1 pass of local majority-vote boundary smoothing over non-pinned dry-land cells
  const counts = new Uint16Array(BIOMES.length);
  const nextBiomes = new Uint8Array(n);
  nextBiomes.set(cells.biomeId);

  for (let c = 0; c < n; c++) {
    if ((cells.pinnedMask[c]! & PIN_BIOME) !== 0) continue;
    if (cells.elevationMeters[c]! < 0 || cells.waterbodyId[c] !== -1) continue;

    const curBiome = cells.biomeId[c]!;
    if ((curBiome === ALPINE_IDX || curBiome === ICE_IDX) && cells.elevationMeters[c]! > 2500) {
      continue;
    }

    counts.fill(0);
    let landNbCount = 0;
    let sameCount = 0;
    let bestBiome = curBiome;
    let bestCount = 0;

    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (cells.elevationMeters[nb]! < 0 || cells.waterbodyId[nb] !== -1) continue;
      const nbBiome = cells.biomeId[nb]!;
      if (nbBiome === OCEAN_IDX || nbBiome === LAKE_IDX) continue;
      landNbCount++;
      const updated = counts[nbBiome]! + 1;
      counts[nbBiome] = updated;
      if (nbBiome === curBiome) sameCount++;
      if (updated > bestCount || (updated === bestCount && nbBiome < bestBiome)) {
        bestCount = updated;
        bestBiome = nbBiome;
      }
    }

    if (landNbCount >= 2 && (sameCount === 0 || bestCount / landNbCount >= 0.65)) {
      nextBiomes[c] = bestBiome;
    }
  }
  cells.biomeId.set(nextBiomes);

  // Connected-component micro-speck absorption (< 4 cells on dry land, preserving > 2500m summit caps & PIN_BIOME)
  const compVisited = new Uint8Array(n);
  const bfsQueue = new Int32Array(n);

  for (let pass = 0; pass < 3; pass++) {
    compVisited.fill(0);
    nextBiomes.set(cells.biomeId);
    let absorbedAny = false;

    for (let c = 0; c < n; c++) {
      if (compVisited[c]) continue;
      if (cells.elevationMeters[c]! < 0 || cells.waterbodyId[c] !== -1) continue;

      const compBiome = cells.biomeId[c]!;
      let head = 0;
      let tail = 0;
      bfsQueue[tail++] = c;
      compVisited[c] = 1;
      let minCompElev = Infinity;
      let hasUnpinned = false;

      while (head < tail) {
        const cur = bfsQueue[head++]!;
        const elev = cells.elevationMeters[cur]!;
        if (elev < minCompElev) minCompElev = elev;
        if ((cells.pinnedMask[cur]! & PIN_BIOME) === 0) hasUnpinned = true;

        const s = mesh.cellNeighborOffsets[cur]!;
        const e = mesh.cellNeighborOffsets[cur + 1]!;
        for (let i = s; i < e; i++) {
          const nb = mesh.cellNeighborIds[i]!;
          if (compVisited[nb]) continue;
          if (cells.elevationMeters[nb]! < 0 || cells.waterbodyId[nb] !== -1) continue;
          if (cells.biomeId[nb] === compBiome) {
            compVisited[nb] = 1;
            bfsQueue[tail++] = nb;
          }
        }
      }

      if (tail >= 4 || !hasUnpinned) continue;
      if ((compBiome === ICE_IDX || compBiome === ALPINE_IDX) && minCompElev > 2500) continue;

      counts.fill(0);
      let bestNeighborBiome = -1;
      let bestNeighborCount = 0;

      for (let k = 0; k < tail; k++) {
        const cur = bfsQueue[k]!;
        const s = mesh.cellNeighborOffsets[cur]!;
        const e = mesh.cellNeighborOffsets[cur + 1]!;
        for (let i = s; i < e; i++) {
          const nb = mesh.cellNeighborIds[i]!;
          if (cells.elevationMeters[nb]! < 0 || cells.waterbodyId[nb] !== -1) continue;
          const nbBiome = cells.biomeId[nb]!;
          if (nbBiome === compBiome || nbBiome === OCEAN_IDX || nbBiome === LAKE_IDX) continue;
          const updated = counts[nbBiome]! + 1;
          counts[nbBiome] = updated;
          if (
            updated > bestNeighborCount ||
            (updated === bestNeighborCount && nbBiome < bestNeighborBiome)
          ) {
            bestNeighborCount = updated;
            bestNeighborBiome = nbBiome;
          }
        }
      }

      if (bestNeighborBiome >= 0) {
        for (let k = 0; k < tail; k++) {
          const cur = bfsQueue[k]!;
          if ((cells.pinnedMask[cur]! & PIN_BIOME) === 0) {
            nextBiomes[cur] = bestNeighborBiome;
            absorbedAny = true;
          }
        }
      }
    }

    cells.biomeId.set(nextBiomes);
    if (!absorbedAny && pass >= 1) break;
  }
}
