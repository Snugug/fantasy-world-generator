import { createEmptyWorldCells, type MeshGraph, type Route, type Settlement, type WorldState } from '@fantasy-maps/core';

function emptyMesh(): MeshGraph {
  return {
    cellCount: 0,
    vertexCount: 0,
    cellLon: new Float32Array(0),
    cellLat: new Float32Array(0),
    vertexLon: new Float32Array(0),
    vertexLat: new Float32Array(0),
    cellVertexOffsets: new Uint32Array([0]),
    cellVertexIds: new Uint32Array(0),
    cellNeighborOffsets: new Uint32Array([0]),
    cellNeighborIds: new Uint32Array(0),
    cellBoundaryFlags: new Uint8Array(0),
  };
}

/** An unwalled farming town at (`lon`, 40°N) with no wards, institutions or drawn geometry. */
export function plainTown(
  town: { id: number; name: string; citySeed: number; lon: number },
  population: number,
  administrativeTier: Settlement['administrativeTier'],
): Settlement {
  return {
    ...town,
    cellId: town.id,
    lat: 40,
    polityId: 1,
    cultureId: 1,
    administrativeTier,
    population,
    religionShares: {},
    languageShares: {},
    boundaryPolygon: [],
    physicalForm: { terrainFeatures: [], waterFeatures: [], wallTopology: 'unwalled' },
    economy: {
      prosperity: 0.6,
      inequality: 0.3,
      wealthShares: { destitute: 0.1, poor: 0.35, modest: 0.35, affluent: 0.15, elite: 0.05 },
      sectors: { 'crop-farming': 1 },
      production: {},
      demand: {},
      surplusDeficit: {},
      tradeThroughput: 100,
    },
    institutions: [],
    wards: [],
    realizedGeometry: null,
    pinned: false,
  };
}

/** A world with no cells, water or countries: only these towns, rail routes and services. */
export function railOnlyWorld(
  meta: WorldState['meta'],
  settlements: Settlement[],
  routes: Route[],
  railServices: WorldState['railServices'],
): WorldState {
  return {
    meta,
    mesh: emptyMesh(),
    cells: createEmptyWorldCells(0),
    waterbodies: [],
    landmassPolygons: [],
    rivers: [],
    cultures: [],
    languages: [],
    religions: [],
    namebases: [],
    polities: [],
    provinces: [],
    municipalities: [],
    settlements,
    routes,
    railServices,
    tectonicPlates: [],
    tectonicBoundaries: [],
    volcanoes: [],
  };
}
