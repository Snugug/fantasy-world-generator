import { describe, expect, it } from 'vitest';
import {
  lonLatToTileXY,
  PIN_POLITY,
  tileXYToBounds,
  type RealizedSettlementGeometry,
  type TileCoord,
} from '@fantasy-maps/core';
import { generateWorld } from '@fantasy-maps/worldgen';
import { buildSdfGlyphAtlas, type CompiledTilePayload } from '@fantasy-maps/tiles';
import {
  computeOverviewTiles,
  computePrefetchCandidates,
  pickBestTileIndex,
  tileCoordKey,
} from '../src/lib/tile-scheduler';
import {
  buildTileScopeKey,
  computeSettlementSignature,
  computeWorldContentFingerprint,
  TileCacheDb,
} from '../src/worker/tile-cache-db';

/** Minimal in-memory IDBFactory fake supporting object stores, secondary indexes, and cursors. */
function createFakeIndexedDB(stats?: { valueCursorCalls: Record<string, number> }): IDBFactory {
  const databases = new Map<
    string,
    Map<string, { entries: Map<string, unknown>; indexes: Map<string, string> }>
  >();

  const makeReq = <T>(run: () => T): IDBRequest<T> => {
    const req: Record<string, unknown> = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
    };
    queueMicrotask(() => {
      try {
        req.result = run();
        (req.onsuccess as ((ev: Event) => void) | null)?.({} as Event);
      } catch (err) {
        req.error = err;
        (req.onerror as ((ev: Event) => void) | null)?.({} as Event);
      }
    });
    return req as unknown as IDBRequest<T>;
  };

  const makeCursorReq = (
    rows: Array<[string, unknown]>,
    keysOnly: boolean,
  ): IDBRequest<IDBCursorWithValue | IDBCursor | null> => {
    const req: Record<string, unknown> = {
      result: null,
      error: null,
      onsuccess: null,
      onerror: null,
    };
    let idx = 0;
    const step = () => {
      queueMicrotask(() => {
        if (idx >= rows.length) {
          req.result = null;
          (req.onsuccess as ((ev: Event) => void) | null)?.({} as Event);
          return;
        }
        const [primaryKey, value] = rows[idx++]!;
        const cursor: Record<string, unknown> = {
          primaryKey,
          continue: () => step(),
        };
        if (!keysOnly) cursor.value = value;
        req.result = cursor;
        (req.onsuccess as ((ev: Event) => void) | null)?.({} as Event);
      });
    };
    step();
    return req as unknown as IDBRequest<IDBCursorWithValue | IDBCursor | null>;
  };

  return {
    open(name: string) {
      const req: Record<string, unknown> = {
        result: undefined,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      };
      queueMicrotask(() => {
        let stores = databases.get(name);
        const isNew = !stores;
        if (!stores) {
          stores = new Map();
          databases.set(name, stores);
        }
        const db = {
          objectStoreNames: {
            contains: (s: string) => stores!.has(s),
          },
          createObjectStore: (storeName: string) => {
            const storeData = { entries: new Map<string, unknown>(), indexes: new Map<string, string>() };
            stores!.set(storeName, storeData);
            return {
              createIndex: (idxName: string, keyPath: string) => {
                storeData.indexes.set(idxName, keyPath);
              },
            };
          },
          transaction: (_names: string | string[], _mode?: IDBTransactionMode) => {
            const tx: Record<string, unknown> = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore: (storeName: string) => {
                const storeData = stores!.get(storeName)!;
                const makeIndex = (idxName: string) => {
                  const keyPath = storeData.indexes.get(idxName)!;
                  const sortRows = (direction?: IDBCursorDirection) => {
                    const rows = [...storeData.entries.entries()];
                    rows.sort(([, a], [, b]) => {
                      const va = (a as Record<string, number | string>)[keyPath]!;
                      const vb = (b as Record<string, number | string>)[keyPath]!;
                      const cmp = va < vb ? -1 : va > vb ? 1 : 0;
                      return direction === 'prev' ? -cmp : cmp;
                    });
                    return rows;
                  };
                  return {
                    openCursor: (_range?: IDBKeyRange, direction?: IDBCursorDirection) => {
                      if (stats) {
                        stats.valueCursorCalls[storeName] = (stats.valueCursorCalls[storeName] ?? 0) + 1;
                      }
                      return makeCursorReq(sortRows(direction), false);
                    },
                    openKeyCursor: (_range?: IDBKeyRange, direction?: IDBCursorDirection) =>
                      makeCursorReq(sortRows(direction), true),
                  };
                };
                return {
                  get: (key: string) => makeReq(() => storeData.entries.get(key)),
                  put: (val: unknown, key: string) => {
                    storeData.entries.set(key, structuredClone(val));
                  },
                  delete: (key: string) => {
                    storeData.entries.delete(key);
                  },
                  clear: () => {
                    storeData.entries.clear();
                  },
                  index: makeIndex,
                };
              },
            };
            // Fire oncomplete after pending cursor microtasks settle
            setTimeout(() => {
              (tx.oncomplete as ((ev: Event) => void) | null)?.({} as Event);
            }, 5);
            return tx;
          },
        };
        req.result = db;
        if (isNew) {
          (req.onupgradeneeded as ((ev: Event) => void) | null)?.({} as Event);
        }
        (req.onsuccess as ((ev: Event) => void) | null)?.({} as Event);
      });
      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
}

