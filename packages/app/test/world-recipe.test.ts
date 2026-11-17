import { describe, expect, it } from 'vitest';
import { MemoryBackend, SliceRegistry } from '../src/lib/persistence/index';
import {
  generateRequestFor,
  planRestore,
  recordPipelineRequest,
  retryRequest,
} from '../src/lib/persistence/recipe';
import {
  isWorldRecipe,
  MAX_RECIPE_EDITS,
  migrateWorldRecipe,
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

describe('recordPipelineRequest', () => {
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

describe('retryRequest', () => {
  it('a retried edit is reposted unrecorded, so the recipe holds it once', () => {
    const s = base();
    const edit = { type: 'rescale', mapWidthKm: 6000 } as const;
    // First post records the edit; the worker then fails it.
    let recipe = recordPipelineRequest({ base: s, edits: [] }, edit, s);
    const retry = retryRequest({ ...edit, requestId: 5 });
    expect(retry).toEqual({ req: edit, record: false });
    if (retry?.record) recipe = recordPipelineRequest(recipe, retry.req, s);
    expect(recipe?.edits).toEqual([edit]);
  });

  it('a failed generate or rotate (or nothing) is retried as a full generate', () => {
    expect(retryRequest(null)).toBeNull();
    expect(retryRequest({ ...generateReq(base()), requestId: 1 })).toBeNull();
    expect(retryRequest({ type: 'rotate', quarterTurnsCw: 1, requestId: 2 })).toBeNull();
  });
});

describe('planRestore', () => {
  it('returns null without a recipe', () => {
    expect(planRestore(null, base())).toBeNull();
  });

  it('replays edits when they lead from the base to the saved settings', () => {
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
    const final: WorldSettings = {
      ...s,
      climateBand: 'temperate-south',
      temperatureOffsetC: -5,
      rotationQuarterTurns: 1,
      orientation: 'portrait',
      mapWidthKm: 6000,
    };
    expect(planRestore(recipe, final)).toEqual(recipe);
  });

  it('ignores seedLocked differences', () => {
    const s = base();
    expect(planRestore({ base: s, edits: [] }, { ...s, seedLocked: !s.seedLocked })).not.toBeNull();
  });

  it('falls back when the replay would not reach the saved settings', () => {
    const s = base();
    const recipe: WorldRecipe = { base: s, edits: [climate('subarctic')] };
    expect(planRestore(recipe, s)).toBeNull();
    expect(planRestore({ base: s, edits: [] }, { ...s, seed: s.seed + 1 })).toBeNull();
  });

  it('falls back on an invalid recipe', () => {
    const s = base();
    const bad = { base: s, edits: [{ type: 'rotate', quarterTurnsCw: 4 }] } as unknown as WorldRecipe;
    expect(planRestore(bad, s)).toBeNull();
  });
});

describe('isWorldRecipe', () => {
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
  it('round-trips through a backend', async () => {
    const backend = new MemoryBackend();
    const a = new SliceRegistry(backend).define(worldRecipeSliceDef);
    expect(a.value).toBeNull();
    const recipe: WorldRecipe = { base: base(), edits: [climate('subarctic')] };
    a.set(recipe);
    await a.flush();
    const reg = new SliceRegistry(backend);
    const b = reg.define(worldRecipeSliceDef);
    await reg.hydrate();
    expect(b.value).toEqual(recipe);
  });

  it('a corrupt stored recipe hydrates to no recipe, and restore falls back', async () => {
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
    expect(planRestore(slice.value, base())).toBeNull();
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
  it('migrateWorldRecipe has no v1 migration', () => {
    expect(migrateWorldRecipe({ base: base(), edits: [] }, 1)).toBeUndefined();
  });
});

describe('world.recipe v2', () => {
  const v2Base = (): Record<string, unknown> => {
    const { transportTech: _omit, ...rest } = base();
    return rest;
  };
  it('migrates a v2 recipe by adding default transport tech to its base', () => {
    const edits: RecipeEdit[] = [{ type: 'rotate', quarterTurnsCw: 1 }];
    expect(migrateWorldRecipe({ base: v2Base(), edits }, 2)).toEqual({
      base: { ...v2Base(), transportTech: { rail: true, airship: true, teleportation: true } },
      edits,
    });
  });
  it('keeps a stored null recipe as null', () => {
    expect(migrateWorldRecipe(null, 2)).toBeNull();
  });
  it('hydrates a stored v2 recipe through the slice', async () => {
    const backend = new MemoryBackend();
    const edits: RecipeEdit[] = [{ type: 'rotate', quarterTurnsCw: 1 }];
    backend.records.set('world.recipe', { version: 2, savedAt: 1, value: { base: v2Base(), edits } });
    const reg = new SliceRegistry(backend);
    const slice = reg.define(worldRecipeSliceDef);
    await reg.hydrate();
    expect(worldRecipeSliceDef.version).toBe(3);
    expect(slice.value).toEqual({ base: base(), edits });
  });
});

describe('generateRequestFor', () => {
  it('builds the generate request the store posts for these settings', () => {
    const s = { ...base(), rotationQuarterTurns: 1 as const, orientation: 'portrait' as const };
    const req = generateRequestFor(s);
    expect(req.type).toBe('generate');
    expect(req.worldSeed).toBe(s.seed);
    expect(req.params).toMatchObject({
      template: s.template,
      formatId: s.formatId,
      orientation: 'portrait',
      rotationQuarterTurns: 1,
      mapWidthKm: s.mapWidthKm,
      climateBand: s.climateBand,
      temperatureOffsetC: s.temperatureOffsetC,
      targetCellCount: s.targetCellCount,
      polityCount: s.polityCount,
      settlementCount: s.settlementCount,
    });
    expect(req.params.bounds).toBeDefined();
    expect(req.params.aspectPreset).toBeDefined();
  });
  it('passes transport tech through', () => {
    const s = { ...base(), transportTech: { rail: false, airship: true, teleportation: false } };
    expect(generateRequestFor(s).params.transportTech).toEqual(s.transportTech);
  });
});
