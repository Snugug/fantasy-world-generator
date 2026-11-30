import {
  computeWorldBounds,
  createEmptyWorldCells,
  createWorldMeta,
  decomposeAspectId,
  DEFAULT_MAP_WIDTH_KM,
  lonLatToMercatorNormalized,
  MAX_MAP_WIDTH_KM,
  MIN_MAP_WIDTH_KM,
  resolveAspectId,
  type ClimateBandId,
  type GeoBounds,
  type MapOrientation,
  type WorldGenerationOverrides,
  type WorldGenerationParams,
  type WorldState,
} from '@fantasy-maps/core';
import { generateBiomes } from './biomes.js';
import { generateClimate } from './climate.js';
import { generateClimateAndHydrology } from './hydrology.js';
import { buildMesh, projectSheetUvToBounds, rotateSheetUvCw } from './mesh.js';
import { cloneBuiltInNamebases } from './namebases.js';
import { generateSettlementsAndPolities } from './polities.js';
import { generateRuralEconomy, remapRuralSites } from './rural-economy.js';
import { polylineLengthMeters } from './routes.js';
import { forgetRailGround } from './rail.js';
import { forgetLaidGround } from './rail-lay.js';
import { generateRoutesAndEconomies } from './settlement-ontology.js';
import { forgetGround } from './terrain-ground.js';
import { generateTopology } from './topology.js';

export * from './noise.js';
export * from './spline.js';
export * from './mesh.js';
export * from './topology.js';
export * from './tectonics.js';
export * from './climate.js';
export * from './hydrology.js';
export * from './biomes.js';
export * from './namebases.js';
export * from './naming.js';
export * from './architectural-styles.js';
export * from './cultures.js';
export * from './languages.js';
export * from './polities.js';
export * from './subdivisions.js';
export * from './religions.js';
export * from './rural-economy.js';
export * from './rural-site-geometry.js';
export * from './rail.js';
export * from './routes.js';
export * from './settlement-ontology.js';
export * from './city/index.js';
export * from './world-stages.js';
export { railMainLineServiceIds, railStretchCapacities, type RailStretchCapacity } from './rail-capacity.js';

export type GenerationStage =
  | 'mesh'
  | 'topology'
  | 'climate-hydrology'
  | 'biomes'
  | 'settlements-polities'
  | 'routes-economies';

export const GENERATION_STAGES: readonly GenerationStage[] = [
  'mesh',
  'topology',
  'climate-hydrology',
  'biomes',
  'settlements-polities',
  'routes-economies',
];

export interface GenerationProgressEvent {
  stage: GenerationStage;
  index: number;
  total: number;
  phase: 'start' | 'end';
}

export interface GenerateWorldOptions {
  onProgress?: (e: GenerationProgressEvent) => void;
  /**
   * Stop once roads and sea lanes are built, before rail, airships and teleportation: the world can
   * be shown, and `completeTransportNetworks` adds the rest (giving the same world as one go).
   */
  stopBeforeTransport?: boolean;
}

export function generateWorld(
  options: WorldGenerationOverrides & { worldSeed: number },
  hooks?: GenerateWorldOptions,
): WorldState {
  const { worldSeed, ...paramOverrides } = options;
  const total = GENERATION_STAGES.length;
  const stage = <T>(name: GenerationStage, run: () => T): T => {
    const index = GENERATION_STAGES.indexOf(name);
    hooks?.onProgress?.({ stage: name, index, total, phase: 'start' });
    const result = run();
    hooks?.onProgress?.({ stage: name, index, total, phase: 'end' });
    return result;
  };
  const meta = createWorldMeta(worldSeed, paramOverrides);
  const mesh = stage('mesh', () => buildMesh(meta));
  const state: WorldState = {
    meta,
    mesh,
    cells: createEmptyWorldCells(mesh.cellCount),
    waterbodies: [],
    landmassPolygons: [],
    rivers: [],
    architecturalSpheres: [],
    tectonicPlates: [],
    tectonicBoundaries: [],
    volcanoes: [],
    cultures: [],
    languages: [],
    religions: [],
    namebases: cloneBuiltInNamebases(),
    polities: [],
    provinces: [],
    municipalities: [],
    settlements: [],
    routes: [],
    ruralSites: [],
  };

  stage('topology', () => generateTopology(state));
  stage('climate-hydrology', () => generateClimateAndHydrology(state));
  stage('biomes', () => generateBiomes(state));
  stage('settlements-polities', () => generateSettlementsAndPolities(state));
  stage('routes-economies', () => generateRoutesAndEconomies(state, { transport: !hooks?.stopBeforeTransport }));
  return state;
}

