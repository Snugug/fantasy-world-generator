import type { SdfGlyphAtlas } from '../lib/renderer/sdf-glyph-atlas.js';

/**
 * Persistent IndexedDB cache for compiled SDF glyph atlases, keyed by the world's exact sorted
 * deduplicated character set. Reopening a cached world (or generating a world whose names use the
 * same characters) skips rebuilding ~150 TinySDF glyphs in Chromium's worker context.
 */
const DB_NAME = 'fantasy-maps-glyph-atlas-cache';
const DB_VERSION = 1;
const STORE = 'atlases';
const BY_AGE = 'savedAt';
const KEEP = 4;

interface KeptAtlas {
  savedAt: number;
  atlas: SdfGlyphAtlas;
}

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB unavailable'));
  }
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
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

export async function loadCachedGlyphAtlas(charsetKey: string): Promise<SdfGlyphAtlas | null> {
  try {
    const db = await open();
    return await new Promise<SdfGlyphAtlas | null>((resolve) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(charsetKey);
      req.onsuccess = () => resolve((req.result as KeptAtlas | undefined)?.atlas ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function saveCachedGlyphAtlas(
  charsetKey: string,
  atlas: SdfGlyphAtlas,
): Promise<void> {
  try {
    const db = await open();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const kept: KeptAtlas = { savedAt: Date.now(), atlas };
      store.put(kept, charsetKey);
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
    // Silent degradation: atlas will be built on demand next time.
  }
}
