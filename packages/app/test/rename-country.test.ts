/** Claims about renaming a country from the studio: what is recorded and what is asked of the worker (#44). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('virtual:world-cache-version', () => ({ default: 'test-world-version' }));
import type { WorldEdit } from '@fantasy-maps/core';
import { generateRequestFor, pendingRequestFor, requestFor, type PipelineRequestBody } from '../src/lib/persistence/recipe';
import { worldStudioStoreNewWorld } from '../src/lib/worldStore/world-studio-store-invalidate-settlement-geometry';
import type { WorldStudioStore } from '../src/lib/worldStore/world-studio-store';
import { worldRecipeSlice, worldSettingsSlice, type WorldSettings } from '../src/lib/persistence/slices/index';
import { hasUnsavedChanges } from '../src/lib/saves/studio-saves';
import { renameCountry, renamedFrom, type RenameStore } from '../src/lib/worldStore/world-studio-store-rename-country';

const settings = (): WorldSettings => ({ ...worldSettingsSlice.value, seed: 4401 });
const rename = (id: number, was: string, name: string): WorldEdit => ({ kind: 'rename', entity: 'polity', id, was, name });

/** A studio showing countries 1 "Aldor" and 2 "Brin", carrying the renames `carried`. */
function studio(carried: WorldEdit[] = [], recipeEdits: WorldEdit[] = carried) {
  const posted: { req: PipelineRequestBody; record: boolean }[] = [];
  const names = new Map([[1, 'Aldor'], [2, 'Brin']]);
  for (const e of carried) if (e.kind === 'rename') names.set(e.id, e.name);
  worldRecipeSlice.set({ base: settings(), edits: recipeEdits });
  const store: RenameStore = {
    isGenerating: false,
    builtSettings: settings(),
    summary: {
      meta: carried.length > 0 ? { finishEdits: carried } : {},
      polities: [...names].map(([id, name]) => ({ id, name })),
    } as RenameStore['summary'],
    postPipeline: (req, record = true) => void posted.push({ req, record }),
  };
  return { store, posted };
}

describe('renaming a country', () => {
  beforeEach(() => worldRecipeSlice.set(null));

  it('records the rename and asks the worker for the same world with it, unrecorded', () => {
    const { store, posted } = studio();
    renameCountry(store, 2, '  Brinmark ');
    const edits = [rename(2, 'Brin', 'Brinmark')];
    expect(worldRecipeSlice.value).toEqual({ base: settings(), edits });
    expect(posted).toEqual([{ req: requestFor('edit', settings(), edits), record: false }]);
  });

  it('keeps the list in country order whatever order the countries were renamed in', () => {
    const { store } = studio();
    renameCountry(store, 2, 'Brinmark');
    renameCountry(store, 1, 'Aldmoor');
    expect(worldRecipeSlice.value?.edits).toEqual([rename(1, 'Aldor', 'Aldmoor'), rename(2, 'Brin', 'Brinmark')]);
  });

  it('renaming again replaces the name and keeps the generated one to go back to', () => {
    const { store, posted } = studio([rename(1, 'Aldor', 'Aldmoor')]);
    renameCountry(store, 1, 'Aldwick');
    expect(worldRecipeSlice.value?.edits).toEqual([rename(1, 'Aldor', 'Aldwick')]);
    expect(posted).toHaveLength(1);
  });

  it.each(['Aldor', '', '   '])('the generated name, or no name (%j), removes the rename', (typed) => {
    const { store, posted } = studio([rename(1, 'Aldor', 'Aldmoor')]);
    renameCountry(store, 1, typed);
    expect(worldRecipeSlice.value?.edits).toEqual([]);
    expect(posted[0]?.req).toEqual(requestFor('edit', settings(), []));
  });

  it.each([
    ['a name too long to store', 'x'.repeat(65)],
    ['a name with a control character', 'Ald\u0007or'],
    ['the name the country already has', 'Aldor'],
  ])('%s asks for nothing', (_what, typed) => {
    const { store, posted } = studio();
    renameCountry(store, 1, typed);
    expect(posted).toEqual([]);
    expect(worldRecipeSlice.value?.edits).toEqual([]);
  });

  it('asks for nothing while a world is being made, for a country not shown, or with no world', () => {
    const { store, posted } = studio();
    renameCountry({ ...store, isGenerating: true }, 1, 'Aldmoor');
    renameCountry(store, 99, 'Aldmoor');
    renameCountry({ ...store, summary: null }, 1, 'Aldmoor');
    expect(posted).toEqual([]);
  });

  it('makes the world unsaved', () => {
    const { store } = studio();
    const saved = { recipe: structuredClone(worldRecipeSlice.value!), fingerprint: 'fp', name: 'W' };
    renameCountry(store, 1, 'Aldmoor');
    expect(hasUnsavedChanges({ recipe: worldRecipeSlice.value, fingerprint: 'fp', name: 'W' }, saved)).toBe(true);
  });

  it('a rename the world could not take is replaced by one guarded by the name on screen', () => {
    // The opened save renamed country 1 from a name no country was generated with.
    const { store } = studio([], [rename(1, 'Old Name', 'Aldmoor')]);
    renameCountry(store, 1, 'Aldwick');
    expect(worldRecipeSlice.value?.edits).toEqual([rename(1, 'Aldor', 'Aldwick')]);
  });
});

describe('what a country was renamed from', () => {
  it('is the generated name for a renamed country and null for any other', () => {
    const { store } = studio([rename(1, 'Aldor', 'Aldmoor')]);
    expect(renamedFrom(store.summary, 1)).toBe('Aldor');
    expect(renamedFrom(store.summary, 2)).toBeNull();
    expect(renamedFrom(null, 1)).toBeNull();
  });
});

describe('edits on the other requests the studio sends', () => {
  const edits = [rename(1, 'Aldor', 'Aldmoor')];

  it('a generate and a settings change carry the recipe edits', () => {
    const wide = { ...settings(), mapWidthKm: 6000 };
    expect(generateRequestFor(settings(), edits)).toEqual(requestFor('generate', settings(), edits));
    expect(pendingRequestFor(settings(), wide, edits)).toEqual(requestFor('rescale', wide, edits));
    expect(pendingRequestFor(settings(), settings(), edits)).toBeNull();
  });

  it('a new world starts with no edits', () => {
    worldRecipeSlice.set({ base: settings(), edits });
    let regenerated: WorldEdit[] | undefined;
    const store = {
      saveOrder: { begin: () => 0 },
      randomizeSeed: () => {},
      savedWorld: {},
      regenerate: () => void (regenerated = worldRecipeSlice.value?.edits),
    } as unknown as WorldStudioStore;
    worldStudioStoreNewWorld(store);
    expect(regenerated).toEqual([]);
  });

  it('a new world with no recipe yet still has none', () => {
    worldRecipeSlice.set(null);
    const store = { saveOrder: { begin: () => 0 }, randomizeSeed: () => {}, regenerate: () => {} } as unknown as WorldStudioStore;
    worldStudioStoreNewWorld(store);
    expect(worldRecipeSlice.value).toBeNull();
  });
});
