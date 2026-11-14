import { BIOMES, type Biome, PIN_BIOME, type WorldState } from '@fantasy-maps/core';

const BIOME_INDEX: Record<Biome, number> = Object.fromEntries(
  BIOMES.map((b, idx) => [b, idx]),
) as Record<Biome, number>;

const OCEAN_IDX = BIOME_INDEX['ocean'];
const LAKE_IDX = BIOME_INDEX['lake'];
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
  if (tempMeanC < -6) return BIOME_INDEX['ice'];
  if (elevationMeters > 2600 && tempMeanC < 4) return ALPINE_IDX;
  if (tempMeanC < 0) return BIOME_INDEX['tundra'];
  if (elevationMeters < 220 && runoffFlux > 35 && precipMm > 700) return WETLAND_IDX;

  if (tempMeanC < 6) {
    return precipMm < 320 ? BIOME_INDEX['temperate-grassland'] : BIOME_INDEX['boreal-forest'];
  }
  if (tempMeanC < 18) {
    if (precipMm < 260) return BIOME_INDEX['desert'];
    if (precipMm < 520) return BIOME_INDEX['temperate-grassland'];
    if (precipMm < 820 && tempMeanC > 12) return BIOME_INDEX['mediterranean-scrub'];
    if (precipMm > 1800) return BIOME_INDEX['temperate-rainforest'];
    return BIOME_INDEX['temperate-deciduous-forest'];
  }
  // Tropical / Subtropical (>= 18°C)
  if (precipMm < 300) return BIOME_INDEX['desert'];
  if (precipMm < 900) return BIOME_INDEX['savanna'];
  if (precipMm < 1850) return BIOME_INDEX['tropical-seasonal-forest'];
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

  // 2 passes of neighbor majority-vote despiking over non-pinned dry-land cells
  const counts = new Uint8Array(BIOMES.length);
  const nextBiomes = new Uint8Array(n);

  for (let pass = 0; pass < 2; pass++) {
    nextBiomes.set(cells.biomeId);

    for (let c = 0; c < n; c++) {
      if ((cells.pinnedMask[c]! & PIN_BIOME) !== 0) continue;
      if (cells.elevationMeters[c]! < 0 || cells.waterbodyId[c] !== -1) continue;

      const curBiome = cells.biomeId[c]!;
      if (curBiome === ALPINE_IDX && cells.elevationMeters[c]! > 2500) continue;
      if (curBiome === WETLAND_IDX && cells.runoffFlux[c]! > 25) continue;

      counts.fill(0);
      let landNbCount = 0;
      let sameCount = 0;
      let bestBiome = curBiome;
      let bestCount = 0;

      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        const nbBiome = cells.biomeId[nb]!;
        if (nbBiome === OCEAN_IDX || nbBiome === LAKE_IDX) continue;
        landNbCount++;
        const updated = (counts[nbBiome]! + 1);
        counts[nbBiome] = updated;
        if (nbBiome === curBiome) sameCount++;
        if (updated > bestCount || (updated === bestCount && nbBiome < bestBiome)) {
          bestCount = updated;
          bestBiome = nbBiome;
        }
      }

      if (landNbCount < 2) continue;
      if (sameCount === 0 || bestCount / landNbCount >= 0.6) {
        nextBiomes[c] = bestBiome;
      }
    }

    cells.biomeId.set(nextBiomes);
  }
}
