// `createEmptyWorldCells`, `createEmptyWorldState`.
import type { MeshGraph, WorldCells, WorldMeta, WorldState } from './create-default-generation-params.js';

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
    municipalityId: new Uint16Array(cellCount),
    cultureId: new Uint16Array(cellCount),
    cultureShareOffsets: new Uint32Array(cellCount + 1),
    cultureShareIds: new Uint16Array(0),
    cultureShareWeights: new Uint8Array(0),
    substrateCultureId: new Uint16Array(cellCount),
    substrateStrength: new Uint8Array(cellCount),
    religionId: new Uint16Array(cellCount),
    religionShareOffsets: new Uint32Array(cellCount + 1),
    religionShareIds: new Uint16Array(0),
    religionShareWeights: new Uint8Array(0),
    plateId: new Uint8Array(cellCount),
    crustType: new Uint8Array(cellCount),
    seismicHazard: new Uint8Array(cellCount),
    languageId: new Uint16Array(cellCount),
    languageShareOffsets: new Uint32Array(cellCount + 1),
    languageShareIds: new Uint16Array(0),
    languageShareWeights: new Uint8Array(0),
    ruralLandUse: new Uint8Array(cellCount),
    pinnedMask: new Uint16Array(cellCount),
  };
}

export function createEmptyWorldState(meta: WorldMeta, mesh: MeshGraph): WorldState {
  return {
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
    namebases: [],
    polities: [],
    provinces: [],
    municipalities: [],
    settlements: [],
    routes: [],
    ruralSites: [],
    ruralRoutes: [],
  };
}