function boundsEqual(a: GeoBounds, b: GeoBounds): boolean {
  return (
    a.minLon === b.minLon &&
    a.minLat === b.minLat &&
    a.maxLon === b.maxLon &&
    a.maxLat === b.maxLat
  );
}

function remapWorldGeometry(
  state: WorldState,
  oldBounds: GeoBounds,
  newBounds: GeoBounds,
  quarterTurnsCw: 0 | 1 | 2 | 3,
): void {
  const [oldNxMin, oldNySouth] = lonLatToMercatorNormalized(oldBounds.minLon, oldBounds.minLat);
  const [oldNxMax, oldNyNorth] = lonLatToMercatorNormalized(oldBounds.maxLon, oldBounds.maxLat);
  const oldSpanNx = oldNxMax - oldNxMin;
  const oldSpanNy = oldNyNorth - oldNySouth;

  const [newNxMin, newNySouth] = lonLatToMercatorNormalized(newBounds.minLon, newBounds.minLat);
  const [newNxMax, newNyNorth] = lonLatToMercatorNormalized(newBounds.maxLon, newBounds.maxLat);
  const newSpanNx = newNxMax - newNxMin;
  const newSpanNy = newNyNorth - newNySouth;

  const oldEpsLon = Math.abs(oldBounds.maxLon - oldBounds.minLon) * 1e-5;
  const oldEpsLat = Math.abs(oldBounds.maxLat - oldBounds.minLat) * 1e-5;

  const remapPoint = (lon: number, lat: number): [number, number] => {
    const [nx, ny] = lonLatToMercatorNormalized(lon, lat);
    let su = Math.abs(oldSpanNx) > 1e-12 ? (nx - oldNxMin) / oldSpanNx : 0.5;
    let sv = Math.abs(oldSpanNy) > 1e-12 ? (ny - oldNySouth) / oldSpanNy : 0.5;

    if (Math.abs(lon - oldBounds.minLon) <= oldEpsLon) su = 0;
    else if (Math.abs(lon - oldBounds.maxLon) <= oldEpsLon) su = 1;
    if (Math.abs(lat - oldBounds.minLat) <= oldEpsLat) sv = 0;
    else if (Math.abs(lat - oldBounds.maxLat) <= oldEpsLat) sv = 1;

    const [su2, sv2] = rotateSheetUvCw(su, sv, quarterTurnsCw);
    return projectSheetUvToBounds(
      su2,
      sv2,
      newBounds,
      newNxMin,
      newNySouth,
      newSpanNx,
      newSpanNy,
    );
  };

  const { mesh } = state;
  for (let c = 0; c < mesh.cellCount; c++) {
    const [lon, lat] = remapPoint(mesh.cellLon[c]!, mesh.cellLat[c]!);
    mesh.cellLon[c] = lon;
    mesh.cellLat[c] = lat;
  }

  for (let v = 0; v < mesh.vertexCount; v++) {
    const [lon, lat] = remapPoint(mesh.vertexLon[v]!, mesh.vertexLat[v]!);
    mesh.vertexLon[v] = lon;
    mesh.vertexLat[v] = lat;
  }

  for (const ring of state.landmassPolygons) {
    for (let i = 0; i < ring.length; i++) {
      const pt = ring[i]!;
      const [lon, lat] = remapPoint(pt[0], pt[1]);
      pt[0] = lon;
      pt[1] = lat;
    }
  }

  for (const wb of state.waterbodies) {
    for (const ring of wb.polygonRings) {
      for (let i = 0; i < ring.length; i++) {
        const pt = ring[i]!;
        const [lon, lat] = remapPoint(pt[0], pt[1]);
        pt[0] = lon;
        pt[1] = lat;
      }
    }
  }

  for (const river of state.rivers) {
    const coords = river.coordinates;
    for (let i = 0; i < coords.length - 1; i += 2) {
      const [lon, lat] = remapPoint(coords[i]!, coords[i + 1]!);
      coords[i] = lon;
      coords[i + 1] = lat;
    }
  }

  for (const boundary of state.tectonicBoundaries) {
    const coords = boundary.coordinates;
    for (let i = 0; i < coords.length - 1; i += 2) {
      const [lon, lat] = remapPoint(coords[i]!, coords[i + 1]!);
      coords[i] = lon;
      coords[i + 1] = lat;
    }
  }

  for (const volcano of state.volcanoes) {
    const [vLon, vLat] = remapPoint(volcano.lon, volcano.lat);
    volcano.lon = vLon;
    volcano.lat = vLat;
  }

  if (quarterTurnsCw !== 0) {
    for (const plate of state.tectonicPlates) {
      let vx = plate.velocityX;
      let vy = plate.velocityY;
      for (let t = 0; t < quarterTurnsCw; t++) {
        const nextVx = vy;
        const nextVy = -vx;
        vx = nextVx;
        vy = nextVy;
      }
      plate.velocityX = vx;
      plate.velocityY = vy;
    }
  }

  for (const s of state.settlements) {
    const [sLon, sLat] = remapPoint(s.lon, s.lat);
    s.lon = sLon;
    s.lat = sLat;
    if (!s.pinned) s.realizedGeometry = null;
    for (let i = 0; i < s.boundaryPolygon.length; i++) {
      const pt = s.boundaryPolygon[i]!;
      const [lon, lat] = remapPoint(pt[0], pt[1]);
      pt[0] = lon;
      pt[1] = lat;
    }
  }

  const radius = state.meta.planetRadiusMeters;
  for (const route of state.routes) {
    const coords = route.coordinates;
    for (let i = 0; i < coords.length - 1; i += 2) {
      const [lon, lat] = remapPoint(coords[i]!, coords[i + 1]!);
      coords[i] = lon;
      coords[i + 1] = lat;
    }
    route.lengthMeters = polylineLengthMeters(coords, radius);
  }
  remapRuralSites(state, remapPoint, quarterTurnsCw);
  // What was measured on the ground where the cells stood is no longer true of them: without this,
  // the roads and rail planned after a resize read the ground of the map before it, and a world
  // handed between workers or read back from the world cache (which keeps none of it) came out
  // different from the same world edited where it was made.
  forgetGround(state);
  forgetRailGround(state);
  forgetLaidGround(state);
}

