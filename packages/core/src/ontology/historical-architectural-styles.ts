// `ArchitecturalStyle`, `WorldTone`, `getStylesForTone`, `CultureType`, `LanguageKind`, `LanguageStatus` and what goes with them.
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
