import type { TemplatePreviewSheetSpec } from '../worker/protocol.js';
import type { CanonicalLandmassTemplate } from './studioHelpers.js';

const MAX_MEMORY_ENTRIES = 84;
const DB_NAME = 'fantasy-maps-template-previews';
const STORE_NAME = 'previews';
const BY_AGE_INDEX = 'savedAt';
/** 8 full 14-template sheets kept in IndexedDB for the current generator fingerprint. */
const MAX_PERSISTED_ENTRIES = 112;

interface PersistedPreviewRecord {
  fp: string;
  savedAt: number;
  url: string;
}

export interface PersistentPreviewStore {
  load: (
    ids: readonly CanonicalLandmassTemplate[],
    spec: TemplatePreviewSheetSpec,
  ) => Promise<Partial<Record<CanonicalLandmassTemplate, string>>>;
  save: (
    entries: ReadonlyArray<{ id: CanonicalLandmassTemplate; url: string }>,
    spec: TemplatePreviewSheetSpec,
  ) => Promise<void>;
}

export function previewSpecKey(spec: TemplatePreviewSheetSpec): string {
  return [
    spec.seed >>> 0,
    spec.formatId,
    spec.orientation,
    spec.landmassOrientation,
    spec.rotationQuarterTurns,
    spec.flipHorizontal ? 1 : 0,
    spec.flipVertical ? 1 : 0,
    spec.targetCellCount >>> 0,
  ].join('|');
}

export function previewCacheKey(
  id: CanonicalLandmassTemplate,
  spec: TemplatePreviewSheetSpec,
): string {
  return `${id}|${previewSpecKey(spec)}`;
}

/** Bounded in-memory LRU cache of PNG data URLs keyed by `(template, full sheet spec)`. */
const memoryCache = new Map<string, string>();

export function getCachedPreviewUrl(key: string): string | undefined {
  const val = memoryCache.get(key);
  if (val === undefined) return undefined;
  memoryCache.delete(key);
  memoryCache.set(key, val);
  return val;
}

export function setCachedPreviewUrl(key: string, url: string): void {
  if (memoryCache.has(key)) memoryCache.delete(key);
  memoryCache.set(key, url);
  while (memoryCache.size > MAX_MEMORY_ENTRIES) {
    const oldest = memoryCache.keys().next().value;
    if (oldest === undefined) break;
    memoryCache.delete(oldest);
  }
}

/** Returns already-cached preview URLs for `ids` under `spec` synchronously (zero flicker). */
export function getCachedTemplatePreviews(
  ids: readonly CanonicalLandmassTemplate[],
  spec: TemplatePreviewSheetSpec,
): Partial<Record<CanonicalLandmassTemplate, string>> {
  const found: Partial<Record<CanonicalLandmassTemplate, string>> = {};
  for (const id of ids) {
    const url = getCachedPreviewUrl(previewCacheKey(id, spec));
    if (url !== undefined) found[id] = url;
  }
  return found;
}

/** Test hook: forget in-memory rendered previews. */
export function clearTemplatePreviewCache(): void {
  memoryCache.clear();
}

function resolveIndexedDb(): IDBFactory | null {
  try {
    return typeof indexedDB !== 'undefined' ? indexedDB : null;
  } catch {
    return null;
  }
}

function readRecords(
  db: IDBDatabase,
  fp: string,
  ids: readonly CanonicalLandmassTemplate[],
  spec: TemplatePreviewSheetSpec,
): Promise<Partial<Record<CanonicalLandmassTemplate, string>>> {
  return new Promise((resolve) => {
    const found: Partial<Record<CanonicalLandmassTemplate, string>> = {};
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      for (const id of ids) {
        const req = store.get(`${fp}|${previewCacheKey(id, spec)}`);
        req.onsuccess = () => {
          const rec = req.result as PersistedPreviewRecord | undefined;
          if (rec && rec.fp === fp && typeof rec.url === 'string' && rec.url.length > 0) {
            found[id] = rec.url;
          }
        };
      }
      tx.oncomplete = () => resolve(found);
      tx.onerror = () => resolve(found);
      tx.onabort = () => resolve(found);
    } catch {
      resolve(found);
    }
  });
}

function writeAndPruneRecords(
  db: IDBDatabase,
  fp: string,
  entries: ReadonlyArray<{ id: CanonicalLandmassTemplate; url: string }>,
  spec: TemplatePreviewSheetSpec,
): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const now = Date.now();
      for (let i = 0; i < entries.length; i++) {
        const { id, url } = entries[i]!;
        const rec: PersistedPreviewRecord = { fp, savedAt: now + i, url };
        store.put(rec, `${fp}|${previewCacheKey(id, spec)}`);
      }
      let keptForFp = 0;
      const cursor = store.index(BY_AGE_INDEX).openCursor(null, 'prev');
      cursor.onsuccess = () => {
        const c = cursor.result;
        if (!c) return;
        const rec = c.value as PersistedPreviewRecord | undefined;
        if (!rec || rec.fp !== fp || ++keptForFp > MAX_PERSISTED_ENTRIES) {
          c.delete();
        }
        c.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Persistent IndexedDB preview cache keyed by the current worldgen code fingerprint
 * (`generatorFingerprint()`), so previews generated once with this code are reused instantly across
 * reloads while any worldgen/preview code change invalidates stale entries automatically.
 */
export function createIndexedDbPreviewStore(
  getFingerprint: () => Promise<string>,
  idbOverride?: IDBFactory | null,
): PersistentPreviewStore | null {
  const idb = idbOverride !== undefined ? idbOverride : resolveIndexedDb();
  if (!idb) return null;

  let opening: Promise<IDBDatabase> | null = null;
  const openDb = (): Promise<IDBDatabase> => {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      try {
        const req = idb.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          req.result.createObjectStore(STORE_NAME).createIndex(BY_AGE_INDEX, BY_AGE_INDEX);
        };
        req.onsuccess = () => {
          const db = req.result;
          db.onversionchange = () => {
            db.close();
            opening = null;
          };
          resolve(db);
        };
        req.onerror = () => {
          opening = null;
          reject(req.error ?? new Error('IndexedDB open failed'));
        };
        req.onblocked = () => {
          opening = null;
          reject(new Error('IndexedDB open blocked'));
        };
      } catch (err) {
        opening = null;
        reject(err);
      }
    });
    return opening;
  };

  return {
    async load(ids, spec) {
      if (ids.length === 0) return {};
      try {
        const [db, fp] = await Promise.all([openDb(), getFingerprint()]);
        return await readRecords(db, fp, ids, spec);
      } catch {
        return {};
      }
    },
    async save(entries, spec) {
      if (entries.length === 0) return;
      try {
        const [db, fp] = await Promise.all([openDb(), getFingerprint()]);
        await writeAndPruneRecords(db, fp, entries, spec);
      } catch {
        // Storage unavailable or quota exceeded: fall back to in-memory cache silently.
      }
    },
  };
}
