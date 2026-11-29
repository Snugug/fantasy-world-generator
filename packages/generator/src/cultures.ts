import {
  BIOMES,
  CULTURE_PALETTE,
  CULTURE_TYPES,
  DEFAULT_MAP_WIDTH_KM,
  DEFAULT_WORLD_TONE,
  PIN_CULTURE,
  createPrng,
  deriveSeed,
  getStylesForTone,
  isLivingCulture,
  resolveSettlementScaleBand,
  type ArchitecturalSphere,
  type ArchitecturalStyle,
  type Biome,
  type Culture,
  type CultureType,
  type MeshGraph,
  type Polity,
  type Settlement,
  type SettlementArchitecture,
  type WorldState,
} from '@fantasy-maps/core';
import { haversineMeters } from './det-geo.js';
import { detCos, detExp, detPow } from './det-math.js';
import { generateLanguagesSpread, recomputeLanguages, seedLanguages } from './languages.js';
import { MinHeap } from './min-heap.js';
import { getBuiltInNamebase, getNamebasesForStyle } from './namebases.js';
import { generateCultureEthnonym } from './naming.js';
import { buildSettlementGraph } from './settlement-graph.js';
import { synthesizeSettlementOntologies } from './settlement-ontology.js';

const DEG_TO_RAD = Math.PI / 180;

const ANCIENT_MONUMENTAL_STYLES: ReadonlySet<ArchitecturalStyle> = new Set<ArchitecturalStyle>([
  'greco-roman',
  'egyptian-mesopotamian',
  'maya',
  'andean',
  'cyclopean-primordial',
]);

const STYLE_TO_NAMEBASE_IDS: Readonly<Record<ArchitecturalStyle, readonly string[]>> = {
  'greco-roman': ['classical-greek', 'classical-latin'],
  'medieval-european': ['medieval-romance', 'old-germanic'],
  'norse-scandinavian': ['old-norse'],
  'eastern-slavic': ['old-east-slavic'],
  'islamic-persianate': ['classical-arabic', 'classical-persian'],
  'egyptian-mesopotamian': ['ancient-hebrew', 'akkadian-sumerian', 'ancient-egyptian'],
  'south-asian': ['sanskrit'],
  'southeast-asian': ['khmer-mon'],
  'east-asian': ['classical-chinese'],
  nomadic: ['turko-mongolic'],
  'west-african': ['mande-yoruba'],
  'east-southern-african': ['bantu-swahili'],
  mississippian: ['muskogean-cahokian'],
  puebloan: ['ancestral-puebloan'],
  'central-mexican': ['classical-nahuatl'],
  maya: ['classic-mayan'],
  andean: ['imperial-quechua'],
  polynesian: ['proto-polynesian'],
  'subterranean-hold': ['khuzdul-dwarven', 'goblinoid', 'underdark-drow'],
  'hillside-burrow': ['shire-halfling'],
  'sylvan-canopy': ['sylvan-elven', 'high-elvish'],
  'xianxia-celestial': ['xianxia-immortal', 'celestial-empyrean'],
  'naga-amphibious': ['abyssal-naga'],
  'cyclopean-primordial': [
    'primordial-titan',
    'draconic',
    'black-orcish',
    'giant-jotun',
    'infernal-abyssal',
  ],
  'insectoid-hive': ['chitin-hive'],
  'living-flora': ['verdant-flora'],
  'clockwork-automaton': ['axiomatic-modron'],
};

const FOREST_BIOMES: ReadonlySet<Biome> = new Set<Biome>([
  'temperate-deciduous-forest',
  'temperate-rainforest',
  'boreal-forest',
  'tropical-rainforest',
  'tropical-seasonal-forest',
]);

/**
 * Architectural styles whose physical premise requires a specific ecological environment
 * (e.g., giant canopy trees require forests; mountain delves require high relief/elevation;
 * amphibious canal-cities require coasts, lakes, wetlands, or major rivers).
 */
export const HARD_BIOME_STYLES: ReadonlySet<ArchitecturalStyle> = new Set<ArchitecturalStyle>([
  'sylvan-canopy',
  'living-flora',
  'subterranean-hold',
  'xianxia-celestial',
  'hillside-burrow',
  'naga-amphibious',
  'polynesian',
]);

export function isStyleBiomicallyPlausible(
  style: ArchitecturalStyle,
  elev: number,
  biome: Biome,
  temp: number,
  precip: number,
  flux: number,
  hood: CellNeighborhood,
): boolean {
  switch (style) {
    case 'sylvan-canopy':
      return FOREST_BIOMES.has(biome);
    case 'living-flora':
      return (FOREST_BIOMES.has(biome) || biome === 'wetland') && precip >= 600;
    case 'subterranean-hold':
    case 'xianxia-celestial':
      return elev >= 450 || hood.maxRelief >= 180 || biome === 'alpine';
    case 'hillside-burrow':
      return (
        (biome === 'temperate-deciduous-forest' ||
          biome === 'temperate-grassland' ||
          biome === 'mediterranean-scrub' ||
          biome === 'temperate-rainforest') &&
        elev < 900 &&
        temp >= 2 &&
        temp <= 24
      );
    case 'naga-amphibious':
      return hood.oceanNeighbors > 0 || hood.lakeNeighbors > 0 || biome === 'wetland' || flux >= 8;
    case 'polynesian':
      return hood.oceanNeighbors > 0 && temp >= 10;
    default:
      return true;
  }
}

function adaptStyleToCellBiome(
  style: ArchitecturalStyle,
  state: WorldState,
  cellId: number,
  stylePool: readonly ArchitecturalStyle[],
): ArchitecturalStyle {
  if (!HARD_BIOME_STYLES.has(style)) return style;
  if (cellId < 0 || cellId >= state.mesh.cellCount) return style;
  const { cells } = state;
  const elev = cells.elevationMeters[cellId]!;
  const biome = BIOMES[cells.biomeId[cellId]!]!;
  const temp = cells.tempMeanC[cellId]!;
  const precip = cells.precipMm[cellId]!;
  const flux = cells.runoffFlux[cellId]!;
  const hood = inspectCellNeighborhood(state, cellId);
  if (isStyleBiomicallyPlausible(style, elev, biome, temp, precip, flux, hood)) {
    return style;
  }
  let bestStyle: ArchitecturalStyle = 'medieval-european';
  let bestScore = -Infinity;
  for (const cand of stylePool) {
    if (!isStyleBiomicallyPlausible(cand, elev, biome, temp, precip, flux, hood)) continue;
    let score = scoreStyleEcologicalFit(cand, elev, biome, temp, precip, flux, hood);
    if (HARD_BIOME_STYLES.has(cand)) score -= 0.45;
    if (score > bestScore) {
      bestScore = score;
      bestStyle = cand;
    }
  }
  return bestStyle;
}

type EcologicalNiche = 'mountain' | 'forest' | 'coast-wetland' | 'arid' | 'grassland';

const NICHE_ORDER: readonly EcologicalNiche[] = [
  'mountain',
  'forest',
  'coast-wetland',
  'arid',
  'grassland',
];