function makeFakePayload(coord: TileCoord, tag: number): CompiledTilePayload {
  const terrain = new Float32Array(16);
  terrain.fill(tag);
  return {
    coord,
    terrainField: terrain,
    polygons: {
      landmass: { vertices: new Float32Array([tag, tag]), indices: new Uint32Array([0]) },
    },
    lines: {},
    symbols: {},
  };
}

function makeFakeCity(styleIndex: number): RealizedSettlementGeometry {
  return {
    version: 1,
    style: 'medieval-european',
    styleIndex,
    scaleBand: 'city',
    boundsMeters: [-500, -500, 500, 500],
    wards: [],
    groundAreas: [],
    waterAreas: [],
    waterLines: [],
    streets: [],
    walls: [],
    fortNodes: [],
    buildings: [],
    landmarks: [],
    labels: [],
  };
}

describe('TileCacheDb (reload-resistant, edit-safe tile & city caching)', () => {
  it('persists compiled tiles and city geometries across instances (simulated page reload)', async () => {
    const idb = createFakeIndexedDB();
    const db1 = new TileCacheDb({ indexedDB: idb, flushDelayMs: 5 });
    const coord = { z: 6, x: 32, y: 22 };
    db1.queueTileSave('scope-A', makeFakePayload(coord, 42));
    db1.queueCitySave('scope-A', 7, 'sig-1', makeFakeCity(3));
    await db1.flush();

    // Fresh instance simulates a full page reload
    const db2 = new TileCacheDb({ indexedDB: idb, flushDelayMs: 5 });
    const loadedTile = await db2.loadTile('scope-A', coord);
    expect(loadedTile?.terrainField[0]).toBe(42);
    expect(loadedTile?.polygons.landmass?.vertices[0]).toBe(42);

    const loadedCity = await db2.loadCity('scope-A', 7, 'sig-1');
    expect(loadedCity?.styleIndex).toBe(3);
    // Changing the settlement's edit signature misses the old entry
    expect(await db2.loadCity('scope-A', 7, 'sig-2')).toBeNull();
  });

  it('surgically invalidates only tiles overlapping an edited geographic region', async () => {
    const idb = createFakeIndexedDB();
    const db = new TileCacheDb({ indexedDB: idb, flushDelayMs: 5 });
    const tileWest = lonLatToTileXY(-20, 40, 5);
    const tileEast = lonLatToTileXY(40, 40, 5);
    db.queueTileSave('scope-A', makeFakePayload(tileWest, 1));
    db.queueTileSave('scope-A', makeFakePayload(tileEast, 2));
    await db.flush();

    const westBounds = tileXYToBounds(tileWest);
    const removed = await db.invalidateRegion('scope-A', westBounds);
    expect(removed).toBe(1);
    expect(await db.loadTile('scope-A', tileWest)).toBeNull();
    expect((await db.loadTile('scope-A', tileEast))?.terrainField[0]).toBe(2);
  });

  it('invalidates a single edited settlement without evicting unaffected settlements', async () => {
    const idb = createFakeIndexedDB();
    const db = new TileCacheDb({ indexedDB: idb, flushDelayMs: 5 });
    db.queueCitySave('scope-A', 10, 'sig-a', makeFakeCity(1));
    db.queueCitySave('scope-A', 11, 'sig-b', makeFakeCity(2));
    await db.flush();

    await db.invalidateSettlement('scope-A', 10);
    expect(await db.loadCity('scope-A', 10, 'sig-a')).toBeNull();
    expect((await db.loadCity('scope-A', 11, 'sig-b'))?.styleIndex).toBe(2);
  });

  it('enforces LRU entry budget on flush', async () => {
    const idb = createFakeIndexedDB();
    const db = new TileCacheDb({ indexedDB: idb, maxTileEntries: 2, flushDelayMs: 5 });
    db.queueTileSave('scope-A', makeFakePayload({ z: 4, x: 1, y: 1 }, 1));
    await new Promise((r) => setTimeout(r, 4));
    db.queueTileSave('scope-A', makeFakePayload({ z: 4, x: 2, y: 1 }, 2));
    await new Promise((r) => setTimeout(r, 4));
    db.queueTileSave('scope-A', makeFakePayload({ z: 4, x: 3, y: 1 }, 3));
    await db.flush();

    const db2 = new TileCacheDb({ indexedDB: idb, maxTileEntries: 2, flushDelayMs: 5 });
    expect(await db2.loadTile('scope-A', { z: 4, x: 1, y: 1 })).toBeNull();
    expect((await db2.loadTile('scope-A', { z: 4, x: 2, y: 1 }))?.terrainField[0]).toBe(2);
    expect((await db2.loadTile('scope-A', { z: 4, x: 3, y: 1 }))?.terrainField[0]).toBe(3);
  });

  it('never scans binary tile or city payload stores with value cursors during flush or invalidation', async () => {
    const stats = { valueCursorCalls: {} as Record<string, number> };
    const idb = createFakeIndexedDB(stats);
    const db = new TileCacheDb({ indexedDB: idb, maxTileEntries: 2, flushDelayMs: 5 });
    const t1 = lonLatToTileXY(-20, 40, 5);
    const t2 = lonLatToTileXY(40, 40, 5);
    db.queueTileSave('scope-A', makeFakePayload(t1, 1));
    db.queueTileSave('scope-A', makeFakePayload(t2, 2));
    db.queueCitySave('scope-A', 10, 'sig-a', makeFakeCity(1));
    await db.flush();
    await db.invalidateRegion('scope-A', tileXYToBounds(t1));
    await db.invalidateSettlement('scope-A', 10);

    expect(stats.valueCursorCalls['tiles'] ?? 0).toBe(0);
    expect(stats.valueCursorCalls['cities'] ?? 0).toBe(0);
  });

  it('degrades silently when IndexedDB is unavailable or throws', async () => {
    const brokenIdb = {
      open: () => {
        throw new Error('SecurityError');
      },
    } as unknown as IDBFactory;
    const db = new TileCacheDb({ indexedDB: brokenIdb, flushDelayMs: 5 });
    db.queueTileSave('scope-A', makeFakePayload({ z: 2, x: 1, y: 1 }, 9));
    await db.flush();
    expect(await db.loadTile('scope-A', { z: 2, x: 1, y: 1 })).toBeNull();
  });

  it('world content fingerprint and settlement signature change on user-specific edits', () => {
    const world = generateWorld({
      worldSeed: 99,
      targetCellCount: 600,
      polityCount: 4,
      settlementCount: 12,
      transportTech: { rail: false },
    });
    const baseFp = computeWorldContentFingerprint(world, true);
    const atlas = buildSdfGlyphAtlas('ABC ');
    const scopeIncomplete = buildTileScopeKey('code1', 'rec1', world, false, atlas);
    const scopeComplete = buildTileScopeKey('code1', 'rec1', world, true, atlas);
    expect(scopeIncomplete).not.toBe(scopeComplete);

    // Simulating a user polity paint edit mutating pinnedMask changes the fingerprint
    world.cells.pinnedMask[0] = PIN_POLITY;
    const fpAfterPin = computeWorldContentFingerprint(world, true);
    expect(fpAfterPin).not.toBe(baseFp);

    // Simulating a language edit changes the fingerprint
    world.cells.languageId[0] = (world.cells.languageId[0]! + 1) & 0xffff;
    const fpAfterLang = computeWorldContentFingerprint(world, true);
    expect(fpAfterLang).not.toBe(fpAfterPin);

    // Simulating a province or municipality edit changes the fingerprint
    world.cells.provinceId[0] = (world.cells.provinceId[0]! + 1) & 0xffff;
    const fpAfterProv = computeWorldContentFingerprint(world, true);
    expect(fpAfterProv).not.toBe(fpAfterLang);

    world.cells.municipalityId[0] = (world.cells.municipalityId[0]! + 1) & 0xffff;
    expect(computeWorldContentFingerprint(world, true)).not.toBe(fpAfterProv);

    // Simulating a user editing a culture's architectural style changes that settlement's signature
    const s = world.settlements[0]!;
    const sigBefore = computeSettlementSignature(world, s);
    const culture = world.cultures.find((c) => c.id === s.cultureId)!;
    culture.architecturalStyle =
      culture.architecturalStyle === 'east-asian' ? 'norse-scandinavian' : 'east-asian';
    expect(computeSettlementSignature(world, s)).not.toBe(sigBefore);
  });

  // A compiled tile's labels point into the glyph atlas it was compiled against. The atlas is made at
  // run time, so a reopened world can have another one: its kept tiles must not be drawn with it
  // (owner, 2026-11-27: every label garbled after a reload).
  it('tiles kept for a world are replayed only with the glyph atlas they were compiled against', () => {
    const world = generateWorld({
      worldSeed: 99,
      targetCellCount: 600,
      polityCount: 4,
      settlementCount: 12,
      transportTech: { rail: false },
    });
    const scope = (charset: string) => buildTileScopeKey('code1', 'rec1', world, true, buildSdfGlyphAtlas(charset));
    expect(scope('Abc ')).toBe(scope('Abc '));
    expect(scope('Abc ')).not.toBe(scope('Abcø '));
  });
});

