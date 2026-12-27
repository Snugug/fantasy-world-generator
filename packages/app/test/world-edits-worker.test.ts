/**
 * Claims about worlds with hand edits on the worker's fixed route (issue #44): a country keeps the
 * name it was given however its world is reached, and a name never changes what is generated.
 *
 * Generations: the unedited base and wide worlds (shared store, made once per machine), one base
 * generated with edits, and one full rebuild from settings and edits. Width re-runs settlements
 * and countries (`settlementCount: 'auto'`), which is what makes these claims worth checking.
 */
import { describe, expect, it } from 'vitest';
import { BIOMES, getDefaultMapWidthKmForTemplate, withRename, type WorldEdit, type WorldState } from '@fantasy-maps/core';
import { generateWorld, landFingerprintOf, recomputeWorldClimate, rescaleWorldState, setFinishEdits } from '@fantasy-maps/worldgen';
import { buildWorldForSettings, WorldStages, type GenerateParams, type StageFns } from '../src/worker/world-stages.js';
import { orphanedFinishEdits, showNames } from '../src/worker/world-names.js';
import { hashWorldState } from '../../worldgen/test/helpers/hash-world.js';
import { cachedWorld } from '../../worldgen/test/helpers/world-cache.js';

const SEED = 4401;
const BASE_KM = getDefaultMapWidthKmForTemplate('continents');
const WIDE_KM = Math.round(BASE_KM * 1.5);
const at = (mapWidthKm: number): GenerateParams => ({
  template: 'continents',
  targetCellCount: 2000,
  settlementCount: 'auto',
  mapWidthKm,
});

const buildBase = (): WorldState => buildWorldForSettings(4401, { template: 'continents', targetCellCount: 2000, settlementCount: 'auto' });
const buildWide = (): WorldState =>
  buildWorldForSettings(4401, {
    template: 'continents',
    targetCellCount: 2000,
    settlementCount: 'auto',
    mapWidthKm: Math.round(getDefaultMapWidthKmForTemplate('continents') * 1.5),
  });
const plainBase = (): WorldState => cachedWorld('edits-worker-base-4401', buildBase);
const plainWide = (): WorldState => cachedWorld('edits-worker-wide-4401', buildWide);

const realFns: StageFns = {
  generate: (seed, params, edits) => generateWorld({ worldSeed: seed, ...params }, { edits }),
  rescale: (state, mapWidthKm) => void rescaleWorldState(state, mapWidthKm),
  climate: (state, o) => void recomputeWorldClimate(state, o),
  clone: (state) => structuredClone(state),
};

/** Renames of the base world's first two countries: one to a name generation gives free cities, one to a neighbour's name. */
function baseRenames(): WorldEdit[] {
  const [a, b, c] = plainBase().polities;
  const one = withRename([], { id: a!.id, was: a!.name, name: 'Free City of Test' });
  return withRename(one, { id: b!.id, was: b!.name, name: c!.name });
}

/** The unedited wide world with `edits` applied to it: what any route to that world must give. */
function wideWith(edits: WorldEdit[]): WorldState {
  const world = structuredClone(plainWide());
  setFinishEdits(world, edits);
  return world;
}

describe('a renamed world on the fixed route', () => {
  it('a Width change after a rename gives the wide world with the same edits, and nothing else changes', () => {
    const edits = baseRenames();
    const stages = new WorldStages(realFns);
    const base = stages.build(SEED, at(BASE_KM), edits).state;
    expect(base.polities[0]!.name).toBe('Free City of Test');
    stages.keep(SEED, at(BASE_KM), base, edits);

    const wide = stages.build(SEED, at(WIDE_KM), edits);
    expect(wide.resumedFrom).toBe('base');
    showNames(wide.state, edits);
    expect(hashWorldState(wide.state)).toBe(hashWorldState(wideWith(edits)));

    // A rename applies only where the country's generated name at this width is the name it replaced.
    for (const [i, edit] of edits.entries()) {
      if (edit.kind !== 'rename') continue;
      const generated = plainWide().polities.find((p) => p.id === edit.id)?.name;
      const shown = wide.state.polities.find((p) => p.id === edit.id)?.name;
      expect(shown).toBe(generated === edit.was ? edit.name : generated);
      expect(orphanedFinishEdits(wide.state, edits).includes(i)).toBe(generated !== edit.was);
    }

    showNames(wide.state, []);
    expect(hashWorldState(wide.state)).toBe(hashWorldState(plainWide()));
  });

  it('a country renamed at another width keeps its name when the world is rebuilt from settings and edits', () => {
    const first = plainWide().polities[0]!;
    const edits = withRename([], { id: first.id, was: first.name, name: 'Aldmoor' });
    const rebuilt = buildWorldForSettings(SEED, at(WIDE_KM), edits);
    expect(rebuilt.polities[0]!.name).toBe('Aldmoor');
    expect(orphanedFinishEdits(rebuilt, edits)).toEqual([]);
    expect(hashWorldState(rebuilt)).toBe(hashWorldState(wideWith(edits)));
  });

  it('showing the names a world already has changes nothing', () => {
    const first = plainWide().polities[0]!;
    const edits = withRename([], { id: first.id, was: first.name, name: 'Aldmoor' });
    const world = wideWith(edits);
    const before = world.polities;
    showNames(world, edits);
    expect(world.polities).toBe(before);
  });
});

