import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultBackend,
  IdbBackend,
  MemoryBackend,
  SliceRegistry,
  type PersistenceBackend,
  type StoredRecord,
} from '../src/lib/persistence/index';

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

describe('SliceRegistry', () => {
  it('returns defaults before and without hydration', () => {
    const slice = new SliceRegistry(new MemoryBackend()).define(def);
    expect(slice.value).toEqual({ n: 0 });
  });

  it('round-trips a value through flush and a fresh registry hydrate', async () => {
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
    expect(spy.mock.calls[0][1].value).toEqual({ n: 5 });
  });

  it('migrates older version via migrate()', async () => {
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

  it('drops to defaults when migrate returns undefined', async () => {
    const backend = new MemoryBackend();
    backend.records.set('prefs', { version: 0, savedAt: 1, value: { old: 3 } });
    const reg = new SliceRegistry(backend);
    const slice = reg.define({ ...def, migrate: () => undefined });
    await reg.hydrate();
    expect(slice.value).toEqual({ n: 0 });
  });

  it('rejects record failing validate()', async () => {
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

  it('registry falls back to defaults when backend throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing: PersistenceBackend = {
      readAll: () => Promise.reject(new Error('nope')),
      write: () => Promise.reject(new Error('nope')),
      remove: () => Promise.reject(new Error('nope')),
    };
    const reg = new SliceRegistry(failing);
    const slice = reg.define(def);
    await expect(reg.hydrate()).resolves.toBeUndefined();
    expect(() => slice.set({ n: 2 })).not.toThrow();
    await slice.flush();
    expect(slice.value).toEqual({ n: 2 });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('hydrate times out to defaults and ignores late result', async () => {
    let release!: (m: Map<string, StoredRecord>) => void;
    const slow: PersistenceBackend = {
      readAll: () => new Promise((r) => (release = r)),
      write: async () => {},
      remove: async () => {},
    };
    const reg = new SliceRegistry(slow);
    const slice = reg.define(def);
    const done = reg.hydrate(300);
    await vi.advanceTimersByTimeAsync(300);
    await done;
    slice.set({ n: 9 });
    release(new Map([['prefs', { version: 1, savedAt: 1, value: { n: 1 } }]]));
    await vi.advanceTimersByTimeAsync(0);
    expect(slice.value).toEqual({ n: 9 });
  });

  it('throws on duplicate slice key', () => {
    const reg = new SliceRegistry(new MemoryBackend());
    reg.define(def);
    expect(() => reg.define(def)).toThrow();
  });

  it('subscribe fires on set and unsubscribe stops it', () => {
    const slice = new SliceRegistry(new MemoryBackend()).define(def);
    const fn = vi.fn();
    const off = slice.subscribe(fn);
    slice.set({ n: 1 });
    expect(fn).toHaveBeenCalledWith({ n: 1 });
    off();
    slice.set({ n: 2 });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('update clones before mutating and reset restores defaults', () => {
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

  it('set before hydrate wins and is what gets persisted', async () => {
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

  it('flushAll during an in-flight write resolves after it lands, with latest value', async () => {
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
    expect(String(warn.mock.calls[0][0])).toContain('[persistence]');
    expect(warn.mock.calls[0].join(' ')).toContain('late-a');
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
    expect(spy.mock.calls[0][1].value).toEqual({ n: 3 });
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

  it('falls back to memory and warns once when reading indexedDB throws', async () => {
    // Storage-blocked and sandboxed contexts throw a SecurityError from the getter.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    Object.defineProperty(globalThis, 'indexedDB', {
      get() {
        throw new Error('SecurityError');
      },
      configurable: true,
    });
    const backend = createDefaultBackend();
    expect(backend).toBeInstanceOf(MemoryBackend);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('[persistence]');

    const reg = new SliceRegistry(backend);
    const slice = reg.define(def);
    await reg.hydrate();
    slice.set({ n: 2 });
    await slice.flush();
    expect(slice.value).toEqual({ n: 2 });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('uses memory without warning when indexedDB is absent', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(createDefaultBackend()).toBeInstanceOf(MemoryBackend);
    expect(warn).not.toHaveBeenCalled();
  });
});
