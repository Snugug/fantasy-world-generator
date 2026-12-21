import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_STYLES, CLEAN_ATLAS_STYLE } from '../src/lib/map-style/index.js';
import {
  createDefaultBackend,
  IdbBackend,
  MemoryBackend,
  SliceRegistry,
  type PersistenceBackend,
  type StoredRecord,
} from '../src/lib/persistence/index';
import { applyStyleOverrides } from '../src/lib/persistence/slices/view-style';
import { CARTOGRAPHIC_OVERLAYS } from '../src/lib/studioHelpers/cartographic-overlays';

interface Prefs {
  n: number;
}
const def = { key: 'prefs', version: 1, defaults: (): Prefs => ({ n: 0 }) };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// Session persistence design, section 5.1 and the anti-goals: saved state survives a reload;
// writes are debounced; old records are migrated or dropped; storage that is missing, slow,
// blocked or corrupt never breaks the app, and never silently replaces the session with defaults.
describe('SliceRegistry', () => {
  it('a slice holds its defaults until stored data is loaded', () => {
    const slice = new SliceRegistry(new MemoryBackend()).define(def);
    expect(slice.value).toEqual({ n: 0 });
  });

  it('a value saved in one session is the value after a reload', async () => {
    const backend = new MemoryBackend();
    const a = new SliceRegistry(backend).define(def);
    a.set({ n: 7 });
    await a.flush();
    const reg = new SliceRegistry(backend);
    const b = reg.define(def);
    await reg.hydrate();
    expect(b.value).toEqual({ n: 7 });
  });

  it('debounces writes: 5 sets within 250ms -> 1 backend write with last value', async () => {
    const backend = new MemoryBackend();
    const spy = vi.spyOn(backend, 'write');
    const slice = new SliceRegistry(backend).define(def);
    for (let i = 1; i <= 5; i++) {
      slice.set({ n: i });
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(spy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(250);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![1].value).toEqual({ n: 5 });
  });

  it('a record stored by an older version is converted by the slice migration', async () => {
    const backend = new MemoryBackend();
    backend.records.set('prefs', { version: 0, savedAt: 1, value: { old: 3 } });
    const reg = new SliceRegistry(backend);
    const slice = reg.define({
      ...def,
      migrate: (stored: unknown, from: number) =>
        from === 0 ? { n: (stored as { old: number }).old } : undefined,
    });
    await reg.hydrate();
    expect(slice.value).toEqual({ n: 3 });
  });

  it('an older record the migration cannot convert is dropped, leaving the defaults', async () => {
    const backend = new MemoryBackend();
    backend.records.set('prefs', { version: 0, savedAt: 1, value: { old: 3 } });
    const reg = new SliceRegistry(backend);
    const slice = reg.define({ ...def, migrate: () => undefined });
    await reg.hydrate();
    expect(slice.value).toEqual({ n: 0 });
  });

  it('a stored record that fails validation is dropped, leaving the defaults', async () => {
    const backend = new MemoryBackend();
    backend.records.set('prefs', { version: 1, savedAt: 1, value: { n: 'bad' } });
    const reg = new SliceRegistry(backend);
    const slice = reg.define({
      ...def,
      validate: (v: unknown): v is Prefs => typeof (v as Prefs)?.n === 'number',
    });
    await reg.hydrate();
    expect(slice.value).toEqual({ n: 0 });
  });

  // Owner 2026-11-27: startup never silently falls back. A slice whose defaults would quietly
  // replace what the user had opts in, and a record it cannot use is a failed hydrate.
  it('a stored record a strict slice cannot use fails hydrate and nothing is written; other slices still load', async () => {
    const backend = new MemoryBackend();
    backend.records.set('prefs', { version: 0, savedAt: 1, value: { old: 3 } });
    backend.records.set('other', { version: 1, savedAt: 1, value: { n: 7 } });
    const reg = new SliceRegistry(backend);
    const strict = reg.define({ ...def, migrate: () => undefined, unusableStoredFailsHydrate: true });
    const other = reg.define({ ...def, key: 'other' });
    expect(await reg.hydrate()).toMatchObject({ ok: false });
    expect(other.value).toEqual({ n: 7 });
    expect(reg.writable).toBe(false);
    strict.set({ n: 1 });
    await strict.flush();
    expect(backend.records.get('prefs')?.value).toEqual({ old: 3 });
  });

  it('when storage fails on every call, hydrate fails and changes stay in memory without breaking the app, warning once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing: PersistenceBackend = {
      readAll: () => Promise.reject(new Error('nope')),
      write: () => Promise.reject(new Error('nope')),
      remove: () => Promise.reject(new Error('nope')),
    };
    const reg = new SliceRegistry(failing);
    const slice = reg.define(def);
    await expect(reg.hydrate()).resolves.toMatchObject({ ok: false });
    expect(() => slice.set({ n: 2 })).not.toThrow();
    await slice.flush();
    expect(slice.value).toEqual({ n: 2 });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  describe('hydrate with a controllable read', () => {
    function setup() {
      let resolve!: (m: Map<string, StoredRecord>) => void;
      let reject!: (e: unknown) => void;
      const backend = new MemoryBackend();
      backend.readAll = () =>
        new Promise((res, rej) => {
          resolve = res;
          reject = rej;
        });
      const reg = new SliceRegistry(backend);
      const slice = reg.define(def);
      return {
        backend,
        reg,
        slice,
        resolve: (m: Map<string, StoredRecord>) => resolve(m),
        reject: (e: unknown) => reject(e),
      };
    }
    const stored = new Map<string, StoredRecord>([
      ['prefs', { version: 1, savedAt: 1, value: { n: 1 } }],
    ]);

    it('hydrate waits for a slow read and applies it', async () => {
      const { reg, slice, resolve } = setup();
      const done = reg.hydrate();
      await vi.advanceTimersByTimeAsync(5000);
      resolve(stored);
      await expect(done).resolves.toEqual({ ok: true });
      expect(slice.value).toEqual({ n: 1 });
    });

    it('a failed read leaves the registry read-only', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { backend, reg, slice, reject } = setup();
      const done = reg.hydrate();
      reject(new Error('nope'));
      expect(await done).toMatchObject({ ok: false });
      expect(reg.writable).toBe(false);
      slice.set({ n: 3 });
      await slice.flush();
      expect(backend.records.size).toBe(0);
      reg.setWritable(true);
      await slice.flush();
      expect(backend.records.get('prefs')?.value).toEqual({ n: 3 });
    });

    it('abandonHydrate ignores a late read and lets writes through', async () => {
      const { backend, reg, slice, resolve } = setup();
      const done = reg.hydrate();
      reg.abandonHydrate();
      await done;
      resolve(stored);
      await vi.advanceTimersByTimeAsync(0);
      expect(slice.value).toEqual({ n: 0 });
      slice.set({ n: 9 });
      await slice.flush();
      expect(backend.records.get('prefs')?.value).toEqual({ n: 9 });
    });

    it('writeAll writes untouched slices too', async () => {
      const backend = new MemoryBackend();
      const reg = new SliceRegistry(backend);
      reg.define(def);
      reg.define({ ...def, key: 'other' });
      await reg.hydrate();
      await reg.writeAll();
      expect([...backend.records.keys()].sort()).toEqual(['other', 'prefs']);
    });
  });

  it('two slices may not share a key', () => {
    const reg = new SliceRegistry(new MemoryBackend());
    reg.define(def);
    expect(() => reg.define(def)).toThrow();
  });

  it('a subscriber hears each change until it unsubscribes', () => {
    const slice = new SliceRegistry(new MemoryBackend()).define(def);
    const fn = vi.fn();
    const off = slice.subscribe(fn);
    slice.set({ n: 1 });
    expect(fn).toHaveBeenCalledWith({ n: 1 });
    off();
    slice.set({ n: 2 });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('update edits a copy, so the previous value object is untouched; reset restores the defaults', () => {
    const slice = new SliceRegistry(new MemoryBackend()).define(def);
    const before = slice.value;
    slice.update((d) => {
      d.n = 4;
    });
    expect(before).toEqual({ n: 0 });
    expect(slice.value).toEqual({ n: 4 });
    slice.reset();
    expect(slice.value).toEqual({ n: 0 });
  });

  it('a change made before stored data loads wins over the stored data and is what gets saved', async () => {
    const backend = new MemoryBackend();
    backend.records.set('prefs', { version: 1, savedAt: 1, value: { n: 1 } });
    const reg = new SliceRegistry(backend);
    const slice = reg.define(def);
    slice.set({ n: 5 });
    await reg.hydrate();
    expect(slice.value).toEqual({ n: 5 });
    await reg.flushAll();
    expect(backend.records.get('prefs')?.value).toEqual({ n: 5 });
  });

  it('a flush during a write in progress finishes only after the newest value is written too', async () => {
    let finish!: () => void;
    const writes: unknown[] = [];
    const backend: PersistenceBackend = {
      readAll: async () => new Map(),
      write: (_k, rec) =>
        new Promise<void>((r) => {
          writes.push(rec.value);
          finish = () => r();
        }),
      remove: async () => {},
    };
    const slice = new SliceRegistry(backend).define(def);
    slice.set({ n: 1 });
    await vi.advanceTimersByTimeAsync(250);
    expect(writes).toEqual([{ n: 1 }]);
    slice.set({ n: 2 });
    let done = false;
    const p = slice.flush().then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(false);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toEqual([{ n: 1 }, { n: 2 }]);
    expect(done).toBe(false);
    finish();
    await p;
    expect(done).toBe(true);
  });

  it('a throwing subscriber does not stop other slices hydrating', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const backend = new MemoryBackend();
    backend.records.set('a', { version: 1, savedAt: 1, value: { n: 1 } });
    backend.records.set('b', { version: 1, savedAt: 1, value: { n: 2 } });
    const reg = new SliceRegistry(backend);
    const a = reg.define({ ...def, key: 'a' });
    const b = reg.define({ ...def, key: 'b' });
    a.subscribe(() => {
      throw new Error('boom');
    });
    await reg.hydrate();
    expect(a.value).toEqual({ n: 1 });
    expect(b.value).toEqual({ n: 2 });
    expect(warn).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
  });

  it('a throwing subscriber on set does not stop the value being persisted', async () => {
    const backend = new MemoryBackend();
    const slice = new SliceRegistry(backend).define(def);
    slice.subscribe(() => {
      throw new Error('boom');
    });
    expect(() => slice.set({ n: 4 })).toThrow('boom');
    await vi.advanceTimersByTimeAsync(250);
    expect(backend.records.get('prefs')?.value).toEqual({ n: 4 });
  });

  it('warns once when a slice is defined after hydrate has run', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reg = new SliceRegistry(new MemoryBackend());
    reg.define(def);
    await reg.hydrate();
    expect(warn).not.toHaveBeenCalled();
    reg.define({ ...def, key: 'late-a' });
    reg.define({ ...def, key: 'late-b' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('[persistence]');
    expect(warn.mock.calls[0]!.join(' ')).toContain('late-a');
  });

  it('flushAll issues the backend write synchronously when a debounced value is pending', () => {
    // pagehide handlers cannot await: the write must start inside the handler.
    const backend = new MemoryBackend();
    const spy = vi.spyOn(backend, 'write');
    const reg = new SliceRegistry(backend);
    const slice = reg.define(def);
    slice.set({ n: 3 });
    void reg.flushAll();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![1].value).toEqual({ n: 3 });
  });
});

/** Minimal synchronous stand-in for the IndexedDB API; records the calls the backend makes. */
function stubIndexedDb(): string[] {
  const calls: string[] = [];
  const request = <R>(result: R) => ({ result });
  const db = {
    objectStoreNames: { contains: () => true },
    transaction: () => {
      calls.push('transaction');
      const tx: Record<string, unknown> & { oncomplete?: () => void } = {
        objectStore: () => ({
          get: () => (calls.push('get'), request(undefined)),
          put: () => (calls.push('put'), request(undefined)),
          delete: () => (calls.push('delete'), request(undefined)),
        }),
        commit: () => calls.push('commit'),
      };
      queueMicrotask(() => tx.oncomplete?.());
      return tx;
    },
  };
  vi.stubGlobal('indexedDB', {
    open: () => {
      const req: { result?: unknown; onsuccess?: () => void } = {};
      queueMicrotask(() => {
        req.result = db;
        req.onsuccess?.();
      });
      return req;
    },
  });
  return calls;
}

describe('IdbBackend', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('issues and commits a write synchronously once the connection is open', async () => {
    // A page unload aborts a transaction that has not committed, so a pagehide flush must
    // create, fill and commit its transaction before the handler returns.
    const calls = stubIndexedDb();
    const backend = new IdbBackend();
    await backend.readAll(['prefs']); // hydrate opens the connection at boot
    calls.length = 0;
    void backend.write('prefs', { version: 1, savedAt: 1, value: { n: 1 } });
    expect([...calls]).toEqual(['transaction', 'put', 'commit']);
  });
});