describe('what a rename costs', () => {
  it('runs no generation step: the world resumes from its kept last stage', () => {
    const calls = { generate: 0, rescale: 0, climate: 0 };
    const stub = { meta: {}, polities: [] } as unknown as WorldState;
    const stages = new WorldStages({
      generate: () => (calls.generate++, structuredClone(stub)),
      rescale: () => void calls.rescale++,
      climate: () => void calls.climate++,
      clone: (state) => structuredClone(state),
    });
    const params: GenerateParams = { ...at(WIDE_KM), climateBand: 'subarctic' };
    stages.build(SEED, params);
    const rename: WorldEdit = { kind: 'rename', entity: 'polity', id: 1, was: 'A', name: 'B' };
    expect(stages.build(SEED, params, [rename]).resumedFrom).toBe('climate');
    expect(calls).toEqual({ generate: 1, rescale: 1, climate: 1 });
  });

  it('paint is part of the base: two paint records are two generations', () => {
    let generated = 0;
    const stub = { meta: {}, polities: [] } as unknown as WorldState;
    const stages = new WorldStages({
      generate: () => (generated++, structuredClone(stub)),
      rescale: () => {},
      climate: () => {},
      clone: (state) => structuredClone(state),
    });
    const paint = (biome: number): WorldEdit => ({ kind: 'paintBiome', land: '0'.repeat(16), cells: [1], biomes: [biome] });
    stages.build(SEED, at(BASE_KM), [paint(2)]);
    stages.build(SEED, at(BASE_KM), [paint(2)]);
    stages.build(SEED, at(BASE_KM), [paint(3)]);
    expect(generated).toBe(2);
  });
});

describe('a painted world on the fixed route', () => {
  it('holds its paint at another width and climate', () => {
    const plain = buildBase();
    const isDry = (c: number): boolean => plain.cells.elevationMeters[c]! >= 0 && plain.cells.waterbodyId[c] === -1;
    const cells = Array.from({ length: plain.mesh.cellCount }, (_, c) => c).filter(isDry).slice(0, 4);
    const desert = BIOMES.indexOf('desert');
    const tundra = BIOMES.indexOf('tundra');
    const biomes = cells.map((c) => (plain.cells.biomeId[c] === desert ? tundra : desert));
    const paint: WorldEdit = { kind: 'paintBiome', land: landFingerprintOf(plain), cells, biomes };

    const world = buildWorldForSettings(SEED, { ...at(WIDE_KM), climateBand: 'subarctic' }, [paint]);
    expect(cells.map((c) => world.cells.biomeId[c])).toEqual(biomes);
    expect(orphanedFinishEdits(world, [paint])).toEqual([]);
  });
});

describe('paint a world does not carry', () => {
  const paint: WorldEdit = { kind: 'paintBiome', land: 'a'.repeat(16), cells: [1], biomes: [2] };
  const rename: WorldEdit = { kind: 'rename', entity: 'polity', id: 1, was: 'Aldor', name: 'Aldmoor' };
  const carrying = (paintedLand?: string) => ({ meta: { paintedLand, finishEdits: [rename] } }) as unknown as WorldState;

  it('is reported when the world was generated without it, or with paint for other land', () => {
    expect(orphanedFinishEdits(carrying(), [paint, rename])).toEqual([0]);
    expect(orphanedFinishEdits(carrying('b'.repeat(16)), [paint, rename])).toEqual([0]);
  });

  it('is not reported when the world was generated with paint for that land', () => {
    expect(orphanedFinishEdits(carrying('a'.repeat(16)), [paint, rename])).toEqual([]);
  });
});
