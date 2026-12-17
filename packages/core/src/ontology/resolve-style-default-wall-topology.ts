// `SettlementArchitecture`, `WardCultureTag`, `resolveLandmarkPalimpsestStyle`, `Ward`, `WallTopology`, `SettlementScaleBand` and what goes with them.
import type {
  AdministrativeTier,
  ArchitectureLayeringMode,
  InstitutionKind,
  UrbanDensity,
  WardLandUse,
  WealthStratum,
} from './compute-settlement-tech-level.js';
import type { ArchitecturalStyle } from './historical-architectural-styles.js';

export interface SettlementArchitecture {
  /** Dominant/newer/ruling visible architectural tradition. */
  primaryStyle: ArchitecturalStyle;
  /** Older/conquered/precursor or secondary blended stratum; always !== primaryStyle when set. */
  substrateStyle?: ArchitecturalStyle;
  /** Precursor, conquered, or secondary culture responsible for substrateStyle (when applicable). */
  substrateCultureId?: number;
  layeringMode: ArchitectureLayeringMode;
}

export const WARD_CULTURE_TAGS = ['foreign-quarter', 'citadel-enclave', 'old-town'] as const;

export type WardCultureTag = (typeof WARD_CULTURE_TAGS)[number];

const CONQUEST_SUBSTRATE_KINDS: ReadonlySet<InstitutionKind> = new Set<InstitutionKind>([
  'market',
  'bathhouse',
  'waterworks',
  'theater',
  'tavern',
  'inn',
  'arena',
  'granary',
  'warehouse',
  'caravanserai',
  'guildhall',
  'manufactory',
]);

const SYNCRETIC_SUBSTRATE_KINDS: ReadonlySet<InstitutionKind> = new Set<InstitutionKind>([
  'market',
  'bathhouse',
  'theater',
  'caravanserai',
  'guildhall',
  'tavern',
]);

/** Resolves the architectural style for a settlement landmark/institution under a palimpsest layering mode. */
export function resolveLandmarkPalimpsestStyle(
  arch: SettlementArchitecture,
  kind: InstitutionKind,
  ward?: Pick<Ward, 'cultureTag' | 'enclosureRank'>,
): ArchitecturalStyle {
  if (
    !arch.substrateStyle ||
    arch.layeringMode === 'native' ||
    arch.layeringMode === 'reoccupied-ruin'
  ) {
    return arch.primaryStyle;
  }
  if (arch.layeringMode === 'conquest-overlay') {
    if (
      CONQUEST_SUBSTRATE_KINDS.has(kind) &&
      ward?.cultureTag !== 'citadel-enclave' &&
      (ward === undefined || ward.cultureTag === 'old-town' || (ward.enclosureRank ?? 1) > 0)
    ) {
      return arch.substrateStyle;
    }
    return arch.primaryStyle;
  }
  if (arch.layeringMode === 'dual-city') {
    if (
      ward?.cultureTag === 'citadel-enclave' ||
      kind === 'citadel' ||
      kind === 'palace' ||
      kind === 'chancellery'
    ) {
      return arch.primaryStyle;
    }
    return arch.substrateStyle;
  }
  return SYNCRETIC_SUBSTRATE_KINDS.has(kind) ? arch.substrateStyle : arch.primaryStyle;
}

export interface Ward {
  id: string;
  name: string;
  landUse: WardLandUse;
  wealth: WealthStratum;
  density: UrbanDensity;
  enclosureRank: number;
  institutionIds: string[];
  cultureTag?: WardCultureTag;
  cultureId?: number;
  pinned: boolean;
}

export type WallTopology = 'unwalled' | 'ring-wall' | 'ward-walls' | 'concentric-rings';

export const SETTLEMENT_SCALE_BANDS = ['village', 'town', 'city', 'metropolis'] as const;

export type SettlementScaleBand = (typeof SETTLEMENT_SCALE_BANDS)[number];

