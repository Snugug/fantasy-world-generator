import { describe, expect, it } from 'vitest';
import { nextHeld, type HeldRequest } from '../src/lib/pipeline-replies.js';
import { mustHoldRequest } from '../src/lib/staged-world.js';
import { generateRequestFor } from '../src/lib/persistence/recipe.js';
import {
  worldSettingsSlice,
  type WorldRecipe,
  type WorldSettings,
} from '../src/lib/persistence/slices/index.js';
import {
  CallOrder,
  deferredSaveStore,
  hasUnsavedChanges,
  opensWithVersionNotice,
  settingsForLoad,
  versionNoticeAfter,
  worldNameOnStart,
} from '../src/lib/saves/studio-saves.js';
import type { SaveStore } from '../src/lib/saves/opfs-store.js';
import { buildSave, parseSave, serializeSave } from '../src/lib/saves/format.js';

const base = (): WorldSettings => ({ ...worldSettingsSlice.value, seed: 77 });
const recipe = (settings: Partial<WorldSettings> = {}): WorldRecipe => ({ base: { ...base(), ...settings }, edits: [] });

describe('unsaved changes', () => {
  it('hasUnsavedChanges is false only for the same name, recipe and fingerprint', () => {
    const saved = { recipe: recipe({ mapWidthKm: 4000 }), fingerprint: 'abc', name: 'Alpha' };
    // A structurally equal recipe (a fresh object, as after a reload) is the same world.
    const same = { recipe: structuredClone(saved.recipe), fingerprint: 'abc', name: 'Alpha' };
    expect(hasUnsavedChanges(same, saved)).toBe(false);
    expect(hasUnsavedChanges({ ...same, recipe: recipe() }, saved)).toBe(true);
    const otherSeed = recipe({ mapWidthKm: 4000, seed: 78 });
    expect(hasUnsavedChanges({ ...same, recipe: otherSeed }, saved)).toBe(true);
    // No save yet, or a recipe too long to record: nothing on disk describes the world.
    expect(hasUnsavedChanges(same, null)).toBe(true);
    expect(hasUnsavedChanges({ ...same, recipe: null }, saved)).toBe(true);
  });

  it('a different fingerprint counts as unsaved', () => {
    const saved = { recipe: recipe(), fingerprint: 'old', name: 'Alpha' };
    expect(hasUnsavedChanges({ recipe: recipe(), fingerprint: 'new', name: 'Alpha' }, saved)).toBe(true);
  });

  // Renaming the world in the title is a change its save does not hold yet: opening another save
  // asks first, and Save writes the new name.
  it('a world renamed (or its name cleared) since its save counts as unsaved', () => {
    const saved = { recipe: recipe(), fingerprint: 'fp', name: 'Alpha' };
    expect(hasUnsavedChanges({ recipe: recipe(), fingerprint: 'fp', name: 'Beta' }, saved)).toBe(true);
    expect(hasUnsavedChanges({ recipe: recipe(), fingerprint: 'fp', name: null }, saved)).toBe(true);
  });
});

describe('opening a save', () => {
  // A save made before every world was built by the fixed route (recipe v8, the old fingerprint)
  // at a non-default Width may have been a different world: it opens with the version notice.
  it('a save from before the fixed route shows the version notice', () => {
    const save = buildSave({ name: 'Old', recipe: recipe({ mapWidthKm: 6000 }), fingerprint: 'before' });
    const v8 = { ...save, generator: { ...save.generator, recipeVersion: 8 } };
    const parsed = parseSave(JSON.stringify(v8), 'before');
    if (!parsed.ok) throw new Error(parsed.message);
    expect(settingsForLoad(parsed.save.recipe)).toEqual(recipe({ mapWidthKm: 6000 }).base);
    expect(opensWithVersionNotice(parsed)).toBe(true);
  });

  // A save made earlier on this branch (recipe v7) recorded in-place edits after its generate.
  it('a v7 save loads and shows the version notice', () => {
    const save = buildSave({ name: 'Old', recipe: recipe(), fingerprint: 'fp' });
    const v7 = {
      ...save,
      generator: { ...save.generator, recipeVersion: 7 },
      recipe: {
        base: base(),
        edits: [
          { type: 'rescale', mapWidthKm: 5000 },
          { type: 'recomputeClimate', climateBand: 'polar', temperatureOffsetC: -4 },
        ],
      },
    };
    const parsed = parseSave(JSON.stringify(v7), 'fp');
    if (!parsed.ok) throw new Error(parsed.message);
    expect(settingsForLoad(parsed.save.recipe)).toEqual({
      ...base(),
      mapWidthKm: 5000,
      climateBand: 'polar',
      temperatureOffsetC: -4,
    });
    expect(opensWithVersionNotice(parsed)).toBe(true);
  });

  it('a save from this generator opens without the version notice', () => {
    const parsed = parseSave(serializeSave(buildSave({ name: 'New', recipe: recipe(), fingerprint: 'fp' })), 'fp');
    if (!parsed.ok) throw new Error(parsed.message);
    expect(opensWithVersionNotice(parsed)).toBe(false);
  });
});

