// `estimateCityGeometryBytes`, `cloneTilePayload`, `collectTileTransferables`, `tileDbKey`, `cityDbKey`, `TileCacheDb` and what goes with them.
import {
  CITY_META_STORE,
  CITY_STORE,
  DB_NAME,
  DB_VERSION,
  DEFAULT_MAX_CITY_ENTRIES,
  DEFAULT_MAX_TILE_BYTES,
  DEFAULT_MAX_TILE_ENTRIES,
  estimateTilePayloadBytes,
  IDX_SCOPE,
  IDX_USED,
  type KeptCityRecord,
  type KeptTileRecord,
  TILE_META_STORE,
  TILE_STORE,
  type TileCacheDbOptions,
  WRITE_FLUSH_DELAY_MS,
} from './compute-world-content-fingerprint.js';
import {
  tileCacheDbFlush,
  tileCacheDbInvalidateRegion,
  tileCacheDbInvalidateSettlement,
  tileCacheDbLoadCity,
  tileCacheDbQueueCitySave,
} from './tile-cache-db-flush.js';
import { type GeoBounds, type RealizedSettlementGeometry, type TileCoord, tileXYToBounds } from '@fantasy-maps/core';
import type { CompiledTilePayload } from '@fantasy-maps/tiles';

export function estimateCityGeometryBytes(geom: RealizedSettlementGeometry): number {
  let total = 512;
  for (const w of geom.wards) total += w.ring.byteLength + 64;
  for (const g of geom.groundAreas) total += g.ring.byteLength + 32;
  for (const wa of geom.waterAreas) total += wa.ring.byteLength + 32;
  for (const wl of geom.waterLines) total += wl.coords.byteLength + 24;
  for (const st of geom.streets) total += st.coords.byteLength + 24;
  for (const wall of geom.walls) total += wall.coords.byteLength + 24;
  for (const fn of geom.fortNodes) total += fn.ring.byteLength + 24;
  for (const b of geom.buildings) total += b.ring.byteLength + (b.holes ? b.holes.length * 32 : 0) + 24;
  for (const lm of geom.landmarks) total += lm.parts.length * 128 + 64;
  return total;
}

/**
 * Clones all typed arrays inside `payload` so the original can be transferred zero-copy over
 * `postMessage` immediately while the copy waits for the next batched IndexedDB write.
 */
export function cloneTilePayload(payload: CompiledTilePayload): CompiledTilePayload {
  const cloneDict = <T extends { vertices: Float32Array; indices: Uint32Array }>(
    dict: Record<string, T>,
  ): Record<string, T> => {
    const out: Record<string, T> = {};
    for (const [k, b] of Object.entries(dict)) {
      out[k] = {
        vertices: b.vertices.byteLength > 0 ? b.vertices.slice() : new Float32Array(0),
        indices: b.indices.byteLength > 0 ? b.indices.slice() : new Uint32Array(0),
      } as T;
    }
    return out;
  };
  return {
    coord: { z: payload.coord.z, x: payload.coord.x, y: payload.coord.y },
    terrainField: payload.terrainField.slice(),
    polygons: cloneDict(payload.polygons),
    lines: cloneDict(payload.lines),
    symbols: cloneDict(payload.symbols),
  };
}

export function collectTileTransferables(payload: CompiledTilePayload): ArrayBuffer[] {
  const transferables: ArrayBuffer[] = [];
  const seen = new Set<ArrayBuffer>();
  const push = (buf: ArrayBufferLike, byteLength: number) => {
    if (byteLength > 0 && buf instanceof ArrayBuffer && !seen.has(buf)) {
      seen.add(buf);
      transferables.push(buf);
    }
  };
  push(payload.terrainField.buffer, payload.terrainField.byteLength);
  for (const dict of [payload.polygons, payload.lines, payload.symbols]) {
    for (const b of Object.values(dict)) {
      push(b.vertices.buffer, b.vertices.byteLength);
      push(b.indices.buffer, b.indices.byteLength);
    }
  }
  return transferables;
}

function tileDbKey(scopeKey: string, coord: TileCoord): string {
  return `${scopeKey}|${coord.z}/${coord.x}/${coord.y}`;
}

