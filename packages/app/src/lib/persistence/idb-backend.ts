import { MemoryBackend, type PersistenceBackend, type StoredRecord } from './backend';

const DB_NAME = 'fantasy-maps-studio';
const DB_VERSION = 1;
const STORE = 'slices';

/**
 * IndexedDB backend. Opens lazily, once; every failure surfaces as a rejection.
 * Once open, a call creates, fills and commits its transaction synchronously, so a
 * write started in a pagehide handler commits before the page unloads.
 */
export class IdbBackend implements PersistenceBackend {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private db: IDBDatabase | null = null;

  private open(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        try {
          const req = indexedDB.open(DB_NAME, DB_VERSION);
          req.onupgradeneeded = () => {
            if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
          };
          req.onsuccess = () => {
            this.db = req.result;
            resolve(req.result);
          };
          req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
          req.onblocked = () => reject(new Error('IndexedDB open blocked'));
        } catch (err) {
          reject(err);
        }
      });
    }
    return this.dbPromise;
  }

  private run<R>(
    mode: IDBTransactionMode,
    fn: (store: IDBObjectStore) => IDBRequest<R>[],
  ): Promise<R[]> {
    if (this.db) return this.runOn(this.db, mode, fn);
    return this.open().then((db) => this.runOn(db, mode, fn));
  }

  private runOn<R>(
    db: IDBDatabase,
    mode: IDBTransactionMode,
    fn: (store: IDBObjectStore) => IDBRequest<R>[],
  ): Promise<R[]> {
    return new Promise<R[]>((resolve, reject) => {
      try {
        const tx = db.transaction(STORE, mode);
        const reqs = fn(tx.objectStore(STORE));
        // Commit now: auto-commit waits for the task to end, and an unload aborts it first.
        tx.commit?.();
        tx.oncomplete = () => resolve(reqs.map((r) => r.result));
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      } catch (err) {
        reject(err);
      }
    });
  }

  async readAll(keys: readonly string[]): Promise<Map<string, StoredRecord>> {
    const results = await this.run<unknown>('readonly', (s) => keys.map((k) => s.get(k)));
    const out = new Map<string, StoredRecord>();
    keys.forEach((k, i) => {
      const rec = results[i];
      if (rec && typeof rec === 'object') out.set(k, rec as StoredRecord);
    });
    return out;
  }

  async write(key: string, record: StoredRecord): Promise<void> {
    await this.run('readwrite', (s) => [s.put(record, key)]);
  }

  async remove(key: string): Promise<void> {
    await this.run('readwrite', (s) => [s.delete(key)]);
  }
}

/**
 * IndexedDB when the context has it, memory otherwise. Storage-blocked and sandboxed
 * contexts throw from the `indexedDB` getter itself; that must not break module load.
 */
export function createDefaultBackend(): PersistenceBackend {
  try {
    if (typeof indexedDB !== 'undefined') return new IdbBackend();
  } catch (err) {
    console.warn('[persistence] storage unavailable, using defaults for this session', err);
  }
  return new MemoryBackend();
}
