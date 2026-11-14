import {
  EARTH_RADIUS_METERS,
  lonLatToMercatorNormalized,
  mercatorNormalizedToLonLat,
  type GeoBounds,
} from './geo.js';
import type { Polity, River, Route, Settlement } from './ontology.js';

export const PIN_ELEVATION = 1 << 0;
export const PIN_CLIMATE = 1 << 1;
export const PIN_BIOME = 1 << 2;
export const PIN_POLITY = 1 << 3;

export const CANONICAL_LANDMASS_TEMPLATES = [
  'continents',
  'old-world',
  'pangea',
  'archipelago',
  'shattered',
  'fractious',
  'mediterranean',
  'peninsula',
  'isthmus',
  'high-island',
  'low-island',
  'volcano',
  'atoll',
  'taklamakan',
] as const;

export const LANDMASS_TEMPLATES = [
  ...CANONICAL_LANDMASS_TEMPLATES,
  'continent',
  'inland-sea',
] as const;

export type LandmassTemplate = (typeof LANDMASS_TEMPLATES)[number];

export const MAP_ASPECT_IDS = [
  '16:9',
  'a4-landscape',
  '4:3',
  'letter-landscape',
  'letter-portrait',
  'a4-portrait',
] as const;

export type MapAspectId = (typeof MAP_ASPECT_IDS)[number];

export interface MapAspectPreset {
  id: MapAspectId;
  label: string;
  ratio: number; // Mercator width / height
}

export const MAP_ASPECT_PRESETS: readonly MapAspectPreset[] = [
  { id: '16:9', label: '16:9 Widescreen', ratio: 16 / 9 },
  { id: 'a4-landscape', label: 'A4 Landscape', ratio: Math.SQRT2 },
  { id: '4:3', label: '4:3 Classic Atlas', ratio: 4 / 3 },
  { id: 'letter-landscape', label: 'Letter Landscape', ratio: 11 / 8.5 },
  { id: 'letter-portrait', label: 'Letter Portrait', ratio: 8.5 / 11 },
  { id: 'a4-portrait', label: 'A4 Portrait', ratio: 1 / Math.SQRT2 },
] as const;

export function computeBoundsForAspect(
  aspect: MapAspectId | number,
  centerLon: number = 0,
  centerLat: number = 41,
): GeoBounds {
  const ratio =
    typeof aspect === 'number'
      ? Math.max(0.25, Math.min(4.0, aspect))
      : (MAP_ASPECT_PRESETS.find((p) => p.id === aspect)?.ratio ?? 16 / 9);
  const baseMercatorArea = 0.015625; // (1/8)^2 constant Mercator sheet area so cell density stays invariant
  const spanNx = Math.sqrt(baseMercatorArea * ratio);
  const spanNy = Math.sqrt(baseMercatorArea / ratio);
  const [cx, cy] = lonLatToMercatorNormalized(centerLon, centerLat);
  const [minLon, maxLat] = mercatorNormalizedToLonLat(cx - spanNx * 0.5, cy - spanNy * 0.5);
  const [maxLon, minLat] = mercatorNormalizedToLonLat(cx + spanNx * 0.5, cy + spanNy * 0.5);
  return {
    minLon: Math.round(minLon * 1000) / 1000,
    minLat: Math.round(minLat * 1000) / 1000,
    maxLon: Math.round(maxLon * 1000) / 1000,
    maxLat: Math.round(maxLat * 1000) / 1000,
  };
}

export interface WorldGenerationParams {
  targetCellCount: number;
  template: LandmassTemplate;
  aspectPreset?: MapAspectId;
  bounds: GeoBounds;
  polityCount: number;
  settlementCount: number;
  seaLevelOffsetMeters: number;
  rainfallMultiplier: number;
}

export type GenerationParams = WorldGenerationParams;

export interface WorldMeta {
  worldSeed: number;
  generatorVersion: string;
  planetRadiusMeters: number;
  bounds: GeoBounds;
  params: WorldGenerationParams;
}

export interface MeshGraph {
  cellCount: number;
  vertexCount: number;
  cellLon: Float32Array;
  cellLat: Float32Array;
  vertexLon: Float32Array;
  vertexLat: Float32Array;
  cellVertexOffsets: Uint32Array;
  cellVertexIds: Uint32Array;
  cellNeighborOffsets: Uint32Array;
  cellNeighborIds: Uint32Array;
  cellBoundaryFlags: Uint8Array;
}

