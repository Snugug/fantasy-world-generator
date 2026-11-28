import type { PersistenceBackend, StoredRecord } from './backend';
import { createDefaultBackend } from './idb-backend';

export interface SliceDefinition<T> {
  key: string;
  version: number;
  defaults: () => T;
  migrate?: (stored: unknown, fromVersion: number) => T | undefined;
  validate?: (v: unknown) => v is T;
  debounceMs?: number;
  /**
   * A stored record this slice cannot use (it fails `validate`, or `migrate` cannot take its
   * version) fails hydrate, so the boot prompt says the session could not be opened, instead of
   * the slice quietly keeping its defaults. Set where the defaults would silently replace what
   * the user had (the world recipe).
   */
  unusableStoredFailsHydrate?: true;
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

/** A stored record a `unusableStoredFailsHydrate` slice cannot use. */
class UnusableStoredRecord extends Error {}

export type HydrateOutcome = { ok: true } | { ok: false; error: unknown };

interface SliceInternal {
  markDirty(): void;
  apply(record: StoredRecord): void;
  flush(): Promise<void>;
}

export class SliceRegistry {
  private slices = new Map<string, SliceInternal>();
  private warned = false;
  private hydrateStarted = false;
  private warnedLateDefine = false;
  /** Pending hydrate; slice writes wait on it so stored data is never clobbered. */
  private gate: Promise<void> | null = null;
  private releaseGate: (() => void) | null = null;
  private abandoned = false;
  private canWrite = true;

  constructor(private backend: PersistenceBackend) {}

  private warn(err: unknown): void {
    if (this.warned) return;
    this.warned = true;
    console.warn('[persistence] storage unavailable, not saving until a new world is chosen', err);
  }

  define<T>(def: SliceDefinition<T>): PersistedSlice<T> {
    if (this.slices.has(def.key)) throw new Error(`Duplicate persisted slice key: ${def.key}`);
    if (this.hydrateStarted && !this.warnedLateDefine) {
      this.warnedLateDefine = true;
      console.warn(
        `[persistence] slice "${def.key}" was defined after hydrate and will keep its defaults; import it from slices/index`,
      );
    }

    let value = def.defaults();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let dirty = false;
    let touched = false;
    let inflight: Promise<void> | null = null;
    const listeners = new Set<(v: T) => void>();
    const notify = () => {
      for (const fn of [...listeners]) fn(value);
    };

    const flush = async (): Promise<void> => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (this.gate) await this.gate;
      while (inflight) await inflight;
      if (!dirty || !this.canWrite) return;
      dirty = false;
      const p = (async () => {
        try {
          await this.backend.write(def.key, { version: def.version, savedAt: Date.now(), value });
        } catch (err) {
          this.warn(err);
        }
      })();
      inflight = p;
      await p;
      if (inflight === p) inflight = null;
    };

    const set = (next: T): void => {
      value = next;
      touched = true;
      // Schedule the save before notifying, so a throwing subscriber cannot skip it.
      dirty = true;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => void flush(), def.debounceMs ?? DEFAULT_DEBOUNCE_MS);
      notify();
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
      markDirty: () => {
        dirty = true;
      },
      apply: (record) => {
        if (touched) return;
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
        if (next === undefined && def.unusableStoredFailsHydrate) {
          console.error(`[persistence] stored ${def.key} cannot be used`, record);
          throw new UnusableStoredRecord('part of it is damaged or from a version this app cannot open');
        }
        if (next === undefined) return;
        value = next;
        try {
          notify();
        } catch (err) {
          console.error('[persistence] subscriber threw during hydrate', err);
        }
      },
      flush,
    });
    return slice;
  }

  /** Resolves when the stored session has been read (however long that takes). */
  async hydrate(): Promise<HydrateOutcome> {
    this.hydrateStarted = true;
    const keys = [...this.slices.keys()];
    if (keys.length === 0) return { ok: true };
    const abandoned = new Promise<void>((resolve) => {
      this.releaseGate = resolve;
    });
    const read: Promise<HydrateOutcome> = this.backend
      .readAll(keys)
      .then((records): HydrateOutcome => {
        if (this.abandoned) return { ok: true };
        let unusable: UnusableStoredRecord | null = null;
        for (const [key, record] of records) {
          try {
            this.slices.get(key)?.apply(record);
          } catch (err) {
            if (err instanceof UnusableStoredRecord) unusable ??= err;
            else console.error('[persistence] failed to apply slice', key, err);
          }
        }
        if (unusable) {
          // As with a failed read: nothing is written until the user chooses to start a new world.
          this.canWrite = false;
          return { ok: false, error: unusable };
        }
        return { ok: true };
      })
      .catch((err): HydrateOutcome => {
        if (!this.abandoned) {
          this.warn(err);
          this.canWrite = false;
        }
        return { ok: false, error: err };
      });
    const settled = read.then(() => {});
    this.gate = Promise.race([settled, abandoned]);
    const gate = this.gate;
    const outcome = await Promise.race([
      read,
      abandoned.then((): HydrateOutcome => ({ ok: true })),
    ]);
    if (this.gate === gate) this.gate = null;
    return outcome;
  }

  /** Stop waiting for the stored session: a late read is ignored and writes are enabled. */
  abandonHydrate(): void {
    this.abandoned = true;
    this.canWrite = true;
    this.releaseGate?.();
  }

  get writable(): boolean {
    return this.canWrite;
  }

  setWritable(on: boolean): void {
    this.canWrite = on;
  }

  /** Mark every slice dirty and flush; used when a tab takes ownership of the session. */
  async writeAll(): Promise<void> {
    const all = [...this.slices.values()];
    for (const s of all) s.markDirty();
    await Promise.all(all.map((s) => s.flush()));
  }

  async flushAll(): Promise<void> {
    await Promise.all([...this.slices.values()].map((s) => s.flush()));
  }
}

export const registry = new SliceRegistry(createDefaultBackend());
export const defineSlice = <T>(def: SliceDefinition<T>): PersistedSlice<T> => registry.define(def);
