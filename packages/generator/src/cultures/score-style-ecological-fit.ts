// `scoreStyleEcologicalFit`, `scoreRegionalEcologicalFit`, `selectNamebaseIdForStyle`, `resolveNamebaseById`, `deriveCultureType`, `isRefugiumCell`.
import { getBuiltInNamebase, getNamebasesForStyle } from '../namebases.js';
import { type CellNeighborhood, FOREST_BIOMES, inspectCellNeighborhood, STYLE_TO_NAMEBASE_IDS } from './is-style-biomically-plausible.js';
import {
  type ArchitecturalStyle,
  type Biome,
  BIOMES,
  createPrng,
  CULTURE_TYPES,
  type CultureType,
  type WorldState,
} from '@fantasy-maps/core';

export function scoreStyleEcologicalFit(
  style: ArchitecturalStyle,
  elev: number,
  biome: Biome,
  temp: number,
  precip: number,
  flux: number,
  hood: CellNeighborhood,
): number {
  const { oceanNeighbors, lakeNeighbors, landNeighbors, maxRelief } = hood;
  const isIsland = oceanNeighbors > 0 && landNeighbors <= 2;
  const isMountain = elev > 900 || maxRelief > 260 || biome === 'alpine';
  const isForest = FOREST_BIOMES.has(biome);
  const isCoastOrWetland = oceanNeighbors > 0 || biome === 'wetland';
  const isAridOrSavanna =
    biome === 'desert' || biome === 'savanna' || biome === 'mediterranean-scrub';
  const isGrassland = biome === 'temperate-grassland';
  const isLushValley =
    elev < 450 && temp >= 5 && temp <= 25 && precip >= 450 && !isAridOrSavanna;

  switch (style) {
    case 'subterranean-hold':
      return (isMountain ? 2.4 : elev > 600 ? 1.1 : 0.1) + (maxRelief > 260 ? 0.6 : 0);
    case 'xianxia-celestial':
      return (
        (isMountain ? 2.3 : elev > 600 ? 1.0 : 0.1) +
        (precip > 500 ? 0.5 : 0) +
        (maxRelief > 200 ? 0.3 : 0)
      );
    case 'andean':
      return (isMountain ? 2.3 : elev > 650 ? 1.1 : 0.1) + (elev > 1200 ? 0.6 : 0);
    case 'cyclopean-primordial':
      return (
        (isMountain ? 2.1 : 0.2) +
        (biome === 'tundra' || biome === 'alpine' ? 0.7 : 0) +
        (oceanNeighbors > 0 && maxRelief > 200 ? 0.5 : 0)
      );
    case 'east-southern-african':
      return (
        (isMountain ? 1.8 : 0) +
        (isCoastOrWetland && temp > 14 ? 1.7 : 0) +
        (biome === 'savanna' ? 1.5 : 0) +
        (elev > 500 ? 0.5 : 0.1)
      );
    case 'sylvan-canopy':
      return (
        (isForest ? 2.4 : 0.15) +
        (biome === 'temperate-rainforest' || biome === 'temperate-deciduous-forest' ? 0.5 : 0)
      );
    case 'living-flora':
      return (
        (isForest ? 2.2 : 0.1) +
        (biome === 'tropical-rainforest' ||
        biome === 'temperate-rainforest' ||
        biome === 'wetland'
          ? 0.7
          : 0) +
        (precip > 900 ? 0.4 : 0)
      );
    case 'maya':
      return (
        (isForest ? 2.0 : 0.15) +
        ((biome === 'tropical-rainforest' || biome === 'tropical-seasonal-forest') && temp > 16
          ? 0.9
          : 0)
      );
    case 'eastern-slavic':
      return (
        (isForest ? 2.0 : 0.25) +
        ((biome === 'boreal-forest' || biome === 'temperate-deciduous-forest') && temp < 14
          ? 0.7
          : 0) +
        (flux > 5 ? 0.3 : 0)
      );
    case 'mississippian':
      return (
        (isForest ? 1.9 : 0.25) +
        (flux > 5 && elev < 450 ? 0.7 : 0) +
        (biome === 'wetland' ? 0.6 : 0)
      );
    case 'naga-amphibious':
      return (
        (isCoastOrWetland ? 2.1 : 0.1) +
        (biome === 'wetland' ? 1.1 : 0) +
        (elev < 180 && flux > 6 ? 0.5 : 0)
      );
    case 'polynesian':
      return (oceanNeighbors > 0 ? 2.0 : 0.05) + (isIsland ? 1.0 : 0) + (temp > 12 ? 0.4 : 0);
    case 'norse-scandinavian':
      return (
        (oceanNeighbors > 0 ? 1.9 : 0.15) +
        (temp < 10 ? 0.9 : 0) +
        (biome === 'boreal-forest' || biome === 'tundra' ? 0.4 : 0)
      );
    case 'greco-roman':
      return (
        (oceanNeighbors > 0 ? 1.9 : 0.25) +
        (biome === 'mediterranean-scrub' ? 0.8 : 0) +
        (temp >= 10 && temp <= 23 ? 0.4 : 0)
      );
    case 'southeast-asian':
      return (
        (isCoastOrWetland ? 1.8 : 0.2) +
        (temp > 18 && precip > 800 ? 0.9 : 0) +
        (biome === 'tropical-rainforest' || biome === 'tropical-seasonal-forest' ? 0.4 : 0)
      );
    case 'islamic-persianate':
      return (
        (isAridOrSavanna ? 2.3 : 0.2) +
        (biome === 'desert' || biome === 'mediterranean-scrub' ? 0.5 : 0)
      );
    case 'egyptian-mesopotamian':
      return (isAridOrSavanna ? 2.1 : 0.15) + (flux > 4 ? 0.7 : 0) + (elev < 400 ? 0.4 : 0);
    case 'west-african':
      return (
        (isAridOrSavanna ? 2.1 : 0.15) +
        (biome === 'savanna' || biome === 'tropical-seasonal-forest' ? 0.7 : 0) +
        (temp > 18 ? 0.3 : 0)
      );
    case 'puebloan':
      return (isAridOrSavanna ? 2.1 : 0.15) + (elev > 400 && precip < 500 ? 0.8 : 0);
    case 'insectoid-hive':
      return (
        (isAridOrSavanna ? 2.0 : isGrassland ? 1.9 : 0.2) + (precip < 650 ? 0.4 : 0)
      );
    case 'nomadic':
      return (
        (isGrassland ? 2.5 : biome === 'savanna' || biome === 'tundra' ? 1.5 : 0.15) +
        (oceanNeighbors === 0 ? 0.4 : 0)
      );
    case 'medieval-european':
      return (
        (isLushValley ? 2.1 : isGrassland ? 1.9 : 0.3) + (temp >= 5 && temp <= 18 ? 0.5 : 0)
      );
    case 'hillside-burrow':
      return (
        (isLushValley ? 2.3 : 0.2) + (elev >= 80 && elev < 450 && maxRelief < 220 ? 0.6 : 0)
      );
    case 'south-asian':
      return (
        (isLushValley ? 2.1 : 0.2) + (temp > 17 && (flux > 4 || precip > 750) ? 0.7 : 0)
      );
    case 'east-asian':
      return (isLushValley ? 2.2 : 0.25) + (temp >= 8 && temp <= 21 && flux > 4 ? 0.6 : 0);
    case 'central-mexican':
      return (
        (isLushValley ? 1.9 : 0.25) +
        (elev >= 200 && elev <= 1100 ? 0.6 : 0) +
        (lakeNeighbors > 0 ? 0.4 : 0)
      );
    case 'clockwork-automaton': {
      const isFlatPlateau = elev >= 350 && elev <= 1150 && hood.maxRelief <= 160;
      const isMineralInterior =
        (isAridOrSavanna || isGrassland) && hood.oceanNeighbors === 0;
      const isGeometricNexus = hood.landNeighbors >= 6 && hood.oceanNeighbors === 0;
      return (
        (isFlatPlateau ? 2.1 : elev >= 250 && hood.maxRelief <= 200 ? 1.1 : 0.15) +
        (isMineralInterior ? 0.65 : 0) +
        (isGeometricNexus ? 0.35 : 0)
      );
    }
  }
}

