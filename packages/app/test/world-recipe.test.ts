import { describe, expect, it } from 'vitest';
import { MemoryBackend, SliceRegistry } from '../src/lib/persistence/index';
import {
  builtSettingsOf,
  generateRequestFor,
  pendingRequestFor,
  recipeCacheKey,
  recordPipelineRequest,
  retryRequest,
} from '../src/lib/persistence/recipe';
import {
  isWorldRecipe,
  MAX_RECIPE_EDITS,
  worldRecipeSliceDef,
  worldSettingsSlice,
  type RecipeEdit,
  type WorldRecipe,
  type WorldSettings,
} from '../src/lib/persistence/slices/index';

const base = (): WorldSettings => worldSettingsSlice.value;
const generateReq = (s: WorldSettings) => generateRequestFor(s);
const climate = (climateBand: WorldSettings['climateBand'], temperatureOffsetC = 0): RecipeEdit => ({
  type: 'recomputeClimate',
  climateBand,
  temperatureOffsetC,
});

// Session persistence design: a saved world is described by the settings of its last full
// generate plus the in-place edits made since, so a reload can rebuild exactly that world.
describe('recording how the world was made', () => {
  it('a generate starts a recipe from the settings it generated with', () => {
    const s = { ...base(), seed: 7 };
    expect(recordPipelineRequest(null, generateReq(s), s)).toEqual({ base: s, edits: [] });
  });

  it('records in-place edits in order with the worker payloads', () => {
    const s = base();
    let r = recordPipelineRequest(null, generateReq(s), s);
    r = recordPipelineRequest(r, { type: 'recomputeClimate', climateBand: 'subarctic', temperatureOffsetC: -5 }, s);
    r = recordPipelineRequest(r, { type: 'rescale', mapWidthKm: 6000 }, s);
    r = recordPipelineRequest(r, { type: 'rotate', quarterTurnsCw: 1 }, s);
    expect(r?.edits).toEqual([
      { type: 'recomputeClimate', climateBand: 'subarctic', temperatureOffsetC: -5 },
      { type: 'rescale', mapWidthKm: 6000 },
      { type: 'rotate', quarterTurnsCw: 1 },
    ]);
  });

  it('defaults an omitted rotate to one quarter turn', () => {
    const s = base();
    const r = recordPipelineRequest({ base: s, edits: [] }, { type: 'rotate' }, s);
    expect(r?.edits).toEqual([{ type: 'rotate', quarterTurnsCw: 1 }]);
  });

  it('a later generate resets the edit list and the base', () => {
    const s = base();
    const edited: WorldRecipe = { base: s, edits: [climate('subarctic')] };
    const next = { ...s, seed: 99 };
    expect(recordPipelineRequest(edited, generateReq(next), next)).toEqual({ base: next, edits: [] });
  });

  it('an edit without a known base leaves no recipe', () => {
    expect(recordPipelineRequest(null, { type: 'rescale', mapWidthKm: 6000 }, base())).toBeNull();
  });

  it('does not merge consecutive edits (merging is not exact in the generator)', () => {
    const s = base();
    let r: WorldRecipe | null = { base: s, edits: [] };
    r = recordPipelineRequest(r, { type: 'rotate', quarterTurnsCw: 1 }, s);
    r = recordPipelineRequest(r, { type: 'rotate', quarterTurnsCw: 1 }, s);
    r = recordPipelineRequest(r, { type: 'recomputeClimate', climateBand: 'subarctic', temperatureOffsetC: 0 }, s);
    r = recordPipelineRequest(r, { type: 'recomputeClimate', climateBand: 'tropical', temperatureOffsetC: 0 }, s);
    r = recordPipelineRequest(r, { type: 'rescale', mapWidthKm: 6000 }, s);
    r = recordPipelineRequest(r, { type: 'rescale', mapWidthKm: 7000 }, s);
    expect(r?.edits.map((e) => e.type)).toEqual([
      'rotate',
      'rotate',
      'recomputeClimate',
      'recomputeClimate',
      'rescale',
      'rescale',
    ]);
  });

  it('drops the recipe once the edit list would exceed the bound', () => {
    const s = base();
    const full: WorldRecipe = {
      base: s,
      edits: Array.from({ length: MAX_RECIPE_EDITS }, () => ({ type: 'rotate', quarterTurnsCw: 1 }) as RecipeEdit),
    };
    expect(isWorldRecipe(full)).toBe(true);
    expect(recordPipelineRequest(full, { type: 'rotate', quarterTurnsCw: 1 }, s)).toBeNull();
  });
});

