import { EARTH_RADIUS_METERS, type GeoBounds } from './geo.js';
import type { Polity, River, Route, Settlement } from './ontology.js';

export const PIN_ELEVATION = 1 << 0;
export const PIN_CLIMATE = 1 << 1;
export const PIN_BIOME = 1 << 2;
export const PIN_POLITY = 1 << 3;

export type LandmassTemplate =
  | 'continent'
  | 'archipelago'
  | 'inland-sea'
  | 'peninsula'
  | 'isthmus';

export interface WorldGenerationParams {
  targetCellCount: number;
  template: LandmassTemplate;
  bounds: GeoBounds;
  polityCount: number;
  settlementCount: number;
  seaLevelOffsetMeters: number;
  rainfallMultiplier: number;
}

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
  return {
    targetCellCount: 12_000,
    template: 'continent',
    polityCount: 8,
    settlementCount: 80,
    seaLevelOffsetMeters: 0,
    rainfallMultiplier: 1.0,
    ...overrides,
    bounds: overrides.bounds
      ? { ...overrides.bounds }
      : { minLon: -10, minLat: 36, maxLon: 18, maxLat: 56 },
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
