import { describe, expect, it } from 'vitest';
import { MemoryBackend, SliceRegistry } from '../src/lib/persistence/index';
import {
  builtSettingsOf,
  generateRequestFor,
  keptWorldKey,
  pendingRequestFor,
  recipeCacheKey,
  recordPipelineRequest,
  requestFor,
  retryRequest,
} from '../src/lib/persistence/recipe';
import {
  isWorldRecipe,
  WORLD_RECIPE_VERSION,
  worldRecipeSliceDef,
  worldSettingsSlice,
  type V7RecipeEdit,
  type WorldRecipe,
  type WorldSettings,
} from '../src/lib/persistence/slices/index';

const base = (): WorldSettings => worldSettingsSlice.value;
const climate = (climateBand: WorldSettings['climateBand'], temperatureOffsetC = 0): V7RecipeEdit => ({
  type: 'recomputeClimate',
  climateBand,
  temperatureOffsetC,
});

async function hydrateStoredRecipe(version: number, value: unknown) {
  const backend = new MemoryBackend();
  backend.records.set('world.recipe', { version, savedAt: 1, value });
  const reg = new SliceRegistry(backend);
  const slice = reg.define(worldRecipeSliceDef);
  const outcome = await reg.hydrate();
  return { outcome, recipe: slice.value };
}

// Identical settings → identical world (owner 2026-11-27): a world is its settings (plus user
// overrides, none yet), so the recipe holds the settings the world was built with and nothing else.
describe('recording how the world was made', () => {
  it('every recorded recipe is settings-only', () => {
    const s = base();
    const wide = { ...s, mapWidthKm: 6000 };
    const cold = { ...wide, climateBand: 'subarctic' as const, temperatureOffsetC: -5 };
    const turned: WorldSettings = { ...cold, rotationQuarterTurns: 1, orientation: 'portrait' };
    let r: WorldRecipe | null = null;
    for (const [type, settings] of [
      ['generate', s],
      ['rescale', wide],
      ['recomputeClimate', cold],
      ['generate', turned],
    ] as const) {
      r = recordPipelineRequest(r, requestFor(type, settings), settings);
      expect(r).toEqual({ base: settings, edits: [] });
    }
  });

  it('the recorded settings are a copy, not the caller’s object', () => {
    const s = { ...base(), transportTech: { ...base().transportTech } };
    const r = recordPipelineRequest(null, generateRequestFor(s), s);
    s.transportTech.rail = !s.transportTech.rail;
    expect(r.base.transportTech.rail).toBe(!s.transportTech.rail);
  });
});

describe('the pipeline request for some settings', () => {
  // The request type only labels progress: every request carries the whole target settings.
  it('is the same body whatever its label', () => {
    const s = { ...base(), seed: 31, mapWidthKm: 6000, climateBand: 'tropical' as const };
    const { type: _g, ...gen } = requestFor('generate', s);
    const { type: _r, ...rescale } = requestFor('rescale', s);
    const { type: _c, ...climateReq } = requestFor('recomputeClimate', s);
    expect(rescale).toEqual(gen);
    expect(climateReq).toEqual(gen);
  });

  // Atlas tabs design, Realms tab: every request carries the number of states, the number of
  // settlements, the world tone, and the transport technology switches.
  it('carries the seed, the realm counts, world tone, and the transport technology of the settings', () => {
    const s: WorldSettings = {
      ...base(),
      seed: 4242,
      polityCount: 5,
      settlementCount: 120,
      transportTech: { ...base().transportTech, rail: false },
      worldTone: 'low-fantasy',
    };
    const req = generateRequestFor(s);
    expect(req.worldSeed).toBe(4242);
    expect(req.params.polityCount).toBe(5);
    expect(req.params.settlementCount).toBe(120);
    expect(req.params.transportTech).toEqual(s.transportTech);
    expect(req.params.worldTone).toBe('low-fantasy');
  });
});

describe('retrying a failed request', () => {
  // The request joined the recipe when it was first posted, so recording the retry would be wrong.
  it('reposts the failed request, whatever its type, unrecorded', () => {
    const wide = { ...base(), mapWidthKm: 6000 };
    for (const req of [requestFor('rescale', wide), generateRequestFor(wide)]) {
      expect(retryRequest({ ...req, requestId: 5, cacheKey: 'k' })).toEqual({ req, record: false });
    }
  });

  it('with nothing posted there is nothing to retry', () => {
    expect(retryRequest(null)).toBeNull();
  });
});

