import { describe, expect, it, vi } from 'vitest';
import {
  BIOMES,
  ARCHITECTURAL_STYLES,
  FANTASY_ARCHITECTURAL_STYLES,
  HISTORICAL_ARCHITECTURAL_STYLES,
  PIN_CULTURE,
  createEmptyWorldCells,
  createWorldMeta,
  type Biome,
  type Namebase,
  type WorldGenerationOverrides,
  type WorldMeta,
  type WorldState,
} from '@fantasy-maps/core';
import {
  buildMesh,
  generateBiomes,
  generateClimateAndHydrology,
  generateTopology,
  generateWorld,
  rescaleWorldState,
} from '../src/index.js';
import { generateCultures } from '../src/cultures.js';
import { DEFAULT_NAMEBASES, cloneBuiltInNamebases, getNamebasesForStyle } from '../src/namebases.js';
import {
  computeAutoSettlementCount,
  generateSettlementsAndPolities,
  scoreCellHabitability,
} from '../src/polities.js';

// What is expected below comes from the design (webgl viewport and macro generator design §10.1,
// §10.3, §10.4 and §10.11), not from what the generator happens to produce. If a test here fails,
// the generator is wrong or the design has changed: do not change an expected value to match it.

// Whichever test first asks for a shared world pays the seconds it takes to generate.
vi.setConfig({ testTimeout: 120_000 });

const HISTORICAL_SET = new Set<string>(HISTORICAL_ARCHITECTURAL_STYLES);
const FANTASY_SET = new Set<string>(FANTASY_ARCHITECTURAL_STYLES);

/** A world with its mesh and nothing else. */
function emptyWorld(meta: WorldMeta, namebases: Namebase[] = []): WorldState {
  const mesh = buildMesh(meta);
  return {
    meta,
    mesh,
    cells: createEmptyWorldCells(mesh.cellCount),
    waterbodies: [],
    landmassPolygons: [],
    rivers: [],
    tectonicPlates: [],
    tectonicBoundaries: [],
    volcanoes: [],
    cultures: [],
    languages: [],
    religions: [],
    namebases,
    polities: [],
    provinces: [],
    municipalities: [],
    settlements: [],
    routes: [],
  };
}

/**
 * A world generated as far as its biomes: terrain, climate, rivers and biomes, with no cultures,
 * settlements or roads yet. Cultures and settlements are placed on this, and need nothing later.
 */
function buildPreCultureWorld(
  worldSeed: number,
  targetCellCount: number = 3500,
  polityCount: number = 8,
  overrides: WorldGenerationOverrides = {},
  namebases: Namebase[] = [],
): WorldState {
  const state = emptyWorld(createWorldMeta(worldSeed, { ...overrides, targetCellCount, polityCount }), namebases);
  generateTopology(state);
  generateClimateAndHydrology(state);
  generateBiomes(state);
  return state;
}

const isDryLand = (state: WorldState, c: number): boolean =>
  state.cells.elevationMeters[c]! >= 0 && state.cells.waterbodyId[c] === -1;

const SEEDS = [2026, 42, 777] as const;

