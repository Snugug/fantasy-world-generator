import {
  createEmptyWorldCells,
  createWorldMeta,
  type WorldGenerationParams,
  type WorldState,
} from '@fantasy-maps/core';
import { generateBiomes } from './biomes.js';
import { generateClimateAndHydrology } from './hydrology.js';
import { buildMesh } from './mesh.js';
import { generateSettlementsAndPolities } from './polities.js';
import { generateRoutesAndEconomies } from './settlement-ontology.js';
import { generateTopology } from './topology.js';

export * from './noise.js';
export * from './spline.js';
export * from './mesh.js';
export * from './topology.js';
export * from './climate.js';
export * from './hydrology.js';
export * from './biomes.js';
export * from './polities.js';
export * from './routes.js';
export * from './settlement-ontology.js';

export function generateWorld(
  options: Partial<WorldGenerationParams> & { worldSeed: number },
): WorldState {
  const { worldSeed, ...paramOverrides } = options;
  const meta = createWorldMeta(worldSeed, paramOverrides);
  const mesh = buildMesh(meta);
  const state: WorldState = {
    meta,
    mesh,
    cells: createEmptyWorldCells(mesh.cellCount),
    waterbodies: [],
    landmassPolygons: [],
    rivers: [],
    polities: [],
    settlements: [],
    routes: [],
  };

  generateTopology(state);
  generateClimateAndHydrology(state);
  generateBiomes(state);
  generateSettlementsAndPolities(state);
  generateRoutesAndEconomies(state);
  return state;
}
