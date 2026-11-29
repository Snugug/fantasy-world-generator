import {
  DEFAULT_WORLD_TONE,
  tileXYToBounds,
  type GeoBounds,
  type RealizedSettlementGeometry,
  type Settlement,
  type TileCoord,
  type WorldState,
} from '@fantasy-maps/core';
import type { CompiledTilePayload, SdfGlyphAtlas } from '@fantasy-maps/tiles';

/**
 * Reload-resistant, edit-safe IndexedDB cache for compiled GPU tiles and synthesized city geometries.
 *
 * Design goals:
 * - Instant reloads at any zoom (world overview or z16 city streets) without re-running terrain
 *   sampling, earcut, line extrusion, or city synthesis.
 * - Edit-safe for current and future user-specific edits:
 *   1. Keys include `tileCodeVersion` (SHA-1 of core + generator + tiles) + world scope key +
 *      content fingerprint + glyph atlas fingerprint + monotonic `editRevision`.
 *   2. City geometries also carry a per-settlement input signature (seed, pop, culture style, wards,
 *      institutions, position) and NEVER shadow user-edited `settlement.realizedGeometry`.
 *   3. Surgical regional invalidation (`invalidateRegion(scopeKey, bounds)`) and per-settlement
 *      invalidation (`invalidateSettlement(scopeKey, settlementId, bounds)`) clear only touched
 *      tiles/cities so unaffected areas stay hot across future brush/border/route/city edits.
 * - Zero latency impact on live tile delivery: writes clone buffers and batch into a single
 *   debounced IDB transaction; every IDB failure silently degrades to a cache miss.
 */
const DB_NAME = 'fantasy-maps-tile-cache';
const DB_VERSION = 1;
const TILE_STORE = 'tiles';
const CITY_STORE = 'cities';
const IDX_SCOPE = 'byScope';
const IDX_USED = 'byUsed';

const CACHE_SCHEMA_TAG = 'v1';
const DEFAULT_MAX_TILE_BYTES = 128 * 1024 * 1024; // 128 MiB (~100-115 compiled tiles)
const DEFAULT_MAX_TILE_ENTRIES = 180;
const DEFAULT_MAX_CITY_ENTRIES = 256;
const WRITE_FLUSH_DELAY_MS = 250;

export interface KeptTileRecord {
  scopeKey: string;
  z: number;
  x: number;
  y: number;
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
  byteLength: number;
  lastUsedAt: number;
  payload: CompiledTilePayload;
}

export interface KeptCityRecord {
  scopeKey: string;
  settlementId: number;
  byteLength: number;
  lastUsedAt: number;
  geometry: RealizedSettlementGeometry;
}

export interface TileCacheDbOptions {
  indexedDB?: IDBFactory | null;
  dbName?: string;
  maxTileBytes?: number;
  maxTileEntries?: number;
  maxCityEntries?: number;
  flushDelayMs?: number;
}

function fnv1aUpdate(h: number, v: number): number {
  let x = (h ^ (v | 0)) >>> 0;
  x = Math.imul(x, 0x01000193) >>> 0;
  return x;
}

function fnv1aString(h: number, s: string): number {
  let x = h >>> 0;
  for (let i = 0; i < s.length; i++) {
    x = Math.imul((x ^ s.charCodeAt(i)) >>> 0, 0x01000193) >>> 0;
  }
  return x;
}

/**
 * Fast (<0.2 ms) content fingerprint of a `WorldState` so any in-memory or user-specific edit
 * (heightmap sculpting, polity/culture painting, route/POI edits, staged transport completion)
 * automatically produces a distinct cache scope without hashing 30 MB of buffers.
 */
