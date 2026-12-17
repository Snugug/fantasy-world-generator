// `KeptTileRecord`, `KeptCityRecord`, `TileCacheDbOptions`, `fnv1aUpdate`, `fnv1aString`, `computeWorldContentFingerprint` and what goes with them.
import { DEFAULT_WORLD_TONE, type RealizedSettlementGeometry, type Settlement, type WorldState } from '@fantasy-maps/core';
import type { CompiledTilePayload, SdfGlyphAtlas } from '@fantasy-maps/tiles';
import { getDeferredRiverCounts } from '@fantasy-maps/worldgen';

/**
 * Reload-resistant, edit-safe IndexedDB cache for compiled GPU tiles and synthesized city geometries.
 *
 * Design goals:
 * - Instant reloads at any zoom (world overview or z16 city streets) without re-running terrain
 *   sampling, polygon fill, line extrusion, or city synthesis.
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
export const DB_NAME = 'fantasy-maps-tile-cache';

export const DB_VERSION = 2;

export const TILE_STORE = 'tiles';

export const CITY_STORE = 'cities';

export const TILE_META_STORE = 'tileMeta';

export const CITY_META_STORE = 'cityMeta';

export const IDX_SCOPE = 'byScope';

export const IDX_USED = 'byUsed';

const CACHE_SCHEMA_TAG = 'v2';

export const DEFAULT_MAX_TILE_BYTES = 128 * 1024 * 1024;

 // 128 MiB (~100-115 compiled tiles)
export const DEFAULT_MAX_TILE_ENTRIES = 180;

export const DEFAULT_MAX_CITY_ENTRIES = 256;

export const WRITE_FLUSH_DELAY_MS = 250;

export interface KeptTileMeta {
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
}

export interface KeptTileRecord extends KeptTileMeta {
  payload: CompiledTilePayload;
}

export interface KeptCityMeta {
  scopeKey: string;
  settlementId: number;
  byteLength: number;
  lastUsedAt: number;
}

export interface KeptCityRecord extends KeptCityMeta {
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
 * (heightmap sculpting, polity/culture painting, route/POI edits)
 * automatically produces a distinct cache scope without hashing 30 MB of buffers.
 */
export function computeWorldContentFingerprint(state: WorldState): string {
  let h = hashWorldCounts(0x811c9dc5, state);
  const spheres = state.architecturalSpheres ?? [];
  h = fnv1aUpdate(h, spheres.length);
  for (let i = 0; i < spheres.length; i++) {
    const sp = spheres[i]!;
    h = fnv1aUpdate(h, sp.id);
    h = fnv1aUpdate(h, sp.originCellId);
    h = fnv1aString(h, sp.architecturalStyle);
  }
  h = hashCellSamples(h, state);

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

/** The world's seed, tone, size and bounds, and how many of each kind of feature it holds. */
function hashWorldCounts(h: number, state: WorldState): number {
  const { meta, mesh } = state;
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
  h = fnv1aUpdate(h, state.waterfalls?.length ?? 0);
  const deferredCounts = getDeferredRiverCounts(state);
  let riverChannels = 0;
  let riverPolys = 0;
  if (deferredCounts) {
    riverChannels = deferredCounts.riverChannels;
    riverPolys = deferredCounts.riverPolys;
  } else {
    for (let i = 0; i < state.rivers.length; i++) {
      const r = state.rivers[i]!;
      riverChannels += r.channels?.length ?? 0;
      riverPolys += r.waterPolygons?.length ?? 0;
    }
  }
  h = fnv1aUpdate(h, riverChannels);
  h = fnv1aUpdate(h, riverPolys);
  h = fnv1aUpdate(h, state.routes.length);
  return fnv1aUpdate(h, state.railServices?.length ?? 0);
}

/** One CSR share run (`offsets[i]..offsets[i + 1]`) of cell `i`: its length, then each id and weight. */
function hashShares(
  h: number,
  offsets: ArrayLike<number>,
  ids: ArrayLike<number>,
  weights: ArrayLike<number>,
  i: number,
): number {
  const start = offsets[i]!;
  const end = offsets[i + 1]!;
  h = fnv1aUpdate(h, end - start);
  for (let k = start; k < end; k++) {
    h = fnv1aUpdate(h, (ids[k]! << 8) | weights[k]!);
  }
  return h;
}

/** Cell `i` of `n`: every per-cell value an edit may change. */
function hashCellProbe(h: number, cells: WorldState['cells'], i: number, n: number): number {
  h = fnv1aUpdate(h, Math.round(cells.elevationMeters[i]! * 10));
  h = fnv1aUpdate(h, cells.polityId[i]!);
  h = fnv1aUpdate(h, cells.cultureId[i]!);
  if (cells.cultureShareOffsets && cells.cultureShareOffsets.length === n + 1) {
    h = hashShares(h, cells.cultureShareOffsets, cells.cultureShareIds, cells.cultureShareWeights, i);
  }
  if (cells.substrateCultureId && cells.substrateCultureId.length === n) {
    h = fnv1aUpdate(h, cells.substrateCultureId[i]!);
  }
  if (cells.substrateStrength && cells.substrateStrength.length === n) {
    h = fnv1aUpdate(h, cells.substrateStrength[i]!);
  }
  h = fnv1aUpdate(h, cells.religionId[i]!);
  if (cells.religionShareOffsets.length === n + 1) {
    h = hashShares(h, cells.religionShareOffsets, cells.religionShareIds, cells.religionShareWeights, i);
  }
  h = fnv1aUpdate(h, cells.languageId[i]!);
  if (cells.languageShareOffsets.length === n + 1) {
    h = hashShares(h, cells.languageShareOffsets, cells.languageShareIds, cells.languageShareWeights, i);
  }
  h = fnv1aUpdate(h, cells.biomeId[i]!);
  h = fnv1aUpdate(h, cells.provinceId[i]!);
  if (cells.municipalityId) h = fnv1aUpdate(h, cells.municipalityId[i]!);
  return fnv1aUpdate(h, cells.pinnedMask[i]!);
}

/**
 * Cell arrays sampled at 64 evenly-spaced probes, the subdivision counts, and the pinned-cell
 * count (user edits).
 */
function hashCellSamples(h: number, state: WorldState): number {
  const { cells } = state;
  const n = state.mesh.cellCount;
  if (n <= 0) return h;
  const step = Math.max(1, (n / 64) | 0);
  for (let i = 0; i < n; i += step) h = hashCellProbe(h, cells, i, n);
  h = fnv1aUpdate(h, (state.provinces ?? []).length);
  h = fnv1aUpdate(h, (state.municipalities ?? []).length);
  let pinnedCount = 0;
  for (let i = 0; i < n; i++) {
    if (cells.pinnedMask[i] !== 0) pinnedCount++;
  }
  return fnv1aUpdate(h, pinnedCount);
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
  glyphAtlas: Pick<SdfGlyphAtlas, 'glyphs' | 'width' | 'height'>,
  editRevision: number = 0,
): string {
  const fp = computeWorldContentFingerprint(state);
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