export interface WorldCells {
  elevationMeters: Float32Array;
  waterbodyId: Int32Array;
  tempMeanC: Float32Array;
  tempSeasonalityC: Float32Array;
  precipMm: Float32Array;
  runoffFlux: Float32Array;
  biomeId: Uint8Array;
  polityId: Uint16Array;
  provinceId: Uint16Array;
  pinnedMask: Uint8Array;
}

export interface Waterbody {
  id: number;
  kind: 'ocean' | 'freshwater-lake' | 'saltwater-lake';
  surfaceElevationMeters: number;
  polygonRings: Array<Array<[number, number]>>;
}

export interface WorldState {
  meta: WorldMeta;
  mesh: MeshGraph;
  cells: WorldCells;
  waterbodies: Waterbody[];
  landmassPolygons: Array<Array<[number, number]>>;
  rivers: River[];
  polities: Polity[];
  settlements: Settlement[];
  routes: Route[];
}

export const GENERATOR_VERSION = '0.1.0';

export function createDefaultGenerationParams(
  overrides: Partial<WorldGenerationParams> = {},
): WorldGenerationParams {
  const aspectPreset = overrides.aspectPreset ?? '16:9';
  return {
    targetCellCount: 25_000,
    template: 'continents',
    aspectPreset,
    polityCount: 8,
    settlementCount: 80,
    seaLevelOffsetMeters: 0,
    rainfallMultiplier: 1.0,
    ...overrides,
    bounds: overrides.bounds
      ? { ...overrides.bounds }
      : computeBoundsForAspect(aspectPreset),
  };
}

export function createWorldMeta(
  worldSeed: number,
  overrides: Partial<WorldGenerationParams> = {},
  planetRadiusMeters: number = EARTH_RADIUS_METERS,
): WorldMeta {
  const params = createDefaultGenerationParams(overrides);
  return {
    worldSeed: worldSeed >>> 0,
    generatorVersion: GENERATOR_VERSION,
    planetRadiusMeters,
    bounds: { ...params.bounds },
    params,
  };
}

export function createEmptyWorldCells(cellCount: number): WorldCells {
  const waterbodyId = new Int32Array(cellCount);
  waterbodyId.fill(-1);
  return {
    elevationMeters: new Float32Array(cellCount),
    waterbodyId,
    tempMeanC: new Float32Array(cellCount),
    tempSeasonalityC: new Float32Array(cellCount),
    precipMm: new Float32Array(cellCount),
    runoffFlux: new Float32Array(cellCount),
    biomeId: new Uint8Array(cellCount),
    polityId: new Uint16Array(cellCount),
    provinceId: new Uint16Array(cellCount),
    pinnedMask: new Uint8Array(cellCount),
  };
}

export function validateSettlementInvariants(settlement: Settlement): string[] {
  const errors: string[] = [];
  if (settlement.population <= 0) {
    errors.push(`Settlement ${settlement.id} has non-positive population`);
  }
  if (settlement.boundaryPolygon.length < 4) {
    errors.push(`Settlement ${settlement.id} boundaryPolygon requires >= 4 points (closed ring)`);
  }
  const shares = Object.values(settlement.economy.wealthShares);
  const sum = shares.reduce((acc, v) => acc + v, 0);
  if (!(Math.abs(sum - 1.0) <= 1e-3)) {
    errors.push(`Settlement ${settlement.id} wealthShares sum to ${sum}, expected 1.0`);
  }
  const instIds = new Set(settlement.institutions.map((i) => i.id));
  const wardIds = new Set(settlement.wards.map((w) => w.id));
  for (const inst of settlement.institutions) {
    if (inst.anchoredWardId && !wardIds.has(inst.anchoredWardId)) {
      errors.push(`Institution ${inst.id} references unknown ward ${inst.anchoredWardId}`);
    }
  }
  for (const ward of settlement.wards) {
    for (const id of ward.institutionIds) {
      if (!instIds.has(id)) {
        errors.push(`Ward ${ward.id} references unknown institution ${id}`);
      }
    }
  }
  return errors;
}