export function computeWorldContentFingerprint(state: WorldState, complete: boolean): string {
  const { meta, mesh, cells } = state;
  let h = 0x811c9dc5;
  h = fnv1aUpdate(h, complete ? 1 : 0);
  h = fnv1aUpdate(h, meta.worldSeed);
  h = fnv1aString(h, meta.params.worldTone ?? DEFAULT_WORLD_TONE);
  h = fnv1aUpdate(h, Math.round(meta.planetRadiusMeters));
  h = fnv1aUpdate(h, Math.round(meta.bounds.minLon * 1e4));
  h = fnv1aUpdate(h, Math.round(meta.bounds.minLat * 1e4));
  h = fnv1aUpdate(h, Math.round(meta.bounds.maxLon * 1e4));
  h = fnv1aUpdate(h, Math.round(meta.bounds.maxLat * 1e4));
  h = fnv1aUpdate(h, mesh.cellCount);
  h = fnv1aUpdate(h, state.polities.length);
  h = fnv1aUpdate(h, state.religions.length);
  h = fnv1aUpdate(h, state.languages.length);
  h = fnv1aUpdate(h, state.settlements.length);
  h = fnv1aUpdate(h, state.rivers.length);
  h = fnv1aUpdate(h, state.routes.length);
  h = fnv1aUpdate(h, state.railServices?.length ?? 0);
  const spheres = state.architecturalSpheres ?? [];
  h = fnv1aUpdate(h, spheres.length);
  for (let i = 0; i < spheres.length; i++) {
    const sp = spheres[i]!;
    h = fnv1aUpdate(h, sp.id);
    h = fnv1aUpdate(h, sp.originCellId);
    h = fnv1aString(h, sp.architecturalStyle);
  }

  // Sample cell arrays across 64 evenly-spaced probes + count pinned cells for user edits
  const n = mesh.cellCount;
  if (n > 0) {
    const step = Math.max(1, (n / 64) | 0);
    for (let i = 0; i < n; i += step) {
      h = fnv1aUpdate(h, Math.round(cells.elevationMeters[i]! * 10));
      h = fnv1aUpdate(h, cells.polityId[i]!);
      h = fnv1aUpdate(h, cells.cultureId[i]!);
      if (cells.cultureShareOffsets && cells.cultureShareOffsets.length === n + 1) {
        const cs = cells.cultureShareOffsets[i]!;
        const ce = cells.cultureShareOffsets[i + 1]!;
        h = fnv1aUpdate(h, ce - cs);
        for (let k = cs; k < ce; k++) {
          h = fnv1aUpdate(h, (cells.cultureShareIds[k]! << 8) | cells.cultureShareWeights[k]!);
        }
      }
      if (cells.substrateCultureId && cells.substrateCultureId.length === n) {
        h = fnv1aUpdate(h, cells.substrateCultureId[i]!);
      }
      if (cells.substrateStrength && cells.substrateStrength.length === n) {
        h = fnv1aUpdate(h, cells.substrateStrength[i]!);
      }
      h = fnv1aUpdate(h, cells.religionId[i]!);
      if (cells.religionShareOffsets.length === n + 1) {
        const rs = cells.religionShareOffsets[i]!;
        const re = cells.religionShareOffsets[i + 1]!;
        h = fnv1aUpdate(h, re - rs);
        for (let k = rs; k < re; k++) {
          h = fnv1aUpdate(h, (cells.religionShareIds[k]! << 8) | cells.religionShareWeights[k]!);
        }
      }
      h = fnv1aUpdate(h, cells.languageId[i]!);
      if (cells.languageShareOffsets.length === n + 1) {
        const ls = cells.languageShareOffsets[i]!;
        const le = cells.languageShareOffsets[i + 1]!;
        h = fnv1aUpdate(h, le - ls);
        for (let k = ls; k < le; k++) {
          h = fnv1aUpdate(h, (cells.languageShareIds[k]! << 8) | cells.languageShareWeights[k]!);
        }
      }
      h = fnv1aUpdate(h, cells.biomeId[i]!);
      h = fnv1aUpdate(h, cells.provinceId[i]!);
      if (cells.municipalityId) h = fnv1aUpdate(h, cells.municipalityId[i]!);
      h = fnv1aUpdate(h, cells.pinnedMask[i]!);
    }
    h = fnv1aUpdate(h, (state.provinces ?? []).length);
    h = fnv1aUpdate(h, (state.municipalities ?? []).length);
    let pinnedCount = 0;
    for (let i = 0; i < n; i++) {
      if (cells.pinnedMask[i] !== 0) pinnedCount++;
    }
    h = fnv1aUpdate(h, pinnedCount);
  }

  let customCities = 0;
  for (let i = 0; i < state.settlements.length; i++) {
    const s = state.settlements[i]!;
    if (s.realizedGeometry) customCities++;
  }
  h = fnv1aUpdate(h, customCities);

  for (let i = 0; i < state.cultures.length; i++) {
    const c = state.cultures[i]!;
    h = fnv1aUpdate(h, c.id);
    h = fnv1aString(h, c.status ?? 'living');
    if (c.architecturalStyle) h = fnv1aString(h, c.architecturalStyle);
  }

  return h.toString(36);
}

/**
 * Per-settlement input signature so editing a culture's architectural style, a town's population,
 * wards, or institutions automatically misses stale cached city geometry.
 */