describe('held requests', () => {
  it('load while busy is held and runs after the world finishes', () => {
    // While the shown world is still being finished, world-changing requests wait.
    expect(mustHoldRequest({ activeRequestId: 3, incompleteRequestId: 3 })).toBe(true);
    expect(mustHoldRequest({ activeRequestId: 3, incompleteRequestId: null })).toBe(false);

    const req = generateRequestFor(base());
    const pipeline: HeldRequest = { kind: 'pipeline', req, record: true };
    const load: HeldRequest = { kind: 'load', id: 'a' };
    const otherLoad: HeldRequest = { kind: 'load', id: 'b' };
    // One slot; the latest wins, whichever kind it is.
    expect(nextHeld(null, load)).toEqual(load);
    expect(nextHeld(pipeline, load)).toEqual(load);
    expect(nextHeld(load, pipeline)).toEqual(pipeline);
    expect(nextHeld(load, otherLoad)).toEqual(otherLoad);
  });
});

describe('ordered save calls', () => {
  it('only the latest call applies: a slower earlier read never overrides a later one', async () => {
    const calls = new CallOrder();
    const applied: string[] = [];
    let finishSlow!: () => void;
    const slowRead = new Promise<void>((r) => (finishSlow = r));
    const load = async (id: string, read: Promise<void>) => {
      const token = calls.begin();
      await read;
      if (calls.isLatest(token)) applied.push(id);
    };
    const first = load('slow', slowRead);
    const second = load('fast', Promise.resolve());
    await second;
    finishSlow();
    await first;
    expect(applied).toEqual(['fast']);
  });

  it('a save made current only if nothing else changed the current save meanwhile', () => {
    const calls = new CallOrder();
    const save = calls.begin();
    expect(calls.isLatest(save)).toBe(true);
    // A load clicked while the save was being written owns the pointer.
    const load = calls.begin();
    expect(calls.isLatest(save)).toBe(false);
    expect(calls.isLatest(load)).toBe(true);
  });
});

describe('version notice', () => {
  it('clears when a new world is generated and stays through in-place edits', () => {
    expect(versionNoticeAfter('notice', 'generate')).toBeNull();
    expect(versionNoticeAfter('notice', 'rescale')).toBe('notice');
    expect(versionNoticeAfter('notice', 'recomputeClimate')).toBe('notice');
    expect(versionNoticeAfter(null, 'generate')).toBeNull();
  });
});

describe('deferred save store', () => {
  it('calls wait for the store and change listeners attach once it exists', async () => {
    let resolve!: (s: SaveStore) => void;
    const inner = new Promise<SaveStore>((r) => (resolve = r));
    const listeners = new Set<() => void>();
    const store = deferredSaveStore(Promise.resolve(), inner);
    expect(store.available).toBe(true);

    let calls = 0;
    const off = store.onChange(() => calls++);
    const listed = store.list();
    resolve({
      available: true,
      list: async () => [
        { id: 'x', uuid: null, name: 'X', savedAt: '2026-11-27T00:00:00.000Z', differentGenerator: false },
      ],
      onChange: (fn: () => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    } as unknown as SaveStore);
    expect((await listed).map((e) => e.id)).toEqual(['x']);
    listeners.forEach((fn) => fn());
    expect(calls).toBe(1);
    off();
    expect(listeners.size).toBe(0);

    // Unsubscribing before the store exists never attaches the listener.
    const late = deferredSaveStore(Promise.resolve(), inner);
    late.onChange(() => calls++)();
    await inner;
    await Promise.resolve();
    expect(listeners.size).toBe(0);
  });

  it('is unavailable without an OPFS root, and becomes unavailable when the root is refused', async () => {
    const never = new Promise<SaveStore>(() => {});
    expect(deferredSaveStore(null, never).available).toBe(false);

    let refuse!: (e: Error) => void;
    const root = new Promise<unknown>((_, r) => (refuse = r));
    let told = 0;
    const store = deferredSaveStore(root, never, () => told++);
    // Until the browser answers, saving is offered.
    expect(store.available).toBe(true);
    refuse(new DOMException('denied', 'SecurityError'));
    await root.catch(() => {});
    await Promise.resolve();
    expect(store.available).toBe(false);
    expect(told).toBe(1);
  });
});

// A session from before worlds had names takes its save's name once; a name cleared since stays cleared.
describe('the world name on start', () => {
  it("a session that never stored a name takes its save's name", () => {
    expect(worldNameOnStart(null, 'Élan Vital')).toEqual({ name: 'Élan Vital' });
  });
  it('a stored name, or a name cleared on purpose, is kept', () => {
    expect(worldNameOnStart({ name: 'Mine' }, 'Saved')).toEqual({ name: 'Mine' });
    expect(worldNameOnStart({ name: null }, 'Saved')).toEqual({ name: null });
  });
});
