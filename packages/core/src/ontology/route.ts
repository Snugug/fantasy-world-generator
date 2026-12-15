// `ManmadeWaterFeature`, `EconomicSector`, `RawTradeGood`, `ManufacturedTradeGood`, `TradeGood`, `TradeGoodCategory` and what goes with them.
import type { RealizedSettlementGeometry } from '../city-geometry.js';
import type { AdministrativeTier, Institution, WealthStratum } from './compute-settlement-tech-level.js';
import type { SettlementTerrainFeature } from './institution-style-labels-2.js';
import type { SettlementArchitecture, WallTopology, Ward } from './resolve-style-default-wall-topology.js';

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
  'dairy',
  'fruit',
  'salt',
  'timber',
  'stone',
  'ore',
  'gems',
  'wool',
  'spices',
] as const;

export const MANUFACTURED_TRADE_GOODS = [
  'textiles',
  'metalware',
  'pottery',
  'leatherwork',
  'spirits',
  'cider',
  'wine',
  'olive-oil',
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
  dairy: { id: 'dairy', category: 'raw', inputs: [], primarySector: 'livestock', valueToWeight: 'medium' },
  fruit: { id: 'fruit', category: 'raw', inputs: [], primarySector: 'crop-farming', valueToWeight: 'medium' },
  salt: { id: 'salt', category: 'raw', inputs: [], primarySector: 'mining', valueToWeight: 'medium' },
  timber: { id: 'timber', category: 'raw', inputs: [], primarySector: 'forestry', valueToWeight: 'bulk' },
  stone: { id: 'stone', category: 'raw', inputs: [], primarySector: 'quarrying', valueToWeight: 'bulk' },
  ore: { id: 'ore', category: 'raw', inputs: [], primarySector: 'mining', valueToWeight: 'bulk' },
  gems: { id: 'gems', category: 'raw', inputs: [], primarySector: 'mining', valueToWeight: 'high' },
  wool: { id: 'wool', category: 'raw', inputs: [], primarySector: 'livestock', valueToWeight: 'medium' },
  spices: { id: 'spices', category: 'raw', inputs: [], primarySector: 'crop-farming', valueToWeight: 'high' },
  textiles: { id: 'textiles', category: 'manufactured', inputs: ['wool'], primarySector: 'textiles', valueToWeight: 'high' },
  metalware: { id: 'metalware', category: 'manufactured', inputs: ['ore', 'timber'], primarySector: 'metallurgy', valueToWeight: 'high' },
  pottery: { id: 'pottery', category: 'manufactured', inputs: [], primarySector: 'craftwork', valueToWeight: 'medium' },
  leatherwork: { id: 'leatherwork', category: 'manufactured', inputs: ['livestock', 'salt'], primarySector: 'craftwork', valueToWeight: 'medium' },
  spirits: { id: 'spirits', category: 'manufactured', inputs: ['grain'], primarySector: 'craftwork', valueToWeight: 'medium' },
  cider: { id: 'cider', category: 'manufactured', inputs: ['fruit'], primarySector: 'craftwork', valueToWeight: 'medium' },
  wine: { id: 'wine', category: 'manufactured', inputs: ['fruit'], primarySector: 'craftwork', valueToWeight: 'high' },
  'olive-oil': { id: 'olive-oil', category: 'manufactured', inputs: ['fruit'], primarySector: 'craftwork', valueToWeight: 'high' },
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
  provinceId?: number;
  municipalityId?: number;
  cultureId: number;
  cultureShares?: Record<number, number>;
  architecture?: SettlementArchitecture;
  religionShares: Record<number, number>;
  languageShares: Record<number, number>;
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
  realizedGeometry: RealizedSettlementGeometry | null;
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
  /**
   * Underground stretches of the route, as inclusive index ranges into the points of
   * `coordinates` (point `k` is `coordinates[2k], coordinates[2k + 1]`). `[a, b]` with `a < b`
   * means the track from point `a` to point `b` runs in a tunnel; `a` and `b` are the portals.
   * Absent or empty means no tunnel. Only meaningful for `medium: 'rail'`.
   */
  tunnelSpans?: ReadonlyArray<readonly [number, number]>;
  /**
   * For a land route the railway upgraded (a station feeder made a cart road, or a road paved to
   * keep up with rail), the surface it had without rail; switching rail off or rebuilding it puts
   * that surface back. Absent on every other route (owner ruling 2026-11-19).
   */
  surfaceBeforeRail?: 'trail' | 'unpaved-road';
  /**
   * For a rail stretch laid partly over other stretches' track (a triangle's chord stretch runs on
   * each line's track out to the chord), inclusive index ranges into the points of `coordinates`
   * that run on another stretch's track; the rest is track of its own. Track is counted once: a
   * measure of how much track there is skips these spans. Absent or empty means all its own.
   */
  sharedSpans?: ReadonlyArray<readonly [number, number]>;
  /** Inclusive vertex ranges `[a, b]` where a land or rail route crosses a river on a bridge. */
  bridgeSpans?: ReadonlyArray<readonly [number, number]>;
  /** Inclusive vertex ranges `[a, b]` where a land route crosses a wide waterway via ferry. */
  ferrySpans?: ReadonlyArray<readonly [number, number]>;
  lengthMeters?: number;
  fromSettlementId: number;
  toSettlementId: number;
  /** When set, this spur road connects `fromSettlementId` (or the road network) to countryside `RuralSite.id` (`toSettlementId` is `-1`). */
  toRuralSiteId?: number;
  traffic: {
    trade: number;
    administrative: number;
    pilgrimage: number;
    military: number;
  };
  pinned: boolean;
}

/** Whether segment `i` of a route (point i to point i + 1) runs on another stretch's track (`Route.sharedSpans`). */
export function isSharedSegment(route: Pick<Route, 'sharedSpans'>, i: number): boolean {
  for (const [a, b] of route.sharedSpans ?? []) if (i >= Math.min(a, b) && i < Math.max(a, b)) return true;
  return false;
}

export type {
  River,
  RiverChannel,
  RiverChannelKind,
  RiverIslandKind,
  RiverMouthKind,
  RiverWaterPolygon,
  Waterfall,
  WaterfallKind,
} from './river.js';