/**
 * Non-destructively rescales `state` to a new physical `mapWidthKm`, remapping all geometry
 * into the new Mercator bounds and recomputing route lengths while preserving 100% of
 * elevations, landmasses, biomes, polities, settlements, rivers, and routes.
 */
export function rescaleWorldState(state: WorldState, mapWidthKm: number): WorldState {
  const oldBounds: GeoBounds = { ...state.meta.bounds };
  const prevWidthKm = state.meta.params.mapWidthKm ?? DEFAULT_MAP_WIDTH_KM;
  const clampedWidthKm = Math.max(MIN_MAP_WIDTH_KM, Math.min(MAX_MAP_WIDTH_KM, mapWidthKm));
  const formatId =
    state.meta.params.formatId ??
    decomposeAspectId(state.meta.params.aspectPreset ?? '16:9').format;
  const orientation =
    state.meta.params.orientation ??
    decomposeAspectId(state.meta.params.aspectPreset ?? '16:9').orientation;
  const aspectPreset =
    state.meta.params.aspectPreset ?? resolveAspectId(formatId, orientation);
  const climateBand = state.meta.params.climateBand ?? 'temperate';

  const newBounds = computeWorldBounds({
    aspect: aspectPreset,
    mapWidthKm: clampedWidthKm,
    climateBand,
    planetRadiusMeters: state.meta.planetRadiusMeters,
  });

  state.meta.params.mapWidthKm = clampedWidthKm;
  state.meta.params.aspectPreset = aspectPreset;
  state.meta.params.bounds = { ...newBounds };
  state.meta.bounds = { ...newBounds };

  if (!boundsEqual(oldBounds, newBounds)) {
    remapWorldGeometry(state, oldBounds, newBounds, 0);
  } else {
    for (const route of state.routes) {
      route.lengthMeters = polylineLengthMeters(route.coordinates, state.meta.planetRadiusMeters);
    }
  }

  if (state.meta.params.settlementCount === 'auto' && Math.abs(clampedWidthKm - prevWidthKm) >= 1) {
    generateSettlementsAndPolities(state);
    generateRoutesAndEconomies(state);
  }
  return state;
}