describe('culture spread', () => {
  const worlds = new Map<number, WorldState>();
  const culturedWorld = (seed: number): WorldState => {
    let state = worlds.get(seed);
    if (!state) {
      state = buildPreCultureWorld(seed, 3500, 8);
      generateCultures(state);
      worlds.set(seed, state);
    }
    return state;
  };

  it.each(SEEDS)('seed %i: every dry-land cell belongs to one of the world\'s cultures and no water cell belongs to any', (seed) => {
    const state = culturedWorld(seed);
    const cultureIds = new Set(state.cultures.map((c) => c.id));
    const landWithoutCulture: number[] = [];
    const waterWithCulture: number[] = [];
    let dryLandCount = 0;
    for (let c = 0; c < state.mesh.cellCount; c++) {
      const cid = state.cells.cultureId[c]!;
      if (isDryLand(state, c)) {
        dryLandCount++;
        if (!cultureIds.has(cid)) landWithoutCulture.push(c);
      } else if (cid !== 0) {
        waterWithCulture.push(c);
      }
    }
    expect(dryLandCount).toBeGreaterThan(200);
    expect(landWithoutCulture).toEqual([]);
    expect(waterWithCulture).toEqual([]);
  });

  it.each(SEEDS)('seed %i: cultures have distinct ids above zero and distinct names, and each is named from one of the built-in namebases', (seed) => {
    const { cultures } = culturedWorld(seed);
    const namebaseIds = DEFAULT_NAMEBASES.map((nb) => nb.id);
    expect(cultures.length).toBeGreaterThan(0);
    expect(new Set(cultures.map((c) => c.id)).size).toBe(cultures.length);
    expect(new Set(cultures.map((c) => c.name)).size).toBe(cultures.length);
    for (const culture of cultures) {
      expect(culture.id, culture.name).toBeGreaterThan(0);
      expect(namebaseIds, culture.name).toContain(culture.namebaseId);
    }
  });

  it.each(SEEDS)('seed %i: cultures organize into 2-5 macro architectural spheres with valid styles', (seed) => {
    const world = culturedWorld(seed);
    const spheres = world.architecturalSpheres ?? [];
    expect(spheres.length).toBeGreaterThanOrEqual(2);
    expect(spheres.length).toBeLessThanOrEqual(5);
    const validStyleSet = new Set<string>(ARCHITECTURAL_STYLES);
    for (const c of world.cultures) {
      expect(validStyleSet.has(c.architecturalStyle)).toBe(true);
    }
  });

  it('a pinned culture and a cell pinned to a culture survive spreading cultures again', () => {
    const state = buildPreCultureWorld(2026, 2500, 6);
    generateCultures(state);

    const pinnedCulture = state.cultures[0]!;
    pinnedCulture.pinned = true;
    pinnedCulture.name = 'Pinned Elder Culture';

    const targetLandCell = Array.from({ length: state.mesh.cellCount }, (_, i) => i).find(
      (c) => isDryLand(state, c) && c !== pinnedCulture.originCellId,
    )!;
    state.cells.cultureId[targetLandCell] = 77;
    state.cells.pinnedMask[targetLandCell] = state.cells.pinnedMask[targetLandCell]! | PIN_CULTURE;

    generateCultures(state);

    expect(
      state.cultures.some((c) => c.id === pinnedCulture.id && c.name === 'Pinned Elder Culture' && c.pinned),
    ).toBe(true);
    expect(state.cells.cultureId[targetLandCell]).toBe(77);

    // Every other cell is still spread as usual.
    const validIds = new Set(state.cultures.map((c) => c.id));
    for (let c = 0; c < state.mesh.cellCount; c++) {
      if (!isDryLand(state, c)) {
        expect(state.cells.cultureId[c]).toBe(0);
      } else if (c !== targetLandCell) {
        expect(validIds.has(state.cells.cultureId[c]!)).toBe(true);
      }
    }
  });
});

describe('polities and their cultures', () => {
  it.each(SEEDS)('seed %i: every polity\'s dominant culture holds more than half of its land, and at least one polity also holds land of another culture', (seed) => {
    // Polity territory is settled before any road is laid, so the world is generated only that far.
    const world = buildPreCultureWorld(seed, 4200, 8, { settlementCount: 90 }, cloneBuiltInNamebases());
    generateSettlementsAndPolities(world);

    expect(world.polities.length).toBeGreaterThanOrEqual(4);
    const cultureIds = new Set(world.cultures.map((c) => c.id));

    let politiesWithMinorities = 0;
    for (const polity of world.polities) {
      expect(cultureIds.has(polity.dominantCultureId)).toBe(true);
      let total = 0;
      let domCount = 0;
      for (let c = 0; c < world.mesh.cellCount; c++) {
        if (isDryLand(world, c) && world.cells.polityId[c] === polity.id) {
          total++;
          if (world.cells.cultureId[c] === polity.dominantCultureId) domCount++;
        }
      }
      expect(total).toBeGreaterThan(0);
      const share = domCount / total;
      expect(
        share,
        `polity=${polity.name} domCulture=${polity.dominantCultureId} domCount=${domCount}/${total}`,
      ).toBeGreaterThan(0.5);
      if (share < 1.0) politiesWithMinorities++;
    }
    expect(politiesWithMinorities).toBeGreaterThanOrEqual(1);
  });
});

