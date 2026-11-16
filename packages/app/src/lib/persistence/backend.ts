export interface StoredRecord {
  version: number;
  savedAt: number;
  value: unknown;
}

export interface PersistenceBackend {
  readAll(keys: readonly string[]): Promise<Map<string, StoredRecord>>;
  write(key: string, record: StoredRecord): Promise<void>;
  remove(key: string): Promise<void>;
}

/** In-memory backend: used when IndexedDB is unavailable and in tests. */
export class MemoryBackend implements PersistenceBackend {
  readonly records = new Map<string, StoredRecord>();

  async readAll(keys: readonly string[]): Promise<Map<string, StoredRecord>> {
    const out = new Map<string, StoredRecord>();
    for (const key of keys) {
      const rec = this.records.get(key);
      if (rec) out.set(key, rec);
    }
    return out;
  }

  async write(key: string, record: StoredRecord): Promise<void> {
    this.records.set(key, record);
  }

  async remove(key: string): Promise<void> {
    this.records.delete(key);
  }
}
