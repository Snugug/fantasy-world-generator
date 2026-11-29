import {
  ARCHITECTURAL_STYLES,
  FANTASY_ARCHITECTURAL_STYLES,
  resolveInstitutionLabel,
  type AdministrativeTier,
  type ArchitecturalStyle,
  type Biome,
  type InstitutionDomain,
  type InstitutionDistribution,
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

const SCALE_BAND_RANK: Readonly<Record<SettlementScaleBand, number>> = {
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

const FANTASY_STYLE_SET: ReadonlySet<ArchitecturalStyle> = new Set(FANTASY_ARCHITECTURAL_STYLES);

function ward(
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

function inst(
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

function isScaleAtLeast(current: SettlementScaleBand, minimum: SettlementScaleBand): boolean {
  return SCALE_BAND_RANK[current] >= SCALE_BAND_RANK[minimum];
}

function matchesSiteCondition(
  condition: SiteCondition | undefined,
  context: SignatureInstitutionContext,
): boolean {
  if (condition === undefined) return true;
  const { terrainFeatures, waterFeatures, biome, administrativeTier, scaleBand } = context;

  switch (condition) {
    case 'coastal-or-river':
      return (
        terrainFeatures.includes('harbor') ||
        terrainFeatures.includes('river-crossing') ||
        terrainFeatures.includes('island')
      );
    case 'wetland-or-canal':
      return (
        biome === 'wetland' ||
        terrainFeatures.includes('canals') ||
        waterFeatures.includes('canal')
      );
    case 'arid-or-bluffs':
      return (
        biome === 'desert' ||
        biome === 'mediterranean-scrub' ||
        biome === 'savanna' ||
        biome === 'temperate-grassland' ||
        terrainFeatures.includes('bluffs') ||
        waterFeatures.includes('aqueduct') ||
        waterFeatures.includes('reservoir')
      );
    case 'caravan-crossroads':
      return (
        terrainFeatures.includes('river-crossing') ||
        administrativeTier === 'capital' ||
        administrativeTier === 'provincial' ||
        scaleBand === 'city' ||
        scaleBand === 'metropolis' ||
        ((biome === 'desert' || biome === 'savanna' || biome === 'temperate-grassland') &&
          scaleBand !== 'village')
      );
    case 'capital-only':
      return administrativeTier === 'capital';
  }
}

export const ARCHITECTURAL_STYLE_SPECS: Readonly<
  Record<ArchitecturalStyle, ArchitecturalStyleSpec>
> = {
  'greco-roman': {
    style: 'greco-roman',
    category: 'historical',
    displayName: 'Greco-Roman',
    streetPattern: 'orthogonal-grid',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'cut-grid',
      footprintScaleMultiplier: 1.0,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'nuclear',
    wallMaterial: 'ashlar-masonry',
    inequalityModifier: 0.08,
    habitatPreference: {
      preferredBiomes: ['mediterranean-scrub', 'temperate-deciduous-forest', 'temperate-grassland'],
      elevationPreference: 'any',
      coastalAffinity: 0.8,
      riverAffinity: 0.6,
      forestAffinity: 0.25,
    },
    wards: [
      ward('residential', 'Farmstead Vicinity', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
        routeApproachBias: 0.5,
      }),
      ward('agrarian', 'Suburban Villae & Olive Groves', 'village', 'sparse', 'modest', {
        centerBias: -0.7,
        wallEdgeBias: 0.6,
      }),
      ward('civic', 'Forum & Basilica Core', 'town', 'moderate', 'elite', {
        centerBias: 0.95,
        plazaBias: 1.0,
        routeApproachBias: 0.6,
      }),
      ward('commercial', 'Cardo Macellum Insulae', 'town', 'dense', 'affluent', {
        centerBias: 0.6,
        plazaBias: 0.8,
        routeApproachBias: 0.85,
      }),
      ward('maritime', 'Emporium Harbor Quarter', 'town', 'dense', 'modest', {
        centerBias: -0.3,
        wallEdgeBias: 0.6,
        waterBias: 0.95,
        routeApproachBias: 0.7,
      }),
      ward('sacred', 'Arx Capitoline Precinct', 'city', 'moderate', 'elite', {
        centerBias: 0.8,
        plazaBias: 0.6,
        elevationBias: 0.85,
      }),
      ward('artisanal', 'Fullers & Potters Insulae', 'city', 'dense', 'poor', {
        centerBias: -0.4,
        wallEdgeBias: 0.75,
        waterBias: 0.5,
      }),
      ward('academic', 'Gymnasium & Library Quarter', 'metropolis', 'moderate', 'affluent', {
        centerBias: 0.4,
        plazaBias: 0.5,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('tavern', 'village', 'minor', 'dispersed'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('bathhouse', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark', 'arid-or-bluffs'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('school', 'town', 'minor', 'dispersed'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('theater', 'city', 'major', 'landmark'),
      inst('arena', 'city', 'major', 'landmark'),
      inst('granary', 'city', 'standard', 'compound'),
      inst('library', 'city', 'major', 'landmark'),
      inst('naval-yard', 'city', 'major', 'portal', 'coastal-or-river'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('parliament', 'metropolis', 'major', 'landmark'),
      inst('racecourse', 'metropolis', 'monumental', 'landmark'),
    ],
    citations: [
      'Vitruvius (De Architectura, I.4–7: cardo–decumanus orientation & forum siting)',
      'Ward-Perkins, J.B. (1974) Cities of Ancient Greece and Italy: Planning in Classical Antiquity',
      'Owens, E.J. (1991) The City in the Greek and Roman World',
    ],
  },

  'medieval-european': {
    style: 'medieval-european',
    category: 'historical',
    displayName: 'Medieval European',
    streetPattern: 'radial-burgage',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 0.95,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'nuclear',
    wallMaterial: 'ashlar-masonry',
    inequalityModifier: 0.04,
    habitatPreference: {
      preferredBiomes: ['temperate-deciduous-forest', 'temperate-grassland', 'boreal-forest'],
      elevationPreference: 'any',
      coastalAffinity: 0.55,
      riverAffinity: 0.75,
      forestAffinity: 0.55,
    },
    wards: [
      ward('residential', 'Angerdorf Green', 'village', 'sparse', 'modest', {
        centerBias: 0.7,
        plazaBias: 0.8,
        routeApproachBias: 0.5,
      }),
      ward('agrarian', 'Open-Field Crofts', 'village', 'sparse', 'poor', {
        centerBias: -0.8,
        wallEdgeBias: 0.4,
        waterBias: 0.3,
      }),
      ward('commercial', 'Burgage Market Ribbon', 'town', 'dense', 'affluent', {
        centerBias: 0.7,
        plazaBias: 0.9,
        routeApproachBias: 0.9,
      }),
      ward('artisanal', 'Guild & Tannery Lanes', 'town', 'dense', 'modest', {
        centerBias: 0.1,
        wallEdgeBias: 0.5,
        waterBias: 0.7,
      }),
      ward('maritime', 'Quayside Wharf Ward', 'town', 'dense', 'modest', {
        centerBias: -0.3,
        wallEdgeBias: 0.7,
        waterBias: 0.95,
      }),
      ward('military', 'Bailey & Keep Ward', 'city', 'moderate', 'elite', {
        centerBias: 0.8,
        wallEdgeBias: 0.3,
        elevationBias: 0.9,
      }),
      ward('sacred', 'Cathedral Close', 'city', 'moderate', 'elite', {
        centerBias: 0.85,
        plazaBias: 0.7,
      }),
      ward('academic', 'Collegiate Quarter', 'metropolis', 'moderate', 'affluent', {
        centerBias: 0.3,
        plazaBias: 0.3,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'landmark'),
      inst('tavern', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('guildhall', 'town', 'standard', 'landmark'),
      inst('inn', 'town', 'standard', 'portal'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('school', 'town', 'minor', 'dispersed'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('monastery', 'city', 'major', 'compound'),
      inst('scriptorium', 'city', 'standard', 'landmark'),
      inst('barracks', 'city', 'standard', 'compound'),
      inst('arena', 'city', 'standard', 'landmark'),
      inst('library', 'city', 'standard', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'major', 'compound'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
      inst('university', 'metropolis', 'major', 'clustered'),
      inst('theater', 'metropolis', 'standard', 'landmark'),
    ],
    citations: [
      'Conzen, M.R.G. (1960) Alnwick, Northumberland: A Study in Town-Plan Analysis',
      'Lilley, K.D. (2002) Urban Life in the Middle Ages, 1000–1450',
      'Beresford, M. (1967) New Towns of the Middle Ages',
    ],
  },

  'norse-scandinavian': {
    style: 'norse-scandinavian',
    category: 'historical',
    displayName: 'Norse & Scandinavian',
    streetPattern: 'shoreline-ribbon',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.0,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'earthwork',
    inequalityModifier: -0.05,
    habitatPreference: {
      preferredBiomes: ['boreal-forest', 'tundra', 'temperate-rainforest'],
      elevationPreference: 'any',
      coastalAffinity: 0.95,
      riverAffinity: 0.6,
      forestAffinity: 0.65,
    },
    wards: [
      ward('residential', 'Longhouse Strand', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
        waterBias: 0.75,
      }),
      ward('agrarian', 'Outfield Byre Pastures', 'village', 'sparse', 'poor', {
        centerBias: -0.8,
        wallEdgeBias: 0.5,
      }),
      ward('maritime', 'Kaupang Naust Cove', 'village', 'moderate', 'modest', {
        centerBias: 0.2,
        waterBias: 1.0,
        routeApproachBias: 0.8,
      }),
      ward('commercial', 'Beachhead Booth Strips', 'town', 'dense', 'affluent', {
        centerBias: 0.5,
        waterBias: 0.9,
        routeApproachBias: 0.85,
      }),
      ward('artisanal', 'Smith & Amber-Carver Yard', 'town', 'moderate', 'modest', {
        centerBias: 0.1,
        wallEdgeBias: 0.4,
      }),
      ward('military', 'Trelleborg Quadrant', 'city', 'moderate', 'elite', {
        centerBias: 0.85,
        wallEdgeBias: 0.5,
        elevationBias: 0.6,
      }),
      ward('sacred', 'Hof & Thing Mound', 'city', 'sparse', 'affluent', {
        centerBias: 0.6,
        plazaBias: 0.9,
        elevationBias: 0.5,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('tavern', 'town', 'standard', 'dispersed'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('parliament', 'city', 'major', 'landmark'),
      inst('naval-yard', 'city', 'major', 'portal', 'coastal-or-river'),
      inst('armory', 'city', 'standard', 'landmark'),
      inst('scriptorium', 'city', 'standard', 'landmark'),
      inst('temple', 'metropolis', 'major', 'compound'),
      inst('palace', 'metropolis', 'major', 'compound'),
      inst('racecourse', 'metropolis', 'standard', 'landmark'),
    ],
    citations: [
      'Skre, D. (2007) Kaupang in Skiringssal (Kaupang Excavation Project)',
      'Roesdahl, E. & Sindbæk, S.M. (2014) Aggersborg: The Viking-Age Settlement and Fortress',
      'Clarke, H. & Ambrosiani, B. (1991) Towns in the Viking Age',
    ],
  },

  'eastern-slavic': {
    style: 'eastern-slavic',
    category: 'historical',
    displayName: 'Eastern Slavic',
    streetPattern: 'radial-burgage',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.05,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'palisade',
    inequalityModifier: 0.06,
    habitatPreference: {
      preferredBiomes: ['boreal-forest', 'temperate-deciduous-forest', 'temperate-grassland'],
      elevationPreference: 'lowland',
      coastalAffinity: 0.25,
      riverAffinity: 0.95,
      forestAffinity: 0.75,
    },
    wards: [
      ward('residential', 'Pogost Timber Hamlet', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
        waterBias: 0.7,
      }),
      ward('agrarian', 'Rye & Flax Sloboda', 'village', 'sparse', 'poor', {
        centerBias: -0.75,
        wallEdgeBias: 0.5,
      }),
      ward('military', 'Detinets Promontory', 'town', 'moderate', 'elite', {
        centerBias: 0.9,
        waterBias: 0.6,
        elevationBias: 0.9,
      }),
      ward('commercial', 'Torg & Posad Quarter', 'town', 'dense', 'affluent', {
        centerBias: 0.5,
        plazaBias: 0.9,
        waterBias: 0.75,
        routeApproachBias: 0.85,
      }),
      ward('maritime', 'River Pristan Landing', 'town', 'moderate', 'modest', {
        centerBias: -0.2,
        waterBias: 0.95,
      }),
      ward('artisanal', 'Kuznetsk Craft Sloboda', 'city', 'dense', 'modest', {
        centerBias: -0.2,
        wallEdgeBias: 0.7,
        routeApproachBias: 0.6,
      }),
      ward('sacred', 'Sobor & Lavra Quarter', 'city', 'moderate', 'affluent', {
        centerBias: 0.75,
        plazaBias: 0.6,
        elevationBias: 0.4,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'landmark'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('bathhouse', 'town', 'standard', 'dispersed'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('warehouse', 'town', 'standard', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('monastery', 'city', 'major', 'compound'),
      inst('barracks', 'city', 'standard', 'compound'),
      inst('scriptorium', 'city', 'standard', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'major', 'compound'),
      inst('parliament', 'metropolis', 'major', 'landmark'),
      inst('guildhall', 'metropolis', 'major', 'clustered'),
    ],
    citations: [
      'Tikhomirov, M.N. (1959) The Towns of Ancient Rus',
      'Brumfield, W.C. (1993) A History of Russian Architecture',
      'Makarov, N.A. (2012) The Archaeology of Medieval Novgorod',
    ],
  },

  'islamic-persianate': {
    style: 'islamic-persianate',
    category: 'historical',
    displayName: 'Islamic & Persianate',
    streetPattern: 'cul-de-sac-tree',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 0.9,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'mudbrick',
    inequalityModifier: 0.07,
    habitatPreference: {
      preferredBiomes: ['desert', 'mediterranean-scrub', 'temperate-grassland', 'savanna'],
      elevationPreference: 'any',
      coastalAffinity: 0.45,
      riverAffinity: 0.75,
      forestAffinity: 0.1,
    },
    wards: [
      ward('residential', 'Oasis Courtyard Mahalla', 'village', 'moderate', 'modest', {
        centerBias: 0.6,
        waterBias: 0.6,
      }),
      ward('agrarian', 'Qanat Date & Orchard Plots', 'village', 'sparse', 'modest', {
        centerBias: -0.75,
        waterBias: 0.8,
      }),
      ward('commercial', 'Suq & Qaysariyya Spine', 'town', 'dense', 'affluent', {
        centerBias: 0.75,
        plazaBias: 0.85,
        routeApproachBias: 0.9,
      }),
      ward('sacred', 'Jami Mosque & Madrasa Quarter', 'town', 'moderate', 'affluent', {
        centerBias: 0.9,
        plazaBias: 0.9,
      }),
      ward('military', 'Arg & Kasbah Enclosure', 'city', 'moderate', 'elite', {
        centerBias: 0.7,
        wallEdgeBias: 0.5,
        elevationBias: 0.85,
      }),
      ward('parkland', 'Chahar-Bagh Paradise Gardens', 'city', 'sparse', 'elite', {
        centerBias: 0.3,
        plazaBias: 0.4,
        waterBias: 0.85,
      }),
      ward('artisanal', 'Darb Dye & Copperworks', 'city', 'dense', 'poor', {
        centerBias: -0.3,
        wallEdgeBias: 0.65,
        waterBias: 0.5,
      }),
      ward('academic', 'Dar al-Hikma Madrasa Precinct', 'metropolis', 'moderate', 'elite', {
        centerBias: 0.65,
        plazaBias: 0.7,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('caravanserai', 'town', 'standard', 'portal', 'caravan-crossroads'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('bathhouse', 'town', 'standard', 'dispersed'),
      inst('waterworks', 'town', 'standard', 'landmark', 'arid-or-bluffs'),
      inst('school', 'town', 'minor', 'dispersed'),
      inst('harbor', 'town', 'standard', 'portal', 'coastal-or-river'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('university', 'city', 'major', 'clustered'),
      inst('garden', 'city', 'major', 'compound'),
      inst('library', 'city', 'major', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
      inst('observatory', 'metropolis', 'major', 'landmark'),
      inst('theater', 'metropolis', 'standard', 'landmark'),
    ],
    citations: [
      'Bianca, S. (2000) Urban Form in the Arab World: Past and Present',
      'Hakim, B.S. (1986) Arabic-Islamic Cities: Building and Planning Principles',
      'Duarte, J.P. & Beirão, J.N. (2011) Towards a Methodology for Flexible Urban Design (Medina Grammars)',
    ],
  },

  'egyptian-mesopotamian': {
    style: 'egyptian-mesopotamian',
    category: 'historical',
    displayName: 'Egyptian & Mesopotamian',
    streetPattern: 'processional-axial',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'cut-grid',
      footprintScaleMultiplier: 0.95,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'mudbrick',
    inequalityModifier: 0.12,
    habitatPreference: {
      preferredBiomes: ['desert', 'savanna', 'mediterranean-scrub'],
      elevationPreference: 'lowland',
      coastalAffinity: 0.35,
      riverAffinity: 1.0,
      forestAffinity: 0.05,
    },
    wards: [
      ward('residential', 'Tell Mudbrick Quarter', 'village', 'moderate', 'modest', {
        centerBias: 0.6,
        waterBias: 0.6,
        elevationBias: 0.5,
      }),
      ward('agrarian', 'Basin Irrigation Levies', 'village', 'sparse', 'poor', {
        centerBias: -0.75,
        waterBias: 0.95,
      }),
      ward('sacred', 'Temenos Sacred Enclosure', 'town', 'moderate', 'elite', {
        centerBias: 0.9,
        plazaBias: 0.85,
        elevationBias: 0.6,
      }),
      ward('commercial', 'Karum River-Quay Quarter', 'town', 'dense', 'affluent', {
        centerBias: 0.2,
        waterBias: 0.95,
        routeApproachBias: 0.85,
      }),
      ward('civic', 'Royal Palace & Granary Compound', 'city', 'moderate', 'elite', {
        centerBias: 0.85,
        plazaBias: 0.7,
      }),
      ward('artisanal', 'Brickkiln & Papyrus Quarter', 'city', 'dense', 'poor', {
        centerBias: -0.4,
        wallEdgeBias: 0.7,
        waterBias: 0.6,
      }),
      ward('academic', 'House of Life Scriptorium Ward', 'metropolis', 'moderate', 'affluent', {
        centerBias: 0.6,
        plazaBias: 0.5,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('granary', 'village', 'minor', 'compound'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark', 'coastal-or-river'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('scriptorium', 'city', 'major', 'clustered'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('barracks', 'city', 'standard', 'compound'),
      inst('archive', 'city', 'standard', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('necropolis', 'metropolis', 'monumental', 'compound'),
      inst('treasury', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Oppenheim, A.L. (1964) Ancient Mesopotamia: Portrait of a Dead Civilization',
      'Kemp, B.J. (2006) Ancient Egypt: Anatomy of a Civilization (2nd ed.)',
      'Stone, E.C. (2007) Settlement and Society in Early Mesopotamia',
    ],
  },

  'south-asian': {
    style: 'south-asian',
    category: 'historical',
    displayName: 'South Asian',
    streetPattern: 'mandala-concentric',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.0,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'ashlar-masonry',
    inequalityModifier: 0.14,
    habitatPreference: {
      preferredBiomes: ['tropical-seasonal-forest', 'savanna', 'tropical-rainforest', 'wetland'],
      elevationPreference: 'lowland',
      coastalAffinity: 0.65,
      riverAffinity: 0.9,
      forestAffinity: 0.45,
    },
    wards: [
      ward('residential', 'Crossroads Tank Village', 'village', 'moderate', 'modest', {
        centerBias: 0.6,
        waterBias: 0.7,
      }),
      ward('agrarian', 'Tank-Irrigated Paddy Belt', 'village', 'sparse', 'poor', {
        centerBias: -0.8,
        waterBias: 0.85,
      }),
      ward('sacred', 'Prakara Gopuram Enclosure', 'town', 'moderate', 'elite', {
        centerBias: 0.95,
        plazaBias: 0.9,
      }),
      ward('commercial', 'Rajapatha Chauk Bazaar', 'town', 'dense', 'affluent', {
        centerBias: 0.65,
        plazaBias: 0.85,
        routeApproachBias: 0.9,
      }),
      ward('artisanal', 'Vastu Craft Pada Ward', 'city', 'dense', 'modest', {
        centerBias: -0.1,
        wallEdgeBias: 0.5,
        waterBias: 0.4,
      }),
      ward('academic', 'Vihara & Matha Precinct', 'city', 'moderate', 'affluent', {
        centerBias: 0.4,
        plazaBias: 0.4,
      }),
      ward('military', 'Durg Citadel & Gate Ward', 'metropolis', 'moderate', 'elite', {
        centerBias: 0.6,
        wallEdgeBias: 0.6,
        elevationBias: 0.8,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark', 'arid-or-bluffs'),
      inst('monastery', 'town', 'standard', 'compound'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('arena', 'city', 'standard', 'landmark'),
      inst('theater', 'city', 'standard', 'landmark'),
      inst('guildhall', 'city', 'major', 'clustered'),
      inst('library', 'city', 'major', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('university', 'metropolis', 'major', 'compound'),
      inst('observatory', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Dutt, B.B. (1925) Town Planning in Ancient India (Śilpaśāstra & Vāstu Puruṣa Maṇḍala)',
      'Michell, G. (1993) The Hindu Temple & Temple Towns of South India',
      'Champakalakshmi, R. (1996) Trade, Ideology and Urbanization: South India',
    ],
  },

  'southeast-asian': {
    style: 'southeast-asian',
    category: 'historical',
    displayName: 'Southeast Asian',
    streetPattern: 'mandala-concentric',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'kampung-stilts',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.25,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'earthwork',
    inequalityModifier: 0.13,
    habitatPreference: {
      preferredBiomes: ['tropical-rainforest', 'tropical-seasonal-forest', 'wetland'],
      elevationPreference: 'lowland',
      coastalAffinity: 0.75,
      riverAffinity: 0.95,
      forestAffinity: 0.7,
    },
    wards: [
      ward('residential', 'Kampung River-Stilt Ribbon', 'village', 'sparse', 'modest', {
        centerBias: 0.5,
        waterBias: 0.95,
      }),
      ward('agrarian', 'Bunded Rice-Paddy Dispersion', 'village', 'sparse', 'poor', {
        centerBias: -0.75,
        waterBias: 0.85,
      }),
      ward('sacred', 'Cosmic Mandala Temple-Mountain', 'town', 'moderate', 'elite', {
        centerBias: 0.95,
        plazaBias: 0.9,
        elevationBias: 0.5,
      }),
      ward('commercial', 'Floating Market & Quay Ward', 'town', 'dense', 'affluent', {
        centerBias: 0.3,
        waterBias: 1.0,
        routeApproachBias: 0.8,
      }),
      ward('civic', 'Moated Royal Thom Enclosure', 'city', 'moderate', 'elite', {
        centerBias: 0.85,
        plazaBias: 0.8,
        waterBias: 0.6,
      }),
      ward('maritime', 'Estuary Junk & Spice Harbor', 'city', 'dense', 'modest', {
        centerBias: -0.3,
        wallEdgeBias: 0.5,
        waterBias: 1.0,
      }),
      ward('artisanal', 'Bronze & Lacquer Kampung', 'city', 'moderate', 'modest', {
        centerBias: -0.1,
        waterBias: 0.6,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('monastery', 'town', 'standard', 'compound'),
      inst('waterworks', 'town', 'standard', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('naval-yard', 'city', 'major', 'portal', 'coastal-or-river'),
      inst('customs-house', 'city', 'standard', 'portal', 'coastal-or-river'),
      inst('scriptorium', 'city', 'standard', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
      inst('park', 'metropolis', 'major', 'compound'),
    ],
    citations: [
      'Fletcher, R. et al. (2008) The Greater Angkor Project: Low-Density Urbanism',
      'Wheatley, P. (1983) Nagara and Commandery: Origins of the Southeast Asian Urban Traditions',
      'Reid, A. (1993) Southeast Asia in the Age of Commerce, Vol. 2: Expansion and Crisis',
    ],
  },

  'east-asian': {
    style: 'east-asian',
    category: 'historical',
    displayName: 'East Asian',
    streetPattern: 'cardinal-ward-grid',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'cut-grid',
      footprintScaleMultiplier: 1.0,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'earthwork',
    inequalityModifier: 0.11,
    habitatPreference: {
      preferredBiomes: [
        'temperate-deciduous-forest',
        'temperate-rainforest',
        'tropical-seasonal-forest',
        'temperate-grassland',
      ],
      elevationPreference: 'lowland',
      coastalAffinity: 0.65,
      riverAffinity: 0.9,
      forestAffinity: 0.4,
    },
    wards: [
      ward('residential', 'Cun Canal & Bamboo Cluster', 'village', 'moderate', 'modest', {
        centerBias: 0.6,
        waterBias: 0.7,
      }),
      ward('agrarian', 'Irrigated Terrace & Tea Fields', 'village', 'sparse', 'poor', {
        centerBias: -0.8,
        waterBias: 0.8,
      }),
      ward('civic', 'Imperial Axis & Yamen Quarter', 'town', 'moderate', 'elite', {
        centerBias: 0.95,
        plazaBias: 0.85,
      }),
      ward('commercial', 'Walled Fang Market Ward', 'town', 'dense', 'affluent', {
        centerBias: 0.45,
        plazaBias: 0.7,
        waterBias: 0.6,
        routeApproachBias: 0.9,
      }),
      ward('artisanal', 'Kiln & Silk-Loom Fang', 'city', 'dense', 'modest', {
        centerBias: -0.2,
        wallEdgeBias: 0.6,
        waterBias: 0.65,
      }),
      ward('academic', 'Hanlin & Examination Precinct', 'city', 'moderate', 'affluent', {
        centerBias: 0.7,
        plazaBias: 0.6,
      }),
      ward('parkland', 'Scholar Rockery Garden Ward', 'city', 'sparse', 'elite', {
        centerBias: 0.5,
        waterBias: 0.75,
      }),
      ward('military', 'Jōkamachi Citadel & Post Ward', 'metropolis', 'moderate', 'elite', {
        centerBias: 0.8,
        elevationBias: 0.7,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('tavern', 'village', 'minor', 'dispersed'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('caravanserai', 'town', 'standard', 'portal', 'caravan-crossroads'),
      inst('bathhouse', 'town', 'standard', 'dispersed'),
      inst('school', 'town', 'minor', 'dispersed'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('garden', 'city', 'major', 'compound'),
      inst('guildhall', 'city', 'major', 'clustered'),
      inst('theater', 'city', 'major', 'clustered'),
      inst('manufactory', 'city', 'major', 'clustered'),
      inst('library', 'city', 'major', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('university', 'metropolis', 'major', 'compound'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
      inst('chancellery', 'metropolis', 'major', 'compound', 'capital-only'),
    ],
    citations: [
      'Steinhardt, N.S. (1990) Chinese Imperial City Planning (Kaogongji & Li-Fang Grammars)',
      'Xiong, V.C. (2000) Sui-Tang Chang’an: A Study in the Urban History of Medieval China',
      'Hall, J.W. (1955) The Castle Town and Japan’s Modern Urbanization (Jōkamachi)',
    ],
  },

  nomadic: {
    style: 'nomadic',
    category: 'historical',
    displayName: 'Steppe & Nomadic',
    streetPattern: 'seasonal-ring-camp',
    tileAnchor: {
      snapAxesToIncomingRoutes: false,
      conformToShorelineAndRivers: 'setback-terraces',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.35,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'mobile-camp',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'earthwork',
    inequalityModifier: -0.08,
    habitatPreference: {
      preferredBiomes: ['temperate-grassland', 'desert', 'savanna', 'tundra'],
      elevationPreference: 'any',
      coastalAffinity: 0.05,
      riverAffinity: 0.45,
      forestAffinity: 0.05,
    },
    wards: [
      ward('residential', 'Kuriyen Ger-Ring Camp', 'village', 'sparse', 'modest', {
        centerBias: 0.7,
        plazaBias: 0.8,
        waterBias: 0.5,
      }),
      ward('agrarian', 'Seasonal Horse-Herd Pastures', 'village', 'sparse', 'modest', {
        centerBias: -0.8,
        waterBias: 0.6,
      }),
      ward('commercial', 'Caravan & Horse-Fair Ground', 'town', 'moderate', 'affluent', {
        centerBias: 0.2,
        wallEdgeBias: 0.5,
        routeApproachBias: 0.9,
      }),
      ward('artisanal', 'Felt, Bow & Saddle Camps', 'town', 'sparse', 'modest', {
        centerBias: -0.1,
        wallEdgeBias: 0.4,
      }),
      ward('civic', 'Ordu Pavilion & Baliq Core', 'city', 'moderate', 'elite', {
        centerBias: 0.95,
        plazaBias: 0.9,
      }),
      ward('sacred', 'Ovoo & Monastic Ger Precinct', 'city', 'sparse', 'affluent', {
        centerBias: 0.7,
        elevationBias: 0.75,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('caravanserai', 'town', 'standard', 'portal', 'caravan-crossroads'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('monastery', 'city', 'major', 'compound'),
      inst('scriptorium', 'city', 'standard', 'landmark'),
      inst('barracks', 'city', 'standard', 'compound'),
      inst('armory', 'city', 'standard', 'landmark'),
      inst('citadel', 'city', 'major', 'compound', 'capital-only'),
      inst('temple', 'metropolis', 'major', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound', 'capital-only'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
      inst('embassy', 'metropolis', 'standard', 'clustered', 'capital-only'),
      inst('archive', 'metropolis', 'standard', 'landmark', 'capital-only'),
    ],
    citations: [
      'Bemmann, J. et al. (2010) Mongolian-German Karakorum Expedition: Excavations in the Craft-Quarters',
      'Allsen, T.T. (1997) Commodity and Exchange in the Mongol Empire (Ordu & Baliq Centers)',
      'Rogers, J.D. (2012) Inner Asian States and Empires: Theories and Synthesis',
    ],
  },

  'west-african': {
    style: 'west-african',
    category: 'historical',
    displayName: 'West African',
    streetPattern: 'radial-burgage',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.15,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'earthwork',
    inequalityModifier: 0.05,
    habitatPreference: {
      preferredBiomes: ['savanna', 'tropical-seasonal-forest', 'tropical-rainforest'],
      elevationPreference: 'lowland',
      coastalAffinity: 0.45,
      riverAffinity: 0.8,
      forestAffinity: 0.5,
    },
    wards: [
      ward('residential', 'Lineage Courtyard Compound', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
        plazaBias: 0.6,
      }),
      ward('agrarian', 'Yam & Oil-Palm Belt', 'village', 'sparse', 'poor', {
        centerBias: -0.75,
        waterBias: 0.5,
      }),
      ward('civic', 'Aafin Royal Courtyard', 'town', 'moderate', 'elite', {
        centerBias: 0.95,
        plazaBias: 0.9,
      }),
      ward('commercial', 'Oja Crossroads Market', 'town', 'dense', 'affluent', {
        centerBias: 0.75,
        plazaBias: 0.95,
        routeApproachBias: 0.9,
      }),
      ward('artisanal', 'Brass-Caster & Weaver Guilds', 'city', 'moderate', 'modest', {
        centerBias: 0.2,
        wallEdgeBias: 0.4,
      }),
      ward('sacred', 'Adobe Sanctuary & Griot Court', 'city', 'moderate', 'affluent', {
        centerBias: 0.7,
        plazaBias: 0.7,
      }),
      ward('military', 'Eredo & Birni Rampart Belt', 'city', 'sparse', 'modest', {
        centerBias: -0.2,
        wallEdgeBias: 0.95,
      }),
      ward('academic', 'Sankore Scholar Quarter', 'metropolis', 'moderate', 'affluent', {
        centerBias: 0.55,
        plazaBias: 0.5,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('granary', 'town', 'standard', 'compound'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('caravanserai', 'town', 'standard', 'portal', 'caravan-crossroads'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('harbor', 'town', 'standard', 'portal', 'coastal-or-river'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('theater', 'city', 'major', 'landmark'),
      inst('guildhall', 'city', 'standard', 'clustered'),
      inst('library', 'city', 'major', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('university', 'metropolis', 'major', 'clustered'),
    ],
    citations: [
      'Mabogunje, A.L. (1962) Yoruba Towns (Aafin–Oja Radial Morphology)',
      'Prussin, L. (1986) Hatumere: Islamic Design in West Africa',
      'Connah, G. (2015) African Civilizations: An Archaeological Perspective (3rd ed.)',
    ],
  },

  'east-southern-african': {
    style: 'east-southern-african',
    category: 'historical',
    displayName: 'East & Southern African',
    streetPattern: 'cul-de-sac-tree',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.1,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'dry-stone',
    inequalityModifier: 0.04,
    habitatPreference: {
      preferredBiomes: ['savanna', 'mediterranean-scrub', 'tropical-seasonal-forest'],
      elevationPreference: 'any',
      coastalAffinity: 0.75,
      riverAffinity: 0.55,
      forestAffinity: 0.25,
    },
    wards: [
      ward('residential', 'Stone Cattle-Kraal Homesteads', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
        elevationBias: 0.4,
      }),
      ward('agrarian', 'Terraced Millet & Pastures', 'village', 'sparse', 'poor', {
        centerBias: -0.7,
        wallEdgeBias: 0.5,
      }),
      ward('maritime', 'Swahili Coral-Rag Mtaa', 'town', 'dense', 'affluent', {
        centerBias: 0.3,
        waterBias: 0.95,
        routeApproachBias: 0.8,
      }),
      ward('commercial', 'Monsoon Dhow & Gold Exchange', 'town', 'dense', 'affluent', {
        centerBias: 0.5,
        waterBias: 0.85,
        routeApproachBias: 0.85,
      }),
      ward('civic', 'Dzimbabwe Granite Enclosure', 'city', 'moderate', 'elite', {
        centerBias: 0.9,
        elevationBias: 0.8,
      }),
      ward('sacred', 'Conical Tower Sanctuary', 'city', 'sparse', 'elite', {
        centerBias: 0.85,
        plazaBias: 0.7,
      }),
      ward('artisanal', 'Gold-Smelting & Beadworks', 'city', 'moderate', 'modest', {
        centerBias: -0.1,
        wallEdgeBias: 0.5,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark', 'arid-or-bluffs'),
      inst('customs-house', 'town', 'standard', 'portal', 'coastal-or-river'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('warehouse', 'city', 'standard', 'portal'),
      inst('caravanserai', 'city', 'standard', 'portal', 'caravan-crossroads'),
      inst('school', 'city', 'standard', 'dispersed'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('naval-yard', 'metropolis', 'major', 'portal', 'coastal-or-river'),
      inst('treasury', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Pikirayi, I. (2001) The Zimbabwe Culture: Origins and Decline of Southern Zambezian States',
      'Wynne-Jones, S. & Fleisher, J. (2016) Swahili Urban Worlds (Coral-Rag Mitaa)',
      'Garlake, P.S. (1973) Great Zimbabwe',
    ],
  },

  mississippian: {
    style: 'mississippian',
    category: 'historical',
    displayName: 'Mississippian',
    streetPattern: 'cardinal-ward-grid',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'setback-terraces',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.3,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'palisade',
    inequalityModifier: 0.05,
    habitatPreference: {
      preferredBiomes: ['temperate-deciduous-forest', 'wetland', 'temperate-grassland'],
      elevationPreference: 'lowland',
      coastalAffinity: 0.25,
      riverAffinity: 0.95,
      forestAffinity: 0.55,
    },
    wards: [
      ward('residential', 'Riparian Pole-Thatch Hamlet', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
        waterBias: 0.75,
      }),
      ward('agrarian', 'Alluvial Maize & Squash Ridges', 'village', 'sparse', 'poor', {
        centerBias: -0.75,
        waterBias: 0.85,
      }),
      ward('sacred', 'Platform-Mound & Grand Plaza', 'town', 'sparse', 'elite', {
        centerBias: 0.95,
        plazaBias: 1.0,
        elevationBias: 0.6,
      }),
      ward('commercial', 'Chunkey Yard & Shell-Bead Mart', 'town', 'moderate', 'affluent', {
        centerBias: 0.5,
        plazaBias: 0.85,
        routeApproachBias: 0.8,
      }),
      ward('military', 'Bastioned Palisade Belt', 'city', 'moderate', 'modest', {
        centerBias: 0.2,
        wallEdgeBias: 0.95,
      }),
      ward('artisanal', 'Flint-Knapper & Copper Quarter', 'city', 'moderate', 'modest', {
        centerBias: -0.2,
        wallEdgeBias: 0.5,
        waterBias: 0.4,
      }),
      ward('academic', 'Woodhenge Solar Precinct', 'metropolis', 'sparse', 'elite', {
        centerBias: 0.4,
        plazaBias: 0.5,
        elevationBias: 0.4,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('granary', 'village', 'minor', 'compound'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('arena', 'city', 'major', 'landmark'),
      inst('observatory', 'city', 'major', 'landmark'),
      inst('warehouse', 'city', 'standard', 'portal'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('parliament', 'metropolis', 'major', 'landmark'),
      inst('palace', 'metropolis', 'major', 'compound'),
    ],
    citations: [
      'Pauketat, T.R. (2004) Ancient Cahokia and the Mississippians',
      'Birch, J. (2012) Coalescent Communities: Settlement Aggregation in Iroquoian and Mississippian Worlds',
      'Dalan, R.A. et al. (2003) Envisioning Cahokia: A Landscape Perspective',
    ],
  },

  puebloan: {
    style: 'puebloan',
    category: 'historical',
    displayName: 'Ancestral Puebloan',
    streetPattern: 'terraced-contour',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'setback-terraces',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 0.85,
      hasSubterraneanLayer: true,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'roomblock-perimeter',
    inequalityModifier: -0.14,
    habitatPreference: {
      preferredBiomes: ['desert', 'temperate-grassland', 'mediterranean-scrub'],
      elevationPreference: 'highland',
      coastalAffinity: 0.05,
      riverAffinity: 0.65,
      forestAffinity: 0.1,
    },
    wards: [
      ward('residential', 'Unit-Pueblo Canyon Cluster', 'village', 'moderate', 'modest', {
        centerBias: 0.7,
        elevationBias: 0.5,
      }),
      ward('agrarian', 'Check-Dam Arroyo Gardens', 'village', 'sparse', 'modest', {
        centerBias: -0.7,
        waterBias: 0.85,
      }),
      ward('sacred', 'Great Kiva Plaza Core', 'town', 'moderate', 'affluent', {
        centerBias: 0.9,
        plazaBias: 1.0,
      }),
      ward('commercial', 'Turquoise & Macaw Road Court', 'town', 'moderate', 'affluent', {
        centerBias: 0.4,
        plazaBias: 0.75,
        routeApproachBias: 0.9,
      }),
      ward('civic', 'Terraced Great-House Roomblock', 'city', 'dense', 'elite', {
        centerBias: 0.95,
        plazaBias: 0.9,
        wallEdgeBias: 0.5,
      }),
      ward('artisanal', 'Corrugated-Ware & Loom Terrace', 'city', 'dense', 'modest', {
        centerBias: 0.1,
        wallEdgeBias: 0.4,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('granary', 'village', 'minor', 'compound'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark', 'arid-or-bluffs'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('parliament', 'city', 'major', 'landmark'),
      inst('observatory', 'city', 'standard', 'landmark'),
      inst('caravanserai', 'city', 'standard', 'portal', 'caravan-crossroads'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('barracks', 'metropolis', 'standard', 'compound'),
    ],
    citations: [
      'Lekson, S.H. (1986) Great Pueblo Architecture of Chaco Canyon, New Mexico',
      'Fowles, S.M. (2013) An Archaeology of Doings: Secularism and the Study of Pueblo Religion',
      'Mills, B.J. (2002) Recent Research on Chaco: Changing Views on Economy, Ritual, and Society',
    ],
  },

  'central-mexican': {
    style: 'central-mexican',
    category: 'historical',
    displayName: 'Central Mexican',
    streetPattern: 'processional-axial',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'cut-grid',
      footprintScaleMultiplier: 1.0,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'ashlar-masonry',
    inequalityModifier: 0.1,
    habitatPreference: {
      preferredBiomes: ['temperate-grassland', 'savanna', 'mediterranean-scrub', 'wetland'],
      elevationPreference: 'highland',
      coastalAffinity: 0.2,
      riverAffinity: 0.6,
      forestAffinity: 0.25,
    },
    wards: [
      ward('residential', 'Calpulli Courtyard Quarter', 'village', 'moderate', 'modest', {
        centerBias: 0.6,
        plazaBias: 0.6,
      }),
      ward('agrarian', 'Chinampa & Milpa Belt', 'village', 'sparse', 'poor', {
        centerBias: -0.75,
        waterBias: 0.9,
      }),
      ward('sacred', 'Coatepantli Sacred Precinct', 'town', 'moderate', 'elite', {
        centerBias: 0.95,
        plazaBias: 1.0,
      }),
      ward('commercial', 'Tianquiztli Pochteca Quarter', 'town', 'dense', 'affluent', {
        centerBias: 0.5,
        plazaBias: 0.85,
        routeApproachBias: 0.9,
      }),
      ward('civic', 'Tecpan Palace Causeway Ward', 'city', 'moderate', 'elite', {
        centerBias: 0.85,
        plazaBias: 0.8,
      }),
      ward('artisanal', 'Obsidian & Featherwork Calpulli', 'city', 'dense', 'modest', {
        centerBias: -0.1,
        wallEdgeBias: 0.5,
      }),
      ward('academic', 'Calmecac Noble Precinct', 'metropolis', 'moderate', 'elite', {
        centerBias: 0.75,
        plazaBias: 0.7,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('granary', 'village', 'minor', 'compound'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('bathhouse', 'town', 'standard', 'dispersed'),
      inst('waterworks', 'town', 'standard', 'landmark', 'wetland-or-canal'),
      inst('harbor', 'town', 'standard', 'portal', 'coastal-or-river'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('arena', 'city', 'major', 'landmark'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('school', 'city', 'standard', 'clustered'),
      inst('guildhall', 'city', 'major', 'clustered'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('university', 'metropolis', 'major', 'clustered'),
      inst('garden', 'metropolis', 'major', 'compound'),
    ],
    citations: [
      'Smith, M.E. (2007) Aztec City-State Capitals',
      'Calnek, E.E. (1972) Settlement Pattern and Chinampa Agriculture at Tenochtitlan',
      'Millon, R. (1973) Urbanization at Teotihuacán, Mexico',
    ],
  },

  maya: {
    style: 'maya',
    category: 'historical',
    displayName: 'Lowland Maya',
    streetPattern: 'polycentric-causeway',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'setback-terraces',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.5,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'none',
    inequalityModifier: 0.02,
    habitatPreference: {
      preferredBiomes: ['tropical-rainforest', 'tropical-seasonal-forest', 'wetland'],
      elevationPreference: 'lowland',
      coastalAffinity: 0.45,
      riverAffinity: 0.55,
      forestAffinity: 0.9,
    },
    wards: [
      ward('residential', 'Solar Forest-Garden Patio Group', 'village', 'sparse', 'modest', {
        centerBias: 0.5,
        plazaBias: 0.5,
      }),
      ward('agrarian', 'Raised Milpa & Orchard Groves', 'village', 'sparse', 'modest', {
        centerBias: -0.7,
        waterBias: 0.6,
      }),
      ward('sacred', 'Triadic Limestone Plaza Core', 'town', 'sparse', 'elite', {
        centerBias: 0.9,
        plazaBias: 1.0,
        elevationBias: 0.6,
      }),
      ward('commercial', 'Sacbe Causeway Market Group', 'town', 'moderate', 'affluent', {
        centerBias: 0.4,
        plazaBias: 0.8,
        routeApproachBias: 0.85,
      }),
      ward('civic', 'Acropolis Range-Palace Group', 'city', 'moderate', 'elite', {
        centerBias: 0.85,
        plazaBias: 0.85,
        elevationBias: 0.7,
      }),
      ward('artisanal', 'Chert, Stucco & Polychrome Group', 'city', 'sparse', 'modest', {
        centerBias: -0.2,
        wallEdgeBias: 0.4,
      }),
      ward('academic', 'E-Group Astronomical Precinct', 'metropolis', 'sparse', 'elite', {
        centerBias: 0.6,
        plazaBias: 0.8,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark'),
      inst('bathhouse', 'town', 'standard', 'dispersed'),
      inst('guardhouse', 'town', 'minor', 'dispersed'),
      inst('arena', 'city', 'major', 'landmark'),
      inst('observatory', 'city', 'major', 'landmark'),
      inst('scriptorium', 'city', 'standard', 'clustered'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('archive', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Canuto, M.A. et al. (2018) Ancient Lowland Maya Complexity as Revealed by Airborne Laser Scanning of Northern Guatemala (Science)',
      'Isendahl, C. & Fletcher, R. (2013) Agro-Urbanism in Maya Lowlands and Angkor',
      'Ashmore, W. (1991) Site-Planning Principles and Concepts of Directionality among the Ancient Maya',
    ],
  },

  andean: {
    style: 'andean',
    category: 'historical',
    displayName: 'Andean',
    streetPattern: 'terraced-contour',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'setback-terraces',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.05,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'ashlar-masonry',
    inequalityModifier: 0.08,
    habitatPreference: {
      preferredBiomes: ['alpine', 'temperate-grassland', 'tundra', 'desert'],
      elevationPreference: 'highland',
      coastalAffinity: 0.35,
      riverAffinity: 0.55,
      forestAffinity: 0.1,
    },
    wards: [
      ward('residential', 'Ayllu Stone-Terrace Cluster', 'village', 'moderate', 'modest', {
        centerBias: 0.6,
        elevationBias: 0.4,
      }),
      ward('agrarian', 'Andenes Maize & Potato Terraces', 'village', 'sparse', 'poor', {
        centerBias: -0.7,
        waterBias: 0.7,
        elevationBias: 0.6,
      }),
      ward('civic', 'Haukaypata & Kallanka Core', 'town', 'moderate', 'elite', {
        centerBias: 0.95,
        plazaBias: 1.0,
      }),
      ward('commercial', 'Qhapaq Ñan Llama-Relay Ward', 'town', 'moderate', 'affluent', {
        centerBias: 0.3,
        routeApproachBias: 0.9,
      }),
      ward('sacred', 'Coricancha Ashlar Sanctuary', 'city', 'moderate', 'elite', {
        centerBias: 0.9,
        plazaBias: 0.85,
      }),
      ward('artisanal', 'Qullqa & Aqllawasi Weaver Belt', 'city', 'moderate', 'modest', {
        centerBias: -0.3,
        wallEdgeBias: 0.6,
        elevationBias: 0.8,
      }),
      ward('military', 'Pukara Ridge Bastion', 'metropolis', 'moderate', 'elite', {
        centerBias: 0.5,
        wallEdgeBias: 0.6,
        elevationBias: 0.95,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('granary', 'village', 'minor', 'compound'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('caravanserai', 'city', 'standard', 'portal', 'caravan-crossroads'),
      inst('observatory', 'city', 'standard', 'landmark'),
      inst('archive', 'city', 'standard', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('treasury', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Gasparini, G. & Margolies, L. (1980) Inca Architecture',
      'Moore, J.D. (1996) Architecture and Power in the Ancient Andes',
      'Hyslop, J. (1990) Inka Settlement Planning',
    ],
  },

  polynesian: {
    style: 'polynesian',
    category: 'historical',
    displayName: 'Polynesian & Oceanic',
    streetPattern: 'shoreline-ribbon',
    tileAnchor: {
      snapAxesToIncomingRoutes: false,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.45,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'none',
    inequalityModifier: -0.06,
    habitatPreference: {
      preferredBiomes: ['tropical-rainforest', 'tropical-seasonal-forest', 'temperate-rainforest'],
      elevationPreference: 'lowland',
      coastalAffinity: 1.0,
      riverAffinity: 0.35,
      forestAffinity: 0.65,
    },
    wards: [
      ward('residential', 'Ahupuaʻa Paepae Terrace Group', 'village', 'sparse', 'modest', {
        centerBias: 0.5,
        waterBias: 0.7,
      }),
      ward('agrarian', 'Irrigated Loʻi Taro Valley', 'village', 'sparse', 'modest', {
        centerBias: -0.6,
        waterBias: 0.9,
        elevationBias: 0.3,
      }),
      ward('maritime', 'Halau Canoe-Beach Strip', 'village', 'moderate', 'affluent', {
        centerBias: 0.3,
        waterBias: 1.0,
      }),
      ward('sacred', 'Marae & Heiau Stone Terrace', 'town', 'sparse', 'elite', {
        centerBias: 0.85,
        plazaBias: 0.9,
        elevationBias: 0.5,
      }),
      ward('commercial', 'Coastal Fishpond & Feast Green', 'town', 'moderate', 'affluent', {
        centerBias: 0.4,
        plazaBias: 0.7,
        waterBias: 0.85,
      }),
      ward('civic', 'Aliʻi Ridge Compound', 'city', 'sparse', 'elite', {
        centerBias: 0.8,
        elevationBias: 0.75,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('guardhouse', 'town', 'minor', 'dispersed'),
      inst('naval-yard', 'city', 'major', 'portal', 'coastal-or-river'),
      inst('observatory', 'city', 'standard', 'landmark'),
      inst('school', 'city', 'standard', 'clustered'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'major', 'compound'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Kirch, P.V. (2000) On the Road of the Winds: An Archaeological History of the Pacific Islands',
      'Kirch, P.V. (2010) How Chiefs Became Kings: Divine Kingship and the Rise of Archaic States in Ancient Hawaiʻi',
      'Green, R.C. (1986) Some Basic Components of the Ancestral Polynesian Settlement System',
    ],
  },

  'subterranean-hold': {
    style: 'subterranean-hold',
    category: 'fantasy',
    displayName: 'Subterranean Hold',
    streetPattern: 'subterranean-arterial',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'setback-terraces',
      contourAlignment: 'into-cliff-face',
      footprintScaleMultiplier: 0.9,
      hasSubterraneanLayer: true,
    },
    habitationMode: 'subterranean',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'ashlar-masonry',
    inequalityModifier: 0.02,
    habitatPreference: {
      preferredBiomes: ['alpine', 'tundra', 'boreal-forest', 'desert'],
      elevationPreference: 'highland',
      coastalAffinity: 0.1,
      riverAffinity: 0.3,
      forestAffinity: 0.15,
    },
    wards: [
      ward('residential', 'Shallow Cliff-Cut Croft Delve', 'village', 'moderate', 'modest', {
        centerBias: 0.7,
        elevationBias: 0.7,
      }),
      ward('commercial', 'Light-Well Gate & Ore Court', 'town', 'dense', 'affluent', {
        centerBias: 0.4,
        plazaBias: 0.9,
        wallEdgeBias: 0.6,
        routeApproachBias: 0.95,
      }),
      ward('military', 'Surface Bastion Gatehouse', 'town', 'moderate', 'elite', {
        centerBias: 0.2,
        wallEdgeBias: 0.95,
        elevationBias: 0.8,
        routeApproachBias: 0.9,
      }),
      ward('artisanal', 'Geothermal Forge-Race Galleries', 'town', 'dense', 'modest', {
        centerBias: 0.3,
        waterBias: 0.7,
        elevationBias: -0.4,
      }),
      ward('sacred', 'Rune-Pillar Greatvault Precinct', 'city', 'moderate', 'elite', {
        centerBias: 0.95,
        plazaBias: 0.8,
      }),
      ward('academic', 'Deep Metallurgy Assay Quarter', 'city', 'moderate', 'affluent', {
        centerBias: 0.6,
        plazaBias: 0.5,
      }),
      ward('industrial', 'Deep Sump & Ore-Haul Arteries', 'metropolis', 'dense', 'modest', {
        centerBias: -0.2,
        waterBias: 0.5,
        elevationBias: -0.7,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('tavern', 'village', 'minor', 'dispersed'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark'),
      inst('bathhouse', 'town', 'standard', 'dispersed'),
      inst('caravanserai', 'town', 'standard', 'portal', 'caravan-crossroads'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('manufactory', 'city', 'major', 'clustered'),
      inst('armory', 'city', 'major', 'landmark'),
      inst('barracks', 'city', 'standard', 'compound'),
      inst('arena', 'city', 'standard', 'landmark'),
      inst('guildhall', 'city', 'major', 'clustered'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('university', 'metropolis', 'major', 'clustered'),
      inst('necropolis', 'metropolis', 'major', 'compound'),
      inst('mint', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Michell, G. (1989) Ellora & Rock-Cut Temple Architecture of India',
      'Rodley, L. (1985) Cave Monasteries of Byzantine Cappadocia',
      'Mythic/Literary: Khazad-dûm Dwarven Vault-Holds (Tolkien 1954) & Völuspá Svartálfar Cliff-Delves',
    ],
  },

  'hillside-burrow': {
    style: 'hillside-burrow',
    category: 'fantasy',
    displayName: 'Hillside Burrow',
    streetPattern: 'terraced-contour',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'setback-terraces',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 0.7,
      hasSubterraneanLayer: true,
    },
    habitationMode: 'burrow',
    kinshipStructure: 'communal',
    wallMaterial: 'none',
    inequalityModifier: -0.22,
    habitatPreference: {
      preferredBiomes: ['temperate-deciduous-forest', 'temperate-grassland', 'mediterranean-scrub'],
      elevationPreference: 'any',
      coastalAffinity: 0.2,
      riverAffinity: 0.7,
      forestAffinity: 0.45,
    },
    wards: [
      ward('residential', 'Turf-Roof Smial Contour Rows', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
        elevationBias: 0.4,
      }),
      ward('agrarian', 'Hop-Yard, Orchard & Root Terraces', 'village', 'sparse', 'modest', {
        centerBias: -0.7,
        waterBias: 0.6,
      }),
      ward('parkland', 'Party-Tree Village Green', 'village', 'sparse', 'modest', {
        centerBias: 0.9,
        plazaBias: 1.0,
      }),
      ward('commercial', 'Millpond & Produce Green', 'town', 'moderate', 'affluent', {
        centerBias: 0.5,
        plazaBias: 0.8,
        waterBias: 0.8,
        routeApproachBias: 0.85,
      }),
      ward('artisanal', 'Cooper, Brewer & Wainwright Lanes', 'town', 'moderate', 'modest', {
        centerBias: 0.2,
        waterBias: 0.5,
      }),
      ward('civic', 'Great Multi-Smial & Moot Hollow', 'city', 'sparse', 'affluent', {
        centerBias: 0.85,
        plazaBias: 0.8,
        elevationBias: 0.5,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('tavern', 'village', 'minor', 'dispersed'),
      inst('granary', 'village', 'minor', 'compound'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('inn', 'town', 'standard', 'portal'),
      inst('waterworks', 'town', 'standard', 'landmark', 'coastal-or-river'),
      inst('guardhouse', 'town', 'minor', 'dispersed'),
      inst('school', 'town', 'minor', 'dispersed'),
      inst('library', 'city', 'standard', 'landmark'),
      inst('theater', 'city', 'standard', 'landmark'),
      inst('garden', 'city', 'major', 'compound'),
      inst('temple', 'metropolis', 'major', 'compound'),
      inst('palace', 'metropolis', 'major', 'compound'),
      inst('parliament', 'metropolis', 'major', 'landmark'),
      inst('racecourse', 'metropolis', 'standard', 'landmark'),
    ],
    citations: [
      'Oliver, P. (2003) Dwellings: The Vernacular House World Wide (Turf & Earth-Sheltered Farmsteads)',
      'Roy, R. (2006) Earth-Sheltered Houses: How to Build an Affordable Underground Home',
      'Mythic/Literary: Tolkien, J.R.R. (1937) Shire Smial & Communal Village-Green Vernacular',
    ],
  },

  'sylvan-canopy': {
    style: 'sylvan-canopy',
    category: 'fantasy',
    displayName: 'Sylvan Canopy',
    streetPattern: 'arboreal-canopy-web',
    tileAnchor: {
      snapAxesToIncomingRoutes: false,
      conformToShorelineAndRivers: 'kampung-stilts',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.5,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'canopy',
    kinshipStructure: 'communal',
    wallMaterial: 'none',
    inequalityModifier: -0.16,
    habitatPreference: {
      preferredBiomes: [
        'temperate-rainforest',
        'temperate-deciduous-forest',
        'tropical-rainforest',
        'boreal-forest',
      ],
      elevationPreference: 'any',
      coastalAffinity: 0.2,
      riverAffinity: 0.55,
      forestAffinity: 1.0,
    },
    wards: [
      ward('residential', 'Flet & Bough-Deck Tiers', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
        elevationBias: 0.5,
      }),
      ward('parkland', 'Heart-Glade Basin & Fern Floor', 'village', 'sparse', 'modest', {
        centerBias: 0.9,
        plazaBias: 1.0,
        waterBias: 0.7,
      }),
      ward('sacred', 'Heart-Tree Canopy Crown', 'town', 'sparse', 'elite', {
        centerBias: 0.95,
        plazaBias: 0.9,
        elevationBias: 0.8,
      }),
      ward('artisanal', 'Bowyer & Star-Silk Loom Boughs', 'town', 'moderate', 'affluent', {
        centerBias: 0.2,
      }),
      ward('commercial', 'Living-Root Span Exchange', 'town', 'moderate', 'affluent', {
        centerBias: 0.3,
        waterBias: 0.6,
        routeApproachBias: 0.7,
      }),
      ward('academic', 'Lore-Singer Crown Observatory', 'city', 'sparse', 'elite', {
        centerBias: 0.7,
        elevationBias: 0.9,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('guardhouse', 'town', 'minor', 'dispersed'),
      inst('garden', 'town', 'standard', 'compound'),
      inst('theater', 'city', 'major', 'landmark'),
      inst('library', 'city', 'major', 'landmark'),
      inst('guildhall', 'city', 'standard', 'clustered'),
      inst('barracks', 'city', 'standard', 'compound'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('parliament', 'metropolis', 'major', 'landmark'),
      inst('university', 'metropolis', 'major', 'clustered'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Lowman, M.D. & Rinker, H.B. (2004) Forest Canopies (Arboreal Walkways & Crown Ecology)',
      'Coomaraswamy, A.K. (1928) Yakṣas: Sacred Banyan & Tree-Spirit Groves',
      'Folkloric: Japanese Kodama Sacred Woods & Lothlórien Talans/Flets',
    ],
  },

  'xianxia-celestial': {
    style: 'xianxia-celestial',
    category: 'fantasy',
    displayName: 'Xianxia Celestial Sect',
    streetPattern: 'crag-bridge-network',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'setback-terraces',
      contourAlignment: 'summit-clusters',
      footprintScaleMultiplier: 1.2,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'ashlar-masonry',
    inequalityModifier: 0.12,
    habitatPreference: {
      preferredBiomes: [
        'alpine',
        'temperate-rainforest',
        'boreal-forest',
        'temperate-deciduous-forest',
      ],
      elevationPreference: 'highland',
      coastalAffinity: 0.2,
      riverAffinity: 0.5,
      forestAffinity: 0.6,
    },
    wards: [
      ward('residential', 'Foothill Outer-Disciple Terrace', 'village', 'moderate', 'modest', {
        centerBias: -0.3,
        elevationBias: 0.3,
        routeApproachBias: 0.8,
      }),
      ward('agrarian', 'Spirit-Herb & Tea Cliff Plots', 'village', 'sparse', 'modest', {
        centerBias: -0.7,
        waterBias: 0.6,
        elevationBias: 0.5,
      }),
      ward('sacred', 'Bagua Peak & Jade Guan Core', 'town', 'sparse', 'elite', {
        centerBias: 0.95,
        plazaBias: 1.0,
        elevationBias: 0.95,
      }),
      ward('academic', 'Alchemy Pill & Sutra Peak', 'town', 'moderate', 'affluent', {
        centerBias: 0.7,
        elevationBias: 0.85,
      }),
      ward('commercial', 'Mountain-Pass Spirit Market', 'town', 'dense', 'affluent', {
        centerBias: 0.1,
        wallEdgeBias: 0.7,
        routeApproachBias: 0.95,
      }),
      ward('military', 'Cliff-Gate Sword-Trials Ridge', 'city', 'moderate', 'elite', {
        centerBias: 0.4,
        wallEdgeBias: 0.85,
        elevationBias: 0.9,
      }),
      ward('parkland', 'Hot-Spring Cloud-Pine Terrace', 'city', 'sparse', 'elite', {
        centerBias: 0.5,
        waterBias: 0.8,
        elevationBias: 0.7,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('inn', 'village', 'minor', 'portal'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('monastery', 'town', 'standard', 'compound'),
      inst('bathhouse', 'town', 'standard', 'dispersed'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('arena', 'city', 'major', 'landmark'),
      inst('observatory', 'city', 'major', 'landmark'),
      inst('library', 'city', 'major', 'landmark'),
      inst('caravanserai', 'city', 'standard', 'portal', 'caravan-crossroads'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('university', 'metropolis', 'major', 'compound'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Li Jie (1103) Yingzao Fashi (Song State Building Standards for Bracketed Timber Pavilions)',
      'Verellen, F. (1995) The Beyond Within: Grotto-Heavens (Dongtian) in Taoist Ritual and Cosmology',
      'Miller, T. (2015) Sacred Mountains and Suspended Cliff-Monastery Architecture in East Asia',
    ],
  },

  'naga-amphibious': {
    style: 'naga-amphibious',
    category: 'fantasy',
    displayName: 'Nāga Amphibious',
    streetPattern: 'amphibious-canal-rings',
    tileAnchor: {
      snapAxesToIncomingRoutes: false,
      conformToShorelineAndRivers: 'straddle-water',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.3,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'amphibious',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'none',
    inequalityModifier: 0.03,
    habitatPreference: {
      preferredBiomes: [
        'wetland',
        'tropical-rainforest',
        'tropical-seasonal-forest',
        'temperate-rainforest',
      ],
      elevationPreference: 'lowland',
      coastalAffinity: 0.95,
      riverAffinity: 0.95,
      forestAffinity: 0.4,
    },
    wards: [
      ward('residential', 'Tidal Pile-Dwellings & Kelp Courts', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
        waterBias: 0.95,
      }),
      ward('agrarian', 'Submerged Kelp & Lotus Beds', 'village', 'sparse', 'modest', {
        centerBias: -0.7,
        waterBias: 1.0,
      }),
      ward('commercial', 'Reef Pearl & Amber Channel', 'town', 'moderate', 'affluent', {
        centerBias: 0.5,
        plazaBias: 0.8,
        waterBias: 1.0,
      }),
      ward('sacred', 'Flooded Lotus Court & Reef Shrine', 'town', 'sparse', 'elite', {
        centerBias: 0.95,
        plazaBias: 1.0,
        waterBias: 0.9,
      }),
      ward('maritime', 'Submerged Tidal Pens & Lock Ring', 'town', 'moderate', 'modest', {
        centerBias: 0.2,
        waterBias: 1.0,
      }),
      ward('civic', 'Submerged Pearl-Reef Acropolis', 'city', 'moderate', 'elite', {
        centerBias: 0.9,
        plazaBias: 0.85,
        waterBias: 0.95,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark'),
      inst('bathhouse', 'town', 'standard', 'dispersed'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('naval-yard', 'city', 'major', 'portal', 'coastal-or-river'),
      inst('customs-house', 'city', 'standard', 'portal', 'coastal-or-river'),
      inst('theater', 'city', 'major', 'landmark'),
      inst('academy', 'city', 'major', 'clustered'),
      inst('library', 'city', 'standard', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Vogel, J.Ph. (1926) Indian Serpent-Lore, or the Nāgas in Hindu Legend and Art',
      'Mythic: Ryūgū-jō Dragon-Palace & Yoruba Olokun Undersea-Court Cosmologies',
      'Pelling, M. (2003) Amphibious Vernacular Architecture: Lagoon Pile-Dwellings & Floating Settlements',
    ],
  },

  'cyclopean-primordial': {
    style: 'cyclopean-primordial',
    category: 'fantasy',
    displayName: 'Cyclopean Primordial',
    streetPattern: 'processional-axial',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'cut-grid',
      footprintScaleMultiplier: 3.2,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'ashlar-masonry',
    inequalityModifier: 0.16,
    habitatPreference: {
      preferredBiomes: ['desert', 'alpine', 'tundra', 'savanna'],
      elevationPreference: 'any',
      coastalAffinity: 0.3,
      riverAffinity: 0.35,
      forestAffinity: 0.05,
    },
    wards: [
      ward('residential', 'Basalt Cyclopean Hall Blocks', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
        elevationBias: 0.4,
      }),
      ward('sacred', 'Titan Ziggurat & Obelisk Ring', 'town', 'sparse', 'elite', {
        centerBias: 0.95,
        plazaBias: 1.0,
        elevationBias: 0.7,
      }),
      ward('commercial', 'Astral Brass Concourse Market', 'town', 'moderate', 'affluent', {
        centerBias: 0.5,
        plazaBias: 0.85,
        routeApproachBias: 0.9,
      }),
      ward('military', 'Obsidian Bastion & Monolith Belt', 'city', 'moderate', 'elite', {
        centerBias: 0.6,
        wallEdgeBias: 0.9,
        elevationBias: 0.8,
      }),
      ward('academic', 'Geomantic Ocular Archive Ward', 'city', 'sparse', 'elite', {
        centerBias: 0.7,
        plazaBias: 0.6,
        elevationBias: 0.6,
      }),
      ward('artisanal', 'Brazen Foundry & Quarry Ward', 'city', 'moderate', 'modest', {
        centerBias: -0.4,
        wallEdgeBias: 0.7,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('warehouse', 'village', 'minor', 'portal'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark', 'arid-or-bluffs'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('arena', 'city', 'major', 'landmark'),
      inst('observatory', 'city', 'major', 'landmark'),
      inst('barracks', 'city', 'major', 'compound'),
      inst('archive', 'city', 'major', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('university', 'metropolis', 'major', 'compound'),
      inst('racecourse', 'metropolis', 'monumental', 'landmark'),
      inst('necropolis', 'metropolis', 'monumental', 'compound'),
    ],
    citations: [
      'Snorri Sturluson (Prose Edda: Jötunheimr Utgard Citadels)',
      'Mythic: Vālmīki Rāmāyaṇa (Golden-Walled Asura Lanka) & Iram of the Pillars',
      'Trigger, B.G. (1990) Monumental Architecture: A Thermodynamic Explanation of Symbolic Behaviour',
    ],
  },

  'insectoid-hive': {
    style: 'insectoid-hive',
    category: 'fantasy',
    displayName: 'Insectoid Hive',
    streetPattern: 'cellular-hive-voronoi',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'setback-terraces',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 0.8,
      hasSubterraneanLayer: true,
    },
    habitationMode: 'bio-hive',
    kinshipStructure: 'eusocial-brood',
    wallMaterial: 'chitin-resin',
    inequalityModifier: 0.18,
    habitatPreference: {
      preferredBiomes: ['savanna', 'tropical-seasonal-forest', 'desert', 'temperate-grassland'],
      elevationPreference: 'any',
      coastalAffinity: 0.1,
      riverAffinity: 0.35,
      forestAffinity: 0.3,
    },
    wards: [
      ward('residential', 'Hexagonal Worker Brood-Comb', 'village', 'dense', 'modest', {
        centerBias: 0.6,
      }),
      ward('agrarian', 'Subsurface Fungus-Garden Galleries', 'village', 'moderate', 'modest', {
        centerBias: -0.4,
        waterBias: 0.5,
        elevationBias: -0.6,
      }),
      ward('civic', 'Waggle-Dance Pheromone Plaza', 'town', 'moderate', 'affluent', {
        centerBias: 0.9,
        plazaBias: 1.0,
      }),
      ward('commercial', 'Resin & Amber Forager Gate', 'town', 'dense', 'affluent', {
        centerBias: 0.3,
        wallEdgeBias: 0.8,
        routeApproachBias: 0.95,
      }),
      ward('military', 'Mandible Soldier Rampart Ring', 'town', 'moderate', 'elite', {
        centerBias: 0.1,
        wallEdgeBias: 0.95,
      }),
      ward('sacred', 'Queen Spire & Royal Brood Cathedral', 'city', 'dense', 'elite', {
        centerBias: 1.0,
        plazaBias: 0.8,
        elevationBias: 0.9,
      }),
      ward('academic', 'Pheromone Memory & Sun-Compass Vaults', 'city', 'moderate', 'affluent', {
        centerBias: 0.6,
        plazaBias: 0.5,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('granary', 'village', 'minor', 'compound'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark'),
      inst('citadel', 'town', 'standard', 'compound'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('barracks', 'city', 'major', 'compound'),
      inst('arena', 'city', 'standard', 'landmark'),
      inst('archive', 'city', 'major', 'landmark'),
      inst('observatory', 'city', 'standard', 'landmark'),
      inst('warehouse', 'city', 'standard', 'portal'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('parliament', 'metropolis', 'major', 'landmark'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Turner, J.S. (2000) The Extended Organism: The Physiology of Animal-Built Structures (Macrotermes Mounds)',
      'Seeley, T.D. (2010) Honeybee Democracy & Hexagonal Comb Architecture',
      'Hölldobler, B. & Wilson, E.O. (2009) The Superorganism (Leafcutter Fungus-Garden Cities)',
    ],
  },

  'living-flora': {
    style: 'living-flora',
    category: 'fantasy',
    displayName: 'Living Flora',
    streetPattern: 'phyllotactic-vein-spiral',
    tileAnchor: {
      snapAxesToIncomingRoutes: false,
      conformToShorelineAndRivers: 'setback-terraces',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.4,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'living-flora',
    kinshipStructure: 'symbiotic',
    wallMaterial: 'living-thorn',
    inequalityModifier: -0.22,
    habitatPreference: {
      preferredBiomes: [
        'tropical-rainforest',
        'temperate-rainforest',
        'temperate-deciduous-forest',
        'wetland',
      ],
      elevationPreference: 'lowland',
      coastalAffinity: 0.3,
      riverAffinity: 0.85,
      forestAffinity: 0.95,
    },
    wards: [
      ward('residential', 'Phyllotactic Petal-Grove Pods', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
      }),
      ward('agrarian', 'Nitrogen-Fixer & Nectar Glades', 'village', 'sparse', 'modest', {
        centerBias: -0.7,
        waterBias: 0.7,
      }),
      ward('parkland', 'Sun-Canopy Pollination Court', 'town', 'sparse', 'modest', {
        centerBias: 0.8,
        plazaBias: 0.9,
      }),
      ward('sacred', 'World-Root Conservatory Core', 'town', 'sparse', 'elite', {
        centerBias: 0.95,
        plazaBias: 1.0,
        waterBias: 0.6,
      }),
      ward('commercial', 'Seed, Sap & Nectar Exchange', 'town', 'moderate', 'affluent', {
        centerBias: 0.4,
        plazaBias: 0.85,
        waterBias: 0.7,
      }),
      ward('academic', 'Botanical Lore & Mycelial Synod', 'city', 'sparse', 'affluent', {
        centerBias: 0.7,
        plazaBias: 0.6,
      }),
      ward('military', 'Ironwood Thorn-Bastion Perimeter', 'city', 'moderate', 'modest', {
        centerBias: -0.1,
        wallEdgeBias: 0.95,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('granary', 'village', 'minor', 'compound'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark'),
      inst('bathhouse', 'town', 'standard', 'dispersed'),
      inst('guardhouse', 'town', 'minor', 'dispersed'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('observatory', 'city', 'major', 'landmark'),
      inst('garden', 'city', 'major', 'compound'),
      inst('library', 'city', 'standard', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('parliament', 'metropolis', 'major', 'landmark'),
      inst('university', 'metropolis', 'major', 'clustered'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Prusinkiewicz, P. & Lindenmayer, A. (1990) The Algorithmic Beauty of Plants (Phyllotaxis & L-Systems)',
      'Vogel, S. (2012) The Life of a Leaf (Vascular Leaf-Vein Networks)',
      'Ludwig, F. et al. (2012) Living Architecture: Baubotanik & Khasi Living Root Bridges',
    ],
  },

  'clockwork-automaton': {
    style: 'clockwork-automaton',
    category: 'fantasy',
    displayName: 'Clockwork Automaton',
    streetPattern: 'geometric-gear-lattice',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'cut-grid',
      footprintScaleMultiplier: 1.05,
      hasSubterraneanLayer: true,
    },
    habitationMode: 'surface',
    kinshipStructure: 'communal',
    wallMaterial: 'brass-lattice',
    inequalityModifier: -0.35,
    habitatPreference: {
      preferredBiomes: ['temperate-grassland', 'alpine', 'desert', 'tundra'],
      elevationPreference: 'any',
      coastalAffinity: 0.4,
      riverAffinity: 0.7,
      forestAffinity: 0.1,
    },
    wards: [
      ward('residential', 'Tessellated Brass Chassis Quadrants', 'village', 'moderate', 'modest', {
        centerBias: 0.5,
      }),
      ward('artisanal', 'Mainspring Gear & Hydraulic Ring', 'village', 'dense', 'modest', {
        centerBias: 0.2,
        waterBias: 0.65,
        routeApproachBias: 0.75,
      }),
      ward('civic', 'Central Gear-Hub & Prime Directive Core', 'town', 'moderate', 'modest', {
        centerBias: 1.0,
        plazaBias: 1.0,
      }),
      ward('sacred', 'Prime Clockwork Cathedral & Calibration Hub', 'town', 'moderate', 'modest', {
        centerBias: 1.0,
        plazaBias: 1.0,
      }),
      ward('commercial', 'Standardized Allocation & Barge-Lock Ward', 'town', 'dense', 'modest', {
        centerBias: 0.4,
        plazaBias: 0.8,
        waterBias: 0.7,
        routeApproachBias: 0.9,
      }),
      ward('military', 'Interlocking Brass-Lattice Bastion Ring', 'town', 'moderate', 'modest', {
        centerBias: 0.2,
        wallEdgeBias: 0.95,
      }),
      ward('industrial', 'Mainspring Foundry & Conduit Rings', 'city', 'dense', 'modest', {
        centerBias: -0.3,
        wallEdgeBias: 0.7,
        waterBias: 0.75,
        elevationBias: -0.5,
      }),
      ward('academic', 'Logic Engine & Astrometric Orrery Sector', 'city', 'moderate', 'modest', {
        centerBias: 0.75,
        plazaBias: 0.7,
        elevationBias: 0.5,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('granary', 'village', 'minor', 'compound'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark'),
      inst('bathhouse', 'town', 'standard', 'dispersed'),
      inst('citadel', 'town', 'standard', 'compound'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('manufactory', 'city', 'major', 'clustered'),
      inst('arena', 'city', 'standard', 'landmark'),
      inst('theater', 'city', 'standard', 'landmark'),
      inst('observatory', 'city', 'major', 'landmark'),
      inst('barracks', 'city', 'standard', 'compound'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('parliament', 'metropolis', 'major', 'landmark'),
      inst('university', 'metropolis', 'major', 'compound'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Mayr, O. (1986) Authority, Liberty, & Automatic Machinery in Early Modern Europe',
      'Price, D.J. de S. (1974) Gears from the Greeks: The Antikythera Mechanism',
      'Mythic/Planar: Mechanus & Regulus Modron Clockwork Ring Cosmology (Grubb, J. 1987)',
    ],
  },
};

/** Returns the full architectural grammar, tile-anchoring rules, and citations for a style. */
export function getArchitecturalStyleSpec(style: ArchitecturalStyle): ArchitecturalStyleSpec {
  return ARCHITECTURAL_STYLE_SPECS[style];
}

/** Returns all ward placement rules active at or below the given settlement scale band. */
export function selectStyleWardsForScale(
  style: ArchitecturalStyle,
  scaleBand: SettlementScaleBand,
): readonly WardPlacementRule[] {
  return ARCHITECTURAL_STYLE_SPECS[style].wards.filter((rule) =>
    isScaleAtLeast(scaleBand, rule.minScaleBand),
  );
}

/**
 * Selects site- and scale-eligible signature institutions for a style, upgrading same-kind
 * tiered rules (e.g., parish temple -> monumental cathedral) and attaching localized labels.
 */
export function selectStyleSignatureInstitutions(
  style: ArchitecturalStyle,
  context: SignatureInstitutionContext,
): Array<SignatureInstitutionRule & { localizedLabel: string }> {
  const rules = ARCHITECTURAL_STYLE_SPECS[style].signatureInstitutions;
  const selectedByKind = new Map<InstitutionKind, SignatureInstitutionRule>();

  for (const rule of rules) {
    if (!isScaleAtLeast(context.scaleBand, rule.minScaleBand)) continue;
    if (!matchesSiteCondition(rule.siteCondition, context)) continue;

    const existing = selectedByKind.get(rule.kind);
    if (
      existing === undefined ||
      SCALE_BAND_RANK[rule.minScaleBand] >= SCALE_BAND_RANK[existing.minScaleBand]
    ) {
      selectedByKind.set(rule.kind, rule);
    }
  }

  return Array.from(selectedByKind.values(), (rule) => ({
    ...rule,
    localizedLabel: resolveInstitutionLabel(rule.kind, style, rule.defaultScale),
  }));
}

/** Returns true if the architectural style is one of the 9 fantasy/non-human traditions. */
export function isFantasyArchitecturalStyle(style: ArchitecturalStyle): boolean {
  return FANTASY_STYLE_SET.has(style);
}

/** Returns all 27 canonical architectural styles (18 historical + 9 fantasy). */
export function getAllArchitecturalStyles(): readonly ArchitecturalStyle[] {
  return ARCHITECTURAL_STYLES;
}
