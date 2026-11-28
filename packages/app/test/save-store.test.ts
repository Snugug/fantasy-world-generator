import { describe, expect, it, vi } from 'vitest';
import { createSaveStore } from '../src/lib/saves/opfs-store';
import { buildSave, serializeSave } from '../src/lib/saves/format';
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
const text = (name: string, now = new Date('2026-01-01T00:00:00Z')) =>
  serializeSave(
    buildSave({
      name,
      recipe: { base: worldSettingsSliceDef.defaults(), edits: [] },
      fingerprint: FP,
      now,
    }),
  );

function setup(channel?: BroadcastChannelLike) {
  const root = new FakeDir();
  const store = createSaveStore({
    root: Promise.resolve(root as unknown as FileSystemDirectoryHandle),
    runningFingerprint: FP,
    channel,
  });
  return { root, store, saves: () => root.dirs.get('saves')! };
}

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

describe('save store', () => {
  it('saves of one name made at once, in one tab or two, are distinct saves', async () => {
    const root = new FakeDir();
    const locks = sharedLocks();
    const tab = () =>
      createSaveStore({
        root: Promise.resolve(root as unknown as FileSystemDirectoryHandle),
        runningFingerprint: FP,
        locks,
      });
    const [a, b] = [tab(), tab()];
    const ids = await Promise.all([
      a.create(text('Foo', new Date('2026-01-01T00:00:00Z'))),
      b.create(text('Foo', new Date('2026-01-02T00:00:00Z'))),
      a.create(text('Foo', new Date('2026-01-03T00:00:00Z'))),
    ]);
    expect(new Set(ids).size).toBe(3);
    const files = root.dirs.get('saves')!.files;
    expect([...files.keys()].sort()).toEqual([
      'foo-2.fantasymap.json',
      'foo-3.fantasymap.json',
      'foo.fantasymap.json',
    ]);
    // Every save kept its own bytes: none was written over another.
    expect(new Set([...files.values()]).size).toBe(3);

    // Without Web Locks, one tab's saves still never land on each other.
    const { store, saves } = setup();
    const solo = await Promise.all([store.create(text('Bar')), store.create(text('Bar'))]);
    expect(new Set(solo).size).toBe(2);
    expect(saves().files.size).toBe(2);
  });

  it('create then read returns identical bytes', async () => {
    const { store, saves } = setup();
    const t = text('A');
    const id = await store.create(t);
    expect(saves().files.has(`${id}.fantasymap.json`)).toBe(true);
    const r = await store.read(id);
    expect(r.text).toBe(t);
    expect(r.parsed.ok).toBe(true);
  });

  it('list is newest first and skips unreadable files', async () => {
    const { store, saves } = setup();
    const old = await store.create(text('Old', new Date('2026-01-01T00:00:00Z')));
    const fresh = await store.create(text('New', new Date('2026-03-01T00:00:00Z')));
    saves().files.set('broken.fantasymap.json', '{not json');
    saves().files.set('notes.txt', 'ignore me');
    const list = await store.list();
    expect(list.map((e) => e.id)).toEqual([fresh, old]);
    expect(list[0]).toMatchObject({ name: 'New', differentGenerator: false });
  });

  it('a save is stored under its name, and a clash takes the next free suffix', async () => {
    const { store, saves } = setup();
    expect(await store.create(text('Élan Vital'))).toBe('elan-vital');
    expect(await store.create(text('Élan vital!'))).toBe('elan-vital-2');
    expect(await store.create(text('Élan Vital'))).toBe('elan-vital-3');
    expect([...saves().files.keys()].sort()).toEqual([
      'elan-vital-2.fantasymap.json',
      'elan-vital-3.fantasymap.json',
      'elan-vital.fantasymap.json',
    ]);
    expect((await store.list()).map((e) => e.name)).toEqual(['Élan Vital', 'Élan vital!', 'Élan Vital']);
  });

  it('rename moves the save to its new name and keeps the rest of the file', async () => {
    const { store, saves } = setup();
    const id = await store.create(text('Before'));
    const moved = await store.rename(id, 'After');
    expect(moved).toBe('after');
    expect([...saves().files.keys()]).toEqual(['after.fantasymap.json']);
    const r = await store.read(moved);
    expect(JSON.parse(r.text)).toEqual({ ...JSON.parse(text('Before')), name: 'After' });
    await expect(store.read(id)).rejects.toThrow('No such save');
  });

  it('renaming an older save stores its settings in the current shape, read back as stored', async () => {
    const { store } = setup();
    const old = JSON.parse(text('Old'));
    old.generator.settingsVersion = 2;
    delete old.recipe.base.transportTech;
    // Rename writes the migrated settings, so the file must say they are the current version.
    const id = await store.rename(await store.create(JSON.stringify(old)), 'Renamed');
    const stored = JSON.parse((await store.read(id)).text);
    expect(stored.generator.settingsVersion).toBe(WORLD_SETTINGS_VERSION);
    expect(stored.recipe.base).toEqual(worldSettingsSliceDef.defaults());
  });

  it('overwrite replaces the bytes in place while the name is the same', async () => {
    const { store } = setup();
    const id = await store.create(text('One'));
    expect(await store.overwrite(id, text('One', new Date('2026-02-01T00:00:00Z')))).toBe(id);
    expect((await store.read(id)).text).toBe(text('One', new Date('2026-02-01T00:00:00Z')));
  });

  it('overwrite under a new name moves the save to that name, past any clash', async () => {
    const { store, saves } = setup();
    await store.create(text('Two'));
    const id = await store.create(text('One'));
    expect(await store.overwrite(id, text('Two'))).toBe('two-2');
    expect([...saves().files.keys()].sort()).toEqual(['two-2.fantasymap.json', 'two.fantasymap.json']);
  });

  it('a save stored under a uuid is listed, opened, overwritten and removed', async () => {
    const { store, saves } = setup();
    const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e';
    await store.list(); // makes the saves folder
    saves().files.set(`${uuid}.fantasymap.json`, text('Legacy'));
    expect((await store.list()).map((e) => [e.id, e.name])).toEqual([[uuid, 'Legacy']]);
    expect((await store.read(uuid)).parsed.ok).toBe(true);
    expect(await store.overwrite(uuid, text('Legacy'))).toBe('legacy');
    await store.remove('legacy');
    expect(await store.list()).toEqual([]);
  });

  it('a file that is not a world is refused, never stored under a made-up name', async () => {
    const { store, saves } = setup();
    await expect(store.create('{not json')).rejects.toThrow('not a Fantasy Maps world');
    expect(saves().files.size).toBe(0);
  });

  it('remove deletes', async () => {
    const { store } = setup();
    const id = await store.create(text('A'));
    await store.remove(id);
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
    const store = createSaveStore({ root: null, runningFingerprint: FP });
    expect(store.available).toBe(false);
    await expect(store.list()).rejects.toThrow();
    await expect(store.create(text('A'))).rejects.toThrow();
  });

  it('overwrite of a deleted save fails and does not recreate it', async () => {
    const { store, saves } = setup();
    const id = await store.create(text('A'));
    await store.remove(id);
    await expect(store.overwrite(id, text('B'))).rejects.toThrow('No such save');
    await expect(store.rename(id, 'C')).rejects.toThrow('No such save');
    expect(saves().files.size).toBe(0);
  });

  it('an invalid id is rejected with a plain message', async () => {
    const { store } = setup();
    for (const id of ['', '../x', 'a/b', 'Upper', 'no-such-save']) {
      await expect(store.read(id)).rejects.toThrow('No such save');
      await expect(store.overwrite(id, 'x')).rejects.toThrow('No such save');
      await expect(store.rename(id, 'x')).rejects.toThrow('No such save');
      await expect(store.remove(id)).rejects.toThrow('No such save');
    }
  });
});
