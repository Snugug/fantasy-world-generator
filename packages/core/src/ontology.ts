import type { RealizedSettlementGeometry } from './city-geometry.js';

export const HISTORICAL_ARCHITECTURAL_STYLES = [
  'greco-roman',
  'medieval-european',
  'norse-scandinavian',
  'eastern-slavic',
  'islamic-persianate',
  'egyptian-mesopotamian',
  'south-asian',
  'southeast-asian',
  'east-asian',
  'nomadic',
  'west-african',
  'east-southern-african',
  'mississippian',
  'puebloan',
  'central-mexican',
  'maya',
  'andean',
  'polynesian',
] as const;

export const FANTASY_ARCHITECTURAL_STYLES = [
  'subterranean-hold',
  'hillside-burrow',
  'sylvan-canopy',
  'xianxia-celestial',
  'naga-amphibious',
  'cyclopean-primordial',
  'insectoid-hive',
  'living-flora',
  'clockwork-automaton',
] as const;

export const ARCHITECTURAL_STYLES = [
  ...HISTORICAL_ARCHITECTURAL_STYLES,
  ...FANTASY_ARCHITECTURAL_STYLES,
] as const;

export type ArchitecturalStyle = (typeof ARCHITECTURAL_STYLES)[number];

export const WORLD_TONES = ['historical', 'low-fantasy', 'high-fantasy'] as const;
export type WorldTone = (typeof WORLD_TONES)[number];

export const DEFAULT_WORLD_TONE: WorldTone = 'high-fantasy';

export const LOW_FANTASY_EXTRA_STYLES = [
  'subterranean-hold',
  'hillside-burrow',
  'sylvan-canopy',
  'xianxia-celestial',
  'cyclopean-primordial',
] as const;

const LOW_FANTASY_ARCHITECTURAL_STYLES: readonly ArchitecturalStyle[] = [
  ...HISTORICAL_ARCHITECTURAL_STYLES,
  ...LOW_FANTASY_EXTRA_STYLES,
];

export function getStylesForTone(tone: WorldTone): readonly ArchitecturalStyle[] {
  if (tone === 'historical') return HISTORICAL_ARCHITECTURAL_STYLES;
  if (tone === 'low-fantasy') return LOW_FANTASY_ARCHITECTURAL_STYLES;
  return ARCHITECTURAL_STYLES;
}

export const CULTURE_TYPES = [
  'naval',
  'highland',
  'river',
  'lake',
  'nomadic',
  'hunting',
  'generic',
] as const;

export type CultureType = (typeof CULTURE_TYPES)[number];

export const LANGUAGE_KINDS = ['language', 'dialect'] as const;
export type LanguageKind = (typeof LANGUAGE_KINDS)[number];

export const LANGUAGE_STATUSES = ['living', 'liturgical', 'extinct'] as const;
export type LanguageStatus = (typeof LANGUAGE_STATUSES)[number];

/** 16 perceptually distinct cartographic language colors shared across generator, renderer shader, and UI. */
export const LANGUAGE_PALETTE = [
  '#3b7ea1',
  '#c96846',
  '#4e9368',
  '#b98b2f',
  '#7b5db8',
  '#2d9699',
  '#b8557f',
  '#6e8f3d',
  '#9e6b43',
  '#4f62b5',
  '#c25656',
  '#3d8572',
  '#c49a45',
  '#8c5a9c',
  '#557d9e',
  '#7d7a47',
] as const;

export const LANGUAGE_PALETTE_RGB: readonly (readonly [number, number, number])[] =
  LANGUAGE_PALETTE.map((hex) => [
    parseInt(hex.slice(1, 3), 16) / 255,
    parseInt(hex.slice(3, 5), 16) / 255,
    parseInt(hex.slice(5, 7), 16) / 255,
  ]);

export interface Language {
  id: number;
  name: string;
  kind: LanguageKind;
  status: LanguageStatus;
  parentLanguageId?: number;
  namebaseId: string;
  originCultureId?: number;
  colorHex: string;
  pinned: boolean;
}

export const CULTURE_STATUSES = ['living', 'subsumed', 'extinct'] as const;
export type CultureStatus = (typeof CULTURE_STATUSES)[number];

/** 16 perceptually distinct cartographic culture colors shared across generator, renderer shader, and UI. */
export const CULTURE_PALETTE = [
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
] as const;

export const CULTURE_PALETTE_RGB: readonly (readonly [number, number, number])[] =
  CULTURE_PALETTE.map((hex) => [
    parseInt(hex.slice(1, 3), 16) / 255,
    parseInt(hex.slice(3, 5), 16) / 255,
    parseInt(hex.slice(5, 7), 16) / 255,
  ]);

export interface ArchitecturalSphere {
  id: number;
  architecturalStyle: ArchitecturalStyle;
  originCellId: number;
}

export function isLivingCulture(c: Pick<Culture, 'status'>): boolean {
  return (c.status ?? 'living') === 'living';
}

export interface Culture {
  id: number;
  name: string;
  status?: CultureStatus;
  sphereId?: number;
  parentCultureId?: number;
  subsumedByCultureId?: number;
  primaryLanguageId: number;
  secondaryLanguageIds?: number[];
  namebaseId: string;
  architecturalStyle: ArchitecturalStyle;
  cultureType: CultureType;
  expansionism: number;
  colorHex: string;
  originCellId: number;
  pinned: boolean;
}

export interface StateSuffixRule {
  suffix: string;
  weight?: number;
  regimes?: PolityRegime[];
}

export interface Namebase {
  id: string;
  name: string;
  architecturalStyleHint?: ArchitecturalStyle;
  words: string[];
  minLength: number;
  maxLength: number;
  repeatableLetters: string;
  stateSuffixRules: StateSuffixRule[];
  regimeTitles: Partial<Record<PolityRegime, string[]>>;
  pinned?: boolean;
}

export const RELIGION_FORMS = [
  'pantheon',
  'sovereign',
  'animism',
  'veneration',
  'patron',
  'discipline',
  'communion',
  'mystery',
] as const;

export type ReligionForm = (typeof RELIGION_FORMS)[number];

export const RELIGION_EXCLUSIVITIES = ['exclusive', 'pluralist', 'syncretic'] as const;
export type ReligionExclusivity = (typeof RELIGION_EXCLUSIVITIES)[number];

export const RELIGION_OUTREACHES = ['missionary', 'communal', 'insular'] as const;
export type ReligionOutreach = (typeof RELIGION_OUTREACHES)[number];

export const RELIGION_ORIGIN_KINDS = ['original', 'schism', 'syncretic'] as const;
export type ReligionOriginKind = (typeof RELIGION_ORIGIN_KINDS)[number];