export function scoreRegionalEcologicalFit(
  state: WorldState,
  style: ArchitecturalStyle,
  centerCell: number,
  dryLandMask: Uint8Array,
  neighborhoods: Array<CellNeighborhood | undefined>,
): number {
  const { mesh, cells } = state;
  const sampleCells: number[] = [centerCell];
  const s = mesh.cellNeighborOffsets[centerCell]!;
  const e = mesh.cellNeighborOffsets[centerCell + 1]!;
  for (let i = s; i < e; i++) {
    const nb = mesh.cellNeighborIds[i]!;
    if (dryLandMask[nb] === 1) sampleCells.push(nb);
  }
  let sum = 0;
  for (let i = 0; i < sampleCells.length; i++) {
    const c = sampleCells[i]!;
    const hood = neighborhoods[c] ?? inspectCellNeighborhood(state, c);
    sum += scoreStyleEcologicalFit(
      style,
      cells.elevationMeters[c]!,
      BIOMES[cells.biomeId[c]!]!,
      cells.tempMeanC[c]!,
      cells.precipMm[c]!,
      cells.runoffFlux[c]!,
      hood,
    );
  }
  return sum / sampleCells.length;
}

export function selectNamebaseIdForStyle(
  state: WorldState,
  style: ArchitecturalStyle,
  rng: ReturnType<typeof createPrng>,
): string {
  const stateMatches = state.namebases.filter((nb) => nb.architecturalStyleHint === style);
  if (stateMatches.length > 0) {
    return rng.pick(stateMatches).id;
  }
  const builtInMatches = getNamebasesForStyle(style).filter(
    (nb) => nb.architecturalStyleHint === style,
  );
  if (builtInMatches.length > 0) {
    return rng.pick(builtInMatches).id;
  }
  return rng.pick(STYLE_TO_NAMEBASE_IDS[style]);
}

