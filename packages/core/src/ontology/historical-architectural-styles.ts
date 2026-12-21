// Re-exports generated Rust culture/language/religion types alongside UI palettes.
export {
  ARCHITECTURAL_STYLES,
  CULTURE_STATUSES,
  CULTURE_TYPES,
  FANTASY_ARCHITECTURAL_STYLES,
  HISTORICAL_ARCHITECTURAL_STYLES,
  LANGUAGE_KINDS,
  LANGUAGE_STATUSES,
  RELIGION_EXCLUSIVITIES,
  RELIGION_FORMS,
  RELIGION_ORIGIN_KINDS,
  RELIGION_OUTREACHES,
  SACRED_FIGURE_KINDS,
  WORLD_TONES,
  type ArchitecturalSphere,
  type ArchitecturalStyle,
  type Culture,
  type CultureStatus,
  type CultureType,
  type Deity,
  type DeityRank,
  type Language,
  type LanguageKind,
  type LanguageStatus,
  type Namebase,
  type PolityRegime,
  type PolitySovereignty,
  type Religion,
  type ReligionExclusivity,
  type ReligionForm,
  type ReligionOriginKind,
  type ReligionOutreach,
  type SacredFigureKind,
  type StateSuffixRule,
  type WorldTone,
} from '../generated/index.js';
import type { Culture, WorldTone } from '../generated/index.js';

export const DEFAULT_WORLD_TONE: WorldTone = 'high-fantasy';

export const LOW_FANTASY_EXTRA_STYLES = [
  'subterranean-hold',
  'hillside-burrow',
  'sylvan-canopy',
  'xianxia-celestial',
  'cyclopean-primordial',
] as const;

function hexPaletteToRgb(palette: readonly string[]): readonly (readonly [number, number, number])[] {
  return palette.map((hex) => [
    parseInt(hex.slice(1, 3), 16) / 255,
    parseInt(hex.slice(3, 5), 16) / 255,
    parseInt(hex.slice(5, 7), 16) / 255,
  ]);
}

/** 16 perceptually distinct cartographic language colors shared across generator, renderer shader, and UI. */
export const LANGUAGE_PALETTE = [
  '#3b7ea1', '#c96846', '#4e9368', '#b98b2f', '#7b5db8', '#2d9699', '#b8557f', '#6e8f3d',
  '#9e6b43', '#4f62b5', '#c25656', '#3d8572', '#c49a45', '#8c5a9c', '#557d9e', '#7d7a47',
] as const;
export const LANGUAGE_PALETTE_RGB = hexPaletteToRgb(LANGUAGE_PALETTE);

/** 16 perceptually distinct cartographic culture colors shared across generator, renderer shader, and UI. */
export const CULTURE_PALETTE = [
  '#c95b4e', '#3f82a8', '#4e9b68', '#cf8d34', '#805ec4', '#be6091', '#2ea198', '#8f6f5e',
  '#5d6ec2', '#88b04b', '#d46a84', '#4a8c7b', '#b5923e', '#6a7fb8', '#a65e46', '#3e9cb5',
] as const;
export const CULTURE_PALETTE_RGB = hexPaletteToRgb(CULTURE_PALETTE);

/** 16 perceptually distinct cartographic faith colors shared across generator, renderer shader, and UI. */
export const RELIGION_PALETTE = [
  '#c85a4a', '#3e7db0', '#4e9a62', '#d29433', '#815cc2', '#2c9f94', '#c4598d', '#7d9c44',
  '#b86d3b', '#4e67b8', '#a5485b', '#4a8c7a', '#c2a43a', '#6a55a8', '#5d87a8', '#8f6b54',
] as const;
export const RELIGION_PALETTE_RGB = hexPaletteToRgb(RELIGION_PALETTE);

export function isLivingCulture(c: Pick<Culture, 'status'>): boolean {
  return (c.status ?? 'living') === 'living';
}
