// `StreetNetworkPattern`, `ShorelineConformance`, `ContourAlignment`, `TileAnchorRule`, `HabitationMode`, `KinshipStructure` and what goes with them.
import {
  type AdministrativeTier,
  type ArchitecturalStyle,
  type Biome,
  FANTASY_ARCHITECTURAL_STYLES,
  type InstitutionDistribution,
  type InstitutionDomain,
  type InstitutionKind,
  type InstitutionScale,
  type ManmadeWaterFeature,
  type SettlementScaleBand,
  type SettlementTerrainFeature,
  type UrbanDensity,
  type WallMaterial,
  type WardLandUse,
  type WealthStratum,
} from '@fantasy-maps/core';

export type StreetNetworkPattern =
  | 'orthogonal-grid'
  | 'cardinal-ward-grid'
  | 'radial-burgage'
  | 'cul-de-sac-tree'
  | 'processional-axial'
  | 'mandala-concentric'
  | 'polycentric-causeway'
  | 'shoreline-ribbon'
  | 'seasonal-ring-camp'
  | 'terraced-contour'
  | 'subterranean-arterial'
  | 'arboreal-canopy-web'
  | 'crag-bridge-network'
  | 'amphibious-canal-rings'
  | 'cellular-hive-voronoi'
  | 'phyllotactic-vein-spiral'
  | 'geometric-gear-lattice';

export type ShorelineConformance =
  | 'quays-and-bridges'
  | 'straddle-water'
  | 'setback-terraces'
  | 'kampung-stilts';

export type ContourAlignment =
  | 'cut-grid'
  | 'follow-contours'
  | 'into-cliff-face'
  | 'summit-clusters';

export interface TileAnchorRule {
  /** Whether primary avenues and gates lock onto incoming (lon, lat) route crossings on boundaryPolygon. */
  snapAxesToIncomingRoutes: boolean;
  conformToShorelineAndRivers: ShorelineConformance;
  contourAlignment: ContourAlignment;
  /** Parcel/building footprint multiplier relative to standard human urban scale (1.0). */
  footprintScaleMultiplier: number;
  /** Whether subsurface delves, galleries, or kiva/burrow chambers extend beneath terrain contours. */
  hasSubterraneanLayer: boolean;
}

export type HabitationMode =
  | 'surface'
  | 'subterranean'
  | 'burrow'
  | 'canopy'
  | 'amphibious'
  | 'mobile-camp'
  | 'bio-hive'
  | 'living-flora';

export type KinshipStructure =
  | 'nuclear'
  | 'extended-clan'
  | 'communal'
  | 'eusocial-brood'
  | 'symbiotic';

export interface HabitatPreference {
  preferredBiomes: readonly Biome[];
  elevationPreference: 'lowland' | 'highland' | 'any';
  coastalAffinity: number;
  riverAffinity: number;
  forestAffinity: number;
}

export interface WardSpatialScoring {
  /** Center vs. fringe preference in [-1, 1] (+1 = urban core, -1 = outer fringe). */
  centerBias: number;
  /** Adjacency to the style's primary plaza/forum/ritual ground in [-1, 1]. */
  plazaBias: number;
  /** Proximity to fortification perimeter or settlement boundary edge in [-1, 1]. */
  wallEdgeBias: number;
  /** Proximity to coastline, rivers, canals, or tidal basins in [-1, 1]. */
  waterBias: number;
  /** Preference for high relief, bluffs, crags, or subterranean depth (-1) in [-1, 1]. */
  elevationBias: number;
  /** Alignment with incoming overland or water route corridors in [-1, 1]. */
  routeApproachBias: number;
}

export interface WardPlacementRule extends WardSpatialScoring {
  landUse: WardLandUse;
  nameTemplate: string;
  minScaleBand: SettlementScaleBand;
  density: UrbanDensity;
  typicalWealth: WealthStratum;
}

export type SiteCondition =
  | 'coastal-or-river'
  | 'wetland-or-canal'
  | 'arid-or-bluffs'
  | 'caravan-crossroads'
  | 'capital-only';

export interface SignatureInstitutionRule {
  kind: InstitutionKind;
  domain: InstitutionDomain;
  minScaleBand: SettlementScaleBand;
  defaultScale: InstitutionScale;
  distribution: InstitutionDistribution;
  siteCondition?: SiteCondition;
}