describe('createDefaultBackend', () => {
  afterEach(() => {
    delete (globalThis as { indexedDB?: unknown }).indexedDB;
  });

  // Spec section 6.1: a blocked or missing IndexedDB is a storage failure, not an empty store:
  // hydrate fails, so the boot prompt asks before anything is written.
  it('a throwing indexedDB getter is a failed hydrate, and nothing is written', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Storage-blocked and sandboxed contexts throw a SecurityError from the getter.
    Object.defineProperty(globalThis, 'indexedDB', {
      get() {
        throw new DOMException('IndexedDB blocked', 'SecurityError');
      },
      configurable: true,
    });
    const backend = createDefaultBackend();
    const reg = new SliceRegistry(backend);
    const slice = reg.define(def);
    const outcome = await reg.hydrate();
    expect(outcome.ok).toBe(false);
    expect(String((outcome as { error: unknown }).error)).toContain('IndexedDB blocked');
    expect(reg.writable).toBe(false);
    expect(slice.value).toEqual({ n: 0 });
    await expect(backend.write('prefs', { version: 1, savedAt: 0, value: 1 })).rejects.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a missing indexedDB is a failed hydrate too', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reg = new SliceRegistry(createDefaultBackend());
    reg.define(def);
    const outcome = await reg.hydrate();
    expect(outcome.ok).toBe(false);
    expect(String((outcome as { error: unknown }).error)).toContain('not available');
  });
});

