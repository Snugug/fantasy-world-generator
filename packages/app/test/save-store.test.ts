import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSaveStore, NoSuchSaveError, type SaveRef } from '../src/lib/saves/opfs-store';
import { buildSave, saveIdentity, serializeSave, withSaveIdentity } from '../src/lib/saves/format';
import { linkedSave } from '../src/lib/saves/studio-saves';
import {
  WORLD_SETTINGS_VERSION,
  worldSettingsSliceDef,
} from '../src/lib/persistence/slices/world-settings';
import type {
  BroadcastChannelLike,
  SessionMessage,
} from '../src/lib/persistence/session-channel';

class FakeDir {
  files = new Map<string, string>();
  dirs = new Map<string, FakeDir>();
  async getDirectoryHandle(name: string, opts?: { create?: boolean }) {
    let d = this.dirs.get(name);
    if (!d) {
      if (!opts?.create) throw new DOMException('missing', 'NotFoundError');
      d = new FakeDir();
      this.dirs.set(name, d);
    }
    return d;
  }
  async getFileHandle(name: string, opts?: { create?: boolean }) {
    if (!this.files.has(name)) {
      if (!opts?.create) throw new DOMException('missing', 'NotFoundError');
      this.files.set(name, '');
    }
    return {
      getFile: async () => ({ text: async () => this.files.get(name)! }),
      createWritable: async () => {
        let buf = '';
        return {
          write: async (s: string) => void (buf += s),
          close: async () => void this.files.set(name, buf),
        };
      },
    };
  }
  async removeEntry(name: string) {
    if (!this.files.delete(name)) throw new DOMException('missing', 'NotFoundError');
  }
  async *entries() {
    for (const [name] of this.files) yield [name, { kind: 'file' }] as const;
  }
}

const FP = 'fp-1';
const text = (name: string, now = new Date('2026-01-01T00:00:00Z'), seed?: number) =>
  serializeSave(
    buildSave({
      name,
      recipe: { base: { ...worldSettingsSliceDef.defaults(), ...(seed === undefined ? {} : { seed }) }, edits: [] },
      fingerprint: FP,
      now,
    }),
  );

/** A Web Locks stand-in shared by several stores, as tabs share `navigator.locks`. */
function sharedLocks() {
  const queues = new Map<string, Promise<unknown>>();
  return {
    request<T>(name: string, run: () => Promise<T>): Promise<T> {
      const prev = queues.get(name) ?? Promise.resolve();
      const next = prev.then(run, run);
      queues.set(name, next.catch(() => {}));
      return next;
    },
  };
}

/** Stores over one OPFS root and one lock manager, as tabs of one browser are. */
function browser() {
  const root = new FakeDir();
  const locks = sharedLocks();
  const tab = (channel?: BroadcastChannelLike) =>
    createSaveStore({
      root: Promise.resolve(root as unknown as FileSystemDirectoryHandle),
      runningFingerprint: FP,
      channel,
      locks,
    });
  return { root, tab, saves: () => root.dirs.get('saves')! };
}