export type WallMaterial =
  | 'none'
  | 'palisade'
  | 'earthwork'
  | 'mudbrick'
  | 'dry-stone'
  | 'ashlar-masonry'
  | 'roomblock-perimeter'
  | 'chitin-resin'
  | 'living-thorn'
  | 'brass-lattice';

/** Maps population and administrative tier into a coarse settlement scale band. */
export function resolveSettlementScaleBand(
  population: number,
  administrativeTier: AdministrativeTier = 'none',
): SettlementScaleBand {
  if (population >= 28_000 || (administrativeTier === 'capital' && population >= 18_000)) {
    return 'metropolis';
  }
  if (population >= 10_000 || administrativeTier === 'provincial' || administrativeTier === 'capital') {
    return 'city';
  }
  if (population >= 2_500 || administrativeTier === 'municipal') {
    return 'town';
  }
  return 'village';
}

export const SACRED_LABELS: Readonly<Record<ArchitecturalStyle, readonly [string, string, string]>> = {
  'greco-roman': ['Household Lararium', 'Peripteral Temple', 'Capitoline Temple'],
  'medieval-european': ['Wayside Chapel', 'Parish Church', 'Cathedral'],
  'norse-scandinavian': ['Hörgr Cairn', 'Timber Hof', 'Great Hof Sanctuary'],
  'eastern-slavic': ['Wooden Chapel', 'Timber Parish Church', 'Sobor Cathedral'],
  'islamic-persianate': ['Neighborhood Masjid', 'Mosque', 'Friday Mosque'],
  'egyptian-mesopotamian': ['Household Chapel', 'Mudbrick Temple', 'Ziggurat & Pylon Temple'],
  'south-asian': ['Village Shrine', 'Mandapa Temple', 'Gopuram Temple'],
  'southeast-asian': ['Spirit House', 'Vihara', 'Temple-Mountain'],
  'east-asian': ['Ancestral Shrine', 'Courtyard Temple', 'Pagoda Temple'],
  nomadic: ['Ovoo Cairn', 'Sacred Ger Shrine', 'Khanate Monastic Temple'],
  'west-african': ['Ancestral Shrine', 'Mud-Pillar Sanctuary', 'Great Adobe Sanctuary'],
  'east-southern-african': ['Lineage Altar', 'Stone Shrine', 'Conical Tower Sanctuary'],
  mississippian: ['Ancestor Shrine', 'Mound Sanctuary', 'Platform Mound'],
  puebloan: ['Clan Kiva', 'Kiva', 'Great Kiva'],
  'central-mexican': ['Calpulli Shrine', 'Teocalli', 'Huey Teocalli Twin-Pyramid'],
  maya: ['Lineage Altar', 'Stepped Shrine', 'Triadic Pyramid'],
  andean: ['Huaca Shrine', 'Sun Shrine', 'Coricancha & Ushnu'],
  polynesian: ['Family Marae', 'Village Marae', 'Tapu Marae / Heiau'],
  'subterranean-hold': ['Delving Ancestor Cairn', 'Rune Pillar Vault', 'Ancestral Greatvault Temple'],
  'hillside-burrow': ['Hearth Shrine', 'Garden Stone Circle', 'Midsummer Green Sanctuary'],
  'sylvan-canopy': ['Sapling Spirit Bough', 'Glade Grove Shrine', 'Heart-Tree Sanctuary'],
  'xianxia-celestial': ['Waystone Hermit Shrine', 'Daoist Cliff Pavilions', 'Celestial Jade Guan'],
  'naga-amphibious': ['Reef Lotus Shrine', 'Tidal Pearl Temple', 'Submerged Dragon-Palace Shrine'],
  'cyclopean-primordial': ['Monolith Altar', 'Obsidian Stepped Sanctuary', 'Titan Brass Ziggurat'],
  'insectoid-hive': ['Pheromone Cyst', 'Resin Brood Chapel', 'Queen Spire Cathedral'],
  'living-flora': ['Seedling Bower', 'Bloom Canopy Shrine', 'World-Root Conservatory'],
  'clockwork-automaton': ['Axiom Pylon', 'Harmonic Calibration Hall', 'Prime Clockwork Cathedral'],
};
