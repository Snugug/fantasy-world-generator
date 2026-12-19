// `HitWardDetails`, `HitLandmarkDetails`, `HitBuildingDetails`, `HitTestResult`, `IndexedEntity`, `pointToSegmentDistSq` and what goes with them.
import {
  type Biome,
  CITY_METER_SCALE,
  type CityBuildingKind,
  type CityGroundKind,
  type Culture,
  type InstitutionKind,
  type InstitutionScale,
  type Language,
  type Municipality,
  type Polity,
  type Province,
  type RailServiceKind,
  type RailServicePattern,
  type RealizedSettlementGeometry,
  type Religion,
  type River,
  type RiverMouthKind,
  type Route,
  type RuralLandUseKind,
  type RuralSite,
  type SeismicHazardLevel,
  type Settlement,
  type TradeGood,
  type UrbanDensity,
  type Volcano,
  type WardCultureTag,
  type WardLandUse,
  type Waterfall,
  type WealthStratum,
} from '@fantasy-maps/core';
import { StaticBBoxIndex } from './bbox-index.js';

export interface HitWardDetails {
  id: string;
  name: string;
  landUse: WardLandUse;
  wealth: WealthStratum;
  density: UrbanDensity;
  cultureTag?: WardCultureTag;
  cultureId?: number;
}

export interface HitLandmarkDetails {
  institutionId: string;
  kind: InstitutionKind;
  localizedLabel: string;
  scale: InstitutionScale;
  ruined?: boolean;
}

export interface HitBuildingDetails {
  id: number;
  kind: CityBuildingKind;
  wardId: string;
  heightClass: 1 | 2 | 3;
}

export interface HitRailServiceSummary {
  id: number;
  kind: RailServiceKind;
  pattern: RailServicePattern;
  colorHex: string;
  trainsPerDay: number;
  stationIds: number[];
  stationNames: string[];
  totalDistanceKm: number;
}

export interface HitRiverMeta {
  lengthKm: number;
  approxWidthM: number;
  mouthKind: 'ocean' | 'freshwater-lake' | 'saltwater-lake' | 'confluence';
  mouthForm?: RiverMouthKind;
  confluenceRiverName?: string;
  tributaryCount: number;
  channelCount?: number;
  settlementIds: number[];
}

export interface HitTestResult {
  lon: number;
  lat: number;
  cellId: number;
  elevationMeters: number;
  tempMeanC: number;
  precipMm: number;
  biome: Biome;
  waterbodyKind?: 'ocean' | 'freshwater-lake' | 'saltwater-lake';
  waterbodyId?: number;
  polity: Polity | null;
  province: Province | null;
  municipality: Municipality | null;
  culture: Culture | null;
  /** Ordered living cultures present at this place (settlements and open ground). */
  cultures: Array<{ culture: Culture; share: number }>;
  /** Contiguous precursor or conquered former culture on this cell (when present). */
  substrateCulture: { culture: Culture; strength: number } | null;
  religion: Religion | null;
  secondaryReligion: { religion: Religion; share: number } | null;
  /** Ordered faiths present at this place (unbounded breakdown for both settlements and open ground). */
  religions: Array<{ religion: Religion; share: number }>;
  /** Ordered spoken languages present at this place (settlements and open ground). */
  languages: Array<{ language: Language; share: number }>;
  settlement: Settlement | null;
  ward: HitWardDetails | null;
  landmark: HitLandmarkDetails | null;
  building: HitBuildingDetails | null;
  river: River | null;
  riverMeta?: HitRiverMeta;
  waterfall: Waterfall | null;
  route: Route | null;
  volcano: Volcano | null;
  ruralLandUse: RuralLandUseKind;
  ruralSite: RuralSite | null;
  periUrbanKind: CityGroundKind | null;
  periUrbanLabel: string | null;
  periUrbanForm: string | null;
  periUrbanGood: TradeGood | null;
  seismicHazard: number;
  seismicHazardLevel: SeismicHazardLevel;
  tectonicPlateName: string | null;
  /** For a railway: what the train services over it carry (passengers, goods), each kind once. */
  routeServiceKinds?: RailServiceKind[];
  /** For a railway: whether an express (`pattern: 'express'`) runs over it. */
  routeHasExpress?: boolean;
  /** For a railway: ordered services running over this stretch with palette colors matching tiles. */
  railServices?: HitRailServiceSummary[];
}

export interface IndexedEntity<T> {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  entity: T;
}

export function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return (px - ax) ** 2 + (py - ay) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return (px - cx) ** 2 + (py - cy) ** 2;
}

export function pointInRing(px: number, py: number, ring: ReadonlyArray<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInFlatRing(px: number, py: number, flat: Float32Array): boolean {
  const n = flat.length >> 1;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = flat[i * 2]!;
    const yi = flat[i * 2 + 1]!;
    const xj = flat[j * 2]!;
    const yj = flat[j * 2 + 1]!;
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInPolygonRings(
  px: number,
  py: number,
  rings: ReadonlyArray<ReadonlyArray<[number, number]>>,
): boolean {
  if (rings.length === 0 || !pointInRing(px, py, rings[0]!)) return false;
  for (let h = 1; h < rings.length; h++) {
    if (pointInRing(px, py, rings[h]!)) return false;
  }
  return true;
}

const buildingBboxCache = new WeakMap<RealizedSettlementGeometry, Float32Array>();

export function getBuildingBboxes(geom: RealizedSettlementGeometry): Float32Array {
  let cached = buildingBboxCache.get(geom);
  if (cached) return cached;
  const bldgs = geom.buildings;
  const out = new Float32Array(bldgs.length * 4);
  const invScale = 1 / CITY_METER_SCALE;
  for (let i = 0; i < bldgs.length; i++) {
    const coords = bldgs[i]!.ring;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let k = 0; k + 1 < coords.length; k += 2) {
      const x = coords[k]! * invScale;
      const y = coords[k + 1]! * invScale;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    const base = i * 4;
    out[base] = minX;
    out[base + 1] = minY;
    out[base + 2] = maxX;
    out[base + 3] = maxY;
  }
  buildingBboxCache.set(geom, out);
  return out;
}

export function buildPolygonTree(
  polygons: ReadonlyArray<ReadonlyArray<ReadonlyArray<[number, number]>>>,
): StaticBBoxIndex<IndexedEntity<ReadonlyArray<ReadonlyArray<[number, number]>>>> {
  const tree = new StaticBBoxIndex<IndexedEntity<ReadonlyArray<ReadonlyArray<[number, number]>>>>();
  const items: Array<IndexedEntity<ReadonlyArray<ReadonlyArray<[number, number]>>>> = [];
  for (const polyRings of polygons) {
    const outer = polyRings[0];
    if (!outer || outer.length < 3) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of outer) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    items.push({ minX, minY, maxX, maxY, entity: polyRings });
  }
  tree.load(items);
  return tree;
}