function setup(channel?: BroadcastChannelLike) {
  const { root, tab, saves } = browser();
  return { root, store: tab(channel), saves };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('save store', () => {
  it('saves of one name made at once, in one tab or two, are distinct saves', async () => {
    const { tab, saves } = browser();
    const [a, b] = [tab(), tab()];
    const refs = await Promise.all([
      a.create(text('Foo', new Date('2026-01-01T00:00:00Z'))),
      b.create(text('Foo', new Date('2026-01-02T00:00:00Z'))),
      a.create(text('Foo', new Date('2026-01-03T00:00:00Z'))),
    ]);
    expect(new Set(refs.map((r) => r.id)).size).toBe(3);
    expect(new Set(refs.map((r) => r.uuid)).size).toBe(3);
    const files = saves().files;
    expect([...files.keys()].sort()).toEqual([
      'foo-2.fantasymap.json',
      'foo-3.fantasymap.json',
      'foo.fantasymap.json',
    ]);
    // Every save kept its own bytes: none was written over another.
    expect(new Set([...files.values()]).size).toBe(3);
  });

  // Nothing else stops two tabs choosing one file, so without Web Locks there is no saving at all.
  it('without Web Locks saving is unavailable and nothing is written', async () => {
    vi.stubGlobal('navigator', {});
    const root = new FakeDir();
    const store = createSaveStore({
      root: Promise.resolve(root as unknown as FileSystemDirectoryHandle),
      runningFingerprint: FP,
    });
    expect(store.available).toBe(false);
    await expect(store.create(text('Bar'))).rejects.toThrow('not available');
    await expect(store.list()).rejects.toThrow('not available');
    expect(root.dirs.size).toBe(0);
  });

  it('create then read returns the save with its new identity', async () => {
    const { store, saves } = setup();
    const t = text('A');
    const ref = await store.create(t);
    expect(saves().files.has(`${ref.id}.fantasymap.json`)).toBe(true);
    const r = await store.read(ref.id);
    expect(r.uuid).toBe(ref.uuid);
    expect(r.text).toBe(withSaveIdentity(t, ref.uuid));
    // Less its identity, the stored file is the one given, byte for byte.
    expect(withSaveIdentity(r.text, null)).toBe(t);
    expect(r.parsed.ok).toBe(true);
  });

  it('a file stored again (a download uploaded) is a save of its own', async () => {
    const { store } = setup();
    const first = await store.create(text('A'));
    const stored = (await store.read(first.id)).text;
    const again = await store.create(stored);
    expect(again.uuid).not.toBe(first.uuid);
    expect(saveIdentity((await store.read(again.id)).text)).toBe(again.uuid);
  });

  it('list is newest first and skips unreadable files', async () => {
    const { store, saves } = setup();
    const old = await store.create(text('Old', new Date('2026-01-01T00:00:00Z')));
    const fresh = await store.create(text('New', new Date('2026-03-01T00:00:00Z')));
    saves().files.set('broken.fantasymap.json', '{not json');
    saves().files.set('notes.txt', 'ignore me');
    const list = await store.list();
    expect(list.map((e) => [e.id, e.uuid])).toEqual([
      [fresh.id, fresh.uuid],
      [old.id, old.uuid],
    ]);
    expect(list[0]).toMatchObject({ name: 'New', differentGenerator: false });
  });

  it('a save is stored under its name, and a clash takes the next free suffix', async () => {
    const { store, saves } = setup();
    expect((await store.create(text('Élan Vital'))).id).toBe('elan-vital');
    expect((await store.create(text('Élan vital!'))).id).toBe('elan-vital-2');
    expect((await store.create(text('Élan Vital'))).id).toBe('elan-vital-3');
    expect([...saves().files.keys()].sort()).toEqual([
      'elan-vital-2.fantasymap.json',
      'elan-vital-3.fantasymap.json',
      'elan-vital.fantasymap.json',
    ]);
    expect((await store.list()).map((e) => e.name)).toEqual(['Élan Vital', 'Élan vital!', 'Élan Vital']);
  });

  it('rename moves the save to its new name and keeps the rest of the file, identity included', async () => {
    const { store, saves } = setup();
    const ref = await store.create(text('Before'));
    const moved = await store.rename(ref, 'After');
    expect(moved).toEqual({ id: 'after', uuid: ref.uuid });
    expect([...saves().files.keys()]).toEqual(['after.fantasymap.json']);
    const r = await store.read(moved.id);
    expect(JSON.parse(r.text)).toEqual({ ...JSON.parse(text('Before')), name: 'After', uuid: ref.uuid });
    await expect(store.read(ref.id)).rejects.toThrow('No such save');
  });

  it('renaming an older save stores its settings in the current shape, read back as stored', async () => {
    const { store } = setup();
    const old = JSON.parse(text('Old'));
    old.generator.settingsVersion = 2;
    delete old.recipe.base.transportTech;
    // Rename writes the migrated settings, so the file must say they are the current version.
    const ref = await store.rename(await store.create(JSON.stringify(old)), 'Renamed');
    const stored = JSON.parse((await store.read(ref.id)).text);
    expect(stored.generator.settingsVersion).toBe(WORLD_SETTINGS_VERSION);
    expect(stored.recipe.base).toEqual(worldSettingsSliceDef.defaults());
  });

  it('overwrite replaces the bytes in place while the name is the same, keeping the identity', async () => {
    const { store } = setup();
    const ref = await store.create(text('One'));
    const later = text('One', new Date('2026-02-01T00:00:00Z'));
    expect(await store.overwrite(ref, later)).toEqual(ref);
    expect((await store.read(ref.id)).text).toBe(withSaveIdentity(later, ref.uuid));
  });

  it('overwrite under a new name moves the save to that name, past any clash', async () => {
    const { store, saves } = setup();
    await store.create(text('Two'));
    const ref = await store.create(text('One'));
    expect(await store.overwrite(ref, text('Two'))).toEqual({ id: 'two-2', uuid: ref.uuid });
    expect([...saves().files.keys()].sort()).toEqual(['two-2.fantasymap.json', 'two.fantasymap.json']);
  });

  it('a save stored under a uuid is that uuid: listed, opened, overwritten (keeping it) and removed', async () => {
    const { store, saves } = setup();
    const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e';
    await store.list(); // makes the saves folder
    saves().files.set(`${uuid}.fantasymap.json`, text('Legacy'));
    expect((await store.list()).map((e) => [e.id, e.uuid, e.name])).toEqual([[uuid, uuid, 'Legacy']]);
    expect((await store.read(uuid)).parsed.ok).toBe(true);
    const moved = await store.overwrite({ id: uuid, uuid }, text('Legacy'));
    expect(moved).toEqual({ id: 'legacy', uuid });
    expect(saveIdentity((await store.read('legacy')).text)).toBe(uuid);
    await store.remove(moved);
    expect(await store.list()).toEqual([]);
  });

  it('a save stored before saves had an identity gets one when next written', async () => {
    const { store, saves } = setup();
    await store.list();
    saves().files.set('old.fantasymap.json', text('Old'));
    expect((await store.list()).map((e) => e.uuid)).toEqual([null]);
    const ref = await store.overwrite({ id: 'old', uuid: null }, text('Old', new Date('2026-02-01T00:00:00Z')));
    expect(ref.uuid).toMatch(/^[0-9a-f-]{36}$/);
    expect((await store.list()).map((e) => e.uuid)).toEqual([ref.uuid]);
  });

  it('a file that is not a world is refused, never stored under a made-up name', async () => {
    const { store, saves } = setup();
    await expect(store.create('{not json')).rejects.toThrow('not a Fantasy Maps world');
    expect(saves().files.size).toBe(0);
  });

  it('remove deletes', async () => {
    const { store } = setup();
    await store.remove(await store.create(text('A')));
    expect(await store.list()).toEqual([]);
  });

  it('a write notifies onChange and posts savesChanged', async () => {
    const posted: SessionMessage[] = [];
    const listeners = new Set<(ev: MessageEvent<SessionMessage>) => void>();
    const channel: BroadcastChannelLike = {
      postMessage: (m) => void posted.push(m),
      addEventListener: (_t, fn) => void listeners.add(fn),
      removeEventListener: (_t, fn) => void listeners.delete(fn),
      close: () => {},
    };
    const { store } = setup(channel);
    const fn = vi.fn();
    const off = store.onChange(fn);
    await store.create(text('A'));
    expect(fn).toHaveBeenCalledTimes(1);
    expect(posted).toEqual([{ type: 'savesChanged' }]);
    for (const l of listeners) l({ data: { type: 'savesChanged' } } as MessageEvent<SessionMessage>);
    expect(fn).toHaveBeenCalledTimes(2);
    off();
    await store.create(text('B'));
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('unavailable store reports available false', async () => {
    const store = createSaveStore({ root: null, runningFingerprint: FP, locks: sharedLocks() });
    expect(store.available).toBe(false);
    await expect(store.list()).rejects.toThrow();
    await expect(store.create(text('A'))).rejects.toThrow();
  });

  it('overwrite of a deleted save fails and does not recreate it', async () => {
    const { store, saves } = setup();
    const ref = await store.create(text('A'));
    await store.remove(ref);
    await expect(store.overwrite(ref, text('B'))).rejects.toThrow('No such save');
    await expect(store.rename(ref, 'C')).rejects.toThrow('No such save');
    expect(saves().files.size).toBe(0);
  });

  it('an invalid id is rejected with a plain message', async () => {
    const { store } = setup();
    for (const id of ['', '../x', 'a/b', 'Upper', 'no-such-save']) {
      const ref: SaveRef = { id, uuid: null };
      await expect(store.read(id)).rejects.toThrow('No such save');
      await expect(store.overwrite(ref, 'x')).rejects.toThrow('No such save');
      await expect(store.rename(ref, 'x')).rejects.toThrow('No such save');
      await expect(store.remove(ref)).rejects.toThrow('No such save');
    }
  });
});

// A save's file is named after it, so a file can come to hold another save: a save is told
// apart by its identity, never by its file.
describe('a save taken for another', () => {
  /**
   * Tab A shows Elder Coast, saved as `elder-coast`, and sleeps. Tab B renames that save to
   * Other, then saves a new world named Elder Coast, which takes `elder-coast`.
   */
  async function elderCoastScenario() {
    const b = browser();
    const [tabA, tabB] = [b.tab(), b.tab()];
    const linkA = await tabA.create(text('Elder Coast', new Date('2026-01-01T00:00:00Z'), 1));
    expect(linkA.id).toBe('elder-coast');
    const renamed = await tabB.rename(linkA, 'Other');
    const worldB = text('Elder Coast', new Date('2026-01-02T00:00:00Z'), 2);
    const refB = await tabB.create(worldB);
    expect(refB.id).toBe('elder-coast');
    return { ...b, tabA, tabB, linkA, renamed, refB, worldB };
  }

  it("a stale link never writes over, renames or deletes the other world's save", async () => {
    const { tabA, linkA, saves, refB, worldB } = await elderCoastScenario();
    const filesBefore = new Map(saves().files);
    const worldA = text('Elder Coast', new Date('2026-01-03T00:00:00Z'), 1);
    await expect(tabA.overwrite(linkA, worldA)).rejects.toBeInstanceOf(NoSuchSaveError);
    await expect(tabA.rename(linkA, 'Mine')).rejects.toBeInstanceOf(NoSuchSaveError);
    await expect(tabA.remove(linkA)).rejects.toBeInstanceOf(NoSuchSaveError);
    expect(saves().files).toEqual(filesBefore);
    expect((await tabA.read(refB.id)).text).toBe(withSaveIdentity(worldB, refB.uuid));
  });

  it('a save renamed in another tab is still linked, at its new file, and saved there', async () => {
    const { tabA, linkA, renamed, refB, worldB } = await elderCoastScenario();
    // Re-listing finds tab A's save by its identity, not the save now at its old file.
    const linked = linkedSave(linkA, await tabA.list());
    expect(linked).toMatchObject({ id: 'other', uuid: linkA.uuid, name: 'Other' });
    expect(linked?.id).toBe(renamed.id);

    // Saving over it there writes tab A's world, under its name's next free file.
    const worldA = text('Elder Coast', new Date('2026-01-03T00:00:00Z'), 1);
    const saved = await tabA.overwrite(linked!, worldA);
    expect(saved).toEqual({ id: 'elder-coast-2', uuid: linkA.uuid });
    expect((await tabA.read(refB.id)).text).toBe(withSaveIdentity(worldB, refB.uuid));
    expect((await tabA.read(saved.id)).text).toBe(withSaveIdentity(worldA, linkA.uuid));
  });

  it('a link whose save was deleted elsewhere names no save, even one later stored at its file', async () => {
    const { tab } = browser();
    const [tabA, tabB] = [tab(), tab()];
    const linkA = await tabA.create(text('Gone'));
    await tabB.remove(linkA);
    await tabB.create(text('Gone', new Date('2026-01-02T00:00:00Z')));
    expect(linkedSave(linkA, await tabA.list())).toBeUndefined();
  });

  it('a pointer from before pointers kept the identity names the save at its file', async () => {
    const { store } = setup();
    const ref = await store.create(text('Kept'));
    expect(linkedSave({ id: ref.id }, await store.list())).toMatchObject(ref);
  });

  it('lists saves newest first by instant even with differing timezone offsets', async () => {
    const { store } = setup();
    const earlierUtc = text('Earlier').replace(/"savedAt": "[^"]+"/, '"savedAt": "2026-01-01T12:00:00Z"');
    const laterOffset = text('Later').replace(/"savedAt": "[^"]+"/, '"savedAt": "2026-01-01T10:30:00-02:00"');
    await store.create(earlierUtc);
    await store.create(laterOffset);
    expect((await store.list()).map((e) => e.name)).toEqual(['Later', 'Earlier']);
  });
});