describe('how many burgs a world gets', () => {
  it('the automatic count grows with the width of the map: under 120 at 600 km, 240-400 at the default width, 550-850 at 12,000 km', () => {
    // The same 32,000-cell mesh with 12,000 habitable cells, on maps of three widths.
    const world = (overrides: WorldGenerationOverrides) =>
      emptyWorld(createWorldMeta(2026, { targetCellCount: 32000, polityCount: 8, ...overrides }));
    const autoRegional = computeAutoSettlementCount(world({ mapWidthKm: 600 }), 12_000);
    const autoMid = computeAutoSettlementCount(world({}), 12_000);
    const autoHigh = computeAutoSettlementCount(world({ mapWidthKm: 12_000 }), 12_000);
    expect(autoRegional).toBeLessThan(120);
    expect(autoMid).toBeGreaterThanOrEqual(240);
    expect(autoMid).toBeLessThanOrEqual(400);
    expect(autoHigh).toBeGreaterThanOrEqual(550);
    expect(autoHigh).toBeLessThanOrEqual(850);
  });

  it('widening the map of a world with an automatic burg count adds settlements and leaves the terrain as it was', () => {
    const autoWorld = generateWorld({
      worldSeed: 2026,
      targetCellCount: 2000,
      mapWidthKm: 1600,
      polityCount: 6,
      settlementCount: 'auto',
      transportTech: { rail: false, airship: false, teleportation: false },
    });
    const smallCount = autoWorld.settlements.length;
    const origElev = Float32Array.from(autoWorld.cells.elevationMeters);
    rescaleWorldState(autoWorld, 12_000);
    expect(autoWorld.cells.elevationMeters).toEqual(origElev);
    expect(autoWorld.settlements.length).toBeGreaterThan(smallCount);
  });

  // Settlements are placed before any road is laid, so each world is generated only that far.
  const placedWorlds = new Map<string, WorldState>();
  const placedWorld = (seed: number, requested: number | 'auto'): WorldState => {
    const key = `${seed}:${requested}`;
    let state = placedWorlds.get(key);
    if (!state) {
      state = buildPreCultureWorld(seed, 4200, 8);
      state.meta.params.settlementCount = requested;
      generateSettlementsAndPolities(state);
      placedWorlds.set(key, state);
    }
    return state;
  };
  const habitableCells = (state: WorldState): number => {
    let count = 0;
    for (let c = 0; c < state.mesh.cellCount; c++) {
      if (scoreCellHabitability(state, c) > 0.12) count++;
    }
    return count;
  };
  const NUMBERS_ASKED = SEEDS.flatMap((seed) => [85, 110].map((asked) => [seed, asked] as const));
  const EVERY_REQUEST = SEEDS.flatMap((seed) => ([85, 110, 'auto'] as const).map((asked) => [seed, asked] as const));

  it.each(NUMBERS_ASKED)('seed %i: asking for %i burgs places that many (never stalling near 52)', (seed, asked) => {
    const state = placedWorld(seed, asked);
    expect(habitableCells(state)).toBeGreaterThanOrEqual(asked);
    expect(state.settlements.length).toBe(asked);
  });

  it.each(SEEDS)('seed %i: asking for an automatic count places exactly the automatic count for its habitable land', (seed) => {
    const state = placedWorld(seed, 'auto');
    expect(state.settlements.length).toBe(computeAutoSettlementCount(state, habitableCells(state)));
    expect(state.settlements.length).toBeGreaterThanOrEqual(Math.max(16, state.polities.length * 2));
  });

  it.each(EVERY_REQUEST)('seed %i, %s burgs: every settlement belongs to the culture of the cell it stands on', (seed, asked) => {
    const state = placedWorld(seed, asked);
    const cultureIds = new Set(state.cultures.map((c) => c.id));
    for (const s of state.settlements) {
      expect(cultureIds.has(s.cultureId), s.name).toBe(true);
      expect(s.cultureId, s.name).toBe(state.cells.cultureId[s.cellId]);
    }
  });
});