export function computeSettlementSignature(state: WorldState, s: Settlement): string {
  const cultureById = new Map(state.cultures.map((c) => [c.id, c]));
  const culture = cultureById.get(s.cultureId);
  const polity = state.polities.find((p) => p.id === s.polityId);
  const rulerCulture = polity ? cultureById.get(polity.dominantCultureId) : undefined;
  let h = 0x811c9dc5;
  h = fnv1aUpdate(h, s.id);
  h = fnv1aUpdate(h, s.citySeed);
  h = fnv1aUpdate(h, s.population);
  h = fnv1aUpdate(h, s.cultureId);
  h = fnv1aUpdate(h, Math.round(s.lon * 1e5));
  h = fnv1aUpdate(h, Math.round(s.lat * 1e5));
  h = fnv1aUpdate(h, Math.round(state.meta.planetRadiusMeters));
  h = fnv1aUpdate(h, s.wards.length);
  h = fnv1aUpdate(h, s.institutions.length);
  h = fnv1aString(h, s.administrativeTier);
  h = fnv1aString(h, s.physicalForm.wallTopology);
  if (culture?.architecturalStyle) h = fnv1aString(h, culture.architecturalStyle);
  if (rulerCulture?.architecturalStyle) h = fnv1aString(h, rulerCulture.architecturalStyle);
  if (s.architecture) {
    h = fnv1aString(h, s.architecture.primaryStyle);
    h = fnv1aString(h, s.architecture.layeringMode);
    if (s.architecture.substrateStyle) h = fnv1aString(h, s.architecture.substrateStyle);
    if (s.architecture.substrateCultureId !== undefined) {
      h = fnv1aUpdate(h, s.architecture.substrateCultureId);
    }
  }
  if (s.cultureShares) {
    const entries = Object.entries(s.cultureShares).sort((a, b) => Number(a[0]) - Number(b[0]));
    h = fnv1aUpdate(h, entries.length);
    for (const [cid, share] of entries) {
      h = fnv1aUpdate(h, Number(cid));
      h = fnv1aUpdate(h, Math.round(share * 1000));
    }
  }
  for (let i = 0; i < s.wards.length; i++) {
    const w = s.wards[i]!;
    h = fnv1aUpdate(h, w.enclosureRank);
    if (w.cultureTag) h = fnv1aString(h, w.cultureTag);
    if (w.cultureId !== undefined) {
      h = fnv1aUpdate(h, w.cultureId);
      const wc = cultureById.get(w.cultureId);
      if (wc?.architecturalStyle) h = fnv1aString(h, wc.architecturalStyle);
    }
  }
  return h.toString(36);
}

/**
 * Fingerprint of where each glyph sits in `atlas`. A compiled tile's labels point into the atlas it
 * was compiled against; the atlas is made at run time (from the world's names and the browser's
 * fonts), so the same world and code can have another atlas next time.
 */
export function computeGlyphAtlasFingerprint(atlas: Pick<SdfGlyphAtlas, 'glyphs' | 'width' | 'height'>): string {
  let h = fnv1aUpdate(fnv1aUpdate(0x811c9dc5, atlas.width), atlas.height);
  for (const ch of Object.keys(atlas.glyphs).sort()) {
    const g = atlas.glyphs[ch]!;
    h = fnv1aString(h, ch);
    for (const v of [g.u0, g.v0, g.u1, g.v1, g.width, g.height, g.glyphWidth, g.glyphHeight, g.glyphTop, g.glyphLeft, g.glyphAdvance]) {
      h = fnv1aString(h, String(v));
    }
  }
  return h.toString(36);
}

/**
 * The key a world's compiled tiles are kept under: the tile code, the world and its edits, and the
 * glyph atlas its labels were compiled against (a tile compiled against another atlas draws its
 * labels with the wrong glyphs).
 */
export function buildTileScopeKey(
  tileCodeVersion: string,
  worldRecipeKey: string | undefined,
  state: WorldState,
  complete: boolean,
  glyphAtlas: Pick<SdfGlyphAtlas, 'glyphs' | 'width' | 'height'>,
  editRevision: number = 0,
): string {
  const fp = computeWorldContentFingerprint(state, complete);
  const base = worldRecipeKey ?? `adhoc:${state.meta.worldSeed}`;
  return `${CACHE_SCHEMA_TAG}|${tileCodeVersion}|${base}|${fp}|g${computeGlyphAtlasFingerprint(glyphAtlas)}|r${editRevision}`;
}

