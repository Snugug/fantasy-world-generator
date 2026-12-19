// `tileCacheDbLoadCity`, `tileCacheDbQueueCitySave`, `tileCacheDbFlush`, `tileCacheDbInvalidateRegion`, `tileCacheDbInvalidateSettlement`.
import {
  CITY_META_STORE,
  CITY_STORE,
  IDX_SCOPE,
  IDX_USED,
  type KeptCityMeta,
  type KeptCityRecord,
  type KeptTileMeta,
  TILE_META_STORE,
  TILE_STORE,
} from './compute-world-content-fingerprint.js';
import { cityDbKey, estimateCityGeometryBytes, type TileCacheDb } from './tile-cache-db.js';
import type { GeoBounds, RealizedSettlementGeometry } from '@fantasy-maps/core';

/** Loads a cached synthesized city geometry for `(scopeKey, settlementId, signature)`. */
export async function tileCacheDbLoadCity(self: TileCacheDb, scopeKey: string, settlementId: number, signature: string): Promise<RealizedSettlementGeometry | null> {
  const key = cityDbKey(scopeKey, settlementId, signature);
  const pending = self.pendingCities.get(key);
  if (pending) {
    pending.lastUsedAt = Date.now();
    return pending.geometry;
  }
  if (self.disabled) return null;
  try {
    const db = await self.open();
    return await new Promise<RealizedSettlementGeometry | null>((resolve) => {
      const req = db.transaction(CITY_STORE, 'readonly').objectStore(CITY_STORE).get(key);
      req.onsuccess = () => {
        const rec = req.result as KeptCityRecord | undefined;
        resolve(rec?.geometry ?? null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

/** Queues a synthesized city geometry for batched IndexedDB persistence. */
export function tileCacheDbQueueCitySave(self: TileCacheDb, scopeKey: string, settlementId: number, signature: string, geometry: RealizedSettlementGeometry): void {
  if (self.disabled) return;
  const key = cityDbKey(scopeKey, settlementId, signature);
  self.pendingCities.set(key, {
    scopeKey,
    settlementId,
    byteLength: estimateCityGeometryBytes(geometry),
    lastUsedAt: Date.now(),
    geometry,
  });
  self.scheduleFlush();
}

type PendingTileEntry = [string, NonNullable<ReturnType<TileCacheDb['pendingTiles']['get']>>];
type PendingCityEntry = [string, NonNullable<ReturnType<TileCacheDb['pendingCities']['get']>>];

function flushTilesInTransaction(
  self: TileCacheDb,
  tx: IDBTransaction,
  tilesBatch: readonly PendingTileEntry[],
): void {
  const tileStore = tx.objectStore(TILE_STORE);
  const tileMetaStore = tx.objectStore(TILE_META_STORE);
  for (const [key, rec] of tilesBatch) {
    const meta: KeptTileMeta = {
      scopeKey: rec.scopeKey,
      z: rec.z,
      x: rec.x,
      y: rec.y,
      minLon: rec.minLon,
      minLat: rec.minLat,
      maxLon: rec.maxLon,
      maxLat: rec.maxLat,
      byteLength: rec.byteLength,
      lastUsedAt: rec.lastUsedAt,
    };
    tileStore.put({ payload: rec.payload }, key);
    tileMetaStore.put(meta, key);
  }
  // Walk ONLY the lightweight metadata store (~150 B/tile) so LRU eviction never
  // deserializes megabytes of binary tile payloads into worker memory.
  let seenCount = 0;
  let seenBytes = 0;
  const cursorReq = tileMetaStore.index(IDX_USED).openCursor(null, 'prev');
  cursorReq.onsuccess = () => {
    const cur = cursorReq.result;
    if (!cur) return;
    const meta = cur.value as KeptTileMeta;
    seenCount++;
    seenBytes += meta.byteLength || 0;
    if (seenCount > self.maxTileEntries || seenBytes > self.maxTileBytes) {
      tileMetaStore.delete(cur.primaryKey);
      tileStore.delete(cur.primaryKey);
    }
    cur.continue();
  };
}

function flushCitiesInTransaction(
  self: TileCacheDb,
  tx: IDBTransaction,
  citiesBatch: readonly PendingCityEntry[],
): void {
  const cityStore = tx.objectStore(CITY_STORE);
  const cityMetaStore = tx.objectStore(CITY_META_STORE);
  for (const [key, rec] of citiesBatch) {
    const meta: KeptCityMeta = {
      scopeKey: rec.scopeKey,
      settlementId: rec.settlementId,
      byteLength: rec.byteLength,
      lastUsedAt: rec.lastUsedAt,
    };
    cityStore.put({ geometry: rec.geometry }, key);
    cityMetaStore.put(meta, key);
  }
  let seenCities = 0;
  const cursorReq = cityMetaStore.index(IDX_USED).openKeyCursor(null, 'prev');
  cursorReq.onsuccess = () => {
    const cur = cursorReq.result;
    if (!cur) return;
    if (++seenCities > self.maxCityEntries) {
      cityMetaStore.delete(cur.primaryKey);
      cityStore.delete(cur.primaryKey);
    }
    cur.continue();
  };
}

async function runFlushTransaction(
  self: TileCacheDb,
  tilesBatch: readonly PendingTileEntry[],
  citiesBatch: readonly PendingCityEntry[],
): Promise<void> {
  try {
    const db = await self.open();
    await new Promise<void>((resolve) => {
      const storeNames: string[] = [];
      if (tilesBatch.length > 0) storeNames.push(TILE_STORE, TILE_META_STORE);
      if (citiesBatch.length > 0) storeNames.push(CITY_STORE, CITY_META_STORE);
      const tx = db.transaction(storeNames, 'readwrite');
      if (tilesBatch.length > 0) flushTilesInTransaction(self, tx, tilesBatch);
      if (citiesBatch.length > 0) flushCitiesInTransaction(self, tx, citiesBatch);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Silent degradation: cache write failure never breaks tile rendering.
  }
}

/** Flushes all queued tile and city writes in a single IDB transaction and enforces LRU budgets. */
export function tileCacheDbFlush(self: TileCacheDb): Promise<void> {
  if (self.flushTimer !== null) {
    clearTimeout(self.flushTimer);
    self.flushTimer = null;
  }
  if (self.disabled || (self.pendingTiles.size === 0 && self.pendingCities.size === 0)) {
    return self.flushing;
  }
  const tilesBatch = [...self.pendingTiles.entries()];
  const citiesBatch = [...self.pendingCities.entries()];
  self.pendingTiles.clear();
  self.pendingCities.clear();

  self.flushing = self.flushing.then(() => runFlushTransaction(self, tilesBatch, citiesBatch));
  return self.flushing;
}

/**
 * Surgically deletes only cached tiles in `scopeKey` whose bounds overlap `bounds`.
 * Designed for future regional user edits (heightmap brush, polity/culture painting, route edits).
 */
export async function tileCacheDbInvalidateRegion(self: TileCacheDb, scopeKey: string, bounds: GeoBounds): Promise<number> {
  let removed = 0;
  for (const [key, rec] of [...self.pendingTiles.entries()]) {
    if (
      rec.scopeKey === scopeKey &&
      rec.maxLon >= bounds.minLon &&
      rec.minLon <= bounds.maxLon &&
      rec.maxLat >= bounds.minLat &&
      rec.minLat <= bounds.maxLat
    ) {
      self.pendingTiles.delete(key);
      removed++;
    }
  }
  if (self.disabled) return removed;
  await self.flushing;
  try {
    const db = await self.open();
    const dbRemoved = await new Promise<number>((resolve) => {
      let count = 0;
      const tx = db.transaction([TILE_STORE, TILE_META_STORE], 'readwrite');
      const tileStore = tx.objectStore(TILE_STORE);
      const tileMetaStore = tx.objectStore(TILE_META_STORE);
      const range = typeof IDBKeyRange !== 'undefined' ? IDBKeyRange.only(scopeKey) : undefined;
      const cursorReq = tileMetaStore.index(IDX_SCOPE).openCursor(range);
      cursorReq.onsuccess = () => {
        const cur = cursorReq.result;
        if (!cur) return;
        const meta = cur.value as KeptTileMeta;
        if (
          meta.scopeKey === scopeKey &&
          meta.maxLon >= bounds.minLon &&
          meta.minLon <= bounds.maxLon &&
          meta.maxLat >= bounds.minLat &&
          meta.minLat <= bounds.maxLat
        ) {
          tileMetaStore.delete(cur.primaryKey);
          tileStore.delete(cur.primaryKey);
          count++;
        }
        cur.continue();
      };
      tx.oncomplete = () => resolve(count);
      tx.onerror = () => resolve(count);
      tx.onabort = () => resolve(count);
    });
    return removed + dbRemoved;
  } catch {
    return removed;
  }
}

/**
 * Surgically deletes cached geometry for `settlementId` and optionally any overlapping tiles
 * in `scopeKey` (for future city copy-on-edit / institution / ward edits).
 */
export async function tileCacheDbInvalidateSettlement(self: TileCacheDb, scopeKey: string, settlementId: number, bounds?: GeoBounds): Promise<void> {
  for (const [key, rec] of [...self.pendingCities.entries()]) {
    if (rec.scopeKey === scopeKey && rec.settlementId === settlementId) {
      self.pendingCities.delete(key);
    }
  }
  if (bounds) {
    await self.invalidateRegion(scopeKey, bounds);
  }
  if (self.disabled) return;
  await self.flushing;
  try {
    const db = await self.open();
    await new Promise<void>((resolve) => {
      const tx = db.transaction([CITY_STORE, CITY_META_STORE], 'readwrite');
      const cityStore = tx.objectStore(CITY_STORE);
      const cityMetaStore = tx.objectStore(CITY_META_STORE);
      const range = typeof IDBKeyRange !== 'undefined' ? IDBKeyRange.only(scopeKey) : undefined;
      const cursorReq = cityMetaStore.index(IDX_SCOPE).openCursor(range);
      cursorReq.onsuccess = () => {
        const cur = cursorReq.result;
        if (!cur) return;
        const meta = cur.value as KeptCityMeta;
        if (meta.scopeKey === scopeKey && meta.settlementId === settlementId) {
          cityMetaStore.delete(cur.primaryKey);
          cityStore.delete(cur.primaryKey);
        }
        cur.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Silent degradation
  }
}