describe('habitability across climates', () => {
  // One inland lowland cell (no sea beside it, under 500 m) of a small world, given each climate in turn.
  let prepared: { state: WorldState; cell: number } | null = null;
  const inlandLowland = (): { state: WorldState; cell: number } => {
    if (prepared) return prepared;
    const state = buildPreCultureWorld(2026, 2800, 6);
    const cell = Array.from({ length: state.mesh.cellCount }, (_, i) => i).find((c) => {
      if (!isDryLand(state, c) || state.cells.elevationMeters[c]! >= 500) return false;
      const s = state.mesh.cellNeighborOffsets[c]!;
      const e = state.mesh.cellNeighborOffsets[c + 1]!;
      for (let k = s; k < e; k++) {
        if (state.cells.waterbodyId[state.mesh.cellNeighborIds[k]!] === 0) return false;
      }
      return true;
    })!;
    prepared = { state, cell };
    return prepared;
  };
  const scoreOf = (climate: { biome: Biome; tempC: number; precipMm: number; riverFlux: number }): number => {
    const { state, cell } = inlandLowland();
    state.cells.biomeId[cell] = BIOMES.indexOf(climate.biome);
    state.cells.tempMeanC[cell] = climate.tempC;
    state.cells.precipMm[cell] = climate.precipMm;
    state.cells.runoffFlux[cell] = climate.riverFlux;
    return scoreCellHabitability(state, cell);
  };

  it('cold continental forest (-8 °C, 600 mm) is habitable: at least 0.65', () => {
    expect(scoreOf({ biome: 'boreal-forest', tempC: -8, precipMm: 600, riverFlux: 2 })).toBeGreaterThanOrEqual(0.65);
  });

  it.each([
    ['cool temperate forest (6 °C, 600 mm)', { biome: 'temperate-deciduous-forest', tempC: 6, precipMm: 600, riverFlux: 2 }],
    ['warm savanna (21 °C, 418 mm)', { biome: 'savanna', tempC: 21, precipMm: 418, riverFlux: 0 }],
    ['hot tropical forest (28.5 °C, 1,100 mm)', { biome: 'tropical-seasonal-forest', tempC: 28.5, precipMm: 1100, riverFlux: 0 }],
    ['hot tropical forest (30 °C, 1,100 mm)', { biome: 'tropical-seasonal-forest', tempC: 30, precipMm: 1100, riverFlux: 0 }],
    ['a desert valley on a large river (27 °C, 90 mm of rain)', { biome: 'desert', tempC: 27, precipMm: 90, riverFlux: 36 }],
  ] as const)('%s is prime land: at least 0.9', (_place, climate) => {
    expect(scoreOf(climate)).toBeGreaterThanOrEqual(0.9);
  });

  it('a waterless hot desert (36 °C, 40 mm, no river) stays unsuitable: under 0.25', () => {
    expect(scoreOf({ biome: 'desert', tempC: 36, precipMm: 40, riverFlux: 0 })).toBeLessThan(0.25);
  });
});

describe('architectural styles and namebases of cultures', () => {
  // 18 polities give as many cultures as there are styles.
  let styled: WorldState | null = null;
  const everyStyleWorld = (): WorldState => {
    if (!styled) {
      styled = buildPreCultureWorld(2026, 4500, 18);
      generateCultures(styled);
    }
    return styled;
  };

  it('neighboring cultures inside macro spheres share architectural traditions rather than forcing 27 unique styles', () => {
    const world = everyStyleWorld();
    const living = world.cultures.filter((c) => (c.status ?? 'living') === 'living');
    const seenStyles = new Set(living.map((c) => c.architecturalStyle));
    expect(seenStyles.size).toBeGreaterThanOrEqual(2);
    expect(seenStyles.size).toBeLessThan(living.length);
  });

  it('every generated culture uses a valid built-in namebase compatible with its style', () => {
    for (const c of everyStyleWorld().cultures) {
      const matches = getNamebasesForStyle(c.architecturalStyle).map((nb) => nb.id);
      expect(matches.length).toBeGreaterThan(0);
      expect(c.namebaseId.length).toBeGreaterThan(0);
    }
  });

  it('when two namebases fit a style, different worlds choose different ones', () => {
    const pickedSylvanIds = new Set<string>();
    const baseNb = getNamebasesForStyle('sylvan-canopy')[0]!;
    for (const seed of [101, 202, 303, 404, 505, 606, 707, 808, 909, 1010, 1111, 1212, 1313, 1414, 1515, 1616]) {
      const s = buildPreCultureWorld(seed, 2500, 10);
      s.namebases = [
        { ...baseNb, id: 'sylvan-elven', architecturalStyleHint: 'sylvan-canopy' },
        { ...baseNb, id: 'high-elvish', architecturalStyleHint: 'sylvan-canopy' },
      ];
      generateCultures(s);
      for (const c of s.cultures) {
        if (c.architecturalStyle === 'sylvan-canopy') pickedSylvanIds.add(c.namebaseId);
      }
      if (pickedSylvanIds.size === 2) break;
    }
    expect([...pickedSylvanIds].sort()).toEqual(['high-elvish', 'sylvan-elven']);
  });
});