describe('the request that takes the built world to the wanted settings', () => {
  it('is null when nothing that changes the world changed', () => {
    expect(pendingRequestFor(base(), { ...base() })).toBeNull();
  });

  it('carries the wanted settings, labelled by the one kind of change', () => {
    const s = base();
    const wide = { ...s, mapWidthKm: 6000 };
    expect(pendingRequestFor(s, wide)).toEqual(requestFor('rescale', wide));
    const cold = { ...s, climateBand: 'subarctic' as const, temperatureOffsetC: -3 };
    expect(pendingRequestFor(s, cold)).toEqual(requestFor('recomputeClimate', cold));
  });

  // Owner 2026-11-27: rotation is a generation input, so the world is generated at its rotation.
  it('a rotation change is a full generate', () => {
    const s = { ...base(), rotationQuarterTurns: 0 as const, orientation: 'landscape' as const };
    for (const turns of [1, 2, 3] as const) {
      const turned: WorldSettings = { ...s, rotationQuarterTurns: turns, orientation: turns % 2 ? 'portrait' : 'landscape' };
      expect(pendingRequestFor(s, turned)).toEqual(generateRequestFor(turned));
    }
  });

  it('is a full generate from the new settings when anything else changed, or several kinds at once', () => {
    const s = base();
    const seed = { ...s, seed: s.seed + 1 };
    expect(pendingRequestFor(s, seed)).toEqual(generateRequestFor(seed));
    const both = { ...s, mapWidthKm: 6000, climateBand: 'subarctic' as const };
    expect(pendingRequestFor(s, both)).toEqual(generateRequestFor(both));
    const rail = { ...s, transportTech: { ...s.transportTech, rail: !s.transportTech.rail } };
    expect(pendingRequestFor(s, rail)).toEqual(generateRequestFor(rail));
  });
});

describe('stored recipe validation', () => {
  it('accepts a settings-only recipe', () => {
    expect(isWorldRecipe({ base: base(), edits: [] })).toBe(true);
    expect(builtSettingsOf({ base: base(), edits: [] })).toEqual(base());
  });
  it.each<[string, unknown]>([
    ['null', null],
    ['missing edits', { base: base() }],
    ['invalid base', { base: { ...base(), seed: -1 }, edits: [] }],
    ['a recorded in-place edit', { base: base(), edits: [climate('subarctic')] }],
  ])('rejects %s', (_name, v) => {
    expect(isWorldRecipe(v)).toBe(false);
  });
});

