import {
  createEmptyWorldCells,
  type MeshGraph,
  type WorldCells,
  type WorldMeta,
  type WorldState,
} from '@fantasy-maps/core';
import { fixtureWorldMeta } from '../../../core/test/fixtures/world-meta.js';

type Entity = Record<string, unknown> & { id: number | string };

/**
 * A hand-built test world: the mesh, cells and entities a test sets, with everything else a world
 * holds left empty or at a neutral default, so it can be handed to the Rust/WASM generator (which
 * reads whole worlds) as well as to TS code.
 */
export interface SyntheticWorld {
  meta?: Partial<WorldMeta> & { worldSeed?: number };
  mesh: Partial<MeshGraph> & { cellCount: number };
  cells?: Partial<WorldCells>;
  cultures?: Entity[];
  namebases?: Entity[];
  religions?: Entity[];
  settlements?: Entity[];
  ruralSites?: Entity[];
  rivers?: Entity[];
  volcanoes?: Entity[];
  waterbodies?: Entity[];
  polities?: Entity[];
  provinces?: Entity[];
  municipalities?: Entity[];
}

function completeMesh(mesh: SyntheticWorld['mesh']): MeshGraph {
  const n = mesh.cellCount;
  const vertexLon = mesh.vertexLon ?? new Float32Array(0);
  return {
    vertexCount: vertexLon.length,
    cellLon: new Float32Array(n),
    cellLat: new Float32Array(n),
    vertexLon,
    vertexLat: new Float32Array(vertexLon.length),
    cellVertexOffsets: new Uint32Array(n + 1),
    cellVertexIds: new Uint32Array(0),
    cellNeighborOffsets: new Uint32Array(n + 1),
    cellNeighborIds: new Uint32Array(0),
    cellBoundaryFlags: new Uint8Array(n),
    ...mesh,
  };
}

const ECONOMY = {
  prosperity: 0.6,
  inequality: 0.3,
  wealthShares: { destitute: 0.1, poor: 0.35, modest: 0.35, affluent: 0.15, elite: 0.05 },
  sectors: { 'crop-farming': 1 },
  production: {},
  demand: {},
  surplusDeficit: {},
  tradeThroughput: 100,
};

/** Neutral defaults for each kind of entity a test may leave partly filled in. */
const DEFAULTS: Record<string, (e: Entity) => Record<string, unknown>> = {
  cultures: () => ({
    primaryLanguageId: 0,
    architecturalStyle: 'medieval-european',
    cultureType: 'generic',
    expansionism: 1,
    colorHex: '#888888',
    originCellId: 0,
    pinned: false,
  }),
  namebases: () => ({ stateSuffixRules: [], regimeTitles: {} }),
  religions: () => ({
    exclusivity: 'exclusive',
    outreach: 'communal',
    originKind: 'original',
    deities: [],
    tenets: [],
    centerSettlementId: 0,
    holySiteSettlementIds: [],
    expansionism: 1,
    colorHex: '#888888',
    isCult: false,
    pinned: false,
  }),
  settlements: (e) => ({
    cellId: 0,
    polityId: 0,
    cultureId: 0,
    religionShares: {},
    languageShares: {},
    citySeed: Number(e.id),
    population: 1000,
    administrativeTier: 'none',
    boundaryPolygon: [],
    physicalForm: { wallTopology: 'unwalled', terrainFeatures: [], waterFeatures: [] },
    economy: ECONOMY,
    institutions: [],
    wards: [],
    realizedGeometry: null,
    pinned: false,
  }),
  ruralSites: (e) => ({
    technique: '',
    regime: 'open-field-strips',
    cultureId: 0,
    style: 'medieval-european',
    nearestSettlementId: 0,
    orientationRad: 0,
    radiusMeters: 200,
    siteSeed: Number(e.id),
    goods: [],
    siteContext: { onRiver: false, onCoast: false, nearRoad: false, slopeGrade: 0, elevationMeters: 0 },
    pinned: false,
  }),
  rivers: () => ({ mouthWaterbodyId: -1, pinned: false }),
  waterbodies: () => ({ surfaceElevationMeters: 0, polygonRings: [] }),
  polities: () => ({
    colorHex: '#888888',
    sovereignty: 'sovereign',
    suzerainPolityId: null,
    regime: 'monarchy',
    capitalSettlementId: 0,
    dominantCultureId: 0,
    officialLanguageIds: [],
    officialReligionIds: [],
    stateReligionId: null,
    pinned: false,
  }),
  provinces: (e) => ({
    seatSettlementId: 0,
    form: 'Province',
    fullName: String(e.name ?? ''),
    colorHex: '#888888',
    tintIndex: 0,
    isCapitalProvince: false,
    pinned: false,
  }),
  municipalities: (e) => ({
    provinceId: 0,
    seatSettlementId: 0,
    form: 'Municipality',
    fullName: String(e.name ?? ''),
    colorHex: '#888888',
    tintIndex: 0,
    pinned: false,
  }),
};

/** `world` completed into a whole `WorldState`. */
export function syntheticWorld(world: SyntheticWorld): WorldState {
  const meta = { ...fixtureWorldMeta(world.meta?.worldSeed ?? 1), ...world.meta } as WorldMeta;
  const entities = Object.fromEntries(
    Object.entries(DEFAULTS).map(([kind, defaults]) => {
      const list = (world as unknown as Record<string, Entity[] | undefined>)[kind] ?? [];
      return [kind, list.map((e) => ({ ...defaults(e), ...e }))];
    }),
  );
  return {
    meta,
    mesh: completeMesh(world.mesh),
    cells: { ...createEmptyWorldCells(world.mesh.cellCount), ...world.cells },
    landmassPolygons: [],
    waterfalls: [],
    tectonicPlates: [],
    tectonicBoundaries: [],
    volcanoes: world.volcanoes ?? [],
    languages: [],
    routes: [],
    ...entities,
  } as unknown as WorldState;
}
