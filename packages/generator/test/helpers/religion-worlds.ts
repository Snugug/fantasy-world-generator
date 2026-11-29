import { createEmptyWorldCells, createWorldMeta, type WorldState } from '@fantasy-maps/core';
import {
  buildMesh,
  cloneBuiltInNamebases,
  generateBiomes,
  generateClimateAndHydrology,
  generateRoutes,
  generateSettlementsAndPolities,
  generateTopology,
} from '../../src/index.js';

/** Builds a fast pre-religion world (small mesh) to test full generateReligions behavior cheaply. */
export function makeMacroPreReligionWorld(seed: number, targetCellCount = 4_000): WorldState {
  const meta = createWorldMeta(seed, { targetCellCount, transportTech: { rail: false, airship: false, teleportation: false } });
  const mesh = buildMesh(meta);
  const state: WorldState = {
    meta,
    mesh,
    cells: createEmptyWorldCells(mesh.cellCount),
    waterbodies: [],
    landmassPolygons: [],
    rivers: [],
    cultures: [],
    languages: [],
    religions: [],
    namebases: cloneBuiltInNamebases(),
    polities: [],
    provinces: [],
    municipalities: [],
    settlements: [],
    routes: [],
    tectonicPlates: [],
    tectonicBoundaries: [],
    volcanoes: [],
  };
  generateTopology(state);
  generateClimateAndHydrology(state);
  generateBiomes(state);
  generateSettlementsAndPolities(state);
  generateRoutes(state, { transport: false });
  return state;
}
