import type { WorldState } from '@fantasy-maps/core';

/**
 * Finished worlds kept in IndexedDB so that opening the studio again shows the saved world without
 * building it again (owner, 2026-11-25). A world is kept under the recipe that made it and the
 * fingerprint of the generator's source, so only the very same world is ever opened. Every failure
 * (no IndexedDB, quota, a blocked open) reads as "not kept": the world is then built as before.
 */
const DB_NAME = 'fantasy-maps-world-cache';
const STORE = 'worlds';
const BY_AGE = 'savedAt';
/** Worlds kept: the one shown and the two before it (each is some tens of megabytes). */
const KEEP = 3;

interface Kept {
  savedAt: number;
  state: WorldState;
}

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(STORE).createIndex(BY_AGE, BY_AGE);
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          opening = null;
        };
        resolve(db);
      };
      req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
      req.onblocked = () => reject(new Error('IndexedDB open blocked'));
    } catch (err) {
      reject(err);
    }
  });
  return opening;
}

/** The world kept under `key`, or null. */
export async function loadCachedWorld(key: string): Promise<WorldState | null> {
  try {
    const db = await open();
    return await new Promise<WorldState | null>((resolve) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      req.onsuccess = () => resolve((req.result as Kept | undefined)?.state ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

/** Keeps `state` under `key` and drops all but the newest `KEEP` worlds. */
export async function saveCachedWorld(key: string, state: WorldState): Promise<void> {
  try {
    const db = await open();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const kept: Kept = { savedAt: Date.now(), state };
      store.put(kept, key);
      let seen = 0;
      const cursor = store.index(BY_AGE).openKeyCursor(null, 'prev');
      cursor.onsuccess = () => {
        const c = cursor.result;
        if (!c) return;
        if (++seen > KEEP) store.delete(c.primaryKey);
        c.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Not kept: the world is built again next time.
  }
}