describe('tile-scheduler (overview pinning, center-first priority, prefetching)', () => {
  const bounds = { minLon: -15, minLat: 30, maxLon: 15, maxLat: 50 };

  it('computes 1..4 overview tiles covering the world bounds', () => {
    const { overviewZoom, tiles } = computeOverviewTiles(bounds, 4);
    expect(overviewZoom).toBeGreaterThanOrEqual(0);
    expect(tiles.length).toBeGreaterThanOrEqual(1);
    expect(tiles.length).toBeLessThanOrEqual(4);
    expect(tiles.every((t) => t.z === overviewZoom)).toBe(true);
  });

  it('picks exact zoom level first and closest tile to viewport center first', () => {
    const centerTile = lonLatToTileXY(0, 41, 6);
    const queue: TileCoord[] = [
      { z: 5, x: Math.floor(centerTile.x / 2), y: Math.floor(centerTile.y / 2) },
      { z: 6, x: centerTile.x + 3, y: centerTile.y + 3 },
      centerTile,
      { z: 6, x: centerTile.x - 2, y: centerTile.y - 2 },
    ];
    expect(pickBestTileIndex(queue, 6, 0, 41)).toBe(2);
  });

  it('prefetch candidates include pinned overview, immediate parents, and border ring without duplicates', () => {
    const c = lonLatToTileXY(0, 41, 6);
    const visible = [c, { z: 6, x: c.x + 1, y: c.y }];
    const visibleKeys = new Set(visible.map(tileCoordKey));
    const candidates = computePrefetchCandidates(visible, bounds, 0, 41, 6);

    const keys = candidates.map(tileCoordKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.some((k) => visibleKeys.has(k))).toBe(false);
    // Contains immediate parent (z=5) for instant zoom-out
    expect(candidates.some((t) => t.z === 5)).toBe(true);
    // Contains neighbor at z=6 for instant pan
    expect(candidates.some((t) => t.z === 6)).toBe(true);
  });
});