interface CellNeighborhood {
  oceanNeighbors: number;
  lakeNeighbors: number;
  landNeighbors: number;
  maxRelief: number;
}

export function countAdjacentOceanCells(state: WorldState, c: number): number {
  const { mesh, cells } = state;
  if (cells.elevationMeters[c]! < 0 || cells.waterbodyId[c]! >= 0) return 0;
  let count = 0;
  const s = mesh.cellNeighborOffsets[c]!;
  const e = mesh.cellNeighborOffsets[c + 1]!;
  for (let i = s; i < e; i++) {
    if (cells.waterbodyId[mesh.cellNeighborIds[i]!] === 0) count++;
  }
  return count;
}

function inspectCellNeighborhood(state: WorldState, c: number): CellNeighborhood {
  const { mesh, cells } = state;
  const elev = cells.elevationMeters[c]!;
  const s = mesh.cellNeighborOffsets[c]!;
  const e = mesh.cellNeighborOffsets[c + 1]!;
  let oceanNeighbors = 0;
  let lakeNeighbors = 0;
  let landNeighbors = 0;
  let maxRelief = 0;

  for (let i = s; i < e; i++) {
    const nb = mesh.cellNeighborIds[i]!;
    const wid = cells.waterbodyId[nb]!;
    if (wid === 0) oceanNeighbors++;
    else if (wid > 0) lakeNeighbors++;
    else landNeighbors++;
    const nbElev = Math.max(0, cells.elevationMeters[nb]!);
    maxRelief = Math.max(maxRelief, Math.abs(elev - nbElev));
  }

  return { oceanNeighbors, lakeNeighbors, landNeighbors, maxRelief };
}

export function scoreCellHabitability(state: WorldState, c: number): number {
  const { mesh, cells } = state;
  const elev = cells.elevationMeters[c]!;
  if (elev < 0 || cells.waterbodyId[c]! >= 0) return 0;

  const biome = BIOMES[cells.biomeId[c]!]!;
  if (biome === 'ice' || biome === 'alpine') return 0.02;

  const temp = cells.tempMeanC[c]!;
  const tempScore =
    temp >= 2 && temp <= 28
      ? 1.0
      : temp >= -10 && temp < 2
        ? 0.68 + ((temp + 10) / 12) * 0.32
        : temp > 28 && temp <= 30
          ? 0.9 + ((30 - temp) / 2) * 0.1
          : temp < -10
            ? Math.max(0.05, 0.68 * (1 - (-10 - temp) / 16))
            : Math.max(0.08, 0.9 * (1 - (temp - 30) / 14));

  const precip = cells.precipMm[c]!;
  const flux = Math.max(0, cells.runoffFlux[c]!);
  const alluvialMm = flux > 1 ? Math.min(600, Math.sqrt(flux) * 70) : 0;
  const effectiveWaterMm = precip + alluvialMm;
  const waterScore =
    effectiveWaterMm >= 350 && effectiveWaterMm <= 1800
      ? 0.95 + ((effectiveWaterMm - 350) / 1450) * 0.1
      : effectiveWaterMm < 350
        ? Math.max(0.08, (effectiveWaterMm / 350) * 0.95)
        : Math.max(0.75, 1.05 - ((effectiveWaterMm - 1800) / 2600) * 0.3);

  let elevScore = elev < 750 ? 1.0 : Math.max(0.15, 1 - (elev - 750) / 2300);
  if (elev >= 500) {
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    let higherCount = 0;
    let minNbElev = Infinity;
    let maxNbElev = 0;
    let maxRelief = 0;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      const nbElev = cells.elevationMeters[nb]!;
      if (nbElev > elev) higherCount++;
      if (nbElev > maxNbElev) maxNbElev = nbElev;
      const nbDry = nbElev >= 0 && cells.waterbodyId[nb] === -1 ? nbElev : 0;
      if (nbDry < minNbElev) minNbElev = nbDry;
      maxRelief = Math.max(maxRelief, Math.abs(elev - Math.max(0, nbElev)));
    }
    const maxDrop = elev - (Number.isFinite(minNbElev) ? minNbElev : 0);
    if (higherCount === 0 && maxDrop >= 60) {
      elevScore *= 0.14;
    } else if (higherCount <= 1 && maxDrop >= 90) {
      elevScore *= 0.28;
    } else if (maxRelief > 260 || maxNbElev >= 760 || elev >= 620) {
      elevScore *= 0.34;
    }
  }

  let biomeFactor = 0.85;
  let arableBonus = 0;
  if (
    biome === 'temperate-deciduous-forest' ||
    biome === 'temperate-grassland' ||
    biome === 'mediterranean-scrub' ||
    biome === 'savanna' ||
    biome === 'tropical-seasonal-forest'
  ) {
    biomeFactor = 1.0;
    arableBonus = elev < 750 ? 0.16 : 0.06;
  } else if (
    biome === 'boreal-forest' ||
    biome === 'tropical-rainforest' ||
    biome === 'temperate-rainforest'
  ) {
    biomeFactor = 0.9;
    arableBonus = elev < 750 ? 0.08 : 0;
  } else if (biome === 'wetland') {
    biomeFactor = 0.72;
  } else if (biome === 'tundra') {
    biomeFactor = 0.55;
  } else if (biome === 'desert') {
    biomeFactor = flux >= 6 ? 0.95 : 0.45;
    arableBonus = flux >= 10 && elev < 750 ? 0.12 : 0;
  }

  const riverBonus = Math.min(0.42, flux / 30);
  const oceanNeighbors = countAdjacentOceanCells(state, c);
  const harborBonus =
    oceanNeighbors === 1 || oceanNeighbors === 2
      ? 0.36
      : oceanNeighbors >= 3
        ? 0.22
        : 0;
  const estuaryBonus = oceanNeighbors > 0 && flux >= 9 ? 0.24 : 0;
  const inlandConfluenceBonus =
    oceanNeighbors === 0 && flux >= 9 ? Math.min(0.26, 0.08 + Math.sqrt(flux) * 0.032) : 0;

  return (
    tempScore * waterScore * elevScore * biomeFactor +
    arableBonus +
    riverBonus +
    harborBonus +
    estuaryBonus +
    inlandConfluenceBonus
  );
}

export function isCellTooClose(
  mesh: MeshGraph,
  cellId: number,
  placedCells: readonly number[],
  minDistMeters: number,
  planetRadiusMeters: number,
): boolean {
  if (minDistMeters <= 0 || placedCells.length === 0) return false;
  const cLon = mesh.cellLon[cellId]!;
  const cLat = mesh.cellLat[cellId]!;
  const metersPerDegLat = DEG_TO_RAD * planetRadiusMeters;

  for (let i = 0; i < placedCells.length; i++) {
    const pc = placedCells[i]!;
    const pcLat = mesh.cellLat[pc]!;
    if (Math.abs(cLat - pcLat) * metersPerDegLat * 0.999 >= minDistMeters) continue;
    if (haversineMeters(cLon, cLat, mesh.cellLon[pc]!, pcLat, planetRadiusMeters) < minDistMeters) {
      return true;
    }
  }
  return false;
}