describe('applyStyleOverrides multi-layer overlay evolution', () => {
  it('propagates legacy { rails: true } to all city-rail-* sibling layers across all built-in styles', () => {
    for (const preset of BUILT_IN_STYLES) {
      const { style, pruned } = applyStyleOverrides(preset, { rails: true });
      for (const lid of ['rails', 'city-rail-ground', 'city-rail-tracks', 'city-rail-details']) {
        const layer = style.layers.find((l) => l.id === lid);
        expect(layer, `${preset.id} missing layer ${lid}`).toBeDefined();
        expect(layer!.visible, `${preset.id}:${lid} should inherit visible: true`).toBe(true);
        expect(pruned[lid], `${preset.id}:${lid} should be persisted in pruned`).toBe(true);
      }
    }
  });

  it('inherits primary saved visibility for every multi-layer overlay group while respecting explicit sibling overrides', () => {
    for (const def of CARTOGRAPHIC_OVERLAYS) {
      if (def.layerIds.length <= 1) continue;
      const primary = def.layerIds[0]!;
      const { style, pruned } = applyStyleOverrides(CLEAN_ATLAS_STYLE, { [primary]: true });
      for (const lid of def.layerIds) {
        const layer = style.layers.find((l) => l.id === lid);
        if (!layer) continue;
        expect(layer.visible, `${def.id}:${lid}`).toBe(true);
        expect(pruned[lid], `pruned ${def.id}:${lid}`).toBe(true);
      }
    }

    const { style, pruned } = applyStyleOverrides(CLEAN_ATLAS_STYLE, {
      rails: true,
      'city-rail-details': false,
      'stale-removed-layer': true,
    });
    expect(style.layers.find((l) => l.id === 'rails')?.visible).toBe(true);
    expect(style.layers.find((l) => l.id === 'city-rail-ground')?.visible).toBe(true);
    expect(style.layers.find((l) => l.id === 'city-rail-tracks')?.visible).toBe(true);
    expect(style.layers.find((l) => l.id === 'city-rail-details')?.visible).toBe(false);
    expect(pruned).toEqual({
      rails: true,
      'city-rail-ground': true,
      'city-rail-tracks': true,
      'city-rail-details': false,
    });
  });
});
