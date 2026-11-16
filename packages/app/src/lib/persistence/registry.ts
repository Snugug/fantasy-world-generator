import type { PersistenceBackend, StoredRecord } from './backend';
import { createDefaultBackend } from './idb-backend';

export interface SliceDefinition<T> {
  key: string;
  version: number;
  defaults: () => T;
  migrate?: (stored: unknown, fromVersion: number) => T | undefined;
  validate?: (v: unknown) => v is T;
  debounceMs?: number;
}

export interface PersistedSlice<T> {
  readonly key: string;
  readonly value: T;
  set(next: T): void;
  update(fn: (draft: T) => void): void;
  reset(): void;
  flush(): Promise<void>;
  subscribe(fn: (v: T) => void): () => void;
}

const DEFAULT_DEBOUNCE_MS = 250;

interface SliceInternal {
  apply(record: StoredRecord): void;
  flush(): Promise<void>;
}

export class SliceRegistry {
  private slices = new Map<string, SliceInternal>();
  private warned = false;

  constructor(private backend: PersistenceBackend) {}

  private warn(err: unknown): void {
    if (this.warned) return;
    this.warned = true;
    console.warn('[persistence] storage unavailable, using defaults for this session', err);
  }

  define<T>(def: SliceDefinition<T>): PersistedSlice<T> {
    if (this.slices.has(def.key)) throw new Error(`Duplicate persisted slice key: ${def.key}`);

    let value = def.defaults();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let dirty = false;
    const listeners = new Set<(v: T) => void>();
    const notify = () => {
      for (const fn of [...listeners]) fn(value);
    };

    const flush = async (): Promise<void> => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (!dirty) return;
      dirty = false;
      try {
        await this.backend.write(def.key, { version: def.version, savedAt: Date.now(), value });
      } catch (err) {
        this.warn(err);
      }
    };

    const set = (next: T): void => {
      value = next;
      notify();
      dirty = true;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => void flush(), def.debounceMs ?? DEFAULT_DEBOUNCE_MS);
    };

    const slice: PersistedSlice<T> = {
      key: def.key,
      get value() {
        return value;
      },
      set,
      update(fn) {
        const draft = structuredClone(value);
        fn(draft);
        set(draft);
      },
      reset() {
        set(def.defaults());
      },
      flush,
      subscribe(fn) {
        listeners.add(fn);
        return () => {
          listeners.delete(fn);
        };
      },
    };

    this.slices.set(def.key, {
      apply: (record) => {
        let next: T | undefined;
        try {
          if (record.version === def.version) {
            next = !def.validate || def.validate(record.value) ? (record.value as T) : undefined;
          } else {
            next = def.migrate?.(record.value, record.version);
            if (next !== undefined && def.validate && !def.validate(next)) next = undefined;
          }
        } catch {
          next = undefined;
        }
        if (next === undefined) return;
        value = next;
        notify();
      },
      flush,
    });
    return slice;
  }

  async hydrate(timeoutMs = 300): Promise<void> {
    const keys = [...this.slices.keys()];
    if (keys.length === 0) return;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = this.backend
      .readAll(keys)
      .then((records) => {
        if (timedOut) return;
        for (const [key, record] of records) this.slices.get(key)?.apply(record);
      })
      .catch((err) => this.warn(err));
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        resolve();
      }, timeoutMs);
    });
    await Promise.race([read, timeout]);
    clearTimeout(timer);
  }

  async flushAll(): Promise<void> {
    await Promise.all([...this.slices.values()].map((s) => s.flush()));
  }
}

export const registry = new SliceRegistry(createDefaultBackend());
export const defineSlice = <T>(def: SliceDefinition<T>): PersistedSlice<T> => registry.define(def);
