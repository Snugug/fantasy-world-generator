// `Polity`, `deriveSubdivisionColorHex`, `Province`, `Municipality`, `AdministrativeTier`, `InstitutionDomain` and what goes with them.
import type { PolityRegime, PolitySovereignty } from './historical-architectural-styles.js';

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
