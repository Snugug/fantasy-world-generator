export {
  AGRARIAN_REGIMES,
  RURAL_LAND_USE_CODE,
  RURAL_LAND_USE_KINDS,
  RURAL_SITE_CATEGORIES,
  RURAL_SITE_KINDS,
  type AgrarianRegime,
  type RealizedRuralSiteGeometry,
  type RuralLandUseKind,
  type RuralSite,
  type RuralSiteCategory,
  type RuralSiteContext,
  type RuralSiteKind,
} from './generated/index.js';
import type {
  RealizedRuralSiteGeometry,
  RuralLandUseKind,
  RuralSite,
  RuralSiteCategory,
  RuralSiteKind,
  WorldState,
} from './generated/index.js';

export interface RuralLandUseMeta {
  code: number;
  kind: RuralLandUseKind;
  label: string;
  description: string;
  colorHex: string;
  rgb: readonly [number, number, number];
}

/** Perceptually distinct cartographic palette shared across generator, WebGL shader, and UI legend. */
export const RURAL_LAND_USE_SPECS: readonly RuralLandUseMeta[] = [
  {
    code: 1,
    kind: 'arable-strips',
    label: 'Cropland',
    description: 'Ploughed grain fields and lowland farms.',
    colorHex: '#d9b85b',
    rgb: [0.851, 0.722, 0.357],
  },
  {
    code: 2,
    kind: 'arable-paddy',
    label: 'Flooded paddies',
    description: 'Bunded rice paddies and raised canal beds.',
    colorHex: '#4da38b',
    rgb: [0.302, 0.639, 0.545],
  },
  {
    code: 3,
    kind: 'arable-terrace',
    label: 'Hillside terraces',
    description: 'Contour-cut stone and earth terraces on upland slopes.',
    colorHex: '#c4924b',
    rgb: [0.769, 0.573, 0.294],
  },
  {
    code: 4,
    kind: 'arable-irrigated',
    label: 'Irrigated basins',
    description: 'Canal-fed river floodplains and oasis cultivation.',
    colorHex: '#6db560',
    rgb: [0.427, 0.71, 0.376],
  },
  {
    code: 5,
    kind: 'orchard',
    label: 'Orchards & vineyards',
    description: 'Fruit orchards, vineyards, olive groves, tea terraces, and spice groves.',
    colorHex: '#b35c74',
    rgb: [0.702, 0.361, 0.455],
  },
  {
    code: 6,
    kind: 'pasture',
    label: 'Pasture',
    description: 'Enclosed grazing meadows, sheep pastures, and open range.',
    colorHex: '#9ec274',
    rgb: [0.62, 0.761, 0.455],
  },
  {
    code: 7,
    kind: 'forestry',
    label: 'Managed forestry',
    description: 'Managed woodland, charcoal woods, and timber tracts.',
    colorHex: '#3d7552',
    rgb: [0.239, 0.459, 0.322],
  },
  {
    code: 8,
    kind: 'mining-quarry',
    label: 'Mining & quarries',
    description: 'Ore and gem mines, stone quarries, smelters, and saltworks.',
    colorHex: '#8a7970',
    rgb: [0.541, 0.475, 0.439],
  },
] as const;

export const RURAL_LAND_USE_PALETTE_RGB: readonly (readonly [number, number, number])[] =
  RURAL_LAND_USE_SPECS.map((s) => s.rgb);

export function ruralLandUseMetaByCode(code: number): RuralLandUseMeta | null {
  if (code <= 0 || code > RURAL_LAND_USE_SPECS.length) return null;
  return RURAL_LAND_USE_SPECS[code - 1] ?? null;
}

export function ruralSiteCategoryOf(kind: RuralSiteKind): RuralSiteCategory {
  switch (kind) {
    case 'farmstead':
      return 'agriculture';
    case 'orchard-estate':
      return 'orchard';
    case 'pastoral-ranch':
      return 'livestock';
    case 'mine':
    case 'quarry':
    case 'saltworks':
      return 'mining';
    case 'logging-camp':
    case 'watermill':
    case 'windmill':
    case 'smelter':
    case 'kiln-works':
    case 'brewery-winery':
    case 'tannery-dyeworks':
      return 'industry';
  }
}

/**
 * Resolves a single-purpose, human-readable site type label matching the site's actual specialty
 * (never exposing raw compound enum slugs like "Brewery Winery" or "Tannery Dyeworks").
 */
export function ruralSiteTypeLabel(site: Pick<RuralSite, 'kind' | 'specialty' | 'goods'>): string {
  const sp = site.specialty.toLowerCase();
  switch (site.kind) {
    case 'farmstead':
      return 'Farmstead';
    case 'orchard-estate':
      if (sp.includes('wine') || sp.includes('grape')) return 'Vineyard';
      if (sp.includes('olive')) return 'Olive Grove';
      if (sp.includes('tea')) return 'Tea Estate';
      if (sp.includes('silk') || sp.includes('mulberry')) return 'Silk Grove';
      if (sp.includes('pepper') || sp.includes('cacao')) return 'Spice Plantation';
      if (sp.includes('date') || sp.includes('pomegranate')) return 'Oasis Grove';
      return 'Orchard';
    case 'pastoral-ranch':
      if (sp.includes('horse')) return 'Horse Ranch';
      if (sp.includes('alpaca')) return 'Alpaca Ranch';
      if (sp.includes('sheep') || sp.includes('wool') || sp.includes('mutton')) return 'Sheep Farm';
      if (sp.includes('dairy') || sp.includes('milk') || sp.includes('cheese')) return 'Dairy Farm';
      if (sp.includes('reindeer') || sp.includes('venison')) return 'Reindeer Camp';
      return 'Cattle Ranch';
    case 'mine':
      if (site.goods.includes('gems')) return 'Gem Mine';
      if (sp.includes('coal')) return 'Coal Mine';
      return 'Ore Mine';
    case 'quarry':
      return 'Stone Quarry';
    case 'saltworks':
      return 'Saltworks';
    case 'logging-camp':
      return sp.includes('charcoal') ? 'Charcoal Works' : 'Logging Camp';
    case 'watermill':
      if (sp.includes('silk')) return 'Silk Mill';
      if (sp.includes('wool') || sp.includes('cloth')) return 'Cloth Mill';
      if (sp.includes('paper')) return 'Paper Mill';
      if (sp.includes('lumber') || sp.includes('timber')) return 'Sawmill';
      return 'Watermill';
    case 'windmill':
      return 'Windmill';
    case 'smelter':
      return 'Smelter';
    case 'kiln-works':
      if (sp.includes('glass')) return 'Glassworks';
      if (sp.includes('brick')) return 'Brickworks';
      return 'Pottery Kilns';
    case 'brewery-winery':
      if (sp.includes('wine')) return 'Winery';
      if (sp.includes('cider')) return 'Cider Mill';
      if (sp.includes('mead')) return 'Meadery';
      if (sp.includes('sake')) return 'Sake Brewery';
      return 'Brewery';
    case 'tannery-dyeworks':
      return sp.includes('dye') || sp.includes('cloth') ? 'Dyeworks' : 'Tannery';
  }
}

export type RuralSiteGeometryResolver = (
  state: WorldState,
  site: RuralSite,
) => RealizedRuralSiteGeometry | null;