describe('world.recipe slice', () => {
  // Owner 2026-11-27: startup never silently falls back. A stored recipe that cannot be used is a
  // failed hydrate (the boot prompt says the session could not be opened), not a fresh world.
  it.each<[string, number, unknown]>([
    ['a corrupt current recipe', worldRecipeSliceDef.version, { base: { ...base(), seed: 'x' }, edits: [] }],
    ['an invalid v7 recipe', 7, { base: base(), edits: [{ type: 'rescale', mapWidthKm: 'wide' }] }],
    ...[1, 2, 3, 4, 5, 6].map((v): [string, number, unknown] => [`a v${v} recipe`, v, { base: base(), edits: [] }]),
  ])('%s fails hydrate', async (_name, version, value) => {
    const { outcome } = await hydrateStoredRecipe(version, value);
    expect(outcome.ok).toBe(false);
  });

  // v9: every world is built by the fixed route, so a v8 recipe's settings may now give another
  // world; the settings themselves still hold.
  it('a v8 recipe keeps its settings', async () => {
    const wide = { ...base(), mapWidthKm: 6000 };
    expect(await hydrateStoredRecipe(8, { base: wide, edits: [] })).toEqual({
      outcome: { ok: true },
      recipe: { base: wide, edits: [] },
    });
  });

  it('a stored “no recipe” hydrates as no recipe at current and older versions', async () => {
    for (const version of [7, 8, 9, 10, worldRecipeSliceDef.version]) {
      expect(await hydrateStoredRecipe(version, null)).toEqual({ outcome: { ok: true }, recipe: null });
    }
  });

  it('a v10 recipe from main folds any recorded edits into final settings', async () => {
    const edits: V7RecipeEdit[] = [{ type: 'rescale', mapWidthKm: 5000 }];
    expect(await hydrateStoredRecipe(10, { base: base(), edits })).toEqual({
      outcome: { ok: true },
      recipe: { base: { ...base(), mapWidthKm: 5000 }, edits: [] },
    });
  });

  it('a v8/v9 recipe stored before worldTone existed gains DEFAULT_WORLD_TONE', async () => {
    const { worldTone: _omit, ...v3Settings } = base();
    const res = await hydrateStoredRecipe(9, { base: v3Settings, edits: [] });
    expect(res.outcome).toEqual({ ok: true });
    expect(res.recipe?.base.worldTone).toBe(base().worldTone);
  });

  // The session from main, or one made earlier on this branch, recorded in-place edits.
  it('v7 recipe with edits migrates to its final settings', async () => {
    const edits: V7RecipeEdit[] = [
      climate('subarctic'),
      { type: 'rotate', quarterTurnsCw: 1 },
      { type: 'rescale', mapWidthKm: 6000 },
      { type: 'rotate', quarterTurnsCw: 2 },
      climate('temperate-south', -5),
    ];
    const { outcome, recipe } = await hydrateStoredRecipe(7, { base: base(), edits });
    expect(outcome.ok).toBe(true);
    expect(recipe).toEqual({
      base: {
        ...base(),
        climateBand: 'temperate-south',
        temperatureOffsetC: -5,
        rotationQuarterTurns: (base().rotationQuarterTurns + 3) % 4,
        orientation: (base().rotationQuarterTurns + 3) % 2 === 1 ? 'portrait' : 'landscape',
        mapWidthKm: 6000,
      },
      edits: [],
    });
  });
});

// Every world is built by one fixed route from its settings, so whatever a request is labelled,
// the world it builds is the world of those settings and is kept under their recipe.
describe('which worlds are kept under their recipe', () => {
  it('every built world, whatever its label', () => {
    const wide = { ...base(), mapWidthKm: 6000 };
    const recipe: WorldRecipe = { base: wide, edits: [] };
    for (const type of ['generate', 'rescale', 'recomputeClimate'] as const) {
      expect(keptWorldKey(requestFor(type, wide), recipe)).toBe(recipeCacheKey(recipe));
    }
    expect(keptWorldKey(generateRequestFor(wide), null)).toBeUndefined();
  });
});

// World cache (owner, 2026-11-25): a finished world is kept under its recipe so reopening the studio
// shows it without building it again. The key must tell apart every two recipes that make
// different worlds, and only those.
describe('the key a finished world is kept under', () => {
  it('is the same for the same settings, however the recipe object keys are ordered', () => {
    const a: WorldRecipe = { base: { ...base(), mapWidthKm: 6000 }, edits: [] };
    const reversedBase = Object.fromEntries(Object.entries(a.base).reverse()) as WorldSettings;
    reversedBase.transportTech = Object.fromEntries(
      Object.entries(a.base.transportTech).reverse(),
    ) as WorldSettings['transportTech'];
    expect(recipeCacheKey(a)).toBe(recipeCacheKey(structuredClone(a)));
    expect(recipeCacheKey(a)).toBe(recipeCacheKey({ base: reversedBase, edits: [] }));
  });

  it('a different recipe version never opens a kept world', () => {
    const recipe: WorldRecipe = { base: base(), edits: [] };
    const next = JSON.parse(recipeCacheKey(recipe));
    next[0] = next[0] + 1;
    expect(JSON.stringify(next)).not.toBe(recipeCacheKey(recipe));
    expect(JSON.parse(recipeCacheKey(recipe))[0]).toBe(WORLD_RECIPE_VERSION);
  });

  it('differs when any setting differs', () => {
    const keys = [
      base(),
      { ...base(), seed: base().seed + 1 },
      { ...base(), mapWidthKm: 6000 },
      { ...base(), climateBand: 'tropical' as const },
    ].map((s) => recipeCacheKey({ base: s, edits: [] }));
    expect(new Set(keys).size).toBe(4);
  });
});
