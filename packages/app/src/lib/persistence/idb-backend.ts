import { MemoryBackend, type PersistenceBackend, type StoredRecord } from './backend';

const DB_NAME = 'fantasy-maps-studio';
const DB_VERSION = 1;
const STORE = 'slices';

/** IndexedDB backend. Opens lazily, once; every failure surfaces as a rejection. */
export class IdbBackend implements PersistenceBackend {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        try {
          const req = indexedDB.open(DB_NAME, DB_VERSION);
          req.onupgradeneeded = () => {
            if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
          req.onblocked = () => reject(new Error('IndexedDB open blocked'));
        } catch (err) {
          reject(err);
        }
      });
    }
    return this.dbPromise;
  }

  private async run<R>(
    mode: IDBTransactionMode,
    fn: (store: IDBObjectStore) => IDBRequest<R>[],
  ): Promise<R[]> {
    const db = await this.open();
    return new Promise<R[]>((resolve, reject) => {
      try {
        const tx = db.transaction(STORE, mode);
        const reqs = fn(tx.objectStore(STORE));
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

export function createDefaultBackend(): PersistenceBackend {
  return typeof indexedDB !== 'undefined' ? new IdbBackend() : new MemoryBackend();
}