/**
 * Non-destructively updates `climateBand` and/or `temperatureOffsetC`, remapping all geometry
 * to the new latitude band's Mercator box and recomputing ONLY climate and Whittaker biomes
 * while preserving 100% of landmass shapes, elevations, lakes, rivers, polities, settlements, and routes.
 */
export function recomputeWorldClimate(
  state: WorldState,
  updates: { climateBand?: ClimateBandId; temperatureOffsetC?: number },
): WorldState {
  const oldBounds: GeoBounds = { ...state.meta.bounds };
  if (updates.climateBand !== undefined) {
    state.meta.params.climateBand = updates.climateBand;
  }
  if (updates.temperatureOffsetC !== undefined) {
    state.meta.params.temperatureOffsetC = updates.temperatureOffsetC;
  }

  const formatId =
    state.meta.params.formatId ??
    decomposeAspectId(state.meta.params.aspectPreset ?? '16:9').format;
  const orientation =
    state.meta.params.orientation ??
    decomposeAspectId(state.meta.params.aspectPreset ?? '16:9').orientation;
  const aspectPreset =
    state.meta.params.aspectPreset ?? resolveAspectId(formatId, orientation);
  const mapWidthKm = state.meta.params.mapWidthKm ?? DEFAULT_MAP_WIDTH_KM;
  const climateBand = state.meta.params.climateBand ?? 'temperate';

  const newBounds = computeWorldBounds({
    aspect: aspectPreset,
    mapWidthKm,
    climateBand,
    planetRadiusMeters: state.meta.planetRadiusMeters,
  });

  state.meta.params.aspectPreset = aspectPreset;
  state.meta.params.bounds = { ...newBounds };
  state.meta.bounds = { ...newBounds };

  if (!boundsEqual(oldBounds, newBounds)) {
    remapWorldGeometry(state, oldBounds, newBounds, 0);
  } else {
    for (const route of state.routes) {
      if (route.lengthMeters === undefined) {
        route.lengthMeters = polylineLengthMeters(route.coordinates, state.meta.planetRadiusMeters);
      }
    }
  }

  generateClimate(state);
  generateBiomes(state);
  generateRuralEconomy(state);
  return state;
}

/**
 * Non-destructively rotates `state` by `quarterTurnsCw` 90° clockwise turns in Mercator sheet space,
 * flipping `orientation` and `aspectPreset` between landscape and portrait as needed while leaving
 * elevations, waterbodies, biomes, climate, polities, settlements, rivers, and routes intact.
 */
export function rotateWorldState(
  state: WorldState,
  quarterTurnsCw: 1 | 2 | 3 = 1,
): WorldState {
  const oldBounds: GeoBounds = { ...state.meta.bounds };
  const prevRot =
    state.meta.params.rotationQuarterTurns ??
    (state.meta.params.orientation === 'portrait' ? 1 : 0);
  const turns = (((quarterTurnsCw % 4) + 4) % 4) as 0 | 1 | 2 | 3;
  const rot = ((prevRot + turns) % 4) as 0 | 1 | 2 | 3;

  const formatId =
    state.meta.params.formatId ??
    decomposeAspectId(state.meta.params.aspectPreset ?? '16:9').format;
  const orientation: MapOrientation = rot % 2 === 1 ? 'portrait' : 'landscape';
  const aspectPreset = resolveAspectId(formatId, orientation);
  const mapWidthKm = state.meta.params.mapWidthKm ?? DEFAULT_MAP_WIDTH_KM;
  const climateBand = state.meta.params.climateBand ?? 'temperate';

  const newBounds = computeWorldBounds({
    aspect: aspectPreset,
    mapWidthKm,
    climateBand,
    planetRadiusMeters: state.meta.planetRadiusMeters,
  });

  state.meta.params.formatId = formatId;
  state.meta.params.rotationQuarterTurns = rot;
  state.meta.params.orientation = orientation;
  state.meta.params.aspectPreset = aspectPreset;
  state.meta.params.bounds = { ...newBounds };
  state.meta.bounds = { ...newBounds };

  remapWorldGeometry(state, oldBounds, newBounds, turns);
  return state;
}
