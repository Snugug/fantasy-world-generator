/**
 * World summaries computed by the Rust/WASM generator on the resident `WorldHandle`: natural
 * landmarks, polity and territory geography, interior label anchors and town accessibility
 * details. Each call returns the decoded result; nothing is computed here.
 */
import type {
  Biome,
  GeoBounds,
  InstitutionKind,
  InstitutionScale,
  RealizedSettlementGeometry,
  Settlement,
  WardLandUse,
  WorldState,
} from '@fantasy-maps/core';
import { decodeJsb, encodeJsb } from './jsb.js';
import { handleOf } from './tile-accel.js';

export interface PolityGeoSummary {
  anchorLon: number;
  anchorLat: number;
  bounds: GeoBounds;
}

export type NaturalLandmarkKind = 'lake' | 'peak' | 'forest';

export interface NaturalLandmarkSummary {
  id: string;
  kind: NaturalLandmarkKind;
  name: string;
  lon: number;
  lat: number;
  cellId: number;
  elevationMeters?: number;
  waterbodyId?: number;
  waterbodyKind?: 'freshwater-lake' | 'saltwater-lake';
  sacredReligionId?: number;
  /** All religions that specifically venerate this landmark as a sacred natural site. */
  sacredReligionIds?: number[];
  polityId: number;
  /** All positive polity IDs meaningfully overlapping this area landmark (ordered by cell share descending). */
  polityIds?: number[];
  provinceId: number;
  municipalityId: number;
  prominence: number;
  /** Approximate surface area in square kilometers for area features (lakes, forests). */
  areaKm2?: number;
  /** Flattened closed boundary rings `[lon0, lat0, ...]` for area features (lakes, forests). */
  outlines?: number[][];
  /** Geographic bounding box enclosing all rings of this area feature. */
  bounds?: GeoBounds;
}

export interface NaturalLandmarksBundle {
  naturalLandmarks: NaturalLandmarkSummary[];
  lakeNames: Record<number, string>;
  lakeOutlines: Record<number, number[][]>;
  volcanoSacredReligionIds: Record<number, number[]>;
}

export interface TerritoryGeographySummary {
  anchorLon: number;
  anchorLat: number;
  bounds: GeoBounds;
  biomes: Array<{ biome: Biome; share: number }>;
  minElevM: number;
  maxElevM: number;
  minTempC: number;
  maxTempC: number;
  meanPrecipMm: number;
  peakSeismicHazard: number;
  /** Cell-level fallback shares when a territory has zero settlements. */
  cellReligions: Array<{ id: number; share: number }>;
  cellLanguages: Array<{ id: number; share: number }>;
  cellCultures: Array<{ id: number; share: number }>;
  /** Volcano IDs located within this territory's land cells. */
  volcanoIds?: number[];
  /** Natural landmark IDs (lakes, peaks, forests) located within this territory. */
  naturalLandmarkIds?: string[];
}

export interface CityA11yWard {
  id: string;
  name: string;
  landUse: WardLandUse;
  lon: number;
  lat: number;
  /** The ward's boundary as drawn on the map: lon, lat pairs round the ring. */
  outline: number[];
}

export interface CityA11yLandmark {
  institutionId: string;
  localizedLabel: string;
  kind: InstitutionKind;
  scale: InstitutionScale;
  lon: number;
  lat: number;
}

/** Named lakes, peaks and forest tracts, lake names and outlines, and sacred volcanoes. */
export function extractNaturalLandmarks(state: WorldState): NaturalLandmarksBundle {
  return decodeJsb(handleOf(state).natural_landmarks_jsb()) as NaturalLandmarksBundle;
}

/** Each polity's land bounds and label anchor. */
export function computePolityGeoSummaries(state: WorldState): Record<number, PolityGeoSummary> {
  return decodeJsb(handleOf(state).polity_geo_jsb()) as Record<number, PolityGeoSummary>;
}

/** Geography of every polity (`polity:<id>`), province (`province:<id>`) and municipality (`municipality:<id>`). */
export function computeTerritoryGeographySummaries(state: WorldState): Record<string, TerritoryGeographySummary> {
  return decodeJsb(handleOf(state).territory_geography_jsb()) as Record<string, TerritoryGeographySummary>;
}

function anchorMap(flat: Float64Array): Map<number, [number, number]> {
  const out = new Map<number, [number, number]>();
  for (let i = 0; i + 2 < flat.length; i += 3) out.set(flat[i]!, [flat[i + 1]!, flat[i + 2]!]);
  return out;
}

/** The interior country-label anchor `[lon, lat]` of each polity with land. */
export function polityLabelAnchorsWasm(state: WorldState): Map<number, [number, number]> {
  return anchorMap(handleOf(state).polity_label_anchors());
}

/** The interior label anchor of each province, clear of its realm label and towns. */
export function provinceLabelAnchorsWasm(state: WorldState): Map<number, [number, number]> {
  return anchorMap(handleOf(state).province_label_anchors());
}

/** The interior label anchor of each municipality, clear of its towns. */
export function municipalityLabelAnchorsWasm(state: WorldState): Map<number, [number, number]> {
  return anchorMap(handleOf(state).municipality_label_anchors());
}

/** The Rust/WASM label anchors, for `setLabelAnchorAccelerator` (`@fantasy-maps/tiles`). */
export const labelAnchorsWasm = {
  polities: polityLabelAnchorsWasm,
  provinces: provinceLabelAnchorsWasm,
  municipalities: municipalityLabelAnchorsWasm,
} as const;

/** Street-level ward and landmark positions of `settlement` (a town of `state`) from its geometry. */
export function extractCityA11yDetails(
  state: WorldState,
  settlement: Settlement,
  geom: Pick<RealizedSettlementGeometry, 'wards' | 'landmarks'>,
): { wards: CityA11yWard[]; landmarks: CityA11yLandmark[] } {
  const index = state.settlements.indexOf(settlement);
  if (index < 0) throw new Error(`extractCityA11yDetails: settlement ${settlement.id} is not in this world`);
  const bytes = handleOf(state).city_a11y_jsb(index, encodeJsb([geom.wards, geom.landmarks]));
  return decodeJsb(bytes) as { wards: CityA11yWard[]; landmarks: CityA11yLandmark[] };
}