export function cityDbKey(scopeKey: string, settlementId: number, signature: string): string {
  return `${scopeKey}|${settlementId}|${signature}`;
}

export class TileCacheDb {
  readonly idbFactory: IDBFactory | null;
  readonly dbName: string;
  readonly maxTileBytes: number;
  readonly maxTileEntries: number;
  readonly maxCityEntries: number;
  private readonly flushDelayMs: number;

  opening: Promise<IDBDatabase> | null = null;
  disabled = false;

  pendingTiles = new Map<string, KeptTileRecord>();
  pendingCities = new Map<string, KeptCityRecord>();
  flushTimer: ReturnType<typeof setTimeout> | null = null;
  flushPaused = false;
  flushing: Promise<void> = Promise.resolve();

  constructor(options: TileCacheDbOptions = {}) {
    let factory: IDBFactory | null = null;
    if ('indexedDB' in options) {
      factory = options.indexedDB ?? null;
    } else {
      try {
        factory = typeof indexedDB !== 'undefined' ? indexedDB : null;
      } catch {
        factory = null;
      }
    }
    this.idbFactory = factory;
    this.dbName = options.dbName ?? DB_NAME;
    this.maxTileBytes = options.maxTileBytes ?? DEFAULT_MAX_TILE_BYTES;
    this.maxTileEntries = options.maxTileEntries ?? DEFAULT_MAX_TILE_ENTRIES;
    this.maxCityEntries = options.maxCityEntries ?? DEFAULT_MAX_CITY_ENTRIES;
    this.flushDelayMs = options.flushDelayMs ?? WRITE_FLUSH_DELAY_MS;
    if (!this.idbFactory) this.disabled = true;
  }

  open(): Promise<IDBDatabase> {
    return tileCacheDbOpen(this);
  }

  /** Loads a cached compiled tile payload, checking the in-memory write buffer first. */
  async loadTile(scopeKey: string, coord: TileCoord): Promise<CompiledTilePayload | null> {
    return tileCacheDbLoadTile(this, scopeKey, coord);
  }

  /** Queues a compiled tile payload for batched IndexedDB persistence (clones buffers safely). */
  queueTileSave(scopeKey: string, payload: CompiledTilePayload): void {
    return tileCacheDbQueueTileSave(this, scopeKey, payload);
  }

  /** Loads a cached synthesized city geometry for `(scopeKey, settlementId, signature)`. */
  async loadCity(
    scopeKey: string,
    settlementId: number,
    signature: string,
  ): Promise<RealizedSettlementGeometry | null> {
    return tileCacheDbLoadCity(this, scopeKey, settlementId, signature);
  }

  /** Queues a synthesized city geometry for batched IndexedDB persistence. */
  queueCitySave(
    scopeKey: string,
    settlementId: number,
    signature: string,
    geometry: RealizedSettlementGeometry,
  ): void {
    return tileCacheDbQueueCitySave(this, scopeKey, settlementId, signature, geometry);
  }

  setFlushPaused(paused: boolean): void {
    this.flushPaused = paused;
    if (!paused && (this.pendingTiles.size > 0 || this.pendingCities.size > 0)) {
      this.scheduleFlush();
    }
  }

  scheduleFlush(): void {
    if (this.flushPaused || this.flushTimer !== null) return;
    if (this.pendingTiles.size + this.pendingCities.size >= 16) {
      void this.flush();
      return;
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, this.flushDelayMs);
  }

  /** Flushes all queued tile and city writes in a single IDB transaction and enforces LRU budgets. */
  flush(): Promise<void> {
    return tileCacheDbFlush(this);
  }

  /**
   * Surgically deletes only cached tiles in `scopeKey` whose bounds overlap `bounds`.
   * Designed for future regional user edits (heightmap brush, polity/culture painting, route edits).
   */
  async invalidateRegion(scopeKey: string, bounds: GeoBounds): Promise<number> {
    return tileCacheDbInvalidateRegion(this, scopeKey, bounds);
  }

