import type {
  CityBuildingFootprint,
  CityGroundArea,
  CityMicroLabel,
  CityStreetSegment,
  CityWallSegment,
  CityWaterArea,
  CityWaterLine,
} from './city-geometry.js';
import type { ArchitecturalStyle, TradeGood } from './ontology.js';
import type { WorldState } from './world-state.js';

/** Macro countryside land-use categories stored per cell in `WorldCells.ruralLandUse`. */
export const RURAL_LAND_USE_KINDS = [
  'none',
  'arable-strips',
  'arable-paddy',
  'arable-terrace',
  'arable-irrigated',
  'orchard',
  'pasture',
  'forestry',
  'mining-quarry',
] as const;

export type RuralLandUseKind = (typeof RURAL_LAND_USE_KINDS)[number];

export const RURAL_LAND_USE_CODE: Readonly<Record<RuralLandUseKind, number>> = {
  none: 0,
  'arable-strips': 1,
  'arable-paddy': 2,
  'arable-terrace': 3,
  'arable-irrigated': 4,
  orchard: 5,
  pasture: 6,
  forestry: 7,
  'mining-quarry': 8,
};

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
    label: 'Arable cropland',
    description: 'Ploughed grain strips, centuriated grids, and lowland fields.',
    colorHex: '#d9b85b',
    rgb: [0.851, 0.722, 0.357],
  },
  {
    code: 2,
    kind: 'arable-paddy',
    label: 'Flooded paddies & wetlands',
    description: 'Bunded rice paddies, wetland chinampas, and water-meadows.',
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
    label: 'Irrigated basins & oases',
    description: 'Canal-fed river floodplains and qanat oasis cultivation.',
    colorHex: '#6db560',
    rgb: [0.427, 0.71, 0.376],
  },
  {
    code: 5,
    kind: 'orchard',
    label: 'Orchards, vineyards & groves',
    description: 'Fruit orchards, vineyards, olive groves, tea terraces, and spice groves.',
    colorHex: '#b35c74',
    rgb: [0.702, 0.361, 0.455],
  },
  {
    code: 6,
    kind: 'pasture',
    label: 'Pasture & rangeland',
    description: 'Enclosed grazing meadows, sheepfolds, and pastoral range.',
    colorHex: '#9ec274',
    rgb: [0.62, 0.761, 0.455],
  },
  {
    code: 7,
    kind: 'forestry',
    label: 'Managed timber & charcoal woods',
    description: 'Coppiced woodland, logging tracts, and agroforestry groves.',
    colorHex: '#3d7552',
    rgb: [0.239, 0.459, 0.322],
  },
  {
    code: 8,
    kind: 'mining-quarry',
    label: 'Mining, quarries & saltworks',
    description: 'Ore districts, stone quarries, bloomeries, and salt pans.',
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

export const AGRARIAN_REGIMES = [
  'open-field-strips',
  'centuriated-grid',
  'bocage-paddocks',
  'rice-paddy',
  'hillside-terrace',
  'chinampa-beds',
  'irrigated-basin',
  'agroforestry-milpa',
  'pastoral-steppe',
] as const;

export type AgrarianRegime = (typeof AGRARIAN_REGIMES)[number];

export const RURAL_SITE_KINDS = [
  'farmstead',
  'orchard-estate',
  'pastoral-ranch',
  'mine',
  'quarry',
  'saltworks',
  'logging-camp',
  'watermill',
  'windmill',
  'smelter',
  'kiln-works',
  'brewery-winery',
  'tannery-dyeworks',
] as const;

export type RuralSiteKind = (typeof RURAL_SITE_KINDS)[number];

export const RURAL_SITE_CATEGORIES = [
  'agriculture',
  'orchard',
  'livestock',
  'mining',
  'industry',
] as const;

export type RuralSiteCategory = (typeof RURAL_SITE_CATEGORIES)[number];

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

export interface RuralSiteContext {
  onRiver: boolean;
  onCoast: boolean;
  nearRoad: boolean;
  slopeGrade: number;
  elevationMeters: number;
}

/** A deterministic countryside agricultural, extractive, or rural craft/processing complex. */
export interface RuralSite {
  id: number;
  name: string;
  kind: RuralSiteKind;
  category: RuralSiteCategory;
  /** Primary regional crop, animal, mineral, or craft output (e.g. 'Wheat', 'Olive Oil', 'Iron Ore'). */
  specialty: string;
  /** Historically grounded regional technique (e.g. 'Open-field ox-plough strips', 'Overshot watermill'). */
  technique: string;
  regime: AgrarianRegime;
  cellId: number;
  lon: number;
  lat: number;
  polityId: number;
  cultureId: number;
  style: ArchitecturalStyle;
  nearestSettlementId: number;
  /** Local primary axis in radians (aligned to river flow, contour, or road). */
  orientationRad: number;
  /** Realized complex footprint radius in meters (typically 120..520 m). */
  radiusMeters: number;
  /** Deterministic sub-seed for lazy high-zoom geometry synthesis. */
  siteSeed: number;
  goods: TradeGood[];
  siteContext: RuralSiteContext;
  /** Optional terrain-routed spur road/trail (flat lon/lat pairs) connecting this site to the nearest road or settlement. */
  accessRoute?: Float32Array;
  /** Surface class of `accessRoute` when present. */
  accessRouteSurface?: 'trail' | 'unpaved-road';
  pinned: boolean;
}

/** Lazily synthesized street/parcel-level vector geometry for a countryside `RuralSite`. */
export interface RealizedRuralSiteGeometry {
  version: 1;
  siteId: number;
  style: ArchitecturalStyle;
  styleIndex: number;
  /** Tight local-meter bounding box `[minX, minY, maxX, maxY]`. */
  boundsMeters: [number, number, number, number];
  groundAreas: CityGroundArea[];
  waterAreas: CityWaterArea[];
  waterLines: CityWaterLine[];
  streets: CityStreetSegment[];
  walls: CityWallSegment[];
  buildings: CityBuildingFootprint[];
  labels: CityMicroLabel[];
}

export type RuralSiteGeometryResolver = (
  state: WorldState,
  site: RuralSite,
) => RealizedRuralSiteGeometry | null;