describe('retrying a failed request', () => {
  // The edit joined the recipe when it was first posted, so recording the retry would double it.
  it('a failed edit is retried as the same request and is not recorded a second time', () => {
    const edit = { type: 'rescale', mapWidthKm: 6000 } as const;
    expect(retryRequest({ ...edit, requestId: 5 })).toEqual({ req: edit, record: false });
  });

  it('a failed generate or rotate (or nothing) is retried as a full generate', () => {
    expect(retryRequest(null)).toBeNull();
    expect(retryRequest({ ...generateReq(base()), requestId: 1 })).toBeNull();
    expect(retryRequest({ type: 'rotate', quarterTurnsCw: 1, requestId: 2 })).toBeNull();
  });
});

describe('settings of the saved world', () => {
  it('the settings a saved world was built with are its base settings with every edit applied in order', () => {
    const s = base();
    const recipe: WorldRecipe = {
      base: s,
      edits: [
        climate('subarctic'),
        { type: 'rotate', quarterTurnsCw: 1 },
        { type: 'rescale', mapWidthKm: 6000 },
        climate('temperate-south', -5),
      ],
    };
    expect(builtSettingsOf(recipe)).toEqual({
      ...s,
      climateBand: 'temperate-south',
      temperatureOffsetC: -5,
      rotationQuarterTurns: 1,
      orientation: 'portrait',
      mapWidthKm: 6000,
    });
  });
});

describe('the request that takes the built world to the wanted settings', () => {
  it('is null when nothing that changes the world changed', () => {
    expect(pendingRequestFor(base(), { ...base() })).toBeNull();
  });

  it('is the in-place edit when only the width, the climate or the rotation changed', () => {
    const s = base();
    expect(pendingRequestFor(s, { ...s, mapWidthKm: 6000 })).toEqual({ type: 'rescale', mapWidthKm: 6000 });
    expect(pendingRequestFor(s, { ...s, climateBand: 'subarctic', temperatureOffsetC: -3 })).toEqual(
      climate('subarctic', -3),
    );
    const turned: WorldSettings = { ...s, rotationQuarterTurns: 3, orientation: 'portrait' };
    expect(pendingRequestFor({ ...s, rotationQuarterTurns: 0 }, turned)).toEqual({ type: 'rotate', quarterTurnsCw: 3 });
  });

  it('is a full generate from the new settings when anything else changed, or several kinds at once', () => {
    const s = base();
    const seed = { ...s, seed: s.seed + 1 };
    expect(pendingRequestFor(s, seed)).toEqual(generateReq(seed));
    const both = { ...s, mapWidthKm: 6000, climateBand: 'subarctic' as const };
    expect(pendingRequestFor(s, both)).toEqual(generateReq(both));
    const rail = { ...s, transportTech: { ...s.transportTech, rail: !s.transportTech.rail } };
    expect(pendingRequestFor(s, rail)).toEqual(generateReq(rail));
  });
});

describe('stored recipe validation', () => {
  const ok = (): WorldRecipe => ({ base: base(), edits: [climate('subarctic')] });
  it('accepts a valid recipe', () => {
    expect(isWorldRecipe(ok())).toBe(true);
  });
  it.each<[string, unknown]>([
    ['null', null],
    ['missing edits', { base: base() }],
    ['invalid base', { base: { ...base(), seed: -1 }, edits: [] }],
    ['unknown edit type', { base: base(), edits: [{ type: 'generate' }] }],
    ['bad climate band', { base: base(), edits: [{ type: 'recomputeClimate', climateBand: 'x', temperatureOffsetC: 0 }] }],
    ['bad temperature', { base: base(), edits: [{ type: 'recomputeClimate', climateBand: 'temperate', temperatureOffsetC: Number.NaN }] }],
    ['width out of range', { base: base(), edits: [{ type: 'rescale', mapWidthKm: 1 }] }],
    ['bad rotation', { base: base(), edits: [{ type: 'rotate', quarterTurnsCw: 0 }] }],
    [
      'too many edits',
      { base: base(), edits: Array.from({ length: MAX_RECIPE_EDITS + 1 }, () => ({ type: 'rotate', quarterTurnsCw: 1 })) },
    ],
  ])('rejects %s', (_name, v) => {
    expect(isWorldRecipe(v)).toBe(false);
  });
});

