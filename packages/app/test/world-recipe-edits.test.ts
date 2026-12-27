/** Claims about hand edits stored with a world's settings, in the recipe and the save file (#44). */
import { describe, expect, it, vi } from 'vitest';
vi.mock('virtual:world-cache-version', () => ({ default: 'test-world-version' }));
import { withRename, type WorldEdit } from '@fantasy-maps/core';
import { MemoryBackend, SliceRegistry } from '../src/lib/persistence/index';
import {
  builtSettingsOf,
  generationKey,
  keptWorldKey,
  recipeCacheKey,
  recordPipelineRequest,
  requestFor,
} from '../src/lib/persistence/recipe';
import { replaySteps } from '../src/lib/persistence/replay';
import {
  isWorldRecipe,
  WORLD_RECIPE_VERSION,
  worldRecipeSliceDef,
  worldSettingsSlice,
  type WorldRecipe,
  type WorldSettings,
} from '../src/lib/persistence/slices/index';
import { canonicalJson } from '../src/worker/world-stages';
import { buildSave, parseSave, SAVE_FORMAT_VERSION, serializeSave } from '../src/lib/saves/format';
import { hasUnsavedChanges } from '../src/lib/saves/studio-saves';
import { keepsCameraInPlace, stagesForMode } from '../src/lib/loading-progress';

const base = (): WorldSettings => ({ ...worldSettingsSlice.value, seed: 4401 });
const rename: WorldEdit = { kind: 'rename', entity: 'polity', id: 3, was: 'Aldor', name: 'Aldmoor' };
const paint: WorldEdit = { kind: 'paintBiome', land: '0'.repeat(16), cells: [2, 5], biomes: [3, 3] };
const recipe = (edits: WorldEdit[] = []): WorldRecipe => ({ base: base(), edits });
const FP = 'fp-1';

describe('a recipe with edits', () => {
  it('is valid with a canonical edit list and invalid with any other', () => {
    expect(isWorldRecipe(recipe([paint, rename]))).toBe(true);
    expect(isWorldRecipe(recipe([rename, paint]))).toBe(false);
    expect(isWorldRecipe({ base: base(), edits: [{ kind: 'moveSettlement' }] })).toBe(false);
  });

  it('is built with its settings, edits or not', () => {
    expect(builtSettingsOf(recipe([rename]))).toEqual(base());
    expect(builtSettingsOf(recipe())).toEqual(base());
  });

  it('comes back from storage with its edits', async () => {
    const backend = new MemoryBackend();
    backend.records.set(worldRecipeSliceDef.key, { version: WORLD_RECIPE_VERSION, savedAt: 1, value: recipe([rename]) });
    const registry = new SliceRegistry(backend);
    const slice = registry.define(worldRecipeSliceDef);
    const outcome = await registry.hydrate();
    expect(outcome.ok).toBe(true);
    expect(slice.value).toEqual(recipe([rename]));
  });

  it('keeps its edits when a request is recorded', () => {
    const wide = { ...base(), mapWidthKm: 6000 };
    expect(recordPipelineRequest(recipe([rename]), requestFor('rescale', wide), wide)).toEqual({ base: wide, edits: [rename] });
    expect(recordPipelineRequest(null, requestFor('generate', wide), wide)).toEqual({ base: wide, edits: [] });
  });
});

describe('the keys of a recipe with edits', () => {
  it('the generation key ignores renames and tells painted worlds apart', () => {
    expect(generationKey(recipe([rename]))).toBe(generationKey(recipe()));
    expect(generationKey(recipe([paint]))).not.toBe(generationKey(recipe()));
    expect(generationKey(recipe([paint, rename]))).toBe(generationKey(recipe([paint])));
  });

  it('with no edits the generation key is the key kept worlds already have', () => {
    expect(generationKey(recipe())).toBe(canonicalJson([WORLD_RECIPE_VERSION, base(), []]));
    expect(recipeCacheKey(recipe())).toBe(generationKey(recipe()));
  });

  it('the recipe key tells every two edit lists apart', () => {
    const keys = [recipe(), recipe([rename]), recipe([paint]), recipe([paint, rename])].map(recipeCacheKey);
    expect(new Set(keys).size).toBe(4);
  });

  it('a world is kept under its generation key', () => {
    const r = recipe([paint, rename]);
    expect(keptWorldKey(requestFor('edit', r.base, r.edits), r)).toBe(generationKey(r));
  });

  it('a rename makes the world unsaved', () => {
    const saved = { recipe: recipe(), fingerprint: FP, name: 'Alpha' };
    const renamed = { ...saved, recipe: recipe(withRename([], { id: 3, was: 'Aldor', name: 'Aldmoor' })) };
    expect(hasUnsavedChanges(renamed, saved)).toBe(true);
    expect(hasUnsavedChanges(renamed, structuredClone(renamed) as typeof saved)).toBe(false);
  });
});

describe('requests for a recipe with edits', () => {
  it('carry the edits, and have no edits field when there are none', () => {
    expect(requestFor('generate', base(), [rename])).toMatchObject({ type: 'generate', edits: [rename] });
    expect('edits' in requestFor('generate', base())).toBe(false);
    expect('edits' in requestFor('generate', base(), [])).toBe(false);
  });

  it('replaying a recipe generates its settings with its edits', () => {
    expect(replaySteps(recipe([paint, rename]))).toEqual([requestFor('generate', base(), [paint, rename])]);
  });

  it('an edit shows the generation stages and keeps the camera where it was', () => {
    expect(stagesForMode('edit')).toEqual(stagesForMode('generate'));
    expect(keepsCameraInPlace('edit')).toBe(true);
    expect(keepsCameraInPlace('rescale')).toBe(true);
    expect(keepsCameraInPlace('generate')).toBe(false);
    expect(keepsCameraInPlace(undefined)).toBe(false);
  });
});

describe('a save file with edits', () => {
  const saved = (edits: WorldEdit[]) => serializeSave(buildSave({ name: 'W', recipe: recipe(edits), fingerprint: FP }));
  const altered = (fn: (o: any) => void): string => {
    const o = JSON.parse(saved([rename]));
    fn(o);
    return JSON.stringify(o);
  };

  it('is format version 2 and round-trips both kinds of edit', () => {
    expect(SAVE_FORMAT_VERSION).toBe(2);
    const r = parseSave(saved([paint, rename]), FP);
    expect(r.ok && r.save.recipe).toEqual(recipe([paint, rename]));
    expect(r.ok && r.save.formatVersion).toBe(2);
    expect(r.ok && r.versionNotice).toBe(false);
  });

  it('a version 1 file opens with no edits', () => {
    const v1 = JSON.parse(saved([]));
    v1.formatVersion = 1;
    const r = parseSave(JSON.stringify(v1), FP);
    expect(r.ok && r.save.recipe.edits).toEqual([]);
  });

  it('a version 1 file that claims edits is damaged', () => {
    expect(parseSave(altered((o) => (o.formatVersion = 1)), FP).ok).toBe(false);
  });

  it('a file whose edits are not a canonical list is damaged', () => {
    const r = parseSave(altered((o) => (o.recipe.edits = [rename, { ...rename, id: 1 }])), FP);
    expect(r).toEqual({ ok: false, message: expect.stringContaining('damaged') });
  });
});
