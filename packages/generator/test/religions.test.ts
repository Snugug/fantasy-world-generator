import { describe, expect, it } from 'vitest';
import {
  BIOMES,
  PIN_RELIGION,
  RELIGION_FORMS,
  RELIGION_PALETTE,
  createEmptyWorldCells,
  createWorldMeta,
  validateSettlementInvariants,
  type Biome,
  type Culture,
  type MeshGraph,
  type Polity,
  type Religion,
  type Route,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import {
  cloneBuiltInNamebases,
  computePilgrimageTraffic,
  deriveReligionEcology,
  ecologicalCompatibility,
  generateReligions,
  recomputeReligions,
} from '../src/index.js';
import { pickPaletteColor } from '../src/religions/ecological-compatibility.js';
import { makeMacroPreReligionWorld } from './helpers/religion-worlds.js';
import { railWorld } from './helpers/rail-worlds.js';

function biomeIdx(name: Biome): number {
  return BIOMES.indexOf(name);
}

/** Builds a small deterministic synthetic WorldState for testing each paradigm's mechanics directly. */
function makeSyntheticWorld(opts: {
  settlements: Array<{
    id: number;
    name: string;
    lon: number;
    lat: number;
    polityId: number;
    cultureId: number;
    population: number;
    tier?: Settlement['administrativeTier'];
    biome?: Biome;
    elevation?: number;
    harbor?: boolean;
    pinned?: boolean;
    religionShares?: Record<number, number>;
    island?: boolean;
  }>;
  polities: Array<{
    id: number;
    name: string;
    regime: Polity['regime'];
    capitalId: number;
    dominantCultureId: number;
    stateReligionId?: number | null;
    pinned?: boolean;
  }>;
  cultures: Array<{ id: number; name: string; namebaseId?: string }>;
  routes: Array<{
    id: number;
    from: number;
    to: number;
    medium: Route['medium'];
    surface?: Route['surface'];
    surfaceBeforeRail?: Route['surface'];
    lengthKm: number;
    trade?: number;
    pinned?: boolean;
  }>;
  religions?: Religion[];
  seed?: number;
}): WorldState {
  // Include 2 extra uninhabited island cells at the end to test uninhabited-island projection
  const sCount = opts.settlements.length;
  const cellCount = sCount + 3; // +1 ocean cell, +2 uninhabited dry island cells
  const oceanCell = sCount;
  const islandCellA = sCount + 1;
  const islandCellB = sCount + 2;

  const cellLon = new Float32Array(cellCount);
  const cellLat = new Float32Array(cellCount);
  const neighbors: number[][] = Array.from({ length: cellCount }, () => []);

  for (let i = 0; i < sCount; i++) {
    cellLon[i] = opts.settlements[i]!.lon;
    cellLat[i] = opts.settlements[i]!.lat;
    if (i > 0 && !opts.settlements[i]!.island && !opts.settlements[i - 1]!.island) {
      neighbors[i]!.push(i - 1);
      neighbors[i - 1]!.push(i);
    }
    if (opts.settlements[i]!.harbor) {
      neighbors[i]!.push(oceanCell);
      neighbors[oceanCell]!.push(i);
    }
  }
  cellLon[oceanCell] = 0;
  cellLat[oceanCell] = 35;
  cellLon[islandCellA] = 5;
  cellLat[islandCellA] = 35;
  cellLon[islandCellB] = 5.1;
  cellLat[islandCellB] = 35.1;
  neighbors[islandCellA]!.push(islandCellB, oceanCell);
  neighbors[islandCellB]!.push(islandCellA, oceanCell);
  neighbors[oceanCell]!.push(islandCellA, islandCellB);

  const offsets = new Uint32Array(cellCount + 1);
  const flatNbs: number[] = [];
  for (let i = 0; i < cellCount; i++) {
    offsets[i] = flatNbs.length;
    for (const nb of neighbors[i]!) flatNbs.push(nb);
  }
  offsets[cellCount] = flatNbs.length;

  const mesh: MeshGraph = {
    cellCount,
    vertexCount: 0,
    cellLon,
    cellLat,
    vertexLon: new Float32Array(0),
    vertexLat: new Float32Array(0),
    cellNeighborOffsets: offsets,
    cellNeighborIds: new Uint32Array(flatNbs),
    cellVertexOffsets: new Uint32Array(cellCount + 1),
    cellVertexIds: new Uint32Array(0),
    cellBoundaryFlags: new Uint8Array(cellCount),
  };

  const meta = createWorldMeta(opts.seed ?? 42);
  const cells = createEmptyWorldCells(cellCount);
  for (let i = 0; i < sCount; i++) {
    const s = opts.settlements[i]!;
    cells.elevationMeters[i] = s.elevation ?? 120;
    cells.waterbodyId[i] = -1;
    cells.biomeId[i] = biomeIdx(s.biome ?? 'temperate-grassland');
    cells.polityId[i] = s.polityId;
    cells.cultureId[i] = s.cultureId;
    cells.precipMm[i] = 800;
    cells.tempMeanC[i] = 14;
  }
  cells.elevationMeters[oceanCell] = -500;
  cells.waterbodyId[oceanCell] = 0;
  cells.biomeId[oceanCell] = biomeIdx('ocean');
  for (const ic of [islandCellA, islandCellB]) {
    cells.elevationMeters[ic] = 80;
    cells.waterbodyId[ic] = -1;
    cells.biomeId[ic] = biomeIdx('temperate-grassland');
    cells.polityId[ic] = 0;
    cells.cultureId[ic] = opts.cultures[0]?.id ?? 1;
  }

  const cultures: Culture[] = opts.cultures.map((c, idx) => ({
    id: c.id,
    name: c.name,
    primaryLanguageId: 0,
    namebaseId: c.namebaseId ?? 'classical-greek',
    architecturalStyle: 'greco-roman',
    cultureType: 'generic',
    expansionism: 1,
    colorHex: '#6688aa',
    originCellId: Math.min(idx, sCount - 1),
    pinned: true,
  }));

  const polities: Polity[] = opts.polities.map((p) => ({
    id: p.id,
    name: p.name,
    colorHex: '#8866aa',
    sovereignty: 'sovereign',
    suzerainPolityId: null,
    regime: p.regime,
    capitalSettlementId: p.capitalId,
    dominantCultureId: p.dominantCultureId,
    officialLanguageIds: [],
    officialReligionIds: p.stateReligionId != null ? [p.stateReligionId] : [],
    stateReligionId: p.stateReligionId ?? null,
    pinned: p.pinned ?? false,
  }));

  const settlements: Settlement[] = opts.settlements.map((s, idx) => ({
    id: s.id,
    name: s.name,
    cellId: idx,
    lon: s.lon,
    lat: s.lat,
    polityId: s.polityId,
    cultureId: s.cultureId,
    religionShares: s.religionShares ? { ...s.religionShares } : {},
    languageShares: {},
    citySeed: 100 + s.id,
    population: s.population,
    administrativeTier: s.tier ?? 'none',
    boundaryPolygon: [
      [s.lon - 0.01, s.lat - 0.01],
      [s.lon + 0.01, s.lat - 0.01],
      [s.lon + 0.01, s.lat + 0.01],
      [s.lon - 0.01, s.lat + 0.01],
      [s.lon - 0.01, s.lat - 0.01],
    ],
    physicalForm: {
      wallTopology: 'unwalled',
      terrainFeatures: s.harbor ? ['harbor'] : [],
      waterFeatures: [],
    },
    economy: {
      prosperity: 0.5,
      inequality: s.population >= 10_000 ? 0.65 : 0.25,
      wealthShares: { destitute: 0.1, poor: 0.3, modest: 0.35, affluent: 0.18, elite: 0.07 },
      sectors: { 'crop-farming': 1 },
      production: {},
      demand: {},
      surplusDeficit: {},
      tradeThroughput: s.population * 0.2,
    },
    institutions: [],
    wards: [],
    realizedGeometry: null,
    pinned: s.pinned ?? false,
  }));

  const routes: Route[] = opts.routes.map((r) => {
    const a = settlements.find((s) => s.id === r.from)!;
    const b = settlements.find((s) => s.id === r.to)!;
    return {
      id: r.id,
      medium: r.medium,
      surface: r.surface ?? null,
      ...(r.surfaceBeforeRail === 'trail' || r.surfaceBeforeRail === 'unpaved-road'
        ? { surfaceBeforeRail: r.surfaceBeforeRail }
        : {}),
      fromSettlementId: r.from,
      toSettlementId: r.to,
      cellPath: new Uint32Array([a.cellId, b.cellId]),
      coordinates: new Float32Array([a.lon, a.lat, b.lon, b.lat]),
      lengthMeters: r.lengthKm * 1000,
      traffic: { trade: r.trade ?? 0.5, pilgrimage: 0, administrative: 0.2, military: 0 },
      pinned: r.pinned ?? false,
    };
  });

  return {
    meta,
    mesh,
    cells,
    waterbodies: [],
    landmassPolygons: [],
    rivers: [],
    tectonicPlates: [],
    tectonicBoundaries: [],
    volcanoes: [],
    cultures,
    languages: [],
    religions: opts.religions ? opts.religions.map((r) => ({ ...r })) : [],
    namebases: cloneBuiltInNamebases(),
    polities,
    provinces: [],
    municipalities: [],
    settlements,
    routes,
  };
}

function makePinnedReligion(overrides: Partial<Religion> & Pick<Religion, 'id' | 'form' | 'centerSettlementId'>): Religion {
  return {
    name: `Faith ${overrides.id}`,
    exclusivity: 'pluralist',
    outreach: 'communal',
    originKind: 'original',
    deities: [
      {
        id: 'deity-1',
        name: `Figure${overrides.id}`,
        kind:
          overrides.form === 'animism'
            ? 'spirit'
            : overrides.form === 'veneration'
              ? 'ancestor'
              : overrides.form === 'patron'
                ? 'patron'
                : overrides.form === 'discipline'
                  ? 'master'
                  : overrides.form === 'communion'
                    ? 'chorus'
                    : overrides.form === 'mystery'
                      ? 'covenant'
                      : 'deity',
        sphere: 'Test',
        rank: 'supreme',
      },
    ],
    tenets: ['Test Tenet'],
    holySiteSettlementIds: [],
    expansionism: 1.0,
    colorHex: RELIGION_PALETTE[(overrides.id - 1) % RELIGION_PALETTE.length]!,
    isCult: overrides.form === 'mystery',
    pinned: true,
    ...overrides,
  };
}

describe('Religions generator — core invariants', () => {
  it('generates religions, valid 1.0 religionShares, and 100% dry-land cell coverage', () => {
    const a = makeMacroPreReligionWorld(2026);
    generateReligions(a);

    expect(a.religions.length).toBeGreaterThanOrEqual(4);

    const validIds = new Set(a.religions.map((r) => r.id));
    for (const s of a.settlements) {
      const entries = Object.entries(s.religionShares);
      expect(entries.length).toBeGreaterThanOrEqual(1);
      let sum = 0;
      for (const [ridStr, share] of entries) {
        expect(validIds.has(Number(ridStr))).toBe(true);
        expect(share).toBeGreaterThan(0);
        expect(share).toBeLessThanOrEqual(1);
        sum += share;
      }
      expect(Math.abs(sum - 1)).toBeLessThan(1e-5);
      // boundaryPolygon is populated by synthesizeSettlementOntologies; validate religionShares invariants here
      const nonBoundaryErrors = validateSettlementInvariants(s, { requireReligionShares: true }).filter(
        (e) => !e.includes('boundaryPolygon'),
      );
      expect(nonBoundaryErrors).toEqual([]);
    }

    // 100% of dry land cells get a valid religionId and non-empty CSR slice; water cells get 0
    for (let c = 0; c < a.mesh.cellCount; c++) {
      const isDry = a.cells.elevationMeters[c]! >= 0 && a.cells.waterbodyId[c] === -1;
      const cs = a.cells.religionShareOffsets[c]!;
      const ce = a.cells.religionShareOffsets[c + 1]!;
      if (isDry) {
        expect(validIds.has(a.cells.religionId[c]!)).toBe(true);
        expect(ce).toBeGreaterThan(cs);
        expect(a.cells.religionShareIds[cs]).toBe(a.cells.religionId[c]);
      } else {
        expect(a.cells.religionId[c]).toBe(0);
        expect(ce).toBe(cs);
      }
    }

    // Variety across paradigms (not all one paradigm)
    const paradigms = new Set(a.religions.map((r) => r.form));
    expect(paradigms.size).toBeGreaterThanOrEqual(3);
  });

});

describe('Religions generator — 8 distinct paradigm mechanics', () => {
  it('animism spreads stronger into matching biome than alien biome at equal route distance', () => {
    const state = makeSyntheticWorld({
      cultures: [{ id: 1, name: 'Forestkin' }, { id: 2, name: 'Dunepeople' }],
      polities: [{ id: 1, name: 'Realm', regime: 'monarchy', capitalId: 1, dominantCultureId: 1, stateReligionId: 2, pinned: true }],
      settlements: [
        { id: 1, name: 'Hearth', lon: 0, lat: 40, polityId: 1, cultureId: 1, population: 5000, tier: 'capital', biome: 'temperate-deciduous-forest' },
        { id: 2, name: 'SameBiome', lon: 1, lat: 40, polityId: 1, cultureId: 2, population: 4000, biome: 'temperate-deciduous-forest' },
        { id: 3, name: 'AlienBiome', lon: -1, lat: 40, polityId: 1, cultureId: 2, population: 4000, biome: 'desert' },
      ],
      routes: [
        { id: 1, from: 1, to: 2, medium: 'land', surface: 'paved-road', lengthKm: 100 },
        { id: 2, from: 1, to: 3, medium: 'land', surface: 'paved-road', lengthKm: 100 },
      ],
      religions: [
        makePinnedReligion({ id: 1, form: 'animism', centerSettlementId: 1, originCultureId: 1 }),
        makePinnedReligion({ id: 2, form: 'sovereign', centerSettlementId: 3, originCultureId: 2 }),
      ],
    });
    recomputeReligions(state);
    const sameShare = state.settlements.find((s) => s.id === 2)!.religionShares[1] ?? 0;
    const alienShare = state.settlements.find((s) => s.id === 3)!.religionShares[1] ?? 0;
    expect(sameShare).toBeGreaterThan(alienShare + 0.15);
    // Retains homeland floor at hearth even though state religion is rival sovereign (id 2)
    expect(state.settlements.find((s) => s.id === 1)!.religionShares[1] ?? 0).toBeGreaterThanOrEqual(0.2);
  });

  it('veneration follows same-culture diaspora (even across sea/biomes) far better than foreign culture', () => {
    const state = makeSyntheticWorld({
      cultures: [{ id: 1, name: 'LineageA' }, { id: 2, name: 'ForeignB' }],
      polities: [{ id: 1, name: 'Realm', regime: 'monarchy', capitalId: 1, dominantCultureId: 1, stateReligionId: null, pinned: true }],
      settlements: [
        { id: 1, name: 'Ancestral', lon: 0, lat: 40, polityId: 1, cultureId: 1, population: 6000, tier: 'capital', harbor: true, biome: 'temperate-grassland' },
        { id: 2, name: 'DiasporaPort', lon: 2, lat: 40, polityId: 1, cultureId: 1, population: 5000, harbor: true, biome: 'desert' },
        { id: 3, name: 'ForeignTown', lon: -2, lat: 40, polityId: 1, cultureId: 2, population: 5000, harbor: true, biome: 'temperate-grassland' },
      ],
      routes: [
        { id: 1, from: 1, to: 2, medium: 'sea', lengthKm: 200, trade: 0.7 },
        { id: 2, from: 1, to: 3, medium: 'sea', lengthKm: 200, trade: 0.7 },
      ],
      religions: [
        makePinnedReligion({ id: 1, form: 'veneration', centerSettlementId: 1, originCultureId: 1 }),
        makePinnedReligion({ id: 2, form: 'pantheon', centerSettlementId: 3, originCultureId: 2 }),
      ],
    });
    recomputeReligions(state);
    const diasporaShare = state.settlements.find((s) => s.id === 2)!.religionShares[1] ?? 0;
    const foreignShare = state.settlements.find((s) => s.id === 3)!.religionShares[1] ?? 0;
    expect(diasporaShare).toBeGreaterThan(foreignShare + 0.2);
  });

  it('patron has steep radial pull near seat, drops sharply across sea, and drives higher pilgrimage than pantheon', () => {
    const makePair = (form: 'patron' | 'pantheon') => {
      const state = makeSyntheticWorld({
        cultures: [{ id: 1, name: 'Folk' }],
        polities: [{ id: 1, name: 'Realm', regime: 'monarchy', capitalId: 1, dominantCultureId: 1, stateReligionId: 1, pinned: true }],
        settlements: [
          { id: 1, name: 'Seat', lon: 0, lat: 40, polityId: 1, cultureId: 1, population: 12000, tier: 'capital', harbor: true },
          { id: 2, name: 'Near', lon: 0.6, lat: 40, polityId: 1, cultureId: 1, population: 6000 },
          { id: 3, name: 'FarSea', lon: 8, lat: 40, polityId: 1, cultureId: 1, population: 6000, harbor: true, island: true },
        ],
        routes: [
          { id: 1, from: 1, to: 2, medium: 'land', surface: 'paved-road', lengthKm: 55 },
          { id: 2, from: 1, to: 3, medium: 'sea', lengthKm: 700 },
        ],
        religions: [
          makePinnedReligion({ id: 1, form, centerSettlementId: 1, originCultureId: 1 }),
          makePinnedReligion({ id: 2, form: 'pantheon', centerSettlementId: 3, originCultureId: 1 }),
        ],
      });
      recomputeReligions(state);
      return state;
    };

    const patronWorld = makePair('patron');
    const pantheonWorld = makePair('pantheon');

    const patronNear = patronWorld.settlements.find((s) => s.id === 2)!.religionShares[1] ?? 0;
    const patronFar = patronWorld.settlements.find((s) => s.id === 3)!.religionShares[1] ?? 0;
    expect(patronNear).toBeGreaterThan(patronFar + 0.25);

    const patronSeaShare = patronFar;
    const pantheonSeaShare = pantheonWorld.settlements.find((s) => s.id === 3)!.religionShares[1] ?? 0;
    expect(patronSeaShare).toBeLessThan(pantheonSeaShare);

    // Pilgrimage along route 1 -> 2 is positive
    expect(patronWorld.routes.find((r) => r.id === 1)!.traffic.pilgrimage).toBeGreaterThan(0);
  });

  it('discipline favors cities & highland hubs over small lowland villages and stacks syncretically', () => {
    const state = makeSyntheticWorld({
      cultures: [{ id: 1, name: 'Folk' }],
      polities: [{ id: 1, name: 'Realm', regime: 'monarchy', capitalId: 2, dominantCultureId: 1, stateReligionId: 2, pinned: true }],
      settlements: [
        { id: 1, name: 'MonasteryPeak', lon: 0, lat: 40, polityId: 1, cultureId: 1, population: 4000, elevation: 950 },
        { id: 2, name: 'HighCity', lon: 1.5, lat: 40, polityId: 1, cultureId: 1, population: 15000, tier: 'capital', elevation: 800 },
        { id: 3, name: 'LowVillage', lon: -1.5, lat: 40, polityId: 1, cultureId: 1, population: 900, elevation: 80 },
      ],
      routes: [
        { id: 1, from: 1, to: 2, medium: 'land', surface: 'paved-road', lengthKm: 140 },
        { id: 2, from: 1, to: 3, medium: 'land', surface: 'paved-road', lengthKm: 140 },
      ],
      religions: [
        makePinnedReligion({ id: 1, form: 'discipline', exclusivity: 'syncretic', centerSettlementId: 1, originCultureId: 1 }),
        makePinnedReligion({ id: 2, form: 'pantheon', centerSettlementId: 3, originCultureId: 1 }),
      ],
    });
    recomputeReligions(state);
    const hubShare = state.settlements.find((s) => s.id === 2)!.religionShares[1] ?? 0;
    const villageShare = state.settlements.find((s) => s.id === 3)!.religionShares[1] ?? 0;
    expect(hubShare).toBeGreaterThan(villageShare);
  });

  it('communion reinforces by network density when connected to multiple communion neighbors', () => {
    const state = makeSyntheticWorld({
      cultures: [{ id: 1, name: 'Folk' }],
      polities: [{ id: 1, name: 'Realm', regime: 'monarchy', capitalId: 1, dominantCultureId: 1, stateReligionId: null, pinned: true }],
      settlements: [
        { id: 1, name: 'ChorusCore', lon: 0, lat: 40, polityId: 1, cultureId: 1, population: 8000, tier: 'capital' },
        { id: 2, name: 'NodeA', lon: 0.5, lat: 40.4, polityId: 1, cultureId: 1, population: 5000 },
        { id: 3, name: 'NodeB', lon: 0.5, lat: 39.6, polityId: 1, cultureId: 1, population: 5000 },
        { id: 4, name: 'ClusterTarget', lon: 1.2, lat: 40, polityId: 1, cultureId: 1, population: 5000 },
        { id: 5, name: 'SingleLinkTarget', lon: -1.2, lat: 40, polityId: 1, cultureId: 1, population: 5000 },
        { id: 6, name: 'RivalCore', lon: 0, lat: 41.2, polityId: 1, cultureId: 1, population: 8000 },
      ],
      routes: [
        { id: 1, from: 1, to: 2, medium: 'land', surface: 'paved-road', lengthKm: 60 },
        { id: 2, from: 1, to: 3, medium: 'land', surface: 'paved-road', lengthKm: 60 },
        { id: 3, from: 2, to: 4, medium: 'land', surface: 'paved-road', lengthKm: 60 },
        { id: 4, from: 3, to: 4, medium: 'land', surface: 'paved-road', lengthKm: 60 },
        { id: 5, from: 1, to: 5, medium: 'land', surface: 'paved-road', lengthKm: 120 },
        { id: 6, from: 6, to: 4, medium: 'land', surface: 'paved-road', lengthKm: 150 },
        { id: 7, from: 6, to: 5, medium: 'land', surface: 'paved-road', lengthKm: 150 },
      ],
      religions: [
        makePinnedReligion({ id: 1, form: 'communion', centerSettlementId: 1, originCultureId: 1 }),
        makePinnedReligion({ id: 2, form: 'pantheon', centerSettlementId: 6, originCultureId: 1 }),
      ],
    });
    recomputeReligions(state);
    const clustered = state.settlements.find((s) => s.id === 4)!.religionShares[1] ?? 0;
    const single = state.settlements.find((s) => s.id === 5)!.religionShares[1] ?? 0;
    expect(clustered).toBeGreaterThan(single + 0.05);
  });

  it('mystery skips small villages (<2500), leaps into high-traffic cities, and caps share at <= 0.25', () => {
    const state = makeSyntheticWorld({
      cultures: [{ id: 1, name: 'Folk' }],
      polities: [{ id: 1, name: 'Realm', regime: 'monarchy', capitalId: 1, dominantCultureId: 1, stateReligionId: 2, pinned: true }],
      settlements: [
        { id: 1, name: 'CovenantHub', lon: 0, lat: 40, polityId: 1, cultureId: 1, population: 20000, tier: 'capital', harbor: true },
        { id: 2, name: 'QuietVillage', lon: 0.4, lat: 40, polityId: 1, cultureId: 1, population: 1200 },
        { id: 3, name: 'RichPort', lon: 2.0, lat: 40, polityId: 1, cultureId: 1, population: 18000, harbor: true },
      ],
      routes: [
        { id: 1, from: 1, to: 2, medium: 'land', surface: 'paved-road', lengthKm: 40, trade: 0.3 },
        { id: 2, from: 1, to: 3, medium: 'sea', lengthKm: 180, trade: 0.95 },
      ],
      religions: [
        makePinnedReligion({ id: 1, form: 'mystery', centerSettlementId: 1, originCultureId: 1, isCult: true }),
        makePinnedReligion({ id: 2, form: 'pantheon', centerSettlementId: 2, originCultureId: 1 }),
      ],
    });
    recomputeReligions(state);
    const villageMystery = state.settlements.find((s) => s.id === 2)!.religionShares[1] ?? 0;
    const portMystery = state.settlements.find((s) => s.id === 3)!.religionShares[1] ?? 0;
    const hubMystery = state.settlements.find((s) => s.id === 1)!.religionShares[1] ?? 0;
    expect(villageMystery).toBe(0);
    expect(portMystery).toBeGreaterThan(0.03);
    expect(portMystery).toBeLessThanOrEqual(0.25 + 1e-6);
    expect(hubMystery).toBeLessThanOrEqual(0.25 + 1e-6);
  });

  it('recomputeReligions preserves pinned religions, pinned stateReligionId, pinned settlements, and PIN_RELIGION cells', () => {
    const state = makeSyntheticWorld({
      cultures: [{ id: 1, name: 'Folk' }],
      polities: [{ id: 1, name: 'Realm', regime: 'theocracy', capitalId: 1, dominantCultureId: 1, stateReligionId: 1, pinned: true }],
      settlements: [
        { id: 1, name: 'Cap', lon: 0, lat: 40, polityId: 1, cultureId: 1, population: 12000, tier: 'capital' },
        { id: 2, name: 'Locked', lon: 1, lat: 40, polityId: 1, cultureId: 1, population: 5000, pinned: true, religionShares: { 1: 0.5, 2: 0.5 } },
      ],
      routes: [{ id: 1, from: 1, to: 2, medium: 'land', surface: 'paved-road', lengthKm: 90 }],
      religions: [
        makePinnedReligion({ id: 1, form: 'sovereign', name: 'Pinned Faith', centerSettlementId: 1 }),
        makePinnedReligion({ id: 2, form: 'pantheon', name: 'Second Faith', centerSettlementId: 2 }),
      ],
    });
    state.cells.religionId[0] = 2;
    state.cells.pinnedMask[0] = PIN_RELIGION;

    recomputeReligions(state);

    expect(state.religions.find((r) => r.id === 1)?.name).toBe('Pinned Faith');
    expect(state.polities[0]!.stateReligionId).toBe(1);
    expect(state.settlements.find((s) => s.id === 2)!.religionShares).toEqual({ 1: 0.5, 2: 0.5 });
    expect(state.cells.religionId[0]).toBe(2);
    // Uninhabited island cells still get a valid religionId > 0
    expect(state.cells.religionId[state.mesh.cellCount - 1]).toBeGreaterThan(0);
  });

  it('two-pass computePilgrimageTraffic keeps surface route pilgrimage invariant when transit routes are added', () => {
    const state = makeSyntheticWorld({
      cultures: [{ id: 1, name: 'Folk' }],
      polities: [{ id: 1, name: 'Realm', regime: 'monarchy', capitalId: 1, dominantCultureId: 1, stateReligionId: 1, pinned: true }],
      settlements: [
        { id: 1, name: 'HolySeat', lon: 0, lat: 40, polityId: 1, cultureId: 1, population: 14000, tier: 'capital' },
        { id: 2, name: 'Mid', lon: 1, lat: 40, polityId: 1, cultureId: 1, population: 8000 },
        { id: 3, name: 'Far', lon: 2, lat: 40, polityId: 1, cultureId: 1, population: 9000 },
      ],
      routes: [
        { id: 1, from: 1, to: 2, medium: 'land', surface: 'paved-road', lengthKm: 100 },
        { id: 2, from: 2, to: 3, medium: 'land', surface: 'unpaved-road', surfaceBeforeRail: 'trail', lengthKm: 100 },
      ],
      religions: [makePinnedReligion({ id: 1, form: 'patron', centerSettlementId: 1 })],
    });

    recomputeReligions(state);
    computePilgrimageTraffic(state);
    const surfaceBefore = state.routes.map((r) => r.traffic.pilgrimage);

    // Add a direct high-speed rail route from 1 -> 3 and re-run computePilgrimageTraffic
    state.routes.push({
      id: 3,
      medium: 'rail',
      surface: null,
      fromSettlementId: 1,
      toSettlementId: 3,
      cellPath: new Uint32Array([0, 2]),
      coordinates: new Float32Array([0, 40, 2, 40]),
      lengthMeters: 180_000,
      traffic: { trade: 0.8, pilgrimage: 0, administrative: 0.4, military: 0 },
      pinned: false,
    });
    computePilgrimageTraffic(state);

    const surfaceAfter = state.routes.slice(0, 2).map((r) => r.traffic.pilgrimage);
    expect(surfaceAfter).toEqual(surfaceBefore);
    expect(state.routes[2]!.traffic.pilgrimage).toBeGreaterThan(0);
  });

  it('syncs Polity.officialReligionIds with stateReligionId, adopts co-official faiths with 0.5x spread boost, and respects pinned officialReligionIds', () => {
    const state = makeSyntheticWorld({
      cultures: [{ id: 1, name: 'Folk' }],
      polities: [{ id: 1, name: 'Free League', regime: 'confederation', capitalId: 1, dominantCultureId: 1, stateReligionId: null, pinned: false }],
      settlements: [
        { id: 1, name: 'WestCap', lon: 0, lat: 40, polityId: 1, cultureId: 1, population: 12000, tier: 'capital' },
        { id: 2, name: 'MidTown', lon: 1.5, lat: 40, polityId: 1, cultureId: 1, population: 10000 },
        { id: 3, name: 'EastHub', lon: 3.0, lat: 40, polityId: 1, cultureId: 1, population: 12000, tier: 'provincial' },
      ],
      routes: [
        { id: 1, from: 1, to: 2, medium: 'land', surface: 'paved-road', lengthKm: 130 },
        { id: 2, from: 2, to: 3, medium: 'land', surface: 'paved-road', lengthKm: 130 },
      ],
      religions: [
        makePinnedReligion({ id: 1, form: 'pantheon', exclusivity: 'pluralist', outreach: 'communal', centerSettlementId: 1 }),
        makePinnedReligion({ id: 2, form: 'discipline', exclusivity: 'syncretic', outreach: 'communal', centerSettlementId: 3 }),
      ],
    });

    recomputeReligions(state);
    const pol = state.polities[0]!;
    expect(pol.officialReligionIds).toEqual([1, 2]);
    expect(pol.stateReligionId).toBe(1);

    // Compare MidTown share of religion 2 when co-official vs when pinned to [1] only: 0.5x bonus raises its share
    const shareWithCoOfficial = state.settlements[1]!.religionShares[2] ?? 0;
    pol.pinned = true;
    pol.officialReligionIds = [1];
    pol.stateReligionId = 1;
    recomputeReligions(state);
    expect(pol.officialReligionIds).toEqual([1]);
    expect(pol.stateReligionId).toBe(1);
    const shareWithoutCoOfficial = state.settlements[1]!.religionShares[2] ?? 0;
    expect(shareWithCoOfficial).toBeGreaterThan(shareWithoutCoOfficial);
  });
});

describe('Religions pipeline integration — generateWorld and institutions', () => {
  // That a world shown before its rail is planned ends as the one-go world, religions and all, is
  // held byte for byte in world-generation.test.ts (a world generated in two stages).
  it('populates religions, proportional non-Poseidon institutions and sacred wards', () => {
    const full = railWorld('continents-2026');

    expect(full.religions.length).toBeGreaterThanOrEqual(4);

    // Zero hardcoded Poseidon tags; every settlement satisfies requireReligionShares
    for (const s of full.settlements) {
      expect(validateSettlementInvariants(s, { requireReligionShares: true })).toEqual([]);
      for (const inst of s.institutions) {
        expect(inst.tag).not.toBe('Poseidon');
      }
      const relInsts = s.institutions.filter((i) => i.domain === 'religious');
      expect(relInsts.length).toBeGreaterThanOrEqual(1);
    }

    // Hearths of non-mystery faiths receive a sacred ward and positive pilgrimage sector
    for (const r of full.religions) {
      if (r.form === 'mystery') continue;
      const hearth = full.settlements.find((s) => s.id === r.centerSettlementId);
      if (!hearth || hearth.population < 2_500) continue;
      expect(hearth.wards.some((w) => w.landUse === 'sacred')).toBe(true);
      expect(hearth.economy.sectors.pilgrimage ?? 0).toBeGreaterThan(0);
    }
  });

  it('derives all eight ecological affinities and scores biome compatibility and palette fallbacks', () => {
    expect(deriveReligionEcology({ form: 'sovereign', tenets: [], deities: [] }, 'desert', 800, 0, true)).toBe('universal');
    expect(deriveReligionEcology({ form: 'animism', tenets: ['Sacred Waters'], deities: [] }, 'desert', 50, 0, false)).toBe('riparian');
    expect(deriveReligionEcology({ form: 'animism', tenets: ['Tidal Offerings'], deities: [] }, 'desert', 50, 0, false)).toBe('maritime');
    expect(deriveReligionEcology({ form: 'animism', tenets: ['Sacred Groves'], deities: [] }, 'desert', 50, 0, false)).toBe('forest');
    expect(deriveReligionEcology({ form: 'animism', tenets: ['Highland Sanctuaries'], deities: [] }, 'desert', 50, 0, false)).toBe('highland');
    expect(deriveReligionEcology({ form: 'animism', tenets: ['Oasis Custodianship'], deities: [] }, 'tundra', 50, 0, false)).toBe('arid');
    expect(deriveReligionEcology({ form: 'animism', tenets: ['Hearth-Keeping'], deities: [] }, 'desert', 50, 0, false)).toBe('tundra');
    expect(deriveReligionEcology({ form: 'animism', tenets: ['Open-Sky Rites'], deities: [] }, 'desert', 50, 0, false)).toBe('steppe');

    expect(deriveReligionEcology({ form: 'animism', tenets: [], deities: [] }, 'wetland', 20, 0, false)).toBe('riparian');
    expect(deriveReligionEcology({ form: 'animism', tenets: [], deities: [] }, 'boreal-forest', 20, 1, false)).toBe('forest');
    expect(deriveReligionEcology({ form: 'animism', tenets: [], deities: [] }, 'mediterranean-scrub', 20, 1, true)).toBe('maritime');
    expect(deriveReligionEcology({ form: 'animism', tenets: [], deities: [] }, 'alpine', 700, 1, false)).toBe('highland');
    expect(deriveReligionEcology({ form: 'animism', tenets: [], deities: [] }, 'desert', 50, 1, false)).toBe('arid');
    expect(deriveReligionEcology({ form: 'animism', tenets: [], deities: [] }, 'tundra', 50, 1, false)).toBe('tundra');
    expect(deriveReligionEcology({ form: 'animism', tenets: [], deities: [] }, 'savanna', 50, 1, false)).toBe('steppe');
    expect(deriveReligionEcology({ form: 'animism', tenets: [], deities: [] }, 'mediterranean-scrub', 50, 1, false)).toBe('universal');

    expect(deriveReligionEcology({ form: 'patron', tenets: ['Tidal Offerings'], deities: [] }, 'desert', 50, 0, false)).toBe('maritime');
    expect(deriveReligionEcology({ form: 'pantheon', tenets: ['Highland Sanctuaries'], deities: [] }, 'alpine', 700, 0, false)).toBe('highland');
    expect(deriveReligionEcology({ form: 'discipline', tenets: ['Oasis Custodianship'], deities: [] }, 'desert', 100, 0, false)).toBe('arid');

    expect(ecologicalCompatibility('universal', 'desert', 0, 0, false)).toBe(1.0);
    expect(ecologicalCompatibility('riparian', 'desert', 50, 10, false)).toBe(1.1);
    expect(ecologicalCompatibility('riparian', 'boreal-forest', 50, 1, false)).toBe(0.72);
    expect(ecologicalCompatibility('riparian', 'desert', 50, 0, false)).toBe(0.16);
    expect(ecologicalCompatibility('riparian', 'savanna', 50, 1, false)).toBe(0.48);
    expect(ecologicalCompatibility('forest', 'tropical-rainforest', 50, 1, false)).toBe(1.1);
    expect(ecologicalCompatibility('forest', 'wetland', 50, 1, false)).toBe(0.75);
    expect(ecologicalCompatibility('forest', 'ice', 50, 0, false)).toBe(0.16);
    expect(ecologicalCompatibility('forest', 'savanna', 50, 1, false)).toBe(0.36);
    expect(ecologicalCompatibility('maritime', 'desert', 10, 0, true)).toBe(1.12);
    expect(ecologicalCompatibility('maritime', 'wetland', 10, 15, false)).toBe(0.68);
    expect(ecologicalCompatibility('maritime', 'desert', 10, 0, false)).toBe(0.22);
    expect(ecologicalCompatibility('highland', 'desert', 600, 0, false)).toBe(1.1);
    expect(ecologicalCompatibility('highland', 'desert', 350, 0, false)).toBe(0.68);
    expect(ecologicalCompatibility('highland', 'desert', 50, 0, false)).toBe(0.28);
    expect(ecologicalCompatibility('arid', 'desert', 50, 0, false)).toBe(1.1);
    expect(ecologicalCompatibility('arid', 'savanna', 50, 0, false)).toBe(0.72);
    expect(ecologicalCompatibility('arid', 'tropical-rainforest', 50, 0, false)).toBe(0.18);
    expect(ecologicalCompatibility('arid', 'boreal-forest', 50, 0, false)).toBe(0.42);
    expect(ecologicalCompatibility('tundra', 'tundra', 50, 0, false)).toBe(1.1);
    expect(ecologicalCompatibility('tundra', 'temperate-grassland', 50, 0, false)).toBe(0.48);
    expect(ecologicalCompatibility('tundra', 'desert', 50, 0, false)).toBe(0.16);
    expect(ecologicalCompatibility('steppe', 'temperate-grassland', 50, 0, false)).toBe(1.1);
    expect(ecologicalCompatibility('steppe', 'desert', 50, 0, false)).toBe(0.55);
    expect(ecologicalCompatibility('steppe', 'wetland', 50, 0, false)).toBe(0.24);
    expect(ecologicalCompatibility('steppe', 'boreal-forest', 50, 0, false)).toBe(0.5);

    const allUsed = new Set(RELIGION_PALETTE.map((c) => c.toLowerCase()));
    const partialAvoid = new Set([RELIGION_PALETTE[0]!.toLowerCase()]);
    expect(pickPaletteColor(new Set(allUsed), partialAvoid, 0)).toBe(RELIGION_PALETTE[1]);
    expect(pickPaletteColor(new Set(allUsed), allUsed, 2)).toBe(RELIGION_PALETTE[2]);
  });
});
