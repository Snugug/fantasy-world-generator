import { BIOMES, type Biome, PIN_BIOME, type WorldState } from '@fantasy-maps/core';

const BIOME_INDEX: Record<Biome, number> = Object.fromEntries(
  BIOMES.map((b, idx) => [b, idx]),
) as Record<Biome, number>;

export function classifyWhittakerBiome(
  tempMeanC: number,
  precipMm: number,
  elevationMeters: number,
  runoffFlux: number,
  isLake: boolean,
): number {
  if (elevationMeters < 0) return BIOME_INDEX['ocean'];
  if (isLake) return BIOME_INDEX['lake'];
  if (tempMeanC < -6) return BIOME_INDEX['ice'];
  if (elevationMeters > 2600 && tempMeanC < 4) return BIOME_INDEX['alpine'];
  if (tempMeanC < 0) return BIOME_INDEX['tundra'];
  if (elevationMeters < 220 && runoffFlux > 35 && precipMm > 700) return BIOME_INDEX['wetland'];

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
  for (let c = 0; c < mesh.cellCount; c++) {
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
}
