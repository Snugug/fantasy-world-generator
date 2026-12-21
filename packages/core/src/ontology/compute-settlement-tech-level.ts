// Re-exports generated Rust ontology types alongside UI fill palettes.
export {
  ARCHITECTURE_LAYERING_MODES,
  SETTLEMENT_TECH_LEVELS,
  type AdministrativeTier,
  type ArchitectureLayeringMode,
  type Institution,
  type InstitutionDistribution,
  type InstitutionDomain,
  type InstitutionKind,
  type InstitutionScale,
  type Municipality,
  type Polity,
  type Province,
  type SettlementTechLevel,
  type UrbanDensity,
  type WardLandUse,
  type WealthStratum,
} from '../generated/index.js';
import type { InstitutionKind } from '../generated/index.js';

export type CivicInstitutionKind = Extract<
  InstitutionKind,
  | 'palace' | 'parliament' | 'town-hall' | 'chancellery' | 'courthouse' | 'treasury' | 'mint'
  | 'embassy' | 'prison' | 'granary' | 'park' | 'garden' | 'plaza' | 'racecourse' | 'arena'
  | 'theater' | 'bathhouse' | 'waterworks'
>;
export type MilitaryInstitutionKind = Extract<
  InstitutionKind,
  'guardhouse' | 'barracks' | 'armory' | 'naval-yard' | 'citadel'
>;
export type ReligiousInstitutionKind = Extract<
  InstitutionKind,
  'shrine' | 'temple' | 'monastery' | 'necropolis'
>;
export type EducationInstitutionKind = Extract<
  InstitutionKind,
  'school' | 'scriptorium' | 'library' | 'archive' | 'academy' | 'university' | 'observatory' | 'arcane-spire'
>;
export type CommercialInstitutionKind = Exclude<
  InstitutionKind,
  CivicInstitutionKind | MilitaryInstitutionKind | ReligiousInstitutionKind | EducationInstitutionKind
>;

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

/** Exact 6-slot RGB shifts of the WebGL `subdivisionColor`. */
export const SUBDIVISION_TINT_SHIFTS_RGB: readonly (readonly [number, number, number])[] = [
  [0.0, 0.0, 0.0],
  [0.14, 0.11, 0.04],
  [-0.15, -0.12, -0.05],
  [0.04, 0.11, 0.15],
  [-0.08, -0.13, -0.15],
  [0.16, 0.16, 0.12],
] as const;