export interface ArchitecturalStyleSpec {
  style: ArchitecturalStyle;
  category: 'historical' | 'fantasy';
  displayName: string;
  streetPattern: StreetNetworkPattern;
  tileAnchor: TileAnchorRule;
  habitationMode: HabitationMode;
  kinshipStructure: KinshipStructure;
  wallMaterial: WallMaterial;
  inequalityModifier: number;
  habitatPreference: HabitatPreference;
  wards: readonly WardPlacementRule[];
  signatureInstitutions: readonly SignatureInstitutionRule[];
  citations: readonly string[];
}

export interface SignatureInstitutionContext {
  scaleBand: SettlementScaleBand;
  terrainFeatures: readonly SettlementTerrainFeature[];
  waterFeatures: readonly ManmadeWaterFeature[];
  biome: Biome;
  administrativeTier?: AdministrativeTier;
}

export const SCALE_BAND_RANK: Readonly<Record<SettlementScaleBand, number>> = {
  village: 0,
  town: 1,
  city: 2,
  metropolis: 3,
};

const INSTITUTION_DOMAIN_BY_KIND: Readonly<Record<InstitutionKind, InstitutionDomain>> = {
  palace: 'civic',
  parliament: 'civic',
  'town-hall': 'civic',
  chancellery: 'civic',
  courthouse: 'civic',
  treasury: 'civic',
  mint: 'civic',
  embassy: 'civic',
  prison: 'civic',
  granary: 'civic',
  park: 'civic',
  garden: 'civic',
  plaza: 'civic',
  racecourse: 'civic',
  arena: 'civic',
  theater: 'civic',
  bathhouse: 'civic',
  waterworks: 'civic',
  guardhouse: 'military',
  barracks: 'military',
  armory: 'military',
  'naval-yard': 'military',
  citadel: 'military',
  shrine: 'religious',
  temple: 'religious',
  monastery: 'religious',
  necropolis: 'religious',
  school: 'education',
  scriptorium: 'education',
  library: 'education',
  archive: 'education',
  academy: 'education',
  university: 'education',
  observatory: 'education',
  'arcane-spire': 'education',
  market: 'commercial',
  guildhall: 'commercial',
  bank: 'commercial',
  'customs-house': 'commercial',
  warehouse: 'commercial',
  caravanserai: 'commercial',
  harbor: 'commercial',
  tavern: 'commercial',
  inn: 'commercial',
  manufactory: 'commercial',
  mill: 'commercial',
  bakery: 'commercial',
  brewery: 'commercial',
  distillery: 'commercial',
  smithy: 'commercial',
  tannery: 'commercial',
  kiln: 'commercial',
  carpenter: 'commercial',
  tailor: 'commercial',
  jeweler: 'commercial',
  'general-store': 'commercial',
  glassworks: 'commercial',
  stonemason: 'commercial',
  'paper-mill': 'commercial',
  'rail-station': 'commercial',
  skyport: 'commercial',
  'teleportation-circle': 'commercial',
};

export const FANTASY_STYLE_SET: ReadonlySet<ArchitecturalStyle> = new Set(FANTASY_ARCHITECTURAL_STYLES);

export function ward(
  landUse: WardLandUse,
  nameTemplate: string,
  minScaleBand: SettlementScaleBand,
  density: UrbanDensity,
  typicalWealth: WealthStratum,
  biases: Partial<WardSpatialScoring> = {},
): WardPlacementRule {
  return {
    landUse,
    nameTemplate,
    minScaleBand,
    density,
    typicalWealth,
    centerBias: biases.centerBias ?? 0,
    plazaBias: biases.plazaBias ?? 0,
    wallEdgeBias: biases.wallEdgeBias ?? 0,
    waterBias: biases.waterBias ?? 0,
    elevationBias: biases.elevationBias ?? 0,
    routeApproachBias: biases.routeApproachBias ?? 0,
  };
}

export function inst(
  kind: InstitutionKind,
  minScaleBand: SettlementScaleBand,
  defaultScale: InstitutionScale,
  distribution: InstitutionDistribution,
  siteCondition?: SiteCondition,
): SignatureInstitutionRule {
  const rule: SignatureInstitutionRule = {
    kind,
    domain: INSTITUTION_DOMAIN_BY_KIND[kind],
    minScaleBand,
    defaultScale,
    distribution,
  };
  if (siteCondition !== undefined) {
    rule.siteCondition = siteCondition;
  }
  return rule;
}

export function isScaleAtLeast(current: SettlementScaleBand, minimum: SettlementScaleBand): boolean {
  return SCALE_BAND_RANK[current] >= SCALE_BAND_RANK[minimum];
}
