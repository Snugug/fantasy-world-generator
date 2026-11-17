import { describe, expect, it } from 'vitest';
import {
  BIOMES,
  ARCHITECTURAL_STYLES,
  FANTASY_ARCHITECTURAL_STYLES,
  HISTORICAL_ARCHITECTURAL_STYLES,
  PIN_CULTURE,
  createEmptyWorldCells,
  createWorldMeta,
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
import { getNamebasesForStyle } from '../src/namebases.js';
import {
  computeAutoSettlementCount,
  generateSettlementsAndPolities,
  scoreCellHabitability,
} from '../src/polities.js';

const CANONICAL_NAMEBASE_IDS = new Set<string>([
  'classical-greek',
  'classical-latin',
  'medieval-romance',
  'old-germanic',
  'old-norse',
  'old-east-slavic',
  'classical-arabic',
  'classical-persian',
  'ancient-hebrew',
  'akkadian-sumerian',
  'ancient-egyptian',
  'sanskrit',
  'khmer-mon',
  'classical-chinese',
  'turko-mongolic',
  'mande-yoruba',
  'bantu-swahili',
  'muskogean-cahokian',
  'ancestral-puebloan',
  'classical-nahuatl',
  'classic-mayan',
  'imperial-quechua',
  'proto-polynesian',
  'khuzdul-dwarven',
  'shire-halfling',
  'sylvan-elven',
  'high-elvish',
  'goblinoid',
  'underdark-drow',
  'xianxia-immortal',
  'abyssal-naga',
  'primordial-titan',
  'draconic',
  'black-orcish',
  'giant-jotun',
  'celestial-empyrean',
  'infernal-abyssal',
  'chitin-hive',
  'verdant-flora',
  'axiomatic-modron',
]);

const HISTORICAL_SET = new Set<string>(HISTORICAL_ARCHITECTURAL_STYLES);
const FANTASY_SET = new Set<string>(FANTASY_ARCHITECTURAL_STYLES);
const ALL_STYLES_SET = new Set<string>(ARCHITECTURAL_STYLES);

function buildPreCultureWorld(
  worldSeed: number,
  targetCellCount: number = 3500,
  polityCount: number = 8,
): WorldState {
  const meta = createWorldMeta(worldSeed, { targetCellCount, polityCount });
  const mesh = buildMesh(meta);
  const state: WorldState = {
    meta,
    mesh,
    cells: createEmptyWorldCells(mesh.cellCount),
    waterbodies: [],
    landmassPolygons: [],
    rivers: [],
    cultures: [],
    religions: [],
    namebases: [],
    polities: [],
    settlements: [],
    routes: [],
  };
  generateTopology(state);
  generateClimateAndHydrology(state);
  generateBiomes(state);
  return state;
}

describe('Culture Spread, Majority Rule & Adaptive Burgs (Track 1D)', () => {
  const SEEDS = [2026, 42, 777] as const;

  it('populates cultures across 100% of dry land, leaves water at 0, uses canonical namebases, and mixes historical & fantasy styles', () => {
    for (const seed of SEEDS) {
      const state = buildPreCultureWorld(seed, 3500, 8);
      generateCultures(state);

      expect(state.cultures.length).toBeGreaterThanOrEqual(12); // 8 major + 4 minority
      const validIds = new Set(state.cultures.map((c) => c.id));
      expect(validIds.size).toBe(state.cultures.length);

      const names = new Set(state.cultures.map((c) => c.name));
      expect(names.size).toBe(state.cultures.length);

      let historicalCount = 0;
      let fantasyCount = 0;
      let majorCount = 0;
      let minorityCount = 0;

      for (const culture of state.cultures) {
        expect(culture.id).toBeGreaterThan(0);
        expect(ALL_STYLES_SET.has(culture.architecturalStyle)).toBe(true);
        const dynamicMatches = new Set(
          getNamebasesForStyle(culture.architecturalStyle).map((nb) => nb.id),
        );
        expect(
          CANONICAL_NAMEBASE_IDS.has(culture.namebaseId) ||
            dynamicMatches.has(culture.namebaseId),
        ).toBe(true);
        if (HISTORICAL_SET.has(culture.architecturalStyle)) historicalCount++;
        if (FANTASY_SET.has(culture.architecturalStyle)) fantasyCount++;
        if (culture.expansionism >= 1.15 && culture.expansionism <= 1.75) majorCount++;
        if (culture.expansionism >= 0.35 && culture.expansionism <= 0.65) minorityCount++;
      }

      expect(historicalCount).toBeGreaterThan(0);
      expect(fantasyCount).toBeGreaterThan(0);
      expect(majorCount).toBe(8);
      expect(minorityCount).toBe(4);

      let dryLandCount = 0;
      for (let c = 0; c < state.mesh.cellCount; c++) {
        const isDryLand =
          state.cells.elevationMeters[c]! >= 0 && state.cells.waterbodyId[c] === -1;
        const cid = state.cells.cultureId[c]!;
        if (isDryLand) {
          dryLandCount++;
          expect(cid).toBeGreaterThan(0);
          expect(validIds.has(cid)).toBe(true);
        } else {
          expect(cid).toBe(0);
        }
      }
      expect(dryLandCount).toBeGreaterThan(200);
    }
  });

  it('preserves PIN_CULTURE cells and pinned Culture records on regeneration', () => {
    const state = buildPreCultureWorld(2026, 2500, 6);
    generateCultures(state);

    const pinnedCulture = state.cultures[0]!;
    pinnedCulture.pinned = true;
    pinnedCulture.name = 'Pinned Elder Culture';

    const targetLandCell = Array.from({ length: state.mesh.cellCount }, (_, i) => i).find(
      (c) =>
        state.cells.elevationMeters[c]! >= 0 &&
        state.cells.waterbodyId[c] === -1 &&
        c !== pinnedCulture.originCellId,
    )!;
    state.cells.cultureId[targetLandCell] = 77;
    state.cells.pinnedMask[targetLandCell] = state.cells.pinnedMask[targetLandCell]! | PIN_CULTURE;

    generateCultures(state);

    expect(
      state.cultures.some(
        (c) => c.id === pinnedCulture.id && c.name === 'Pinned Elder Culture' && c.pinned,
      ),
    ).toBe(true);
    expect(state.cells.cultureId[targetLandCell]).toBe(77);

    const validIds = new Set(state.cultures.map((c) => c.id));
    for (let c = 0; c < state.mesh.cellCount; c++) {
      const isDryLand = state.cells.elevationMeters[c]! >= 0 && state.cells.waterbodyId[c] === -1;
      if (!isDryLand) {
        expect(state.cells.cultureId[c]).toBe(0);
      } else if (c !== targetLandCell) {
        expect(validIds.has(state.cells.cultureId[c]!)).toBe(true);
      }
    }
  });

  it('is byte-identical across repeated runs of generateSettlementsAndPolities with the same seed', () => {
    for (const seed of SEEDS) {
      const s1 = buildPreCultureWorld(seed, 3500, 7);
      const s2 = buildPreCultureWorld(seed, 3500, 7);

      generateSettlementsAndPolities(s1);
      generateSettlementsAndPolities(s2);

      expect(s1.cultures).toEqual(s2.cultures);
      expect(s1.polities).toEqual(s2.polities);
      expect(s1.settlements).toEqual(s2.settlements);
      expect(Array.from(s1.cells.cultureId)).toEqual(Array.from(s2.cells.cultureId));
      expect(Array.from(s1.cells.polityId)).toEqual(Array.from(s2.cells.polityId));
    }
  });

  it('allows cultural border crossings while guaranteeing > 50% primary culture majority in every polity', () => {
    for (const seed of SEEDS) {
      const world = generateWorld({
        worldSeed: seed,
        targetCellCount: 4200,
        polityCount: 8,
        settlementCount: 90,
      });

      expect(world.polities.length).toBeGreaterThanOrEqual(4);
      const cultureIds = new Set(world.cultures.map((c) => c.id));

      expect(world.namebases.length).toBe(40);
      expect(world.rivers.every((r) => r.name.endsWith(' River') && r.name.length > 6)).toBe(true);
      expect(world.polities.every((p) => p.name.length > 0)).toBe(true);
      expect(world.settlements.every((s) => s.name.length > 0)).toBe(true);

      let politiesWithMinorities = 0;
      for (const polity of world.polities) {
        expect(cultureIds.has(polity.dominantCultureId)).toBe(true);
        let total = 0;
        let domCount = 0;
        for (let c = 0; c < world.mesh.cellCount; c++) {
          if (
            world.cells.elevationMeters[c]! >= 0 &&
            world.cells.waterbodyId[c] === -1 &&
            world.cells.polityId[c] === polity.id
          ) {
            total++;
            if (world.cells.cultureId[c] === polity.dominantCultureId) domCount++;
          }
        }
        expect(total).toBeGreaterThan(0);
        const share = domCount / total;
        expect(
          share,
          `seed=${seed} polity=${polity.name} domCulture=${polity.dominantCultureId} domCount=${domCount}/${total}`,
        ).toBeGreaterThan(0.5);
        if (share < 1.0) politiesWithMinorities++;
      }

      expect(politiesWithMinorities).toBeGreaterThanOrEqual(1);
    }
  });

  it('scales settlementCount reliably to 85, 110, and scale-aware auto without stalling at ~52 and sets valid settlement.cultureId', () => {
    // Verify computeAutoSettlementCount across regional (600km), continental (3200km), and hemispheric (12000km) scales on 32k mesh
    const mockRegional = {
      meta: createWorldMeta(2026, { targetCellCount: 32000, polityCount: 8, mapWidthKm: 600 }),
      mesh: { cellCount: 32000 },
    } as WorldState;
    const mock32k = {
      meta: createWorldMeta(2026, { targetCellCount: 32000, polityCount: 8 }),
      mesh: { cellCount: 32000 },
    } as WorldState;
    const mockHemispheric = {
      meta: createWorldMeta(2026, { targetCellCount: 32000, polityCount: 8, mapWidthKm: 12_000 }),
      mesh: { cellCount: 32000 },
    } as WorldState;
    const autoRegional = computeAutoSettlementCount(mockRegional, 12_000);
    const autoMid = computeAutoSettlementCount(mock32k, 12_000);
    const autoHigh = computeAutoSettlementCount(mockHemispheric, 12_000);
    expect(autoRegional).toBeLessThan(120);
    expect(autoMid).toBeGreaterThanOrEqual(240);
    expect(autoMid).toBeLessThanOrEqual(400);
    expect(autoHigh).toBeGreaterThanOrEqual(550);
    expect(autoHigh).toBeLessThanOrEqual(850);
    expect(autoHigh).toBeGreaterThan(autoMid);
    expect(autoMid).toBeGreaterThan(autoRegional);

    // Rescaling an 'auto' world increases settlements while keeping terrain elevations intact
    const autoWorld = generateWorld({
      worldSeed: 2026,
      targetCellCount: 2800,
      mapWidthKm: 1600,
      polityCount: 6,
      settlementCount: 'auto',
    });
    const smallCount = autoWorld.settlements.length;
    const origElev = Float32Array.from(autoWorld.cells.elevationMeters);
    rescaleWorldState(autoWorld, 12_000);
    expect(autoWorld.cells.elevationMeters).toEqual(origElev);
    expect(autoWorld.settlements.length).toBeGreaterThan(smallCount);

    // Habitability spans cold-continental (-10°C) through hot tropical/savanna (30°C) and arid rivers
    const savCell = Array.from({ length: autoWorld.mesh.cellCount }, (_, i) => i).find((c) => {
      if (
        autoWorld.cells.waterbodyId[c] !== -1 ||
        autoWorld.cells.elevationMeters[c]! < 0 ||
        autoWorld.cells.elevationMeters[c]! >= 500
      ) {
        return false;
      }
      const s = autoWorld.mesh.cellNeighborOffsets[c]!;
      const e = autoWorld.mesh.cellNeighborOffsets[c + 1]!;
      for (let k = s; k < e; k++) {
        if (autoWorld.cells.waterbodyId[autoWorld.mesh.cellNeighborIds[k]!] === 0) return false;
      }
      return true;
    });
    if (savCell !== undefined) {
      const origBiome = autoWorld.cells.biomeId[savCell]!;
      const origTemp = autoWorld.cells.tempMeanC[savCell]!;
      const origPrecip = autoWorld.cells.precipMm[savCell]!;
      const origFlux = autoWorld.cells.runoffFlux[savCell]!;

      // Cold-continental (-8°C, 600mm, boreal-forest)
      autoWorld.cells.biomeId[savCell] = BIOMES.indexOf('boreal-forest');
      autoWorld.cells.tempMeanC[savCell] = -8;
      autoWorld.cells.precipMm[savCell] = 600;
      autoWorld.cells.runoffFlux[savCell] = 2;
      expect(scoreCellHabitability(autoWorld, savCell)).toBeGreaterThanOrEqual(0.65);

      // Cool-temperate (+6°C, 600mm, temperate-deciduous-forest)
      autoWorld.cells.biomeId[savCell] = BIOMES.indexOf('temperate-deciduous-forest');
      autoWorld.cells.tempMeanC[savCell] = 6;
      expect(scoreCellHabitability(autoWorld, savCell)).toBeGreaterThanOrEqual(0.9);

      // Warm savanna (21°C / 70°F, 418mm)
      autoWorld.cells.biomeId[savCell] = BIOMES.indexOf('savanna');
      autoWorld.cells.tempMeanC[savCell] = 21;
      autoWorld.cells.precipMm[savCell] = 418;
      autoWorld.cells.runoffFlux[savCell] = 0;
      expect(scoreCellHabitability(autoWorld, savCell)).toBeGreaterThanOrEqual(0.9);

      // Hot tropical (28.5°C and 30°C, 1100mm)
      autoWorld.cells.biomeId[savCell] = BIOMES.indexOf('tropical-seasonal-forest');
      autoWorld.cells.precipMm[savCell] = 1100;
      autoWorld.cells.tempMeanC[savCell] = 28.5;
      expect(scoreCellHabitability(autoWorld, savCell)).toBeGreaterThanOrEqual(0.9);
      autoWorld.cells.tempMeanC[savCell] = 30;
      expect(scoreCellHabitability(autoWorld, savCell)).toBeGreaterThanOrEqual(0.9);

      // Arid alluvial river valley (27°C, 90mm rain, strong runoffFlux = 36)
      autoWorld.cells.biomeId[savCell] = BIOMES.indexOf('desert');
      autoWorld.cells.tempMeanC[savCell] = 27;
      autoWorld.cells.precipMm[savCell] = 90;
      autoWorld.cells.runoffFlux[savCell] = 36;
      expect(scoreCellHabitability(autoWorld, savCell)).toBeGreaterThanOrEqual(0.9);

      // Hyper-arid waterless desert (36°C, 40mm, runoffFlux = 0) stays unsuitable
      autoWorld.cells.tempMeanC[savCell] = 36;
      autoWorld.cells.precipMm[savCell] = 40;
      autoWorld.cells.runoffFlux[savCell] = 0;
      expect(scoreCellHabitability(autoWorld, savCell)).toBeLessThan(0.25);

      autoWorld.cells.biomeId[savCell] = origBiome;
      autoWorld.cells.tempMeanC[savCell] = origTemp;
      autoWorld.cells.precipMm[savCell] = origPrecip;
      autoWorld.cells.runoffFlux[savCell] = origFlux;
    }

    for (const seed of SEEDS) {
      for (const requested of [85, 110, 'auto'] as const) {
        const state = buildPreCultureWorld(seed, 4200, 8);
        state.meta.params.settlementCount = requested;
        generateSettlementsAndPolities(state);

        let habitableCount = 0;
        for (let c = 0; c < state.mesh.cellCount; c++) {
          if (scoreCellHabitability(state, c) > 0.12) habitableCount++;
        }

        const expectedCount =
          requested === 'auto'
            ? computeAutoSettlementCount(state, habitableCount)
            : Math.min(habitableCount, requested);

        expect(state.settlements.length).toBe(expectedCount);
        if (typeof requested === 'number') {
          expect(state.settlements.length).toBeGreaterThanOrEqual(requested);
        } else {
          expect(state.settlements.length).toBeGreaterThanOrEqual(
            Math.max(16, state.polities.length * 2),
          );
        }

        const validCultureIds = new Set(state.cultures.map((c) => c.id));
        for (const s of state.settlements) {
          expect(s.cultureId).toBeGreaterThan(0);
          expect(validCultureIds.has(s.cultureId)).toBe(true);
          expect(s.cultureId).toBe(state.cells.cultureId[s.cellId]);
        }
      }
    }
  });

  it('covers all 27 architectural styles (including clockwork-automaton -> axiomatic-modron) and dynamically selects among matching namebases', () => {
    expect(ARCHITECTURAL_STYLES.length).toBe(27);

    // 18 major + 9 minority = 27 cultures, exercising every style in ARCHITECTURAL_STYLES
    const fullStyleState = buildPreCultureWorld(2026, 4500, 18);
    generateCultures(fullStyleState);

    expect(fullStyleState.cultures.length).toBe(27);
    const seenStyles = new Set(fullStyleState.cultures.map((c) => c.architecturalStyle));
    expect(seenStyles.size).toBe(27);
    for (const style of ARCHITECTURAL_STYLES) {
      expect(seenStyles.has(style)).toBe(true);
    }

    const clockwork = fullStyleState.cultures.find(
      (c) => c.architecturalStyle === 'clockwork-automaton',
    );
    expect(clockwork).toBeDefined();
    expect(clockwork!.namebaseId).toBe('axiomatic-modron');

    // Verify dynamic selection across multiple matching namebases via state.namebases / getNamebasesForStyle
    const pickedSylvanIds = new Set<string>();
    const baseNb = getNamebasesForStyle('sylvan-canopy')[0]!;
    for (const seed of [101, 202, 303, 404, 505, 606, 707, 808]) {
      const s = buildPreCultureWorld(seed, 2500, 10);
      s.namebases = [
        { ...baseNb, id: 'sylvan-elven', architecturalStyleHint: 'sylvan-canopy' },
        { ...baseNb, id: 'high-elvish', architecturalStyleHint: 'sylvan-canopy' },
      ];
      generateCultures(s);
      for (const c of s.cultures) {
        if (c.architecturalStyle === 'sylvan-canopy') {
          pickedSylvanIds.add(c.namebaseId);
        }
      }
    }
    expect(pickedSylvanIds.has('sylvan-elven')).toBe(true);
    expect(pickedSylvanIds.has('high-elvish')).toBe(true);
  });
});
