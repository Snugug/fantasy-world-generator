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

describe('save store', () => {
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

  it('two saves may share a name', async () => {
    const { store } = setup();
    const a = await store.create(text('Same'));
    const b = await store.create(text('Same'));
    expect(a).not.toBe(b);
    expect((await store.list()).map((e) => e.name)).toEqual(['Same', 'Same']);
  });

  it('rename keeps the id and the rest of the file', async () => {
    const { store } = setup();
    const id = await store.create(text('Before'));
    await store.rename(id, 'After');
    const r = await store.read(id);
    expect(JSON.parse(r.text)).toEqual({ ...JSON.parse(text('Before')), name: 'After' });
    expect((await store.list()).map((e) => e.id)).toEqual([id]);
  });

  it('renaming an older save stores its settings in the current shape, read back as stored', async () => {
    const { store } = setup();
    const old = JSON.parse(text('Old'));
    old.generator.settingsVersion = 2;
    delete old.recipe.base.transportTech;
    // Rename writes the migrated settings, so the file must say they are the current version.
    const id = await store.create(JSON.stringify(old));
    await store.rename(id, 'Renamed');
    const stored = JSON.parse((await store.read(id)).text);
    expect(stored.generator.settingsVersion).toBe(WORLD_SETTINGS_VERSION);
    expect(stored.recipe.base).toEqual(worldSettingsSliceDef.defaults());
  });

  it('overwrite replaces the bytes', async () => {
    const { store } = setup();
    const id = await store.create(text('One'));
    await store.overwrite(id, text('Two'));
    expect((await store.read(id)).text).toBe(text('Two'));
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
    await expect(store.create('x')).rejects.toThrow();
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
    for (const id of ['', '../x', 'a/b', 'not-a-uuid']) {
      await expect(store.read(id)).rejects.toThrow('No such save');
      await expect(store.overwrite(id, 'x')).rejects.toThrow('No such save');
      await expect(store.rename(id, 'x')).rejects.toThrow('No such save');
      await expect(store.remove(id)).rejects.toThrow('No such save');
    }
  });
});