function scoreStyleEcologicalFit(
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

function scoreRegionalEcologicalFit(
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

function selectNamebaseIdForStyle(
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

function resolveNamebaseById(state: WorldState, namebaseId: string) {
  const match = state.namebases.find((nb) => nb.id === namebaseId);
  if (match) return match;
  try {
    return getBuiltInNamebase(namebaseId);
  } catch {
    return state.namebases[0] ?? getBuiltInNamebase('medieval-romance');
  }
}

function deriveCultureType(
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

function isRefugiumCell(state: WorldState, c: number, hood: CellNeighborhood): boolean {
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

function cultureStepMultiplier(
  state: WorldState,
  cultureType: CultureType,
  fromCell: number,
  toCell: number,
  majorRiverFlux: number,
  hoodTo: CellNeighborhood,
  architecturalStyle?: ArchitecturalStyle,
): number {
  const { cells } = state;
  const widFrom = cells.waterbodyId[fromCell]!;
  const widTo = cells.waterbodyId[toCell]!;
  const elevTo = cells.elevationMeters[toCell]!;

  if (widTo === 0) {
    const embarkPenalty =
      widFrom === -1 ? (cultureType === 'naval' || cultureType === 'lake' ? 1.4 : 4.2) : 0;
    if (cultureType === 'naval') {
      return (elevTo > -650 ? 1.35 : 4.8) + embarkPenalty;
    }
    if (cultureType === 'river' || cultureType === 'lake' || cultureType === 'generic') {
      return (elevTo > -650 ? 4.8 : 13.5) + embarkPenalty;
    }
    return (elevTo > -650 ? 6.5 : 16.0) + embarkPenalty;
  }
  if (widTo >= 1) {
    if (cultureType === 'lake' || cultureType === 'naval') return 1.15;
    if (cultureType === 'river') return 2.1;
    return 4.0;
  }

  const elevFrom = Math.max(0, cells.elevationMeters[fromCell]!);
  const climb = Math.abs(elevTo - elevFrom);

  let elevFactor: number;
  if (cultureType === 'highland') {
    elevFactor = elevTo >= 500 ? 0.82 : 1.05;
  } else if (elevTo <= 550) {
    elevFactor = 0.9 + climb / 1000;
  } else if (elevTo <= 1300) {
    elevFactor = 1.2 + (elevTo - 550) / 700 + climb / 800;
  } else {
    elevFactor = Math.min(6.5, 2.8 + (elevTo - 1300) / 400 + climb / 600);
  }

  const biome = BIOMES[cells.biomeId[toCell]!]!;
  let biomeFactor = 1.0;
  if (cultureType === 'naval') {
    biomeFactor = hoodTo.oceanNeighbors > 0 ? 0.72 : 1.22;
  } else if (cultureType === 'nomadic') {
    if (biome === 'temperate-grassland') biomeFactor = 0.65;
    else if (biome === 'savanna') biomeFactor = 0.72;
    else if (biome === 'mediterranean-scrub') biomeFactor = 0.85;
    else if (biome === 'desert' || biome === 'tundra') biomeFactor = 0.95;
    else if (FOREST_BIOMES.has(biome)) biomeFactor = 2.2;
    else if (biome === 'wetland') biomeFactor = 2.4;
  } else if (cultureType === 'hunting') {
    if (FOREST_BIOMES.has(biome)) biomeFactor = 0.7;
    else if (biome === 'wetland') biomeFactor = 0.85;
    else if (biome === 'tundra') biomeFactor = 0.95;
    else if (biome === 'desert') biomeFactor = 1.9;
  } else if (cultureType === 'river') {
    if (biome === 'wetland') biomeFactor = 0.8;
    else if (biome === 'desert') biomeFactor = 1.5;
  } else if (cultureType === 'lake') {
    if (biome === 'wetland') biomeFactor = 0.8;
    else if (hoodTo.lakeNeighbors > 0) biomeFactor = 0.76;
  } else if (cultureType === 'highland') {
    if (biome === 'alpine') biomeFactor = 0.85;
  } else {
    if (
      biome === 'temperate-grassland' ||
      biome === 'temperate-deciduous-forest' ||
      biome === 'mediterranean-scrub' ||
      biome === 'savanna'
    ) {
      biomeFactor = 0.9;
    } else if (biome === 'desert' || biome === 'tundra' || biome === 'wetland') {
      biomeFactor = 1.45;
    } else if (biome === 'ice' || biome === 'alpine') {
      biomeFactor = 2.3;
    }
  }

  if (
    architecturalStyle &&
    HARD_BIOME_STYLES.has(architecturalStyle) &&
    !isStyleBiomicallyPlausible(
      architecturalStyle,
      elevTo,
      biome,
      cells.tempMeanC[toCell]!,
      cells.precipMm[toCell]!,
      cells.runoffFlux[toCell]!,
      hoodTo,
    )
  ) {
    biomeFactor *= 3.8;
  }

  const fluxTo = cells.runoffFlux[toCell]!;
  let riverFactor = 1.0;
  if (cultureType === 'river') {
    riverFactor = fluxTo >= 4 ? 0.72 : 1.1;
  } else if (cultureType === 'lake') {
    riverFactor = fluxTo >= 4 || hoodTo.lakeNeighbors > 0 ? 0.78 : 1.05;
  } else if (fluxTo > majorRiverFlux) {
    riverFactor = Math.min(3.5, 1.85 + (fluxTo - majorRiverFlux) / (majorRiverFlux * 2.5));
  }

  return elevFactor * biomeFactor * riverFactor;
}

/**
 * Connected dry-land landmass components (4+ cells), returning each major landmass's best habitable
 * cell sorted descending by component size.
 */
function findMajorLandmassAnchors(
  state: WorldState,
  dryLandMask: Uint8Array,
  habitability: Float32Array,
): Array<{ size: number; bestCell: number }> {
  const { mesh } = state;
  const n = mesh.cellCount;
  const visited = new Uint8Array(n);
  const queue = new Int32Array(n);
  const landmasses: Array<{ size: number; bestCell: number }> = [];

  for (let start = 0; start < n; start++) {
    if (dryLandMask[start] === 0 || visited[start] === 1) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    let bestCell = start;
    let bestHab = habitability[start]!;
    while (head < tail) {
      const c = queue[head++]!;
      const hab = habitability[c]!;
      if (hab > bestHab || (hab === bestHab && c < bestCell)) {
        bestHab = hab;
        bestCell = c;
      }
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (dryLandMask[nb] === 1 && visited[nb] === 0) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
    }
    if (tail >= 4) {
      landmasses.push({ size: tail, bestCell });
    }
  }

  landmasses.sort((a, b) => b.size - a.size || a.bestCell - b.bestCell);
  return landmasses;
}

/**
 * Step 1: Seeds 2–5 macro-regional Architectural Spheres filtered by `worldTone` (without forced
 * fantasy mixing or `-100` per-culture uniqueness) and assigns every dry-land cell a sphere ID.
 */
function buildArchitecturalSpheres(
  state: WorldState,
  dryLandMask: Uint8Array,
  habitability: Float32Array,
  neighborhoods: Array<CellNeighborhood | undefined>,
  unpinnedDryCells: readonly number[],
  diagMeters: number,
  stylePool: readonly ArchitecturalStyle[],
  rng: ReturnType<typeof createPrng>,
): { spheres: ArchitecturalSphere[]; cellSphereId: Uint8Array } {
  const { meta, mesh, cells } = state;
  const n = mesh.cellCount;
  const cellSphereId = new Uint8Array(n);
  const landmasses = findMajorLandmassAnchors(state, dryLandMask, habitability);
  const mapWidthKm = meta.params.mapWidthKm ?? DEFAULT_MAP_WIDTH_KM;
  const polityCount = Math.max(1, meta.params.polityCount);

  let rawCount: number;
  if (polityCount <= 1 && landmasses.length <= 1) {
    rawCount = 1;
  } else if (mapWidthKm < 1_200 || polityCount <= 2) {
    rawCount = 2;
  } else if (mapWidthKm < 4_500) {
    rawCount = landmasses.length >= 3 || polityCount >= 10 ? 4 : 3;
  } else {
    rawCount = landmasses.length >= 3 || polityCount >= 12 ? 5 : 4;
  }
  const sphereCount = Math.max(1, Math.min(5, rawCount, unpinnedDryCells.length));

  const anchorCells: number[] = [];
  const anchorSet = new Set<number>();
  const minSpacing = diagMeters / Math.max(1.5, sphereCount * 1.05);

  // Prefer distinct major landmasses first
  for (const lm of landmasses) {
    if (anchorCells.length >= sphereCount) break;
    if (anchorSet.has(lm.bestCell)) continue;
    if (isCellTooClose(mesh, lm.bestCell, anchorCells, minSpacing * 0.55, meta.planetRadiusMeters)) {
      continue;
    }
    anchorCells.push(lm.bestCell);
    anchorSet.add(lm.bestCell);
  }

  // Fill remaining sphere anchors across top habitable regions with progressive spacing
  for (const factor of [1.0, 0.72, 0.45, 0.2, 0]) {
    if (anchorCells.length >= sphereCount) break;
    const spacing = minSpacing * factor;
    for (const c of unpinnedDryCells) {
      if (anchorCells.length >= sphereCount) break;
      if (anchorSet.has(c)) continue;
      if (factor > 0 && habitability[c]! <= 0.12) break;
      if (isCellTooClose(mesh, c, anchorCells, spacing, meta.planetRadiusMeters)) continue;
      anchorCells.push(c);
      anchorSet.add(c);
    }
  }

  const usedSphereStyles = new Set<ArchitecturalStyle>();
  const spheres: ArchitecturalSphere[] = [];
  for (let i = 0; i < anchorCells.length; i++) {
    const anchor = anchorCells[i]!;
    const aElev = cells.elevationMeters[anchor]!;
    const aBiome = BIOMES[cells.biomeId[anchor]!]!;
    const aTemp = cells.tempMeanC[anchor]!;
    const aPrecip = cells.precipMm[anchor]!;
    const aFlux = cells.runoffFlux[anchor]!;
    const aHood = neighborhoods[anchor] ?? inspectCellNeighborhood(state, anchor);

    // Sample neighborhood plausibility so macro-spheres spanning mixed biomes prefer adaptable styles
    const sampleCells: number[] = [anchor];
    const ns = mesh.cellNeighborOffsets[anchor]!;
    const ne = mesh.cellNeighborOffsets[anchor + 1]!;
    for (let k = ns; k < ne; k++) {
      const nb = mesh.cellNeighborIds[k]!;
      if (dryLandMask[nb] === 1) sampleCells.push(nb);
    }

    let bestStyle: ArchitecturalStyle = stylePool[0]!;
    let bestScore = -Infinity;
    for (const style of stylePool) {
      let score = scoreRegionalEcologicalFit(state, style, anchor, dryLandMask, neighborhoods);
      if (HARD_BIOME_STYLES.has(style)) {
        const anchorOk = isStyleBiomicallyPlausible(style, aElev, aBiome, aTemp, aPrecip, aFlux, aHood);
        let matchCount = 0;
        for (const sc of sampleCells) {
          const sh = neighborhoods[sc] ?? inspectCellNeighborhood(state, sc);
          if (
            isStyleBiomicallyPlausible(
              style,
              cells.elevationMeters[sc]!,
              BIOMES[cells.biomeId[sc]!]!,
              cells.tempMeanC[sc]!,
              cells.precipMm[sc]!,
              cells.runoffFlux[sc]!,
              sh,
            )
          ) {
            matchCount++;
          }
        }
        const matchRatio = matchCount / Math.max(1, sampleCells.length);
        if (!anchorOk) score -= 5.0;
        else if (matchRatio < 0.75) score -= 2.6;
        else score -= 0.85;
      }
      if (usedSphereStyles.has(style)) score -= 2.2;
      score += rng.range(0, 0.55);
      if (score > bestScore) {
        bestScore = score;
        bestStyle = style;
      }
    }
    usedSphereStyles.add(bestStyle);
    spheres.push({ id: i + 1, architecturalStyle: bestStyle, originCellId: anchor });
  }

  // Fast terrain-weighted Voronoi flood fill to assign every dry-land cell a sphere ID
  const bestCost = new Float64Array(n);
  bestCost.fill(1e15);
  const heap = new MinHeap();
  for (const sp of spheres) {
    bestCost[sp.originCellId] = 0;
    cellSphereId[sp.originCellId] = sp.id;
    heap.push(sp.originCellId, 0);
  }

  while (heap.size > 0) {
    const top = heap.pop()!;
    const c = top.id;
    if (top.key > bestCost[c]! + 1e-4) continue;
    const sid = cellSphereId[c]!;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      const step = haversineMeters(
        mesh.cellLon[c]!,
        mesh.cellLat[c]!,
        mesh.cellLon[nb]!,
        mesh.cellLat[nb]!,
        meta.planetRadiusMeters,
      );
      const isDry = dryLandMask[nb] === 1;
      const mult = isDry ? (cells.elevationMeters[nb]! > 1100 ? 1.9 : 1.0) : 2.8;
      const next = top.key + step * mult;
      if (next < bestCost[nb]!) {
        bestCost[nb] = next;
        cellSphereId[nb] = sid;
        heap.push(nb, next);
      }
    }
  }

  return { spheres, cellSphereId };
}

function pickPaletteColorForCulture(
  neighborColors: ReadonlySet<string>,
  slotCounts: Int32Array,
  seedOffset: number,
): string {
  // Prefer a 16-slot palette color not used by any adjacent living culture, breaking ties by least-used slot
  let bestSlot = -1;
  let bestCount = Infinity;
  for (let i = 0; i < CULTURE_PALETTE.length; i++) {
    const slot = (seedOffset + i) % CULTURE_PALETTE.length;
    const hex = CULTURE_PALETTE[slot]!.toLowerCase();
    if (neighborColors.has(hex)) continue;
    if (slotCounts[slot]! < bestCount) {
      bestCount = slotCounts[slot]!;
      bestSlot = slot;
    }
  }
  if (bestSlot < 0) {
    bestSlot = seedOffset % CULTURE_PALETTE.length;
    bestCount = slotCounts[bestSlot]!;
    for (let i = 0; i < CULTURE_PALETTE.length; i++) {
      const slot = (seedOffset + i) % CULTURE_PALETTE.length;
      if (slotCounts[slot]! < bestCount) {
        bestCount = slotCounts[slot]!;
        bestSlot = slot;
      }
    }
  }
  slotCounts[bestSlot] = slotCounts[bestSlot]! + 1;
  return CULTURE_PALETTE[bestSlot]!;
}

/**
 * Phase A (Stage 4): Generates macro Architectural Spheres, Epoch 0 extinct precursors with
 * Ward-Perkins survival gradients, Epoch 1 living cultures / conquest waves / refugia / subsumption,
 * living-first 16-slot palette colors, `seedLanguages`, and Markov in-world ethnonyms.
 */
export function generateCultures(state: WorldState): void {
  const { meta, mesh, cells } = state;
  const n = mesh.cellCount;
  const sphereRng = createPrng(deriveSeed(meta.worldSeed, 'stage:cultures:spheres'));
  const epochRng = createPrng(deriveSeed(meta.worldSeed, 'stage:cultures:epochs'));
  const nameRng = createPrng(deriveSeed(meta.worldSeed, 'stage:cultures:names'));

  const pinnedCultures: Culture[] = state.cultures
    .filter((c) => c.pinned)
    .map((c) => ({ ...c, status: c.status ?? 'living' }));

  const reservedIds = new Set<number>(pinnedCultures.map((c) => c.id));
  const dryLandMask = new Uint8Array(n);
  let dryLandCount = 0;

  for (let c = 0; c < n; c++) {
    const isDryLand = cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1;
    if (!isDryLand) {
      cells.cultureId[c] = 0;
      cells.substrateCultureId[c] = 0;
      cells.substrateStrength[c] = 0;
      continue;
    }
    dryLandMask[c] = 1;
    dryLandCount++;
    if ((cells.pinnedMask[c]! & PIN_CULTURE) === 0) {
      cells.cultureId[c] = 0;
      cells.substrateCultureId[c] = 0;
      cells.substrateStrength[c] = 0;
    } else if (cells.cultureId[c]! > 0) {
      reservedIds.add(cells.cultureId[c]!);
    }
  }

  if (dryLandCount === 0) {
    state.architecturalSpheres = [];
    state.cultures = pinnedCultures;
    return;
  }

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
  if (mapWidthKm >= 900 && meta.params.polityCount >= 3 && dryLandCount >= 250) {
    extinctTarget =
      mapWidthKm >= 4_500 && meta.params.polityCount >= 8 && dryLandCount >= 800 ? 2 : 1;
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
  for (let c = 0; c < n; c++) {
    if (dryLandMask[c] === 0) continue;
    const cid = cells.cultureId[c]!;
    if (!livingIdSet.has(cid)) continue;
    let set = livingAdj.get(cid);
    if (!set) {
      set = new Set<number>();
      livingAdj.set(cid, set);
    }
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      const nbCid = cells.cultureId[mesh.cellNeighborIds[i]!]!;
      if (nbCid !== cid && livingIdSet.has(nbCid)) set.add(nbCid);
    }
  }

  const slotCounts = new Int32Array(CULTURE_PALETTE.length);
  const assignedColorById = new Map<number, string>();
  for (const c of allCultures) {
    if (!c.pinned) continue;
    assignedColorById.set(c.id, c.colorHex.toLowerCase());
    const idx = CULTURE_PALETTE.findIndex((h) => h.toLowerCase() === c.colorHex.toLowerCase());
    if (idx >= 0) slotCounts[idx] = slotCounts[idx]! + 1;
  }

  for (let i = 0; i < finalLiving.length; i++) {
    const c = finalLiving[i]!;
    if (c.pinned) continue;
    const nbColors = new Set<string>();
    for (const nbId of livingAdj.get(c.id) ?? []) {
      const col = assignedColorById.get(nbId);
      if (col) nbColors.add(col);
    }
    c.colorHex = pickPaletteColorForCulture(nbColors, slotCounts, i);
    assignedColorById.set(c.id, c.colorHex.toLowerCase());
  }

  const emptySet = new Set<string>();
  const nonLivingAll = [...finalSubsumed, ...finalExtinct];
  for (let i = 0; i < nonLivingAll.length; i++) {
    const c = nonLivingAll[i]!;
    if (c.pinned) continue;
    c.colorHex = pickPaletteColorForCulture(emptySet, slotCounts, finalLiving.length + i);
  }

  // 6. Seed languages first (uses namebaseId/status/cultureType, never culture.name), then generate Markov ethnonyms
  state.cultures = allCultures;
  seedLanguages(state);

  const usedNames = new Set<string>(allCultures.filter((c) => c.pinned && c.name).map((c) => c.name));
  const languageNames = new Set<string>(state.languages.map((l) => l.name));
  for (const c of allCultures) {
    if (c.pinned && c.name) continue;
    const base = resolveNamebaseById(state, c.namebaseId);
    c.name = generateCultureEthnonym(base, c.cultureType, nameRng, usedNames, {
      avoidNames: languageNames,
    });
  }
}

// ─── Phase B (Stage 5): Multi-Cultural Settlement Shares, Cell Projection & Palimpsest ───

const RULING_ENCLAVE_WEIGHT: Readonly<Record<Settlement['administrativeTier'], number>> = {
  capital: 0.36,
  provincial: 0.24,
  municipal: 0.14,
  none: 0.05,
};

const SUBSTRATE_URBAN_MULT: Readonly<Record<Settlement['administrativeTier'], number>> = {
  capital: 0.55,
  provincial: 0.45,
  municipal: 0.35,
  none: 0.25,
};

const TIER_SURVIVAL_BONUS: Readonly<Record<Settlement['administrativeTier'], number>> = {
  capital: 0.25,
  provincial: 0.16,
  municipal: 0.08,
  none: -0.1,
};

function hasAdjacentOceanCell(state: WorldState, s: Settlement): boolean {
  if (s.physicalForm.terrainFeatures.includes('harbor')) return true;
  const { mesh, cells } = state;
  const c = s.cellId;
  if (c < 0 || c >= mesh.cellCount) return false;
  const start = mesh.cellNeighborOffsets[c]!;
  const end = mesh.cellNeighborOffsets[c + 1]!;
  for (let i = start; i < end; i++) {
    if (cells.waterbodyId[mesh.cellNeighborIds[i]!] === 0) return true;
  }
  return false;
}

function normalizeCultureWeights(weights: ReadonlyMap<number, number>, fallbackId: number): Record<number, number> {
  let total = 0;
  for (const v of weights.values()) {
    if (v > 0 && Number.isFinite(v)) total += v;
  }
  if (total <= 0) return { [fallbackId]: 1 };

  const entries = Array.from(weights.entries())
    .filter(([, v]) => v > 0 && Number.isFinite(v))
    .map(([id, v]) => ({ id, share: v / total }))
    .sort((a, b) => b.share - a.share || a.id - b.id);

  const kept = entries.filter((e, idx) => idx === 0 || e.share >= 0.04);
  const keptSum = kept.reduce((acc, e) => acc + e.share, 0) || 1;
  const rounded = kept.map((e) => ({
    id: e.id,
    share: Math.round((e.share / keptSum) * 10000) / 10000,
  }));
  const roundedSum = rounded.reduce((acc, e) => acc + e.share, 0);
  const diff = Math.round((1 - roundedSum) * 10000) / 10000;
  if (rounded.length > 0 && diff !== 0) {
    rounded[0]!.share = Math.max(0.0001, Math.round((rounded[0]!.share + diff) * 10000) / 10000);
  }
  const out: Record<number, number> = {};
  for (const e of rounded) {
    out[e.id] = e.share;
  }
  return out;
}

/**
 * Resolves a settlement's `SettlementArchitecture` palimpsest from its living culture, ruling polity,
 * contiguous cell substrate gradient, and multi-cultural shares.
 */
export function resolveSettlementArchitecture(
  state: WorldState,
  s: Settlement,
  polityById: ReadonlyMap<number, Polity>,
  cultureById: ReadonlyMap<number, Culture>,
): SettlementArchitecture {
  const stylePool = getStylesForTone(state.meta.params.worldTone ?? DEFAULT_WORLD_TONE);
  const adapt = (st: ArchitecturalStyle): ArchitecturalStyle =>
    adaptStyleToCellBiome(st, state, s.cellId, stylePool);

  const livingCulture = cultureById.get(s.cultureId);
  const livingStyle: ArchitecturalStyle = adapt(
    livingCulture?.architecturalStyle ?? 'medieval-european',
  );
  const scaleBand = resolveSettlementScaleBand(s.population, s.administrativeTier);
  const polity = polityById.get(s.polityId);
  const rulerCulture = polity ? cultureById.get(polity.dominantCultureId) : undefined;
  const rulerStyle = rulerCulture ? adapt(rulerCulture.architecturalStyle) : undefined;

  const subCid =
    s.cellId >= 0 && s.cellId < state.cells.substrateCultureId.length
      ? state.cells.substrateCultureId[s.cellId]!
      : 0;
  const subStr =
    s.cellId >= 0 && s.cellId < state.cells.substrateStrength.length
      ? state.cells.substrateStrength[s.cellId]! / 255
      : 0;
  const subCulture = subCid > 0 ? cultureById.get(subCid) : undefined;
  const subStyle = subCulture ? adapt(subCulture.architecturalStyle) : undefined;
  const survivalScore = subStr + TIER_SURVIVAL_BONUS[s.administrativeTier];

  // 1. Reoccupied Ruin (extinct precursor heartland/mid-ring)
  if (
    subCulture &&
    subStyle &&
    subCulture.status === 'extinct' &&
    subStr >= 0.42 &&
    survivalScore >= 0.45 &&
    subStyle !== livingStyle
  ) {
    return {
      primaryStyle: livingStyle,
      substrateStyle: subStyle,
      substrateCultureId: subCulture.id,
      layeringMode: 'reoccupied-ruin',
    };
  }

  // 2. Dual City (ruling superstrate minority in an urban seat over majority conquered civilian town)
  if (
    rulerCulture &&
    rulerStyle &&
    rulerCulture.id !== s.cultureId &&
    rulerStyle !== livingStyle &&
    (scaleBand === 'city' ||
      scaleBand === 'metropolis' ||
      s.administrativeTier === 'capital' ||
      s.administrativeTier === 'provincial')
  ) {
    const rulerShare = s.cultureShares?.[rulerCulture.id] ?? 0;
    if (rulerShare >= 0.08 && rulerShare <= 0.48) {
      return {
        primaryStyle: rulerStyle,
        substrateStyle: livingStyle,
        substrateCultureId: s.cultureId,
        layeringMode: 'dual-city',
      };
    }
  }

  // 3. Conquest Overlay (conquered/subsumed urban core with strong substrate survival)
  if (
    subCulture &&
    subStyle &&
    subCulture.status !== 'extinct' &&
    subStr >= 0.5 &&
    survivalScore >= 0.56 &&
    subStyle !== livingStyle
  ) {
    return {
      primaryStyle: livingStyle,
      substrateStyle: subStyle,
      substrateCultureId: subCulture.id,
      layeringMode: 'conquest-overlay',
    };
  }

  // 4. Syncretic (strong cross-sphere minority >= 22% OR moderate substrate on non-village)
  const sortedShares = Object.entries(s.cultureShares ?? {})
    .map(([k, v]) => [Number(k), v] as const)
    .filter(([cid]) => cid !== s.cultureId)
    .sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  for (const [minCid, share] of sortedShares) {
    if (share < 0.22) break;
    const minCult = cultureById.get(minCid);
    if (minCult) {
      const minStyle = adapt(minCult.architecturalStyle);
      if (minStyle !== livingStyle) {
        return {
          primaryStyle: livingStyle,
          substrateStyle: minStyle,
          substrateCultureId: minCult.id,
          layeringMode: 'syncretic',
        };
      }
    }
  }
  if (
    subCulture &&
    subStyle &&
    subStr >= 0.35 &&
    subStr < 0.5 &&
    scaleBand !== 'village' &&
    subStyle !== livingStyle
  ) {
    return {
      primaryStyle: livingStyle,
      substrateStyle: subStyle,
      substrateCultureId: subCulture.id,
      layeringMode: 'syncretic',
    };
  }

  // 5. Native
  return {
    primaryStyle: livingStyle,
    layeringMode: 'native',
  };
}

/**
 * Projects settlement `cultureShares` onto `WorldCells` CSR typed arrays using a 4-bucket integer
 * Dijkstra (respecting `PIN_CULTURE` untouched).
 */
export function projectCulturesToCells(state: WorldState): void {
  const { mesh, cells, settlements, cultures } = state;
  const n = mesh.cellCount;
  const prevOffsets = cells.cultureShareOffsets;
  const prevIds = cells.cultureShareIds;
  const prevWeights = cells.cultureShareWeights;
  const hasPrevCsr = prevOffsets.length === n + 1;

  const fallbackLivingId =
    cultures.find(isLivingCulture)?.id ?? cultures[0]?.id ?? 0;

  if (settlements.length === 0 || cultures.length === 0) {
    // Emit single-share CSR from existing cells.cultureId so overlays still work on settlement-free maps
    const newOffsets = new Uint32Array(n + 1);
    let total = 0;
    for (let c = 0; c < n; c++) {
      const isDry = cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1;
      if (isDry && cells.cultureId[c]! > 0) total++;
      newOffsets[c + 1] = total;
    }
    const newIds = new Uint16Array(total);
    const newWeights = new Uint8Array(total);
    let pos = 0;
    for (let c = 0; c < n; c++) {
      const isDry = cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1;
      if (isDry && cells.cultureId[c]! > 0) {
        newIds[pos] = cells.cultureId[c]!;
        newWeights[pos] = 255;
        pos++;
      }
    }
    cells.cultureShareOffsets = newOffsets;
    cells.cultureShareIds = newIds;
    cells.cultureShareWeights = newWeights;
    return;
  }

  const sCount = settlements.length;
  const sPolity = new Uint16Array(sCount);
  const sOffsets = new Uint32Array(sCount + 1);
  const sIdList: number[] = [];
  const sWeightList: number[] = [];

  for (let i = 0; i < sCount; i++) {
    const s = settlements[i]!;
    sPolity[i] = s.polityId;
    const entries = Object.entries(s.cultureShares ?? {})
      .map(([k, v]) => [Number(k), v] as const)
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1] || a[0] - b[0]);

    if (entries.length === 0) {
      const cid = s.cultureId > 0 ? s.cultureId : fallbackLivingId;
      if (cid > 0) {
        sIdList.push(cid);
        sWeightList.push(255);
      }
    } else {
      for (const [cid, share] of entries) {
        sIdList.push(cid);
        sWeightList.push(Math.max(1, Math.min(255, Math.round(share * 255))));
      }
    }
    sOffsets[i + 1] = sIdList.length;
  }

  const sIds = new Uint16Array(sIdList);
  const sWeights = new Uint8Array(sWeightList);

  const dist = new Int32Array(n);
  dist.fill(0x3fffffff);
  const owner = new Int32Array(n);
  owner.fill(-1);

  const bCap = Math.max(16, n * 2);
  const b0 = new Int32Array(bCap);
  const b1 = new Int32Array(bCap);
  const b2 = new Int32Array(bCap);
  const b3 = new Int32Array(bCap);
  const buckets = [b0, b1, b2, b3] as const;
  const bLen = new Int32Array(4);
  let queued = 0;

  for (let i = 0; i < sCount; i++) {
    const c = settlements[i]!.cellId;
    if (c < 0 || c >= n) continue;
    if (cells.elevationMeters[c]! < 0 || cells.waterbodyId[c] !== -1) continue;
    if (dist[c]! > 0) {
      dist[c] = 0;
      owner[c] = i;
      b0[bLen[0]!] = c;
      bLen[0] = bLen[0]! + 1;
      queued++;
    }
  }

  const elevArr = cells.elevationMeters;
  const wbArr = cells.waterbodyId;
  const polArr = cells.polityId;
  const offsets = mesh.cellNeighborOffsets;
  const nbIds = mesh.cellNeighborIds;

  let curDist = 0;
  while (queued > 0) {
    const slot = curDist & 3;
    const len = bLen[slot]!;
    if (len === 0) {
      curDist++;
      continue;
    }
    const bucket = buckets[slot]!;
    bLen[slot] = 0;
    for (let bi = 0; bi < len; bi++) {
      const c = bucket[bi]!;
      queued--;
      if (dist[c]! < curDist) continue;
      const ownIdx = owner[c]!;
      const ownPol = sPolity[ownIdx]!;
      const start = offsets[c]!;
      const end = offsets[c + 1]!;
      for (let i = start; i < end; i++) {
        const nb = nbIds[i]!;
        if (elevArr[nb]! < 0 || wbArr[nb] !== -1) continue;
        const nd = curDist + (polArr[nb] === ownPol ? 2 : 3);
        if (nd < dist[nb]!) {
          dist[nb] = nd;
          owner[nb] = ownIdx;
          const nSlot = nd & 3;
          const nPos = bLen[nSlot]!;
          if (nPos < bCap) {
            buckets[nSlot]![nPos] = nb;
            bLen[nSlot] = nPos + 1;
            queued++;
          }
        }
      }
    }
    curDist++;
  }

  const pinArr = cells.pinnedMask;
  const cultArr = cells.cultureId;
  const cellLon = mesh.cellLon;
  const cellLat = mesh.cellLat;

  const sLon = new Float64Array(sCount);
  const sLat = new Float64Array(sCount);
  let meanLat = 0;
  for (let i = 0; i < sCount; i++) {
    sLon[i] = settlements[i]!.lon;
    sLat[i] = settlements[i]!.lat;
    meanLat += sLat[i]!;
  }
  meanLat /= Math.max(1, sCount);
  const cosLat = Math.max(0.2, detCos(meanLat * DEG_TO_RAD));
  const cosLatSq = cosLat * cosLat;

  const newOffsets = new Uint32Array(n + 1);
  let totalEntries = 0;
  for (let c = 0; c < n; c++) {
    if (elevArr[c]! < 0 || wbArr[c] !== -1) {
      cultArr[c] = 0;
      newOffsets[c + 1] = totalEntries;
      continue;
    }
    if ((pinArr[c]! & PIN_CULTURE) !== 0) {
      if (hasPrevCsr) {
        const cnt = prevOffsets[c + 1]! - prevOffsets[c]!;
        totalEntries += cnt > 0 ? cnt : cultArr[c]! > 0 ? 1 : 0;
      } else if (cultArr[c]! > 0) {
        totalEntries += 1;
      }
      newOffsets[c + 1] = totalEntries;
      continue;
    }

    let ownIdx = owner[c]!;
    if (ownIdx < 0) {
      const lon = cellLon[c]!;
      const lat = cellLat[c]!;
      let bestDist = Infinity;
      for (let i = 0; i < sCount; i++) {
        const dLon = lon - sLon[i]!;
        const dLat = lat - sLat[i]!;
        const d2 = dLon * dLon * cosLatSq + dLat * dLat;
        if (d2 < bestDist) {
          bestDist = d2;
          ownIdx = i;
        }
      }
      owner[c] = ownIdx;
    }
    if (ownIdx >= 0) {
      totalEntries += sOffsets[ownIdx + 1]! - sOffsets[ownIdx]!;
    }
    newOffsets[c + 1] = totalEntries;
  }

  const newIds = new Uint16Array(totalEntries);
  const newWeights = new Uint8Array(totalEntries);
  for (let c = 0; c < n; c++) {
    const dst = newOffsets[c]!;
    const dstEnd = newOffsets[c + 1]!;
    if (dst === dstEnd) {
      if (elevArr[c]! < 0 || wbArr[c] !== -1 || (pinArr[c]! & PIN_CULTURE) === 0) {
        cultArr[c] = 0;
      }
      continue;
    }
    if ((pinArr[c]! & PIN_CULTURE) !== 0) {
      if (hasPrevCsr && prevOffsets[c + 1]! - prevOffsets[c]! === dstEnd - dst) {
        const src = prevOffsets[c]!;
        for (let k = 0; k < dstEnd - dst; k++) {
          newIds[dst + k] = prevIds[src + k]!;
          newWeights[dst + k] = prevWeights[src + k]!;
        }
      } else {
        newIds[dst] = cultArr[c]!;
        newWeights[dst] = 255;
      }
      continue;
    }
    const ownIdx = owner[c]!;
    const src = sOffsets[ownIdx]!;
    const cnt = dstEnd - dst;
    cultArr[c] = sIds[src]!;
    for (let k = 0; k < cnt; k++) {
      newIds[dst + k] = sIds[src + k]!;
      newWeights[dst + k] = sWeights[src + k]!;
    }
  }

  cells.cultureShareOffsets = newOffsets;
  cells.cultureShareIds = newIds;
  cells.cultureShareWeights = newWeights;
}

/**
 * Phase B (Stage 5): Computes Phase 1 pre-industrial `Settlement.cultureShares`, projects living
 * culture shares onto `WorldCells`, and resolves `Settlement.architecture` palimpsests.
 */
export function generateCulturesSpread(state: WorldState): void {
  const { settlements, polities, cultures, cells } = state;
  if (cultures.length === 0) {
    projectCulturesToCells(state);
    return;
  }

  const cultureById = new Map<number, Culture>(cultures.map((c) => [c.id, c]));
  const polityById = new Map<number, Polity>(polities.map((p) => [p.id, p]));
  const livingIds = new Set<number>(cultures.filter(isLivingCulture).map((c) => c.id));
  if (livingIds.size === 0) {
    for (const c of cultures) livingIds.add(c.id);
  }
  const firstLivingId = livingIds.values().next().value as number;

  if (settlements.length === 0) {
    projectCulturesToCells(state);
    return;
  }

  const graph = buildSettlementGraph(state, false);
  const sCount = settlements.length;
  const baseLivingCid = new Uint16Array(sCount);
  const isHarbor = new Uint8Array(sCount);

  for (let i = 0; i < sCount; i++) {
    const s = settlements[i]!;
    const cellCid =
      s.cellId >= 0 && s.cellId < cells.cultureId.length ? cells.cultureId[s.cellId]! : 0;
    baseLivingCid[i] = livingIds.has(s.cultureId)
      ? s.cultureId
      : livingIds.has(cellCid)
        ? cellCid
        : firstLivingId;
    isHarbor[i] = hasAdjacentOceanCell(state, s) ? 1 : 0;
  }

  for (let i = 0; i < sCount; i++) {
    const s = settlements[i]!;
    if (s.pinned && Object.keys(s.cultureShares ?? {}).length > 0) {
      if (!s.architecture) {
        s.architecture = resolveSettlementArchitecture(state, s, polityById, cultureById);
      }
      continue;
    }

    const baseCid = baseLivingCid[i]!;
    const weights = new Map<number, number>([[baseCid, 1.0]]);
    const addWeight = (cid: number, delta: number): void => {
      if (delta <= 0 || !livingIds.has(cid)) return;
      weights.set(cid, (weights.get(cid) ?? 0) + delta);
    };

    // 1. Elite dominance / ruling superstrate enclave
    const polity = polityById.get(s.polityId);
    if (polity && livingIds.has(polity.dominantCultureId) && polity.dominantCultureId !== baseCid) {
      addWeight(polity.dominantCultureId, RULING_ENCLAVE_WEIGHT[s.administrativeTier]);
    }

    // 2. Surviving living substrate urban community
    const subCid =
      s.cellId >= 0 && s.cellId < cells.substrateCultureId.length
        ? cells.substrateCultureId[s.cellId]!
        : 0;
    const subStr =
      s.cellId >= 0 && s.cellId < cells.substrateStrength.length
        ? cells.substrateStrength[s.cellId]! / 255
        : 0;
    if (subCid > 0 && subCid !== baseCid && livingIds.has(subCid) && subStr >= 0.35) {
      addWeight(subCid, subStr * SUBSTRATE_URBAN_MULT[s.administrativeTier]);
    }

    // 3. Trade-partner, port & cross-border minorities (1-hop + attenuated 2-hop for major ports/capitals)
    const edges = graph.adj[i] ?? [];
    const seenTwoHop = new Set<number>([i]);
    for (const edge of edges) {
      seenTwoHop.add(edge.toIdx);
      const nb = settlements[edge.toIdx]!;
      const nbCid = baseLivingCid[edge.toIdx]!;
      if (nbCid === baseCid || !livingIds.has(nbCid)) continue;

      const tradeFactor = Math.min(1, Math.max(0, edge.trade));
      const rawContact =
        detExp(-edge.baseCost / 440) *
        (0.35 + 0.65 * tradeFactor) *
        Math.sqrt(Math.max(100, nb.population) / Math.max(600, s.population));
      let contact = Math.min(0.38, Math.max(0, rawContact));
      if (edge.medium === 'sea' || edge.medium === 'river' || isHarbor[i] === 1) {
        contact *= 1.4;
      }
      if (nb.polityId !== s.polityId) {
        contact *= 1.3;
      }
      addWeight(nbCid, contact * 0.36);
    }

    const allowTwoHop =
      isHarbor[i] === 1 || s.population >= 10_000 || s.administrativeTier === 'capital';
    if (allowTwoHop) {
      for (const e1 of edges) {
        const midEdges = graph.adj[e1.toIdx] ?? [];
        for (const e2 of midEdges) {
          if (seenTwoHop.has(e2.toIdx)) continue;
          seenTwoHop.add(e2.toIdx);
          const nb2 = settlements[e2.toIdx]!;
          const nb2Cid = baseLivingCid[e2.toIdx]!;
          if (nb2Cid === baseCid || !livingIds.has(nb2Cid)) continue;
          const totalCost = e1.baseCost + e2.baseCost;
          const tradeFactor = Math.min(1, Math.max(0, Math.min(e1.trade, e2.trade)));
          const rawContact =
            detExp(-totalCost / 440) *
            (0.35 + 0.65 * tradeFactor) *
            Math.sqrt(Math.max(100, nb2.population) / Math.max(600, s.population));
          let contact = Math.min(0.38, Math.max(0, rawContact)) * 0.35;
          if (e1.medium === 'sea' || e2.medium === 'sea') contact *= 1.3;
          addWeight(nb2Cid, contact * 0.36);
        }
      }
    }

    const normalized = normalizeCultureWeights(weights, baseCid);
    s.cultureShares = normalized;

    let topCid = baseCid;
    let topShare = -1;
    for (const [k, v] of Object.entries(normalized)) {
      const cid = Number(k);
      if (v > topShare || (v === topShare && cid < topCid)) {
        topShare = v;
        topCid = cid;
      }
    }
    s.cultureId = topCid;
  }

  projectCulturesToCells(state);

  for (const s of settlements) {
    if (s.pinned && s.architecture) continue;
    s.architecture = resolveSettlementArchitecture(state, s, polityById, cultureById);
  }
}

/**
 * Selectively recomputes `Settlement.cultureShares`, `Settlement.architecture`, and cell CSR
 * projections from existing `state.cultures` while preserving pinned cultures, pinned settlements,
 * and `PIN_CULTURE` cells. Pass `{ cascade: true }` to also refresh languages & settlement ontology.
 */
export function recomputeCultures(
  state: WorldState,
  options: { cascade?: boolean } = {},
): void {
  if (state.cultures.length === 0) {
    generateCultures(state);
  }
  generateCulturesSpread(state);
  for (const s of state.settlements) {
    if (!s.pinned) {
      s.realizedGeometry = null;
    }
  }
  if (options.cascade) {
    if (state.languages.length > 0) {
      recomputeLanguages(state);
    } else {
      generateLanguagesSpread(state);
    }
    synthesizeSettlementOntologies(state);
  }
}
