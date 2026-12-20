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

interface SliceHost {
  getGate(): Promise<void> | null;
  canWrite(): boolean;
  write(key: string, version: number, value: unknown): Promise<void>;
}

function decodeStoredRecord<T>(def: SliceDefinition<T>, record: StoredRecord): T | undefined {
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
  return next;
}

class ManagedSlice<T> implements SliceInternal {
  value: T;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  private touched = false;
  private inflight: Promise<void> | null = null;
  private listeners = new Set<(v: T) => void>();

  constructor(
    private def: SliceDefinition<T>,
    private host: SliceHost,
  ) {
    this.value = def.defaults();
  }

  private notify(): void {
    for (const fn of [...this.listeners]) fn(this.value);
  }

  flush = async (): Promise<void> => {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const gate = this.host.getGate();
    if (gate) await gate;
    while (this.inflight) await this.inflight;
    if (!this.dirty || !this.host.canWrite()) return;
    this.dirty = false;
    const p = this.host.write(this.def.key, this.def.version, this.value);
    this.inflight = p;
    await p;
    if (this.inflight === p) this.inflight = null;
  };

  set = (next: T): void => {
    this.value = next;
    this.touched = true;
    // Schedule the save before notifying, so a throwing subscriber cannot skip it.
    this.dirty = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.def.debounceMs ?? DEFAULT_DEBOUNCE_MS);
    this.notify();
  };

  markDirty(): void {
    this.dirty = true;
  }

  apply(record: StoredRecord): void {
    if (this.touched) return;
    const next = decodeStoredRecord(this.def, record);
    if (next === undefined) return;
    this.value = next;
    try {
      this.notify();
    } catch (err) {
      console.error('[persistence] subscriber threw during hydrate', err);
    }
  }

  toPublic(): PersistedSlice<T> {
    const managed = this;
    return {
      key: this.def.key,
      get value() {
        return managed.value;
      },
      set: this.set,
      update: (fn) => {
        const draft = structuredClone(this.value);
        fn(draft);
        this.set(draft);
      },
      reset: () => this.set(this.def.defaults()),
      flush: this.flush,
      subscribe: (fn) => {
        this.listeners.add(fn);
        return () => {
          this.listeners.delete(fn);
        };
      },
    };
  }
}

function createSlicePair<T>(
  def: SliceDefinition<T>,
  host: SliceHost,
): { slice: PersistedSlice<T>; internal: SliceInternal } {
  const internal = new ManagedSlice(def, host);
  return { slice: internal.toPublic(), internal };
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

  private async writeSlice(key: string, version: number, value: unknown): Promise<void> {
    try {
      await this.backend.write(key, { version, savedAt: Date.now(), value });
    } catch (err) {
      this.warn(err);
    }
  }

  define<T>(def: SliceDefinition<T>): PersistedSlice<T> {
    if (this.slices.has(def.key)) throw new Error(`Duplicate persisted slice key: ${def.key}`);
    if (this.hydrateStarted && !this.warnedLateDefine) {
      this.warnedLateDefine = true;
      console.warn(
        `[persistence] slice "${def.key}" was defined after hydrate and will keep its defaults; import it from slices/index`,
      );
    }
    const { slice, internal } = createSlicePair(def, {
      getGate: () => this.gate,
      canWrite: () => this.canWrite,
      write: (key, version, value) => this.writeSlice(key, version, value),
    });
    this.slices.set(def.key, internal);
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
