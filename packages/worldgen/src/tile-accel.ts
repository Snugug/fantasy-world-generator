/**
 * Resident `WorldHandle` cache, JSB byte cache, deferred heavy-geometry hydration, and
 * Rust/WASM tile compilation bindings.
 */
import type { RiverChannel, RiverWaterPolygon, TileCoord, WorldState } from '@fantasy-maps/core';
import { getWasm, isWasmReady, type WasmRendererEngine, type WasmWorldHandle } from './init-wasm.js';
import { decodeJsb, encodeJsb } from './jsb.js';
import { decodeCompiledTileBundle, type WasmTileBundleBuffers } from './river-triangulate-decode.js';

export interface DeferredRiverCounts {
  readonly riverChannels: number;
  readonly riverPolys: number;
}

/**
 * The WASM copy of a world, kept resident for terrain/vector tile compilation, Markov naming, and
 * city/rural-site synthesis. `worldJsbBytes` caches its full JSB bytes so handoffs to other workers
 * avoid re-encoding `WorldState`.
 */
export const handles = new WeakMap<WorldState, WasmWorldHandle>();
export const worldJsbBytes = new WeakMap<WorldState, Uint8Array>();
const deferredHeavyWorlds = new WeakMap<WorldState, DeferredRiverCounts>();

export function markDeferredHeavyGeometry(state: WorldState, counts: DeferredRiverCounts): void {
  deferredHeavyWorlds.set(state, counts);
}

/** Returns exact river channel/polygon counts when heavy geometry has not yet been hydrated in JS. */
export function getDeferredRiverCounts(state: WorldState): DeferredRiverCounts | undefined {
  return deferredHeavyWorlds.get(state);
}

/** True when `state` still has heavy geometry (`landmassPolygons`, river polygons/channels) deferred in WASM. */
export function hasDeferredHeavyGeometry(state: WorldState): boolean {
  return deferredHeavyWorlds.has(state);
}

/**
 * Decodes and patches `state.landmassPolygons`, `state.rivers[i].waterPolygons`, and
 * `state.rivers[i].channels` in place from the resident WASM handle. Idempotent & zero-cost once hydrated.
 */
export function hydrateDeferredWorldGeometry(state: WorldState): void {
  if (!deferredHeavyWorlds.has(state)) return;
  const handle = handles.get(state);
  deferredHeavyWorlds.delete(state);
  if (!handle) return;
  const bytes = handle.encode_heavy_geometry_jsb();
  const [landmassPolygons, riverHeavy] = decodeJsb(bytes) as [
    Array<Array<[number, number]>>,
    Array<[RiverWaterPolygon[] | null | undefined, RiverChannel[] | null | undefined]>,
  ];
  state.landmassPolygons = landmassPolygons;
  for (let i = 0; i < state.rivers.length && i < riverHeavy.length; i++) {
    const [waterPolygons, channels] = riverHeavy[i]!;
    const river = state.rivers[i]!;
    if (waterPolygons != null) river.waterPolygons = waterPolygons;
    if (channels != null) river.channels = channels;
  }
}

export function handleOf(state: WorldState): WasmWorldHandle {
  let h = handles.get(state);
  if (!h) {
    const cachedBytes = worldJsbBytes.get(state);
    const wasm = getWasm();
    h = new wasm.WorldHandle(cachedBytes ?? encodeJsb(state));
    handles.set(state, h);
  }
  return h;
}

/** Returns true when `state` has an attached resident WASM `WorldHandle`. */
export function hasResidentWorldHandle(state: WorldState): boolean {
  return handles.has(state);
}

/** Returns cached full JSB bytes for `state` without encoding, or `undefined` if not cached yet. */
export function getCachedWorldJsbBytes(state: WorldState): Uint8Array | undefined {
  return worldJsbBytes.get(state);
}

/** Returns cached full JSB bytes for `state` (encoding once from resident WASM handle if not cached). */
export function getWorldJsbBytes(state: WorldState): Uint8Array {
  let bytes = worldJsbBytes.get(state);
  if (!bytes) {
    const handle = handles.get(state);
    bytes = handle ? handle.encode_world_jsb() : encodeJsb(state);
    worldJsbBytes.set(state, bytes);
  }
  return bytes;
}

/** Decodes a `WorldState` from JSB bytes and caches those bytes for lazy `WorldHandle` hydration. */
export function decodeWorldFromJsb(bytes: Uint8Array): WorldState {
  const state = decodeJsb(bytes) as WorldState;
  worldJsbBytes.set(state, bytes);
  return state;
}

/** Associates pre-encoded full JSB bytes with `state` so `handleOf` avoids re-encoding it. */
export function registerWorldJsbBytes(state: WorldState, bytes: Uint8Array): void {
  worldJsbBytes.set(state, bytes);
}

/** Drops the WASM copy of `state` (call after changing a world that cities were synthesized from). */
export function releaseWorld(state: WorldState): void {
  handles.get(state)?.free();
  handles.delete(state);
  worldJsbBytes.delete(state);
  deferredHeavyWorlds.delete(state);
}

/** Compiles terrain field + 8 static vector layers + river water/bars + river lines in ONE WASM call. */
export function compileTileBundleWasm(state: WorldState, coord: TileCoord): WasmTileBundleBuffers | null {
  if (!isWasmReady()) return null;
  return decodeCompiledTileBundle(handleOf(state).compile_tile_bundle(coord.z >>> 0, coord.x >>> 0, coord.y >>> 0));
}

/** Executes pure-Rust spatial hit-testing on the resident `WorldHandle` and returns `HitTestResult`. */
export function hitTestWasm(state: WorldState, lon: number, lat: number, zoom: number): unknown {
  return decodeJsb(handleOf(state).hit_test_jsb(lon, lat, zoom));
}

/** Attaches `state`'s resident `WorldHandle` directly to the Rust WebGL2 GPU-First engine. */
export function attachWorldToRendererWasm(
  state: WorldState,
  engine: WasmRendererEngine,
  packedGlyphMetrics: Float32Array,
  glyphAtlasR8: Uint8Array,
  atlasW: number,
  atlasH: number,
): Float64Array {
  return handleOf(state).attach_to_renderer(engine, packedGlyphMetrics, glyphAtlasR8, atlasW >>> 0, atlasH >>> 0);
}

/** Returns unique non-ASCII characters across world names for unified glyph atlas construction. */
export function worldExtraCharsWasm(state: WorldState): string {
  return handleOf(state).world_extra_chars();
}
