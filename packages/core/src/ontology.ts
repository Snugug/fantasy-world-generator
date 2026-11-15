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
  | 'garden';

export type MilitaryInstitutionKind = 'guardhouse' | 'barracks' | 'armory' | 'naval-yard';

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
  | 'rail-station'
  | 'skyport';

export type InstitutionKind =
  | CivicInstitutionKind
  | MilitaryInstitutionKind
  | ReligiousInstitutionKind
  | EducationInstitutionKind
  | CommercialInstitutionKind;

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

export interface Ward {
  id: string;
  name: string;
  landUse: WardLandUse;
  wealth: WealthStratum;
  density: UrbanDensity;
  enclosureRank: number;
  institutionIds: string[];
  pinned: boolean;
}

export type WallTopology = 'unwalled' | 'ring-wall' | 'ward-walls' | 'concentric-rings';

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

export interface Settlement {
  id: number;
  name: string;
  cellId: number;
  lon: number;
  lat: number;
  polityId: number;
  citySeed: number;
  population: number;
  administrativeTier: AdministrativeTier;
  boundaryPolygon: Array<[number, number]>;
  physicalForm: {
    wallTopology: WallTopology;
    terrainFeatures: SettlementTerrainFeature[];
    waterFeatures: ManmadeWaterFeature[];
  };
  economy: {
    prosperity: number;
    inequality: number;
    wealthShares: Record<WealthStratum, number>;
    sectors: Partial<Record<EconomicSector, number>>;
  };
  institutions: Institution[];
  wards: Ward[];
  realizedGeometry: null;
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
  lengthMeters?: number;
  fromSettlementId: number;
  toSettlementId: number;
  traffic: {
    trade: number;
    administrative: number;
    pilgrimage: number;
    military: number;
  };
  pinned: boolean;
}

export interface River {
  id: number;
  name: string;
  coordinates: Float32Array;
  dischargeAtVertex: Float32Array;
  mouthWaterbodyId: number;
  pinned: boolean;
}
