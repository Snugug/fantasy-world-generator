// `GenerationStage`, `GenerationProgressEvent`, `GenerateWorldOptions`, `generateWorld`, `boundsEqual`, `remapWorldGeometry` and what goes with them.
import { generateBiomes } from '../biomes.js';
import { generateClimateAndHydrology } from '../hydrology.js';
import { buildMesh, projectSheetUvToBounds, rotateSheetUvCw } from '../mesh.js';
import { cloneBuiltInNamebases } from '../namebases.js';
import { generateSettlementsAndPolities } from '../polities.js';
import { forgetLaidGround } from '../rail-lay.js';
import { forgetRailGround } from '../rail.js';
import { polylineLengthMeters } from '../routes.js';
import { remapRuralSites } from '../rural-economy.js';
import { generateRoutesAndEconomies } from '../settlement-ontology.js';
import { forgetGround } from '../terrain-ground.js';
import { generateTopology } from '../topology.js';
import {
  createEmptyWorldCells,
  createWorldMeta,
  type GeoBounds,
  lonLatToMercatorNormalized,
  type WorldGenerationOverrides,
  type WorldState,
} from '@fantasy-maps/core';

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

export function boundsEqual(a: GeoBounds, b: GeoBounds): boolean {
  return (
    a.minLon === b.minLon &&
    a.minLat === b.minLat &&
    a.maxLon === b.maxLon &&
    a.maxLat === b.maxLat
  );
}

export function remapWorldGeometry(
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