export const SACRED_FIGURE_KINDS = [
  'deity',
  'patron',
  'spirit',
  'ancestor',
  'master',
  'chorus',
  'covenant',
] as const;

export type SacredFigureKind = (typeof SACRED_FIGURE_KINDS)[number];

/** 16 perceptually distinct cartographic faith colors shared across generator, renderer shader, and UI. */
export const RELIGION_PALETTE = [
  '#c85a4a',
  '#3e7db0',
  '#4e9a62',
  '#d29433',
  '#815cc2',
  '#2c9f94',
  '#c4598d',
  '#7d9c44',
  '#b86d3b',
  '#4e67b8',
  '#a5485b',
  '#4a8c7a',
  '#c2a43a',
  '#6a55a8',
  '#5d87a8',
  '#8f6b54',
] as const;

export const RELIGION_PALETTE_RGB: readonly (readonly [number, number, number])[] =
  RELIGION_PALETTE.map((hex) => [
    parseInt(hex.slice(1, 3), 16) / 255,
    parseInt(hex.slice(3, 5), 16) / 255,
    parseInt(hex.slice(5, 7), 16) / 255,
  ]);

export interface Deity {
  id: string;
  name: string;
  kind: SacredFigureKind;
  epithet?: string;
  sphere: string;
  rank: 'supreme' | 'lesser';
}

export interface Religion {
  id: number;
  name: string;
  form: ReligionForm;
  exclusivity: ReligionExclusivity;
  outreach: ReligionOutreach;
  originKind: ReligionOriginKind;
  parentReligionId?: number;
  secondaryParentReligionId?: number;
  deities: Deity[];
  tenets: string[];
  centerSettlementId: number;
  holySiteSettlementIds: number[];
  originCultureId?: number;
  liturgicalLanguageId?: number;
  expansionism: number;
  colorHex: string;
  isCult: boolean;
  pinned: boolean;
}

export type PolitySovereignty = 'sovereign' | 'vassal';

export type PolityRegime =
  | 'monarchy'
  | 'republic'
  | 'oligarchy'
  | 'theocracy'
  | 'magocracy'
  | 'stratocracy'
  | 'confederation';

export interface Polity {
  id: number;
  name: string;
  colorHex: string;
  sovereignty: PolitySovereignty;
  suzerainPolityId: number | null;
  regime: PolityRegime;
  capitalSettlementId: number;
  dominantCultureId: number;
  officialLanguageIds: number[];
  officialReligionIds: number[];
  stateReligionId: number | null;
  pinned: boolean;
}

/** Exact 12-slot pastel polity fill RGB table shared with WebGL `polityColor(rawIdx)` (`idx = mod(polityId, 12)`). */
export const POLITY_FILL_PALETTE_RGB: readonly (readonly [number, number, number])[] = [
  [0.895, 0.620, 0.595],
  [0.585, 0.710, 0.875],
  [0.640, 0.795, 0.605],
  [0.905, 0.805, 0.565],
  [0.745, 0.655, 0.845],
  [0.565, 0.800, 0.765],
  [0.920, 0.705, 0.540],
  [0.625, 0.665, 0.875],
  [0.765, 0.835, 0.565],
  [0.885, 0.630, 0.720],
  [0.575, 0.775, 0.875],
  [0.865, 0.810, 0.615],
] as const;

export const SUBDIVISION_TINT_COUNT = 6;

/** Exact 6-slot RGB shifts shared between `deriveSubdivisionColorHex` and WebGL `subdivisionColor`. */
export const SUBDIVISION_TINT_SHIFTS_RGB: readonly (readonly [number, number, number])[] = [
  [0.0, 0.0, 0.0],
  [0.14, 0.11, 0.04],
  [-0.15, -0.12, -0.05],
  [0.04, 0.11, 0.15],
  [-0.08, -0.13, -0.15],
  [0.16, 0.16, 0.12],
] as const;

