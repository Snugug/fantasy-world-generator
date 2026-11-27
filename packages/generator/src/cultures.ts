import {
  ARCHITECTURAL_STYLES,
  BIOMES,
  CULTURE_TYPES,
  PIN_CULTURE,
  createPrng,
  deriveSeed,
  haversineMeters,
  type ArchitecturalStyle,
  type Biome,
  type Culture,
  type CultureType,
  type MeshGraph,
  type WorldState,
} from '@fantasy-maps/core';
import { MinHeap } from './min-heap.js';
import { getNamebasesForStyle } from './namebases.js';
import { seedLanguages } from './languages.js';

const DEG_TO_RAD = Math.PI / 180;

const FANTASY_STYLE_SET: ReadonlySet<ArchitecturalStyle> = new Set<ArchitecturalStyle>([
  'subterranean-hold',
  'hillside-burrow',
  'sylvan-canopy',
  'xianxia-celestial',
  'naga-amphibious',
  'cyclopean-primordial',
  'insectoid-hive',
  'living-flora',
  'clockwork-automaton',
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

const STYLE_NAME_STEMS: Readonly<Record<ArchitecturalStyle, readonly string[]>> = {
  'greco-roman': ['Thalassan', 'Aurelian', 'Ionian', 'Corinthic', 'Hellenic'],
  'medieval-european': ['Valoric', 'Frankish', 'Albian', 'Marcher', 'Rhenish'],
  'norse-scandinavian': ['Skaldic', 'Fjordling', 'Varangian', 'Jutish', 'Frostmark'],
  'eastern-slavic': ['Rusyan', 'Volgan', 'Novgorodian', 'Polyan', 'Dnieper'],
  'islamic-persianate': ['Qadiri', 'Sasanid', 'Khorasan', 'Marwanid', 'Safavid'],
  'egyptian-mesopotamian': ['Kemet', 'Sumeri', 'Akkadian', 'Nilean', 'Chaldean'],
  'south-asian': ['Suryan', 'Vedic', 'Mauryan', 'Indus', 'Cholan'],
  'southeast-asian': ['Kambujan', 'Monic', 'Ayutthayan', 'Champa', 'Mekong'],
  'east-asian': ['Zhonghua', 'Hanic', 'Tangut', 'Qinling', 'Serican'],
  nomadic: ['Steppekin', 'Kipchak', 'Orkhon', 'Saka', 'Turanic'],
  'west-african': ['Manden', 'Yorubic', 'Songhai', 'Akan', 'Sahelian'],
  'east-southern-african': ['Swahili', 'Zanj', 'Axumite', 'Kushitic', 'Bantu'],
  mississippian: ['Cahokian', 'Moundfolk', 'Natchez', 'Muskogee', 'Riverkin'],
  puebloan: ['Anasazi', 'Mesa-Kin', 'Chacoan', 'Canyonborn', 'Zuni'],
  'central-mexican': ['Mexica', 'Toltec', 'Texcocan', 'Nahuatl', 'Tepanic'],
  maya: ['Mayan', 'Tikal', 'Itzan', 'Quiche', 'Yucatec'],
  andean: ['Quechuan', 'Incan', 'Andean', 'Chimor', 'Aymara'],
  polynesian: ['Moanan', 'Hawaiki', 'Lapita', 'Rapan', 'Atollan'],
  'subterranean-hold': ['Khazad', 'Deepdelve', 'Ironvein', 'Stonehearth', 'Anvilborn'],
  'hillside-burrow': ['Barrowfolk', 'Shirekin', 'Heather', 'Brandybuck', 'Downling'],
  'sylvan-canopy': ['Sylvari', 'Starleaf', 'Lothian', 'Gladeborn', 'Moonbough'],
  'xianxia-celestial': ['Cloudspire', 'Jade-Peak', 'Celestian', 'Kunlun', 'Wudang'],
  'naga-amphibious': ['Abyssal', 'Tidecoil', 'Fen-Naga', 'Siltscale', 'Reefkin'],
  'cyclopean-primordial': ['Titanborn', 'Megalith', 'Basalt', 'Crag-Giant', 'Cyclopean'],
  'insectoid-hive': ['Chitin-Swarm', 'Mantis-Brood', 'Carapace', 'Dune-Hive', 'Mandible'],
  'living-flora': ['Thornkin', 'Verdant', 'Rootbound', 'Briarheart', 'Canopy-Seed'],
  'clockwork-automaton': ['Axiomatic', 'Gearwork', 'Brass-Vein', 'Mainspring', 'Modron'],
};

const CULTURE_PALETTE: readonly string[] = [
  '#c95b4e',
  '#3f82a8',
  '#4e9b68',
  '#cf8d34',
  '#805ec4',
  '#be6091',
  '#2ea198',
  '#8f6f5e',
  '#5d6ec2',
  '#88b04b',
  '#d46a84',
  '#4a8c7b',
  '#b5923e',
  '#6a7fb8',
  '#a65e46',
  '#3e9cb5',
  '#769e49',
  '#9e5ca6',
  '#c7794a',
  '#548868',
  '#6a5acd',
  '#d1a04b',
  '#567d8c',
  '#b84e6f',
  '#689f38',
  '#8e735b',
  '#4674a6',
  '#a17a4d',
];

const FOREST_BIOMES: ReadonlySet<Biome> = new Set<Biome>([
  'temperate-deciduous-forest',
  'temperate-rainforest',
  'boreal-forest',
  'tropical-rainforest',
  'tropical-seasonal-forest',
]);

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
  // Sheltered bays/coves (1..2 ocean neighbors = FMG haven) and river-mouth estuaries attract ports
  // while allowing inland river confluences and fertile valleys to rank as major regional seats.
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

function pickCultureStyle(
  state: WorldState,
  cellId: number,
  hood: CellNeighborhood,
  usedStyles: ReadonlySet<ArchitecturalStyle>,
  balanceBonus: 'fantasy' | 'historical' | null,
  rng: ReturnType<typeof createPrng>,
): ArchitecturalStyle {
  const { cells } = state;
  const elev = cells.elevationMeters[cellId]!;
  const biome = BIOMES[cells.biomeId[cellId]!]!;
  const temp = cells.tempMeanC[cellId]!;
  const precip = cells.precipMm[cellId]!;
  const flux = cells.runoffFlux[cellId]!;

  const allStylesUsed = usedStyles.size >= ARCHITECTURAL_STYLES.length;
  let bestStyle: ArchitecturalStyle = ARCHITECTURAL_STYLES[0];
  let bestScore = -Infinity;

  for (const style of ARCHITECTURAL_STYLES) {
    let score = scoreStyleEcologicalFit(style, elev, biome, temp, precip, flux, hood);
    if (!allStylesUsed && usedStyles.has(style)) {
      score -= 100;
    }
    const isFantasy = FANTASY_STYLE_SET.has(style);
    if (balanceBonus === 'fantasy' && isFantasy) {
      score += 2.5;
    } else if (balanceBonus === 'historical' && !isFantasy) {
      score += 2.5;
    }
    score += rng.range(0, 0.55);
    if (score > bestScore) {
      bestScore = score;
      bestStyle = style;
    }
  }

  return bestStyle;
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

function generateCultureName(
  style: ArchitecturalStyle,
  cultureType: CultureType,
  biome: Biome,
  usedNames: Set<string>,
  rng: ReturnType<typeof createPrng>,
): string {
  const stems = STYLE_NAME_STEMS[style];
  const descriptorsByType: Readonly<Record<CultureType, readonly string[]>> = {
    naval: ['Sea', 'Tidal', 'Wave', 'Salt', 'Pelagic'],
    highland: ['High', 'Crag', 'Cloud', 'Iron', 'Peak'],
    river: ['River', 'Delta', 'Ford', 'Reed', 'Stream'],
    lake: ['Mere', 'Loch', 'Fen', 'Shore', 'Basin'],
    nomadic: ['Steppe', 'Wind', 'Dust', 'Horizon', 'Roam'],
    hunting: ['Wild', 'Moss', 'Mist', 'Deep', 'Timber'],
    generic:
      biome === 'desert'
        ? ['Sun', 'Dune', 'Ember', 'Red', 'Ochre']
        : ['Old', 'Amber', 'Dawn', 'Golden', 'Silver'],
  };
  const descriptors = descriptorsByType[cultureType];

  const startStemIdx = rng.int(0, stems.length - 1);
  const startDescIdx = rng.int(0, descriptors.length - 1);

  for (let d = 0; d < descriptors.length; d++) {
    const desc = descriptors[(startDescIdx + d) % descriptors.length]!;
    for (let s = 0; s < stems.length; s++) {
      const stem = stems[(startStemIdx + s) % stems.length]!;
      const candidate = `${desc} ${stem}`;
      if (!usedNames.has(candidate)) {
        usedNames.add(candidate);
        return candidate;
      }
    }
  }

  let suffix = 2;
  while (true) {
    const fallback = `${descriptors[0]} ${stems[0]} ${suffix}`;
    if (!usedNames.has(fallback)) {
      usedNames.add(fallback);
      return fallback;
    }
    suffix++;
  }
}

function pickCultureColor(usedColors: Set<string>, indexHint: number): string {
  for (let i = 0; i < CULTURE_PALETTE.length; i++) {
    const color = CULTURE_PALETTE[(indexHint + i) % CULTURE_PALETTE.length]!;
    if (!usedColors.has(color.toLowerCase())) {
      usedColors.add(color.toLowerCase());
      return color;
    }
  }

  // Deterministic HSL fallback when > 28 cultures exist
  let k = indexHint;
  while (true) {
    const hue = Math.round(((k * 137.508) % 360) * 10) / 10;
    const r = Math.round(128 + 75 * Math.cos((hue * Math.PI) / 180));
    const g = Math.round(128 + 75 * Math.cos(((hue - 120) * Math.PI) / 180));
    const b = Math.round(128 + 75 * Math.cos(((hue - 240) * Math.PI) / 180));
    const hex = `#${[r, g, b].map((v) => Math.max(32, Math.min(220, v)).toString(16).padStart(2, '0')).join('')}`;
    if (!usedColors.has(hex)) {
      usedColors.add(hex);
      return hex;
    }
    k++;
  }
}

function cultureStepMultiplier(
  state: WorldState,
  cultureType: CultureType,
  fromCell: number,
  toCell: number,
  majorRiverFlux: number,
  hoodTo: CellNeighborhood,
): number {
  const { cells } = state;
  const widFrom = cells.waterbodyId[fromCell]!;
  const widTo = cells.waterbodyId[toCell]!;
  const elevTo = cells.elevationMeters[toCell]!;

  // Crossing ocean or lakes
  if (widTo === 0) {
    const embarkPenalty = widFrom === -1 ? (cultureType === 'naval' || cultureType === 'lake' ? 1.4 : 4.2) : 0;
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

  // Elevation & relief penalty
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

  // Biome & shoreline affinity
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

  // River corridors & crossings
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

export function generateCultures(state: WorldState): void {
  const { meta, mesh, cells } = state;
  const n = mesh.cellCount;
  const rng = createPrng(deriveSeed(meta.worldSeed, 'stage:cultures'));

  const pinnedCultures: Culture[] = state.cultures.filter((c) => c.pinned);
  const cultures: Culture[] = [...pinnedCultures];

  const reservedIds = new Set<number>(cultures.map((c) => c.id));
  const dryLandMask = new Uint8Array(n);
  let dryLandCount = 0;

  for (let c = 0; c < n; c++) {
    const isDryLand = cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1;
    if (!isDryLand) {
      cells.cultureId[c] = 0;
      continue;
    }
    dryLandMask[c] = 1;
    dryLandCount++;
    if ((cells.pinnedMask[c]! & PIN_CULTURE) === 0) {
      cells.cultureId[c] = 0;
    } else if (cells.cultureId[c]! > 0) {
      reservedIds.add(cells.cultureId[c]!);
    }
  }

  if (dryLandCount === 0) {
    state.cultures = cultures;
    return;
  }

  let nextCultureId = 1;
  const allocCultureId = (): number => {
    while (reservedIds.has(nextCultureId)) nextCultureId++;
    reservedIds.add(nextCultureId);
    return nextCultureId++;
  };

  // Precompute habitability and neighborhood metadata for dry land cells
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

  const majorCount = Math.max(1, meta.params.polityCount);
  const minorityCount = Math.max(2, Math.ceil(majorCount * 0.5));
  const targetTotalCount = majorCount + minorityCount;

  const placedOrigins: number[] = [];
  const placedOriginSet = new Set<number>();
  for (const pc of cultures) {
    if (pc.originCellId >= 0 && pc.originCellId < n && dryLandMask[pc.originCellId] === 1) {
      placedOrigins.push(pc.originCellId);
      placedOriginSet.add(pc.originCellId);
    }
  }

  const majorNeeded = Math.max(0, majorCount - cultures.length);
  const minorityNeeded = Math.max(0, targetTotalCount - cultures.length - majorNeeded);

  const plannedOrigins: Array<{ cellId: number; isMajor: boolean }> = [];
  const majorSpacing = diagMeters / Math.max(2.5, majorCount * 1.15);

  // 1. Place major heartland culture origins across top habitability candidates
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

  // 2. Partition leftover cells into distinct ecological niches for minority cultures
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
    } else if (
      biome === 'desert' ||
      biome === 'savanna' ||
      biome === 'mediterranean-scrub'
    ) {
      nicheBuckets.arid.push({
        cellId: c,
        score: hab + (flux > 3 ? 0.45 : 0.15),
      });
    } else if (biome === 'temperate-grassland' || biome === 'tundra') {
      nicheBuckets.grassland.push({
        cellId: c,
        score: hab + (hood.oceanNeighbors === 0 ? 0.35 : 0.1),
      });
    }
  }

  for (const niche of NICHE_ORDER) {
    nicheBuckets[niche].sort((a, b) => (b.score !== a.score ? b.score - a.score : a.cellId - b.cellId));
  }

  const minoritySpacing = diagMeters / Math.max(4, targetTotalCount * 1.4);
  const startNicheIdx = rng.int(0, NICHE_ORDER.length - 1);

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

  // 3. Instantiate Culture records from the combined 26-style pool
  const usedStyles = new Set<ArchitecturalStyle>(cultures.map((c) => c.architecturalStyle));
  const usedNames = new Set<string>(cultures.map((c) => c.name));
  const usedColors = new Set<string>(cultures.map((c) => c.colorHex.toLowerCase()));

  let historicalCount = 0;
  let fantasyCount = 0;
  for (const c of cultures) {
    if (FANTASY_STYLE_SET.has(c.architecturalStyle)) fantasyCount++;
    else historicalCount++;
  }

  const totalPlanned = cultures.length + plannedOrigins.length;
  for (let i = 0; i < plannedOrigins.length; i++) {
    const { cellId, isMajor } = plannedOrigins[i]!;
    const hood = neighborhoods[cellId] ?? inspectCellNeighborhood(state, cellId);

    let balanceBonus: 'fantasy' | 'historical' | null = null;
    if (totalPlanned >= 3 && i >= plannedOrigins.length - 2) {
      if (fantasyCount === 0) balanceBonus = 'fantasy';
      else if (historicalCount === 0) balanceBonus = 'historical';
    }

    const architecturalStyle = pickCultureStyle(
      state,
      cellId,
      hood,
      usedStyles,
      balanceBonus,
      rng,
    );
    usedStyles.add(architecturalStyle);
    if (FANTASY_STYLE_SET.has(architecturalStyle)) fantasyCount++;
    else historicalCount++;

    const cultureType = deriveCultureType(state, cellId, hood, architecturalStyle, rng);
    const namebaseId = selectNamebaseIdForStyle(state, architecturalStyle, rng);
    const biome = BIOMES[cells.biomeId[cellId]!]!;
    const name = generateCultureName(architecturalStyle, cultureType, biome, usedNames, rng);
    const expansionism = isMajor ? rng.range(1.15, 1.75) : rng.range(0.35, 0.65);
    const colorHex = pickCultureColor(usedColors, cultures.length);
    const id = allocCultureId();

    cultures.push({
      id,
      name,
      primaryLanguageId: 0,
      namebaseId,
      architecturalStyle,
      cultureType,
      expansionism,
      colorHex,
      originCellId: cellId,
      pinned: false,
    });
  }

  // 4. FMG-style flood fill into WorldCells.cultureId
  const cultureById = new Map<number, Culture>();
  for (const c of cultures) cultureById.set(c.id, c);

  const riverThreshold = Math.min(26, Math.max(9.5, 13.5 * Math.pow(Math.max(1, n) / 4000, -0.22)));
  const majorRiverFlux = riverThreshold * 1.5;

  const bestCost = new Float64Array(n);
  bestCost.fill(1e15);
  const ownerCulture = new Uint16Array(n);
  const waterBudgetUsed = new Float64Array(n);
  const heap = new MinHeap();

  for (const culture of cultures) {
    const oc = culture.originCellId;
    if (oc < 0 || oc >= n || dryLandMask[oc] === 0) continue;
    const isPinnedOther =
      (cells.pinnedMask[oc]! & PIN_CULTURE) !== 0 &&
      cells.cultureId[oc]! > 0 &&
      cells.cultureId[oc] !== culture.id;
    if (isPinnedOther) continue;

    bestCost[oc] = 0;
    ownerCulture[oc] = culture.id;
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
    if (currCost > bestCost[currCell]! + 1e-4) continue;

    const cid = ownerCulture[currCell]!;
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

      let nextWaterDist = isDryLand ? 0 : waterBudgetUsed[currCell]! + stepDist;
      if (!isDryLand && nextWaterDist > maxWaterDist) continue;

      const hoodTo = neighborhoods[nb] ?? inspectCellNeighborhood(state, nb);
      const mult = cultureStepMultiplier(
        state,
        culture.cultureType,
        currCell,
        nb,
        majorRiverFlux,
        hoodTo,
      );
      const nextCost = currCost + (stepDist * mult) / expFactor;

      if (nextCost < bestCost[nb]!) {
        bestCost[nb] = nextCost;
        ownerCulture[nb] = cid;
        waterBudgetUsed[nb] = nextWaterDist;
        if (isDryLand) {
          cells.cultureId[nb] = cid;
        }
        heap.push(nb, nextCost);
      }
    }
  }

  // 5. Multi-source nearest fallback pass so 100% of unpinned dry land cells have a valid cultureId > 0
  let hasUnclaimedDryLand = false;
  for (let c = 0; c < n; c++) {
    if (dryLandMask[c] === 1 && cells.cultureId[c] === 0 && (cells.pinnedMask[c]! & PIN_CULTURE) === 0) {
      hasUnclaimedDryLand = true;
      break;
    }
  }

  if (hasUnclaimedDryLand && cultures.length > 0) {
    const fallbackDist = new Float64Array(n);
    fallbackDist.fill(1e15);
    const fallbackOwner = new Uint16Array(n);
    const fallbackHeap = new MinHeap();

    for (let c = 0; c < n; c++) {
      if (dryLandMask[c] === 0) continue;
      const cid = cells.cultureId[c]!;
      if (cid > 0 && cultureById.has(cid)) {
        fallbackDist[c] = 0;
        fallbackOwner[c] = cid;
        fallbackHeap.push(c, 0);
      }
    }

    if (fallbackHeap.size === 0 && unpinnedDryCells.length > 0) {
      const seedCell = unpinnedDryCells[0]!;
      const fallbackId = cultures[0]!.id;
      fallbackDist[seedCell] = 0;
      fallbackOwner[seedCell] = fallbackId;
      cells.cultureId[seedCell] = fallbackId;
      fallbackHeap.push(seedCell, 0);
    }

    while (fallbackHeap.size > 0) {
      const top = fallbackHeap.pop()!;
      const currCell = top.id;
      const currDist = top.key;
      if (currDist > fallbackDist[currCell]! + 1e-4) continue;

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
        const nextDist = currDist + stepDist;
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

  state.cultures = cultures;
  seedLanguages(state);
}