  /**
   * Surgically deletes cached geometry for `settlementId` and optionally any overlapping tiles
   * in `scopeKey` (for future city copy-on-edit / institution / ward edits).
   */
  async invalidateSettlement(
    scopeKey: string,
    settlementId: number,
    bounds?: GeoBounds,
  ): Promise<void> {
    return tileCacheDbInvalidateSettlement(this, scopeKey, settlementId, bounds);
  }
}

/** `TileCacheDb.open`. */
export function tileCacheDbOpen(self: TileCacheDb): Promise<IDBDatabase> {
  if (self.disabled || !self.idbFactory) {
    return Promise.reject(new Error('IndexedDB unavailable'));
  }
  self.opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const req = self.idbFactory!.open(self.dbName, DB_VERSION);
      req.onupgradeneeded = (ev) => {
        const db = req.result;
        const tx = req.transaction;
        const oldVer = (ev as IDBVersionChangeEvent | undefined)?.oldVersion ?? 0;
        const upgradedFromV1 = oldVer > 0 && oldVer < 2;
        if (!db.objectStoreNames.contains(TILE_STORE)) {
          db.createObjectStore(TILE_STORE);
        } else if (upgradedFromV1 && tx) {
          tx.objectStore(TILE_STORE).clear();
        }
        if (!db.objectStoreNames.contains(CITY_STORE)) {
          db.createObjectStore(CITY_STORE);
        } else if (upgradedFromV1 && tx) {
          tx.objectStore(CITY_STORE).clear();
        }
        if (!db.objectStoreNames.contains(TILE_META_STORE)) {
          const tileMetaStore = db.createObjectStore(TILE_META_STORE);
          tileMetaStore.createIndex(IDX_SCOPE, 'scopeKey', { unique: false });
          tileMetaStore.createIndex(IDX_USED, 'lastUsedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains(CITY_META_STORE)) {
          const cityMetaStore = db.createObjectStore(CITY_META_STORE);
          cityMetaStore.createIndex(IDX_SCOPE, 'scopeKey', { unique: false });
          cityMetaStore.createIndex(IDX_USED, 'lastUsedAt', { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          self.opening = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        self.disabled = true;
        reject(req.error ?? new Error('IndexedDB open failed'));
      };
      req.onblocked = () => {
        self.disabled = true;
        reject(new Error('IndexedDB open blocked'));
      };
    } catch (err) {
      self.disabled = true;
      reject(err);
    }
  });
  return self.opening;
}

/** Loads a cached compiled tile payload, checking the in-memory write buffer first. */
export async function tileCacheDbLoadTile(self: TileCacheDb, scopeKey: string, coord: TileCoord): Promise<CompiledTilePayload | null> {
  const key = tileDbKey(scopeKey, coord);
  const pending = self.pendingTiles.get(key);
  if (pending) {
    pending.lastUsedAt = Date.now();
    return cloneTilePayload(pending.payload);
  }
  if (self.disabled) return null;
  try {
    const db = await self.open();
    return await new Promise<CompiledTilePayload | null>((resolve) => {
      const req = db.transaction(TILE_STORE, 'readonly').objectStore(TILE_STORE).get(key);
      req.onsuccess = () => {
        const rec = req.result as KeptTileRecord | undefined;
        resolve(rec?.payload ?? null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

/** Queues a compiled tile payload for batched IndexedDB persistence (clones buffers safely). */
export function tileCacheDbQueueTileSave(self: TileCacheDb, scopeKey: string, payload: CompiledTilePayload): void {
  if (self.disabled) return;
  const key = tileDbKey(scopeKey, payload.coord);
  const bounds = tileXYToBounds(payload.coord);
  const cloned = cloneTilePayload(payload);
  self.pendingTiles.set(key, {
    scopeKey,
    z: payload.coord.z,
    x: payload.coord.x,
    y: payload.coord.y,
    minLon: bounds.minLon,
    minLat: bounds.minLat,
    maxLon: bounds.maxLon,
    maxLat: bounds.maxLat,
    byteLength: estimateTilePayloadBytes(cloned),
    lastUsedAt: Date.now(),
    payload: cloned,
  });
  self.scheduleFlush();
}