export function deriveSubdivisionColorHex(
  polityId: number,
  tintIndex: number,
  tier: 'province' | 'municipality',
): string {
  const n = POLITY_FILL_PALETTE_RGB.length;
  const baseIdx = ((Math.floor(polityId) % n) + n) % n;
  const base = POLITY_FILL_PALETTE_RGB[baseIdx]!;
  const slot =
    ((Math.floor(tintIndex) % SUBDIVISION_TINT_COUNT) + SUBDIVISION_TINT_COUNT) %
    SUBDIVISION_TINT_COUNT;
  const shift = SUBDIVISION_TINT_SHIFTS_RGB[slot]!;
  const amp = tier === 'municipality' ? 0.75 : 1.0;
  const toByte = (v: number): string =>
    Math.round(Math.max(0.04, Math.min(0.98, v)) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${toByte(base[0] + shift[0] * amp)}${toByte(base[1] + shift[1] * amp)}${toByte(base[2] + shift[2] * amp)}`;
}

export interface Province {
  /** 1-indexed unique province ID (0 = unclaimed / no province). */
  id: number;
  /** Parent Polity.id. */
  polityId: number;
  /** Anchor settlement ID (the polity's capital or a provincial seat). */
  seatSettlementId: number;
  /** Short regional name (e.g. "Valenmark"). */
  name: string;
  /** Regime- and context-matched administrative form (e.g. "Duchy", "March", "Diocese", "Crownland"). */
  form: string;
  /** Formal full title (e.g. "Duchy of Valenmark"). */
  fullName: string;
  /** Tonal hex variant matching the exact WebGL subdivision fill color. */
  colorHex: string;
  /** 0..5 graph-colored tonal variation slot within the parent polity. */
  tintIndex: number;
  /** True for the province anchored on the polity's national capital. */
  isCapitalProvince: boolean;
  /** Protects name, form, seat, tintIndex, and colorHex across selective recompute. */
  pinned: boolean;
}

export interface Municipality {
  /** 1-indexed unique municipality ID (0 = unclaimed / no municipality). */
  id: number;
  /** Parent Polity.id. */
  polityId: number;
  /** Parent Province.id (strictly nested). */
  provinceId: number;
  /** Anchor settlement ID (capital, provincial seat, or municipal seat). */
  seatSettlementId: number;
  /** Local seat-derived name (e.g. "Oakhaven"). */
  name: string;
  /** Regime-matched local administrative form (e.g. "Shire", "Commune", "Parish", "Borough"). */
  form: string;
  /** Formal full title (e.g. "Shire of Oakhaven"). */
  fullName: string;
  /** Tonal hex variant matching the exact WebGL subdivision fill color. */
  colorHex: string;
  /** 0..5 graph-colored tonal variation slot within the parent province. */
  tintIndex: number;
  /** Protects name, form, seat, tintIndex, and colorHex across selective recompute. */
  pinned: boolean;
}

export type AdministrativeTier = 'none' | 'municipal' | 'provincial' | 'capital';

export type InstitutionDomain = 'civic' | 'military' | 'religious' | 'education' | 'commercial';

export type CivicInstitutionKind =
  | 'palace'
  | 'parliament'
  | 'town-hall'
  | 'chancellery'
  | 'courthouse'
  | 'treasury'
  | 'mint'
  | 'embassy'
  | 'prison'
  | 'granary'
  | 'park'
  | 'garden'
  | 'plaza'
  | 'racecourse'
  | 'arena'
  | 'theater'
  | 'bathhouse'
  | 'waterworks';

export type MilitaryInstitutionKind =
  | 'guardhouse'
  | 'barracks'
  | 'armory'
  | 'naval-yard'
  | 'citadel';

export type ReligiousInstitutionKind = 'shrine' | 'temple' | 'monastery' | 'necropolis';

export type EducationInstitutionKind =
  | 'school'
  | 'scriptorium'
  | 'library'
  | 'archive'
  | 'academy'
  | 'university'
  | 'observatory'
  | 'arcane-spire';

export type CommercialInstitutionKind =
  | 'market'
  | 'guildhall'
  | 'bank'
  | 'customs-house'
  | 'warehouse'
  | 'caravanserai'
  | 'harbor'
  | 'tavern'
  | 'inn'
  | 'manufactory'
  | 'mill'
  | 'bakery'
  | 'brewery'
  | 'distillery'
  | 'smithy'
  | 'tannery'
  | 'kiln'
  | 'carpenter'
  | 'tailor'
  | 'jeweler'
  | 'general-store'
  | 'glassworks'
  | 'stonemason'
  | 'paper-mill'
  | 'rail-station'
  | 'skyport'
  | 'teleportation-circle';

export type InstitutionKind =
  | CivicInstitutionKind
  | MilitaryInstitutionKind
  | ReligiousInstitutionKind
  | EducationInstitutionKind
  | CommercialInstitutionKind;

export const SETTLEMENT_TECH_LEVELS = [
  'agrarian',
  'craft-guild',
  'scholarly',
  'arcane',
  'industrial',
  'aeronautical',
  'arcane-nexus',
] as const;

export type SettlementTechLevel = (typeof SETTLEMENT_TECH_LEVELS)[number];

const SCHOLARLY_TECH_KINDS: ReadonlySet<InstitutionKind> = new Set<InstitutionKind>([
  'university',
  'academy',
  'observatory',
  'archive',
]);

const CRAFT_GUILD_TECH_KINDS: ReadonlySet<InstitutionKind> = new Set<InstitutionKind>([
  'guildhall',
  'manufactory',
  'mint',
  'bank',
  'naval-yard',
  'waterworks',
  'courthouse',
  'chancellery',
  'caravanserai',
]);

/** Derives a settlement's technological/magical capability tier from its present institutions. */
export function computeSettlementTechLevel(
  institutions: readonly Pick<Institution, 'kind'>[],
): SettlementTechLevel {
  let hasSkyport = false;
  let hasRail = false;
  let hasArcaneSpire = false;
  let hasScholarly = false;
  let hasCraftGuild = false;

  for (const inst of institutions) {
    if (inst.kind === 'teleportation-circle') return 'arcane-nexus';
    if (inst.kind === 'skyport') hasSkyport = true;
    else if (inst.kind === 'rail-station') hasRail = true;
    else if (inst.kind === 'arcane-spire') hasArcaneSpire = true;
    else if (SCHOLARLY_TECH_KINDS.has(inst.kind)) hasScholarly = true;
    else if (CRAFT_GUILD_TECH_KINDS.has(inst.kind)) hasCraftGuild = true;
  }

  if (hasSkyport) return 'aeronautical';
  if (hasRail) return 'industrial';
  if (hasArcaneSpire) return 'arcane';
  if (hasScholarly) return 'scholarly';
  if (hasCraftGuild) return 'craft-guild';
  return 'agrarian';
}

export type InstitutionScale = 'minor' | 'standard' | 'major' | 'monumental';

export type InstitutionDistribution =
  | 'landmark'
  | 'compound'
  | 'clustered'
  | 'dispersed'
  | 'portal'
  | 'hierarchical';

export interface Institution {
  id: string;
  domain: InstitutionDomain;
  kind: InstitutionKind;
  scale: InstitutionScale;
  distribution: InstitutionDistribution;
  fortified: boolean;
  tag?: string;
  anchoredWardId?: string;
  pinned: boolean;
}

export type WardLandUse =
  | 'residential'
  | 'commercial'
  | 'artisanal'
  | 'industrial'
  | 'maritime'
  | 'civic'
  | 'sacred'
  | 'academic'
  | 'military'
  | 'parkland'
  | 'agrarian';

export type WealthStratum = 'destitute' | 'poor' | 'modest' | 'affluent' | 'elite';
export type UrbanDensity = 'sparse' | 'moderate' | 'dense';

export const ARCHITECTURE_LAYERING_MODES = [
  'native',
  'conquest-overlay',
  'dual-city',
  'reoccupied-ruin',
  'syncretic',
] as const;

export type ArchitectureLayeringMode = (typeof ARCHITECTURE_LAYERING_MODES)[number];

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

/** Resolves default settlement fortification topology from style, scale band, and site traits. */
export function resolveStyleDefaultWallTopology(
  style: ArchitecturalStyle,
  scaleBand: SettlementScaleBand,
  options: { administrativeTier?: AdministrativeTier; inequality?: number; hasBluffs?: boolean } = {},
): WallTopology {
  if (scaleBand === 'village') return 'unwalled';
  if (style === 'clockwork-automaton') {
    return scaleBand === 'town' ? 'ring-wall' : 'concentric-rings';
  }
  if (
    style === 'maya' ||
    style === 'polynesian' ||
    style === 'hillside-burrow' ||
    style === 'sylvan-canopy' ||
    style === 'naga-amphibious'
  ) {
    return 'unwalled';
  }
  if (style === 'living-flora') {
    return scaleBand === 'town' ? 'unwalled' : 'ring-wall';
  }
  if (style === 'xianxia-celestial') {
    return scaleBand === 'town' ? 'unwalled' : 'ward-walls';
  }
  if (style === 'cyclopean-primordial') {
    return scaleBand === 'town' ? 'ring-wall' : 'concentric-rings';
  }
  if (style === 'insectoid-hive') {
    if (scaleBand === 'town') return 'ring-wall';
    return scaleBand === 'city' ? 'ward-walls' : 'concentric-rings';
  }
  if (style === 'nomadic') {
    return (scaleBand === 'city' || scaleBand === 'metropolis') && options.administrativeTier === 'capital'
      ? 'ward-walls'
      : 'unwalled';
  }
  if (style === 'puebloan') return 'ring-wall';

  const hasSeatOrBluffs =
    (options.administrativeTier !== undefined && options.administrativeTier !== 'none') ||
    Boolean(options.hasBluffs);

  if (style === 'subterranean-hold') {
    if (scaleBand === 'town') return hasSeatOrBluffs ? 'ring-wall' : 'unwalled';
    return scaleBand === 'city' ? 'ward-walls' : 'concentric-rings';
  }

  if (
    style === 'central-mexican' ||
    style === 'andean' ||
    style === 'southeast-asian' ||
    style === 'east-southern-african'
  ) {
    if (scaleBand === 'town') return style === 'andean' && options.hasBluffs ? 'ward-walls' : 'unwalled';
    if (scaleBand === 'city') return 'ward-walls';
    return style === 'southeast-asian' && (options.inequality ?? 0) > 0.58 ? 'concentric-rings' : 'ward-walls';
  }

  if (style === 'mississippian' || style === 'norse-scandinavian') {
    return scaleBand === 'town' && !hasSeatOrBluffs ? 'unwalled' : 'ring-wall';
  }

  if (scaleBand === 'town') return hasSeatOrBluffs ? 'ring-wall' : 'unwalled';
  if (scaleBand === 'city') {
    return style === 'greco-roman' || style === 'medieval-european' ? 'ring-wall' : 'ward-walls';
  }
  if (
    (options.inequality ?? 0) > 0.55 ||
    style === 'south-asian' ||
    style === 'eastern-slavic' ||
    style === 'west-african' ||
    style === 'medieval-european'
  ) {
    return 'concentric-rings';
  }
  return 'ward-walls';
}

const SACRED_LABELS: Readonly<Record<ArchitecturalStyle, readonly [string, string, string]>> = {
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

const INSTITUTION_STYLE_LABELS: Partial<Record<InstitutionKind, Partial<Record<ArchitecturalStyle, string>>>> = {
  racecourse: {
    'greco-roman': 'Circus / Hippodrome',
    'medieval-european': 'Tournament Lists',
    'norse-scandinavian': 'Skeid Horse-Track',
    'islamic-persianate': 'Polo Maidan',
    'southeast-asian': 'Elephant Terrace',
    'east-asian': 'Imperial Jiju Polo Field',
    nomadic: 'Naadam Racecourse',
    polynesian: 'Hōlua Sled Course',
    'hillside-burrow': 'Pony Meadow Track',
    'sylvan-canopy': 'Canopy Flight Run',
    'xianxia-celestial': 'Flying-Sword Trials Course',
    'naga-amphibious': 'Tidal Boat-Race Channel',
    'cyclopean-primordial': 'Colossal Chariot Course',
    'insectoid-hive': 'Drone Swarms Corridor',
    'living-flora': 'Pollinator Glideway',
    'clockwork-automaton': 'Precision Vector Circuit',
  },
  arena: {
    'greco-roman': 'Amphitheater',
    'medieval-european': 'Jousting Ring',
    'central-mexican': 'Tlachtli Ball-Court',
    maya: 'Pitz Ball-Court',
    'south-asian': 'Akhara Wrestling Arena',
    mississippian: 'Chunkey Yard',
    'subterranean-hold': 'Proving Pit',
    'xianxia-celestial': 'Martial Dao Ring',
    'cyclopean-primordial': 'Brazen Pit Arena',
    'insectoid-hive': 'Chitin Duel Ring',
    'clockwork-automaton': 'Kinematic Proving Grid',
  },
  theater: {
    'greco-roman': 'Stone Theater',
    'medieval-european': 'Pageant Stage',
    'east-asian': 'Wazi & Goulan Playhouses',
    'south-asian': 'Rangamandapa Pavilion',
    'islamic-persianate': 'Tekyeh Stage',
    'west-african': 'Griot Praise-Court',
    'hillside-burrow': 'Lantern Story-Hollow',
    'sylvan-canopy': 'Silver-Bough Amphitheater',
    'naga-amphibious': 'Floating Coral Stage',
    'clockwork-automaton': 'Harmonic Resonance Auditorium',
  },
  bathhouse: {
    'greco-roman': 'Thermae Baths',
    'islamic-persianate': 'Hammam',
    'eastern-slavic': 'Banya Steamhouse',
    'central-mexican': 'Temazcal',
    maya: 'Zumpul-Che Steamhouse',
    'east-asian': 'Tangchi Bathhouse',
    'subterranean-hold': 'Geothermal Vent Baths',
    'xianxia-celestial': 'Hot-Spring Jade Pool',
    'naga-amphibious': 'Bioluminescent Tidal Baths',
    'living-flora': 'Warm-Dew Sap Basins',
    'clockwork-automaton': 'Coolant & Oil Immersion Bays',
  },
  waterworks: {
    'greco-roman': 'Arcade Aqueduct',
    'islamic-persianate': 'Qanat & Cistern',
    'south-asian': 'Stepwell (Vav)',
    'southeast-asian': 'Hydraulic Baray',
    'central-mexican': 'Dike & Canal Aqueduct',
    maya: 'Aguada Reservoir',
    puebloan: 'Check-Dam Cistern',
    'east-southern-african': 'Coral Cistern',
    'subterranean-hold': 'Deep Sump Cistern & Forge-Race',
    'hillside-burrow': 'Millpond & Creek Leat',
    'naga-amphibious': 'Tidal Lock & Kelp Weirs',
    'cyclopean-primordial': 'Basalt Magma-Channel Aqueduct',
    'insectoid-hive': 'Condensation Spire Wells',
    'living-flora': 'Root-Vascular Reservoir',
    'clockwork-automaton': 'Pressurized Conduit Mainspring',
  },
  citadel: {
    'greco-roman': 'Arx Praetorium',
    'medieval-european': 'Stone Keep',
    'norse-scandinavian': 'Trelleborg Ring-Fort',
    'eastern-slavic': 'Detinets Kremlin',
    'islamic-persianate': 'Arg / Kasbah',
    'west-african': 'Birni Earthwork Citadel',
    'east-southern-african': 'Hill Acropolis Enclosure',
    mississippian: 'Bastioned Palisade',
    andean: 'Pukara Fortress',
    'subterranean-hold': 'Surface Bastion Gatehouse',
    'xianxia-celestial': 'Cliff-Gate Martial Bastion',
    'cyclopean-primordial': 'Obsidian Bastion',
    'insectoid-hive': 'Mandible Soldier Spire',
    'living-flora': 'Ironwood Thorn-Bastion',
    'clockwork-automaton': 'Interlocking Bastion Ring',
  },
  plaza: {
    'greco-roman': 'Forum',
    'medieval-european': 'Market Square',
    'norse-scandinavian': 'Thing Field',
    'eastern-slavic': 'Veche Square',
    'islamic-persianate': 'Maidan',
    'south-asian': 'Mandala Courtyard',
    mississippian: 'Grand Plaza',
    puebloan: 'Central Plaza',
    'central-mexican': 'Sacred Precinct',
    maya: 'Great Plaza',
    andean: 'Haukaypata Plaza',
    'subterranean-hold': 'Light-Well Gate Court',
    'hillside-burrow': 'Shire Party Field',
    'sylvan-canopy': 'Heart-Glade Basin',
    'xianxia-celestial': 'Eight-Trigram Bagua Terrace',
    'naga-amphibious': 'Flooded Lotus Court',
    'cyclopean-primordial': 'Astral Brass Concourse',
    'insectoid-hive': 'Waggle-Dance Pheromone Plaza',
    'living-flora': 'Sun-Canopy Pollination Court',
    'clockwork-automaton': 'Central Gear-Hub Concourse',
  },
  palace: {
    'greco-roman': 'Imperial Palace',
    'norse-scandinavian': 'Jarl Mead-Hall',
    'eastern-slavic': 'Knyaz Terem',
    'islamic-persianate': 'Royal Diwan',
    'east-asian': 'Palace-City',
    nomadic: 'Royal Ordu Pavilion',
    'west-african': 'Oba / Emir Palace',
    'east-southern-african': 'Great Stone Enclosure',
    puebloan: 'Great House',
    maya: 'Central Acropolis Palace',
    andean: 'Palace Kancha',
    'subterranean-hold': 'Thane Vault-Hall',
    'hillside-burrow': 'Great Multi-Smial Manor',
    'sylvan-canopy': 'Patriarch Canopy Crown-Hall',
    'xianxia-celestial': 'Immortal Patriarch Pavilion',
    'naga-amphibious': 'Nāga Pearl-Reef Palace',
    'cyclopean-primordial': 'Brazen Brass Citadels-Seat',
    'insectoid-hive': 'Royal Brood-Chamber Spire',
    'living-flora': 'Mother-Tree Bloom Sanctuary',
    'clockwork-automaton': 'Prime Directive Core',
  },
  'town-hall': {
    'greco-roman': 'Basilica Curia',
    'medieval-european': 'Guild Town Hall',
    'norse-scandinavian': 'Chieftain Hall',
    mississippian: 'Council Hall',
    andean: 'Kallanka Hall',
    'subterranean-hold': 'Guild Assay Hall',
    'hillside-burrow': 'Shirriff Moot-Burrow',
    'sylvan-canopy': 'Steward Bough-Platform',
    'insectoid-hive': 'Pheromone Relay Chamber',
    'living-flora': 'Mycelial Council Node',
    'clockwork-automaton': 'Sector Regulator Spire',
  },
  parliament: {
    'greco-roman': 'Senate Bouleuterion',
    'norse-scandinavian': 'Thingstead Assembly',
    'eastern-slavic': 'Boyar Duma',
    mississippian: 'Grand Council Rotunda',
    puebloan: 'Clan Council House',
    'hillside-burrow': 'Great Green-Moot',
    'sylvan-canopy': 'Circle of Seasons',
    'insectoid-hive': 'Caste Swarm-Conclave',
    'living-flora': 'Symbiotic Synod Grove',
    'clockwork-automaton': 'Consensus Calculation Matrix',
  },
  market: {
    'greco-roman': 'Macellum Market',
    'eastern-slavic': 'Torg River Market',
    'islamic-persianate': 'Vaulted Souq / Bazaar',
    'south-asian': 'Chauk Bazaar',
    'southeast-asian': 'Floating Water Market',
    nomadic: 'Horse Market',
    'central-mexican': 'Tianquiztli Market',
    maya: 'Market Plaza',
    'subterranean-hold': 'Gate-Court Ore Exchange',
    'hillside-burrow': 'Hillside Produce Green',
    'naga-amphibious': 'Reef Pearl Exchange',
    'insectoid-hive': 'Resin & Amber Exchange',
    'living-flora': 'Seed, Sap & Nectar Exchange',
    'clockwork-automaton': 'Standardized Allocation Exchange',
  },
  harbor: {
    'greco-roman': 'Harbor Quays',
    'norse-scandinavian': 'Naust Boathouses',
    'east-southern-african': 'Swahili Dhow Quay',
    polynesian: 'Halau Canoe Sheds',
    'naga-amphibious': 'Submerged Tidal Pens',
    'living-flora': 'Driftwood Root-Jetties',
    'clockwork-automaton': 'Lock-Gate Barge Dock',
  },
  granary: {
    'greco-roman': 'Horreum Granary',
    'egyptian-mesopotamian': 'Vaulted Granary',
    'west-african': 'Ksar Storehouses',
    puebloan: 'Adobe Storehouses',
    andean: 'Hillside Qullqa',
    'hillside-burrow': 'Hillside Root-Cellars',
    'insectoid-hive': 'Fungus-Garden Silos',
    'living-flora': 'Nectar & Seed Bulb Vaults',
    'clockwork-automaton': 'Fuel & Parts Accumulator',
  },
  university: {
    'islamic-persianate': 'Madrasa',
    'west-african': 'Sankore Madrasa',
    'east-asian': 'Imperial Examination Hall',
    'central-mexican': 'Calmecac Academy',
    'subterranean-hold': 'Deep Metallurgy Guild-School',
    'sylvan-canopy': 'Lore-Singer Academy',
    'xianxia-celestial': 'Sect Pill & Talisman Pavilion',
    'cyclopean-primordial': 'Geomantic Stone Archive',
    'living-flora': 'Botanical Lore Conservatory',
    'clockwork-automaton': 'Logic & Theorem Engine-Hall',
  },
  observatory: {
    mississippian: 'Solar Woodhenge',
    maya: 'E-Group Observatory',
    'islamic-persianate': 'Zij Observatory',
    'xianxia-celestial': 'Peak Star-Gazing Terrace',
    'cyclopean-primordial': 'Colossal Ocular Obelisk',
    'living-flora': 'Heliotropic Bloom Dial',
    'clockwork-automaton': 'Astrometric Orrery Spire',
  },
  caravanserai: {
    'islamic-persianate': 'Caravanserai',
    'west-african': 'Trans-Saharan Funduq',
    'east-asian': 'Post-Relay Station',
    'subterranean-hold': 'Gate-Court Pack-Staging Hall',
  },
  mill: {
    'greco-roman': 'Grain Mill',
    'medieval-european': 'Flour Mill',
    'norse-scandinavian': 'Grain Mill',
    'eastern-slavic': 'Flour Mill',
    'islamic-persianate': 'Grain Mill',
    'egyptian-mesopotamian': 'Grain Mill',
    'south-asian': 'Flour Mill',
    'southeast-asian': 'Rice Mill',
    'east-asian': 'Grain Mill',
    'west-african': 'Grain Mill',
    'central-mexican': 'Maize Mill',
    andean: 'Grain Mill',
    'hillside-burrow': 'Flour Mill',
    'subterranean-hold': 'Stamp Mill',
    'clockwork-automaton': 'Geared Mill',
  },
  bakery: {
    'greco-roman': 'Pistrinum Bakery',
    'medieval-european': 'Bakery',
    'norse-scandinavian': 'Bakery',
    'eastern-slavic': 'Pech Bakery',
    'islamic-persianate': 'Tannur Bakery',
    'egyptian-mesopotamian': 'Bakery',
    'south-asian': 'Tandoor Bakery',
    'east-asian': 'Bun Bakery',
    'west-african': 'Bakery',
    'central-mexican': 'Tortilla Bakery',
    puebloan: 'Horno Bakery',
    'hillside-burrow': 'Shire Bakery',
  },
  brewery: {
    'greco-roman': 'Winery',
    'medieval-european': 'Brewery',
    'norse-scandinavian': 'Meadery',
    'eastern-slavic': 'Kvass Brewery',
    'islamic-persianate': 'Coffee Roastery',
    'egyptian-mesopotamian': 'Barley Brewery',
    'south-asian': 'Brewery',
    'southeast-asian': 'Rice-Wine Brewery',
    'east-asian': 'Sake Brewery',
    nomadic: 'Koumiss Brewery',
    'west-african': 'Millet Brewery',
    'east-southern-african': 'Sorghum Brewery',
    'central-mexican': 'Pulque Brewery',
    maya: 'Balché Brewery',
    andean: 'Chicha Brewery',
    polynesian: 'Kava House',
    'hillside-burrow': 'Cider Press',
    'subterranean-hold': 'Ale Brewery',
    'living-flora': 'Nectar Brewery',
  },
  smithy: {
    'greco-roman': 'Blacksmith',
    'medieval-european': 'Blacksmith',
    'norse-scandinavian': 'Blacksmith',
    'eastern-slavic': 'Kuznitsa Blacksmith',
    'islamic-persianate': 'Steel Blacksmith',
    'south-asian': 'Wootz Blacksmith',
    'east-asian': 'Tatara Foundry',
    'west-african': 'Iron Blacksmith',
    'east-southern-african': 'Iron Blacksmith',
    andean: 'Bronze Blacksmith',
    'subterranean-hold': 'Deep Forge',
    'clockwork-automaton': 'Precision Foundry',
  },
  tannery: {
    'greco-roman': 'Tannery',
    'medieval-european': 'Tannery',
    'norse-scandinavian': 'Tannery',
    'eastern-slavic': 'Kozhevenny Tannery',
    'islamic-persianate': 'Chouara Tannery',
    'egyptian-mesopotamian': 'Tannery',
    'south-asian': 'Tannery',
    'east-asian': 'Lacquer Workshop',
    nomadic: 'Saddle Maker',
    'west-african': 'Tannery',
    'hillside-burrow': 'Tannery',
  },
  kiln: {
    'greco-roman': 'Amphora Pottery',
    'medieval-european': 'Pottery Kilns',
    'norse-scandinavian': 'Pottery Kilns',
    'eastern-slavic': 'Goncharnaya Pottery',
    'islamic-persianate': 'Tile Kilns',
    'egyptian-mesopotamian': 'Faience Pottery',
    'south-asian': 'Terracotta Pottery',
    'southeast-asian': 'Stoneware Pottery',
    'east-asian': 'Dragon Kiln Pottery',
    'west-african': 'Pottery Kilns',
    puebloan: 'Pottery Kilns',
    'central-mexican': 'Ceramic Pottery',
    andean: 'Ceramic Pottery',
    'subterranean-hold': 'Brick Kilns',
    'clockwork-automaton': 'Ceramic Kilns',
  },
  distillery: {
    'greco-roman': 'Cordial Distillery',
    'medieval-european': 'Distillery',
    'norse-scandinavian': 'Aquavit Distillery',
    'eastern-slavic': 'Vinokurnya Distillery',
    'islamic-persianate': 'Rosewater Distillery',
    'south-asian': 'Arrack Distillery',
    'southeast-asian': 'Rice-Spirit Distillery',
    'east-asian': 'Baijiu Distillery',
    'central-mexican': 'Agave Distillery',
    andean: 'Pisco Distillery',
    'hillside-burrow': 'Brandy Distillery',
    'subterranean-hold': 'Distillery',
  },
  carpenter: {
    'greco-roman': 'Carpenter',
    'medieval-european': 'Carpenter',
    'norse-scandinavian': 'Carpenter',
    'eastern-slavic': 'Plotnitskaya Carpenter',
    'islamic-persianate': 'Najjar Carpenter',
    'egyptian-mesopotamian': 'Furniture Maker',
    'south-asian': 'Woodcarver',
    'southeast-asian': 'Teak Carpenter',
    'east-asian': 'Master Carpenter',
    'west-african': 'Woodcarver',
    'hillside-burrow': 'Furniture Maker',
    'sylvan-canopy': 'Woodshaper',
    'clockwork-automaton': 'Chassis Carpenter',
  },
  tailor: {
    'greco-roman': 'Tailor',
    'medieval-european': 'Tailor',
    'norse-scandinavian': 'Tailor',
    'eastern-slavic': 'Portnoy Tailor',
    'islamic-persianate': 'Silk Tailor',
    'egyptian-mesopotamian': 'Linen Tailor',
    'south-asian': 'Weavers Tailor',
    'southeast-asian': 'Silk Tailor',
    'east-asian': 'Brocade Tailor',
    'west-african': 'Cloth Tailor',
    'central-mexican': 'Cotton Tailor',
    andean: 'Andean Tailor',
    'hillside-burrow': 'Woollen Tailor',
  },
  jeweler: {
    'greco-roman': 'Jeweler',
    'medieval-european': 'Jeweler',
    'norse-scandinavian': 'Silversmith Jeweler',
    'eastern-slavic': 'Zolotar Jeweler',
    'islamic-persianate': 'Gem Jeweler',
    'egyptian-mesopotamian': 'Goldsmith Jeweler',
    'south-asian': 'Gem Jeweler',
    'southeast-asian': 'Goldsmith Jeweler',
    'east-asian': 'Jade Jeweler',
    'west-african': 'Goldsmith Jeweler',
    'central-mexican': 'Lapidary Jeweler',
    andean: 'Goldsmith Jeweler',
    'subterranean-hold': 'Master Jeweler',
  },
  'general-store': {
    'greco-roman': 'General Store',
    'medieval-european': 'General Store',
    'norse-scandinavian': 'Trading Post',
    'eastern-slavic': 'Lavka General Store',
    'islamic-persianate': 'Attar General Store',
    'egyptian-mesopotamian': 'General Store',
    'south-asian': 'Kirana General Store',
    'southeast-asian': 'General Store',
    'east-asian': 'General Store',
    'west-african': 'General Store',
    'hillside-burrow': 'Village General Store',
    'clockwork-automaton': 'Supply Store',
  },
  glassworks: {
    'greco-roman': 'Glassworks',
    'medieval-european': 'Glassworks',
    'eastern-slavic': 'Stekolnaya Glassworks',
    'islamic-persianate': 'Enamel Glassworks',
    'egyptian-mesopotamian': 'Glassworks',
    'south-asian': 'Glassworks',
    'east-asian': 'Liuli Glassworks',
    'subterranean-hold': 'Crystal Glassworks',
    'clockwork-automaton': 'Lens Glassworks',
  },
  stonemason: {
    'greco-roman': 'Marble Stonemason',
    'medieval-european': 'Stonemason',
    'eastern-slavic': 'Kamenshchik Stonemason',
    'islamic-persianate': 'Stonecarver Stonemason',
    'egyptian-mesopotamian': 'Stonemason',
    'south-asian': 'Shilpi Stonemason',
    'east-asian': 'Stonecarver Stonemason',
    andean: 'Ashlar Stonemason',
    'subterranean-hold': 'Master Stonemason',
  },
  'paper-mill': {
    'greco-roman': 'Parchment Mill',
    'medieval-european': 'Paper Mill',
    'norse-scandinavian': 'Paper Mill',
    'eastern-slavic': 'Paper Mill',
    'islamic-persianate': 'Paper Mill',
    'egyptian-mesopotamian': 'Papyrus Mill',
    'south-asian': 'Paper Mill',
    'southeast-asian': 'Paper Mill',
    'east-asian': 'Washi Paper Mill',
    'central-mexican': 'Amate Paper Mill',
    'hillside-burrow': 'Paper Mill',
    'clockwork-automaton': 'Paper Mill',
  },
  manufactory: {
    'greco-roman': 'Workshop Factory',
    'medieval-european': 'Factory',
    'norse-scandinavian': 'Ironworks',
    'eastern-slavic': 'Factory',
    'islamic-persianate': 'Craft Factory',
    'east-asian': 'Imperial Factory',
    'subterranean-hold': 'Deep Ironworks',
    'clockwork-automaton': 'Clockwork Factory',
  },
  scriptorium: {
    'greco-roman': 'Scribe Hall',
    'medieval-european': 'Printing House',
    'norse-scandinavian': 'Scribe Hall',
    'eastern-slavic': 'Printing House',
    'islamic-persianate': 'Bookmaker Hall',
    'egyptian-mesopotamian': 'Scribe Hall',
    'south-asian': 'Scribe Hall',
    'southeast-asian': 'Scribe Hall',
    'east-asian': 'Printing House',
    'west-african': 'Scribe Hall',
    'central-mexican': 'Scribe Hall',
    maya: 'Scribe Hall',
    'clockwork-automaton': 'Printing House',
  },
};

const PLAIN_DEFAULT_INSTITUTION_LABELS: Partial<Record<InstitutionKind, string>> = {
  manufactory: 'Factory',
  scriptorium: 'Printing House',
};

function formatDefaultInstitutionKind(kind: InstitutionKind): string {
  const plain = PLAIN_DEFAULT_INSTITUTION_LABELS[kind];
  if (plain) return plain;
  return kind
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/** Resolves a canonical InstitutionKind to a culture- and scale-appropriate label. */
export function resolveInstitutionLabel(
  kind: InstitutionKind,
  style: ArchitecturalStyle,
  scale: InstitutionScale = 'standard',
): string {
  if (kind === 'shrine' || kind === 'temple') {
    const triad = SACRED_LABELS[style];
    if (kind === 'shrine') {
      return scale === 'minor' ? triad[0] : triad[1];
    }
    return scale === 'major' || scale === 'monumental' ? triad[2] : triad[1];
  }
  if (kind === 'rail-station' && scale === 'monumental') {
    return 'Central Station';
  }
  const byStyle = INSTITUTION_STYLE_LABELS[kind]?.[style];
  return byStyle ?? formatDefaultInstitutionKind(kind);
}

export type SettlementTerrainFeature =
  | 'bluffs'
  | 'river-crossing'
  | 'canals'
  | 'island'
  | 'harbor';

export type ManmadeWaterFeature =
  | 'canal'
  | 'artificial-lake'
  | 'reservoir'
  | 'aqueduct'
  | 'moat';

export type EconomicSector =
  | 'crop-farming'
  | 'livestock'
  | 'fishing'
  | 'forestry'
  | 'mining'
  | 'quarrying'
  | 'craftwork'
  | 'metallurgy'
  | 'textiles'
  | 'shipbuilding'
  | 'masonry'
  | 'overland-trade'
  | 'maritime-trade'
  | 'administration'
  | 'finance'
  | 'pilgrimage'
  | 'scholarship'
  | 'garrison';

export const RAW_TRADE_GOODS = [
  'grain',
  'fish',
  'livestock',
  'dairy',
  'fruit',
  'salt',
  'timber',
  'stone',
  'ore',
  'gems',
  'wool',
  'spices',
] as const;

export const MANUFACTURED_TRADE_GOODS = [
  'textiles',
  'metalware',
  'pottery',
  'leatherwork',
  'spirits',
  'cider',
  'wine',
  'olive-oil',
  'glassware',
  'paper',
] as const;

export const TRADE_GOODS = [...RAW_TRADE_GOODS, ...MANUFACTURED_TRADE_GOODS] as const;

export type RawTradeGood = (typeof RAW_TRADE_GOODS)[number];
export type ManufacturedTradeGood = (typeof MANUFACTURED_TRADE_GOODS)[number];
export type TradeGood = (typeof TRADE_GOODS)[number];
export type TradeGoodCategory = 'raw' | 'manufactured';

export interface TradeGoodSpec {
  id: TradeGood;
  category: TradeGoodCategory;
  inputs: readonly RawTradeGood[];
  primarySector: EconomicSector;
  valueToWeight: 'bulk' | 'medium' | 'high';
}

export const TRADE_GOOD_SPECS: Readonly<Record<TradeGood, TradeGoodSpec>> = {
  grain: { id: 'grain', category: 'raw', inputs: [], primarySector: 'crop-farming', valueToWeight: 'bulk' },
  fish: { id: 'fish', category: 'raw', inputs: [], primarySector: 'fishing', valueToWeight: 'bulk' },
  livestock: { id: 'livestock', category: 'raw', inputs: [], primarySector: 'livestock', valueToWeight: 'medium' },
  dairy: { id: 'dairy', category: 'raw', inputs: [], primarySector: 'livestock', valueToWeight: 'medium' },
  fruit: { id: 'fruit', category: 'raw', inputs: [], primarySector: 'crop-farming', valueToWeight: 'medium' },
  salt: { id: 'salt', category: 'raw', inputs: [], primarySector: 'mining', valueToWeight: 'medium' },
  timber: { id: 'timber', category: 'raw', inputs: [], primarySector: 'forestry', valueToWeight: 'bulk' },
  stone: { id: 'stone', category: 'raw', inputs: [], primarySector: 'quarrying', valueToWeight: 'bulk' },
  ore: { id: 'ore', category: 'raw', inputs: [], primarySector: 'mining', valueToWeight: 'bulk' },
  gems: { id: 'gems', category: 'raw', inputs: [], primarySector: 'mining', valueToWeight: 'high' },
  wool: { id: 'wool', category: 'raw', inputs: [], primarySector: 'livestock', valueToWeight: 'medium' },
  spices: { id: 'spices', category: 'raw', inputs: [], primarySector: 'crop-farming', valueToWeight: 'high' },
  textiles: { id: 'textiles', category: 'manufactured', inputs: ['wool'], primarySector: 'textiles', valueToWeight: 'high' },
  metalware: { id: 'metalware', category: 'manufactured', inputs: ['ore', 'timber'], primarySector: 'metallurgy', valueToWeight: 'high' },
  pottery: { id: 'pottery', category: 'manufactured', inputs: [], primarySector: 'craftwork', valueToWeight: 'medium' },
  leatherwork: { id: 'leatherwork', category: 'manufactured', inputs: ['livestock', 'salt'], primarySector: 'craftwork', valueToWeight: 'medium' },
  spirits: { id: 'spirits', category: 'manufactured', inputs: ['grain'], primarySector: 'craftwork', valueToWeight: 'medium' },
  cider: { id: 'cider', category: 'manufactured', inputs: ['fruit'], primarySector: 'craftwork', valueToWeight: 'medium' },
  wine: { id: 'wine', category: 'manufactured', inputs: ['fruit'], primarySector: 'craftwork', valueToWeight: 'high' },
  'olive-oil': { id: 'olive-oil', category: 'manufactured', inputs: ['fruit'], primarySector: 'craftwork', valueToWeight: 'high' },
  glassware: { id: 'glassware', category: 'manufactured', inputs: ['stone', 'timber'], primarySector: 'craftwork', valueToWeight: 'high' },
  paper: { id: 'paper', category: 'manufactured', inputs: ['timber'], primarySector: 'scholarship', valueToWeight: 'high' },
};

export interface SettlementEconomy {
  prosperity: number;
  inequality: number;
  wealthShares: Record<WealthStratum, number>;
  sectors: Partial<Record<EconomicSector, number>>;
  production: Partial<Record<TradeGood, number>>;
  demand: Partial<Record<TradeGood, number>>;
  surplusDeficit: Partial<Record<TradeGood, number>>;
  tradeThroughput: number;
}

export interface Settlement {
  id: number;
  name: string;
  cellId: number;
  lon: number;
  lat: number;
  polityId: number;
  provinceId?: number;
  municipalityId?: number;
  cultureId: number;
  cultureShares?: Record<number, number>;
  architecture?: SettlementArchitecture;
  religionShares: Record<number, number>;
  languageShares: Record<number, number>;
  citySeed: number;
  population: number;
  administrativeTier: AdministrativeTier;
  boundaryPolygon: Array<[number, number]>;
  physicalForm: {
    wallTopology: WallTopology;
    terrainFeatures: SettlementTerrainFeature[];
    waterFeatures: ManmadeWaterFeature[];
  };
  economy: SettlementEconomy;
  institutions: Institution[];
  wards: Ward[];
  realizedGeometry: RealizedSettlementGeometry | null;
  pinned: boolean;
}

export const BIOMES = [
  'ocean',
  'lake',
  'ice',
  'tundra',
  'boreal-forest',
  'temperate-rainforest',
  'temperate-deciduous-forest',
  'temperate-grassland',
  'mediterranean-scrub',
  'desert',
  'savanna',
  'tropical-seasonal-forest',
  'tropical-rainforest',
  'wetland',
  'alpine',
] as const;

export type Biome = (typeof BIOMES)[number];

export type RouteMedium = 'land' | 'river' | 'sea' | 'rail' | 'airship' | 'teleportation';
export type LandRouteSurface = 'trail' | 'unpaved-road' | 'paved-road';

export interface Route {
  id: number;
  medium: RouteMedium;
  surface: LandRouteSurface | null;
  cellPath: Uint32Array;
  coordinates: Float32Array;
  /**
   * Underground stretches of the route, as inclusive index ranges into the points of
   * `coordinates` (point `k` is `coordinates[2k], coordinates[2k + 1]`). `[a, b]` with `a < b`
   * means the track from point `a` to point `b` runs in a tunnel; `a` and `b` are the portals.
   * Absent or empty means no tunnel. Only meaningful for `medium: 'rail'`.
   */
  tunnelSpans?: ReadonlyArray<readonly [number, number]>;
  /**
   * For a land route the railway upgraded (a station feeder made a cart road, or a road paved to
   * keep up with rail), the surface it had without rail; switching rail off or rebuilding it puts
   * that surface back. Absent on every other route (owner ruling 2026-11-19).
   */
  surfaceBeforeRail?: 'trail' | 'unpaved-road';
  /**
   * For a rail stretch laid partly over other stretches' track (a triangle's chord stretch runs on
   * each line's track out to the chord), inclusive index ranges into the points of `coordinates`
   * that run on another stretch's track; the rest is track of its own. Track is counted once: a
   * measure of how much track there is skips these spans. Absent or empty means all its own.
   */
  sharedSpans?: ReadonlyArray<readonly [number, number]>;
  lengthMeters?: number;
  fromSettlementId: number;
  toSettlementId: number;
  /** When set, this spur road connects `fromSettlementId` (or the road network) to countryside `RuralSite.id` (`toSettlementId` is `-1`). */
  toRuralSiteId?: number;
  traffic: {
    trade: number;
    administrative: number;
    pilgrimage: number;
    military: number;
  };
  pinned: boolean;
}

/** Whether segment `i` of a route (point i to point i + 1) runs on another stretch's track (`Route.sharedSpans`). */
export function isSharedSegment(route: Pick<Route, 'sharedSpans'>, i: number): boolean {
  for (const [a, b] of route.sharedSpans ?? []) if (i >= Math.min(a, b) && i < Math.max(a, b)) return true;
  return false;
}

export interface River {
  id: number;
  name: string;
  coordinates: Float32Array;
  dischargeAtVertex: Float32Array;
  mouthWaterbodyId: number;
  pinned: boolean;
}