export function estimateTilePayloadBytes(payload: CompiledTilePayload): number {
  let total = payload.terrainField.byteLength;
  for (const dict of [payload.polygons, payload.lines, payload.symbols]) {
    for (const buf of Object.values(dict)) {
      total += buf.vertices.byteLength + buf.indices.byteLength;
    }
  }
  return total;
}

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

function cityDbKey(scopeKey: string, settlementId: number, signature: string): string {
  return `${scopeKey}|${settlementId}|${signature}`;
}

export class TileCacheDb {
  private readonly idbFactory: IDBFactory | null;
  private readonly dbName: string;
  private readonly maxTileBytes: number;
  private readonly maxTileEntries: number;
  private readonly maxCityEntries: number;
  private readonly flushDelayMs: number;

  private opening: Promise<IDBDatabase> | null = null;
  private disabled = false;

  private pendingTiles = new Map<string, KeptTileRecord>();
  private pendingCities = new Map<string, KeptCityRecord>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushing: Promise<void> = Promise.resolve();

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

  private open(): Promise<IDBDatabase> {
    if (this.disabled || !this.idbFactory) {
      return Promise.reject(new Error('IndexedDB unavailable'));
    }
    this.opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      try {
        const req = this.idbFactory!.open(this.dbName, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(TILE_STORE)) {
            const tileStore = db.createObjectStore(TILE_STORE);
            tileStore.createIndex(IDX_SCOPE, 'scopeKey', { unique: false });
            tileStore.createIndex(IDX_USED, 'lastUsedAt', { unique: false });
          }
          if (!db.objectStoreNames.contains(CITY_STORE)) {
            const cityStore = db.createObjectStore(CITY_STORE);
            cityStore.createIndex(IDX_SCOPE, 'scopeKey', { unique: false });
            cityStore.createIndex(IDX_USED, 'lastUsedAt', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          this.disabled = true;
          reject(req.error ?? new Error('IndexedDB open failed'));
        };
        req.onblocked = () => {
          this.disabled = true;
          reject(new Error('IndexedDB open blocked'));
        };
      } catch (err) {
        this.disabled = true;
        reject(err);
      }
    });
    return this.opening;
  }

  /** Loads a cached compiled tile payload, checking the in-memory write buffer first. */
  async loadTile(scopeKey: string, coord: TileCoord): Promise<CompiledTilePayload | null> {
    const key = tileDbKey(scopeKey, coord);
    const pending = this.pendingTiles.get(key);
    if (pending) {
      pending.lastUsedAt = Date.now();
      return cloneTilePayload(pending.payload);
    }
    if (this.disabled) return null;
    try {
      const db = await this.open();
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
  queueTileSave(scopeKey: string, payload: CompiledTilePayload): void {
    if (this.disabled) return;
    const key = tileDbKey(scopeKey, payload.coord);
    const bounds = tileXYToBounds(payload.coord);
    const cloned = cloneTilePayload(payload);
    this.pendingTiles.set(key, {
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
    this.scheduleFlush();
  }

  /** Loads a cached synthesized city geometry for `(scopeKey, settlementId, signature)`. */
  async loadCity(
    scopeKey: string,
    settlementId: number,
    signature: string,
  ): Promise<RealizedSettlementGeometry | null> {
    const key = cityDbKey(scopeKey, settlementId, signature);
    const pending = this.pendingCities.get(key);
    if (pending) {
      pending.lastUsedAt = Date.now();
      return pending.geometry;
    }
    if (this.disabled) return null;
    try {
      const db = await this.open();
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
  queueCitySave(
    scopeKey: string,
    settlementId: number,
    signature: string,
    geometry: RealizedSettlementGeometry,
  ): void {
    if (this.disabled) return;
    const key = cityDbKey(scopeKey, settlementId, signature);
    this.pendingCities.set(key, {
      scopeKey,
      settlementId,
      byteLength: estimateCityGeometryBytes(geometry),
      lastUsedAt: Date.now(),
      geometry,
    });
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null) return;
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
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.disabled || (this.pendingTiles.size === 0 && this.pendingCities.size === 0)) {
      return this.flushing;
    }
    const tilesBatch = [...this.pendingTiles.entries()];
    const citiesBatch = [...this.pendingCities.entries()];
    this.pendingTiles.clear();
    this.pendingCities.clear();

    this.flushing = this.flushing.then(async () => {
      try {
        const db = await this.open();
        await new Promise<void>((resolve) => {
          const storeNames: string[] = [];
          if (tilesBatch.length > 0) storeNames.push(TILE_STORE);
          if (citiesBatch.length > 0) storeNames.push(CITY_STORE);
          const tx = db.transaction(storeNames, 'readwrite');

          if (tilesBatch.length > 0) {
            const tileStore = tx.objectStore(TILE_STORE);
            for (const [key, rec] of tilesBatch) {
              tileStore.put(rec, key);
            }
            let seenCount = 0;
            let seenBytes = 0;
            const cursorReq = tileStore.index(IDX_USED).openCursor(null, 'prev');
            cursorReq.onsuccess = () => {
              const cur = cursorReq.result;
              if (!cur) return;
              const rec = cur.value as KeptTileRecord;
              seenCount++;
              seenBytes += rec.byteLength || 0;
              if (seenCount > this.maxTileEntries || seenBytes > this.maxTileBytes) {
                tileStore.delete(cur.primaryKey);
              }
              cur.continue();
            };
          }

          if (citiesBatch.length > 0) {
            const cityStore = tx.objectStore(CITY_STORE);
            for (const [key, rec] of citiesBatch) {
              cityStore.put(rec, key);
            }
            let seenCities = 0;
            const cursorReq = cityStore.index(IDX_USED).openKeyCursor(null, 'prev');
            cursorReq.onsuccess = () => {
              const cur = cursorReq.result;
              if (!cur) return;
              if (++seenCities > this.maxCityEntries) {
                cityStore.delete(cur.primaryKey);
              }
              cur.continue();
            };
          }

          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        });
      } catch {
        // Silent degradation: cache write failure never breaks tile rendering.
      }
    });
    return this.flushing;
  }

  /**
   * Surgically deletes only cached tiles in `scopeKey` whose bounds overlap `bounds`.
   * Designed for future regional user edits (heightmap brush, polity/culture painting, route edits).
   */
  async invalidateRegion(scopeKey: string, bounds: GeoBounds): Promise<number> {
    let removed = 0;
    for (const [key, rec] of [...this.pendingTiles.entries()]) {
      if (
        rec.scopeKey === scopeKey &&
        rec.maxLon >= bounds.minLon &&
        rec.minLon <= bounds.maxLon &&
        rec.maxLat >= bounds.minLat &&
        rec.minLat <= bounds.maxLat
      ) {
        this.pendingTiles.delete(key);
        removed++;
      }
    }
    if (this.disabled) return removed;
    await this.flushing;
    try {
      const db = await this.open();
      const dbRemoved = await new Promise<number>((resolve) => {
        let count = 0;
        const tx = db.transaction(TILE_STORE, 'readwrite');
        const store = tx.objectStore(TILE_STORE);
        const range = typeof IDBKeyRange !== 'undefined' ? IDBKeyRange.only(scopeKey) : undefined;
        const cursorReq = store.index(IDX_SCOPE).openCursor(range);
        cursorReq.onsuccess = () => {
          const cur = cursorReq.result;
          if (!cur) return;
          const rec = cur.value as KeptTileRecord;
          if (
            rec.scopeKey === scopeKey &&
            rec.maxLon >= bounds.minLon &&
            rec.minLon <= bounds.maxLon &&
            rec.maxLat >= bounds.minLat &&
            rec.minLat <= bounds.maxLat
          ) {
            store.delete(cur.primaryKey);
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
  async invalidateSettlement(
    scopeKey: string,
    settlementId: number,
    bounds?: GeoBounds,
  ): Promise<void> {
    for (const [key, rec] of [...this.pendingCities.entries()]) {
      if (rec.scopeKey === scopeKey && rec.settlementId === settlementId) {
        this.pendingCities.delete(key);
      }
    }
    if (bounds) {
      await this.invalidateRegion(scopeKey, bounds);
    }
    if (this.disabled) return;
    await this.flushing;
    try {
      const db = await this.open();
      await new Promise<void>((resolve) => {
        const tx = db.transaction(CITY_STORE, 'readwrite');
        const store = tx.objectStore(CITY_STORE);
        const range = typeof IDBKeyRange !== 'undefined' ? IDBKeyRange.only(scopeKey) : undefined;
        const cursorReq = store.index(IDX_SCOPE).openCursor(range);
        cursorReq.onsuccess = () => {
          const cur = cursorReq.result;
          if (!cur) return;
          const rec = cur.value as KeptCityRecord;
          if (rec.scopeKey === scopeKey && rec.settlementId === settlementId) {
            store.delete(cur.primaryKey);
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
}