describe('world.recipe slice', () => {
  it('a corrupt stored recipe hydrates to no recipe, and restore generates from the settings', async () => {
    const backend = new MemoryBackend();
    backend.records.set('world.recipe', {
      version: worldRecipeSliceDef.version,
      savedAt: 1,
      value: { base: base(), edits: [{ type: 'rescale', mapWidthKm: 'wide' }] },
    });
    const reg = new SliceRegistry(backend);
    const slice = reg.define(worldRecipeSliceDef);
    await reg.hydrate();
    expect(slice.value).toBeNull();
    expect(builtSettingsOf(slice.value)).toBeNull();
  });
});

describe('world.recipe v1', () => {
  it('a v1 recipe (made by an older generator) hydrates to no recipe, so restore regenerates', async () => {
    const backend = new MemoryBackend();
    backend.records.set('world.recipe', {
      version: 1,
      savedAt: 1,
      value: { base: { ...base(), settlementCount: 80 }, edits: [climate('subarctic')] },
    });
    const reg = new SliceRegistry(backend);
    const slice = reg.define(worldRecipeSliceDef);
    await reg.hydrate();
    expect(slice.value).toBeNull();
  });
});

describe('world.recipe before v10', () => {
  // v2..v9 were recorded by generators whose output has since changed (Wave 1, Wave 2A, Wave 2B religions,
  // Group 1A languages, Group 1B provinces & municipalities, tectonic continents, Group 1C cultures & architecture),
  // so none can replay to the world it recorded.
  it.each([2, 3, 4, 5, 6, 7, 8, 9])('a stored v%i recipe hydrates to no recipe, so restore regenerates', async (version) => {
    const backend = new MemoryBackend();
    const edits: RecipeEdit[] = [{ type: 'rotate', quarterTurnsCw: 1 }];
    backend.records.set('world.recipe', { version, savedAt: 1, value: { base: base(), edits } });
    const reg = new SliceRegistry(backend);
    const slice = reg.define(worldRecipeSliceDef);
    await reg.hydrate();
    expect(slice.value).toBeNull();
  });

  it('uses recipe version 10', () => {
    expect(worldRecipeSliceDef.version).toBe(10);
  });
});

describe('generate request', () => {
  // Atlas tabs design, Realms tab: every generate request carries the number of states, the
  // number of settlements and the transport technology switches.
  it('carries the seed, the realm counts and the transport technology of the settings', () => {
    const s: WorldSettings = {
      ...base(),
      seed: 4242,
      polityCount: 5,
      settlementCount: 120,
      transportTech: { ...base().transportTech, rail: false },
    };
    const req = generateRequestFor(s);
    expect(req.worldSeed).toBe(4242);
    expect(req.params.polityCount).toBe(5);
    expect(req.params.settlementCount).toBe(120);
    expect(req.params.transportTech).toEqual(s.transportTech);
  });
});

// World cache (owner, 2026-11-25): a finished world is kept under its recipe so reopening the studio
// shows it without building it again. The key must tell apart every two recipes that make
// different worlds, and only those.
describe('the key a finished world is kept under', () => {
  it('is the same for the same base and edits, however the recipe object was made', () => {
    const a: WorldRecipe = { base: base(), edits: [{ type: 'rescale', mapWidthKm: 6000 }] };
    const b: WorldRecipe = structuredClone(a);
    expect(recipeCacheKey(a)).toBe(recipeCacheKey(b));
  });

  it('differs when the seed, an edit, or the order of two edits differs', () => {
    const plain: WorldRecipe = { base: base(), edits: [] };
    const otherSeed: WorldRecipe = { base: { ...base(), seed: base().seed + 1 }, edits: [] };
    const resized: WorldRecipe = { base: base(), edits: [{ type: 'rescale', mapWidthKm: 6000 }] };
    const resizedThenRotated: WorldRecipe = { base: base(), edits: [{ type: 'rescale', mapWidthKm: 6000 }, { type: 'rotate', quarterTurnsCw: 1 }] };
    const rotatedThenResized: WorldRecipe = { base: base(), edits: [{ type: 'rotate', quarterTurnsCw: 1 }, { type: 'rescale', mapWidthKm: 6000 }] };
    const keys = [plain, otherSeed, resized, resizedThenRotated, rotatedThenResized].map(recipeCacheKey);
    expect(new Set(keys).size).toBe(5);
  });
});