export function resolveNamebaseById(state: WorldState, namebaseId: string) {
  const match = state.namebases.find((nb) => nb.id === namebaseId);
  if (match) return match;
  try {
    return getBuiltInNamebase(namebaseId);
  } catch {
    return state.namebases[0] ?? getBuiltInNamebase('medieval-romance');
  }
}

export function deriveCultureType(
  state: WorldState,
  cellId: number,
  hood: CellNeighborhood,
  style: ArchitecturalStyle,
  rng: ReturnType<typeof createPrng>,
): CultureType {
  const { cells } = state;
  const elev = cells.elevationMeters[cellId]!;
  const biome = BIOMES[cells.biomeId[cellId]!]!;
  const flux = cells.runoffFlux[cellId]!;
  const isIsland = hood.oceanNeighbors > 0 && hood.landNeighbors <= 2;

  let candidate: CultureType = 'generic';
  if (hood.lakeNeighbors > 0 && hood.oceanNeighbors === 0) {
    candidate = 'lake';
  } else if (
    hood.oceanNeighbors >= 2 ||
    isIsland ||
    (hood.oceanNeighbors >= 1 &&
      (style === 'polynesian' ||
        style === 'norse-scandinavian' ||
        style === 'naga-amphibious' ||
        rng.next() < 0.65))
  ) {
    candidate = 'naval';
  } else if (elev > 750 || hood.maxRelief > 240 || biome === 'alpine') {
    candidate = 'highland';
  } else if (flux >= 9) {
    candidate = 'river';
  } else if (biome === 'temperate-grassland' || biome === 'savanna' || biome === 'desert') {
    candidate = 'nomadic';
  } else if (FOREST_BIOMES.has(biome) || biome === 'tundra' || biome === 'wetland') {
    candidate = 'hunting';
  }

  return CULTURE_TYPES.includes(candidate) ? candidate : 'generic';
}

export function isRefugiumCell(state: WorldState, c: number, hood: CellNeighborhood): boolean {
  const elev = state.cells.elevationMeters[c]!;
  const biome = BIOMES[state.cells.biomeId[c]!]!;
  return (
    elev > 750 ||
    hood.maxRelief > 240 ||
    biome === 'alpine' ||
    biome === 'wetland' ||
    FOREST_BIOMES.has(biome) ||
    (hood.oceanNeighbors > 0 && hood.landNeighbors <= 2)
  );
}
