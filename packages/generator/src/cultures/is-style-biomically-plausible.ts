// `isStyleBiomicallyPlausible`, `adaptStyleToCellBiome`, `EcologicalNiche`, `CellNeighborhood`, `countAdjacentOceanCells`, `inspectCellNeighborhood` and what goes with them.
import { scoreStyleEcologicalFit } from './score-style-ecological-fit.js';
import { type ArchitecturalStyle, type Biome, BIOMES, type WorldState } from '@fantasy-maps/core';

export const DEG_TO_RAD = Math.PI / 180;

export const ANCIENT_MONUMENTAL_STYLES: ReadonlySet<ArchitecturalStyle> = new Set<ArchitecturalStyle>([
  'greco-roman',
  'egyptian-mesopotamian',
  'maya',
  'andean',
  'cyclopean-primordial',
]);

export const STYLE_TO_NAMEBASE_IDS: Readonly<Record<ArchitecturalStyle, readonly string[]>> = {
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

export const FOREST_BIOMES: ReadonlySet<Biome> = new Set<Biome>([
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

export function adaptStyleToCellBiome(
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

export type EcologicalNiche = 'mountain' | 'forest' | 'coast-wetland' | 'arid' | 'grassland';

export const NICHE_ORDER: readonly EcologicalNiche[] = [
  'mountain',
  'forest',
  'coast-wetland',
  'arid',
  'grassland',
];

export interface CellNeighborhood {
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

export function inspectCellNeighborhood(state: WorldState, c: number): CellNeighborhood {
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
