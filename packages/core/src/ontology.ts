export const ARCHITECTURAL_STYLES = [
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
  'mesoamerican',
  'andean',
  'polynesian',
] as const;

export type ArchitecturalStyle = (typeof ARCHITECTURAL_STYLES)[number];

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

export interface Culture {
  id: number;
  name: string;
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
  'polytheism',
  'monotheism',
  'dualism',
  'pantheism',
  'non-theism',
] as const;

export type ReligionForm = (typeof RELIGION_FORMS)[number];

export interface Deity {
  id: string;
  name: string;
  epithet?: string;
  sphere: string;
  rank: 'supreme' | 'lesser';
}

export interface Religion {
  id: number;
  name: string;
  form: ReligionForm;
  deities: Deity[];
  centerSettlementId: number;
  originCultureId?: number;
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
  stateReligionId: number | null;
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
  | 'forum'
  | 'basilica'
  | 'amphitheater'
  | 'theater'
  | 'bathhouse'
  | 'aqueduct'
  | 'stepwell'
  | 'baray'
  | 'cistern'
  | 'ball-court'
  | 'drum-tower'
  | 'mead-hall'
  | 'thingstead'
  | 'ordu-pavilion'
  | 'kallanka'
  | 'qullqa'
  | 'council-hall'
  | 'great-house'
  | 'stone-enclosure';

export type MilitaryInstitutionKind =
  | 'guardhouse'
  | 'barracks'
  | 'armory'
  | 'naval-yard'
  | 'keep'
  | 'kremlin'
  | 'ring-fort'
  | 'earthwork-citadel';

export type ReligiousInstitutionKind =
  | 'shrine'
  | 'temple'
  | 'monastery'
  | 'necropolis'
  | 'ziggurat'
  | 'pylon-temple'
  | 'pagoda'
  | 'stupa'
  | 'gopuram'
  | 'temple-mountain'
  | 'pyramid-temple'
  | 'marae'
  | 'kiva'
  | 'ushnu'
  | 'platform-mound'
  | 'woodhenge'
  | 'adobe-sanctuary';

export type EducationInstitutionKind =
  | 'school'
  | 'scriptorium'
  | 'library'
  | 'archive'
  | 'academy'
  | 'university'
  | 'observatory'
  | 'arcane-spire'
  | 'madrasa'
  | 'examination-hall';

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
  | 'skyport'
  | 'teleportation-circle'
  | 'bazaar'
  | 'torg'
  | 'water-market'
  | 'horse-market'
  | 'boathouse'
  | 'manufactory';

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
  'madrasa',
  'examination-hall',
  'observatory',
  'archive',
]);

const CRAFT_GUILD_TECH_KINDS: ReadonlySet<InstitutionKind> = new Set<InstitutionKind>([
  'guildhall',
  'manufactory',
  'mint',
  'bank',
  'naval-yard',
  'aqueduct',
  'stepwell',
  'baray',
  'cistern',
  'courthouse',
  'chancellery',
  'bazaar',
  'torg',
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

export const RAW_TRADE_GOODS = [
  'grain',
  'fish',
  'livestock',
  'salt',
  'timber',
  'stone',
  'ore',
  'wool',
  'spices',
] as const;

export const MANUFACTURED_TRADE_GOODS = [
  'textiles',
  'metalware',
  'pottery',
  'leatherwork',
  'spirits',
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
  salt: { id: 'salt', category: 'raw', inputs: [], primarySector: 'mining', valueToWeight: 'medium' },
  timber: { id: 'timber', category: 'raw', inputs: [], primarySector: 'forestry', valueToWeight: 'bulk' },
  stone: { id: 'stone', category: 'raw', inputs: [], primarySector: 'quarrying', valueToWeight: 'bulk' },
  ore: { id: 'ore', category: 'raw', inputs: [], primarySector: 'mining', valueToWeight: 'bulk' },
  wool: { id: 'wool', category: 'raw', inputs: [], primarySector: 'livestock', valueToWeight: 'medium' },
  spices: { id: 'spices', category: 'raw', inputs: [], primarySector: 'crop-farming', valueToWeight: 'high' },
  textiles: { id: 'textiles', category: 'manufactured', inputs: ['wool'], primarySector: 'textiles', valueToWeight: 'high' },
  metalware: { id: 'metalware', category: 'manufactured', inputs: ['ore', 'timber'], primarySector: 'metallurgy', valueToWeight: 'high' },
  pottery: { id: 'pottery', category: 'manufactured', inputs: [], primarySector: 'craftwork', valueToWeight: 'medium' },
  leatherwork: { id: 'leatherwork', category: 'manufactured', inputs: ['livestock', 'salt'], primarySector: 'craftwork', valueToWeight: 'medium' },
  spirits: { id: 'spirits', category: 'manufactured', inputs: ['grain'], primarySector: 'craftwork', valueToWeight: 'medium' },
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
  cultureId: number;
  religionShares: Record<number, number>;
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
