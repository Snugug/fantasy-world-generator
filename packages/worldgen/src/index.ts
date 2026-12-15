/**
 * The Rust/WASM world generator for fantasy-maps.
 *
 * Worlds cross into WASM as JSB bytes (`./jsb.ts`). Call `initWorldgen()` once (e.g. at the top
 * of a worker) before calling generation functions.
 *
 * Functions that mutate `state` in place replace `state`'s own top-level properties with the
 * updated world's.
 */
import type {
  ClimateBandId,
  LandmassTemplate,
  Namebase,
  Prng,
  RealizedRuralSiteGeometry,
  RealizedSettlementGeometry,
  RuralSite,
  Settlement,
  WorldGenerationOverrides,
  WorldState,
} from '@fantasy-maps/core';
import {
  getWasm,
  getWasmThreadPoolSize,
  initWorldgen,
  waitForWasmThreadPool,
  type InitWorldgenOptions,
} from './init-wasm.js';
import { decodeJsb, encodeJsb } from './jsb.js';
import {
  getWorldJsbBytes,
  handleOf,
  handles,
  markDeferredHeavyGeometry,
  releaseWorld,
  worldJsbBytes,
} from './tile-accel.js';

export { decodeJsb, encodeJsb } from './jsb.js';
export {
  getWasmThreadPoolSize,
  initWorldgen,
  waitForWasmThreadPool,
  type InitWorldgenOptions,
} from './init-wasm.js';
export type {
  WasmLineGpuBuffers,
  WasmPreTriangulatedRiverPoly,
  WasmRiverWaterTileBuffers,
  WasmStaticVectorTileBuffers,
  WasmTileBundleBuffers,
} from './river-triangulate-decode.js';
export {
  buildTerrainFieldTileWasm,
  compileRiverLinesTileWasm,
  compileRiverWaterTileWasm,
  compileStaticVectorTileWasm,
  compileTileBundleWasm,
  decodeWorldFromJsb,
  getCachedWorldJsbBytes,
  getDeferredRiverCounts,
  getWorldJsbBytes,
  hasDeferredHeavyGeometry,
  hasResidentWorldHandle,
  hydrateDeferredWorldGeometry,
  preTriangulateRiversWasm,
  registerWorldJsbBytes,
  releaseWorld,
  type DeferredRiverCounts,
} from './tile-accel.js';

export type GenerationStage =
  | 'mesh'
  | 'topology'
  | 'climate-hydrology'
  | 'biomes'
  | 'settlements-polities'
  | 'routes-economies';

export const GENERATION_STAGES: readonly GenerationStage[] = [
  'mesh',
  'topology',
  'climate-hydrology',
  'biomes',
  'settlements-polities',
  'routes-economies',
];

export interface GenerationProgressEvent {
  stage: GenerationStage;
  index: number;
  total: number;
  phase: 'start' | 'end';
}

export interface GenerateWorldOptions {
  onProgress?: (e: GenerationProgressEvent) => void;
  stopBeforeTransport?: boolean;
  /** Runs synchronously on the worker thread while awaiting Rayon pool boot (hides cold-start JS work). */
  onIdleWhilePoolBoots?: () => void;
  /**
   * When true, omits heavy vector geometry (`landmassPolygons`, `rivers[i].waterPolygons`,
   * `rivers[i].channels`) from initial JSB decode; call `hydrateDeferredWorldGeometry(state)`
   * after first paint (or before reading those fields in JS).
   */
  deferHeavyGeometry?: boolean;
}

/** Replaces `target`'s own properties with `next`'s, keeping `target`'s identity. */
function replaceInPlace(target: WorldState, next: WorldState, nextBytes?: Uint8Array): WorldState {
  const t = target as unknown as Record<string, unknown>;
  const n = next as unknown as Record<string, unknown>;
  releaseWorld(target);
  for (const k of Object.keys(t)) if (!(k in n)) delete t[k];
  for (const k of Object.keys(n)) t[k] = n[k];
  if (nextBytes) worldJsbBytes.set(target, nextBytes);
  return target;
}

/** Generates a full world (or stops before transport when `stopBeforeTransport` is set). */
export function generateWorld(
  options: WorldGenerationOverrides & { worldSeed: number },
  hooks?: GenerateWorldOptions,
): WorldState {
  const total = GENERATION_STAGES.length;
  const onProgress = hooks?.onProgress;
  const progress = onProgress
    ? (index: number, end: boolean) =>
        onProgress({ stage: GENERATION_STAGES[index]!, index, total, phase: end ? 'end' : 'start' })
    : undefined;
  const handle = getWasm().WorldHandle.generate(encodeJsb(options), hooks?.stopBeforeTransport === true, progress);
  if (hooks?.deferHeavyGeometry) {
    const counts = handle.deferred_river_counts();
    const lightBytes = handle.encode_world_light_jsb();
    const state = decodeJsb(lightBytes) as WorldState;
    handles.set(state, handle);
    markDeferredHeavyGeometry(state, { riverChannels: counts[0] ?? 0, riverPolys: counts[1] ?? 0 });
    return state;
  }
  const bytes = handle.encode_world_jsb();
  const state = decodeJsb(bytes) as WorldState;
  handles.set(state, handle);
  worldJsbBytes.set(state, bytes);
  return state;
}

/**
 * Generates a full world while overlapping Rayon worker pool initialization with stage 0 (`mesh`,
 * which is single-threaded), hiding ~150 ms of sub-worker spawn latency on cold loads.
 */
export async function generateWorldAsync(
  options: WorldGenerationOverrides & { worldSeed: number },
  hooks?: GenerateWorldOptions,
): Promise<WorldState> {
  const total = GENERATION_STAGES.length;
  const onProgress = hooks?.onProgress;
  const progress = onProgress
    ? (index: number, end: boolean) =>
        onProgress({ stage: GENERATION_STAGES[index]!, index, total, phase: end ? 'end' : 'start' })
    : undefined;
  const wasm = getWasm();
  progress?.(0, false);
  const handle = wasm.WorldHandle.generate_mesh(encodeJsb(options));
  progress?.(0, true);
  hooks?.onIdleWhilePoolBoots?.();
  await waitForWasmThreadPool();
  handle.finish_generate(hooks?.stopBeforeTransport === true, progress);
  if (hooks?.deferHeavyGeometry) {
    const counts = handle.deferred_river_counts();
    const lightBytes = handle.encode_world_light_jsb();
    const state = decodeJsb(lightBytes) as WorldState;
    handles.set(state, handle);
    markDeferredHeavyGeometry(state, { riverChannels: counts[0] ?? 0, riverPolys: counts[1] ?? 0 });
    return state;
  }
  const bytes = handle.encode_world_jsb();
  const state = decodeJsb(bytes) as WorldState;
  handles.set(state, handle);
  worldJsbBytes.set(state, bytes);
  return state;
}

/** Completes transport networks (changes `state` in place). */
export function completeTransportNetworks(state: WorldState): void {
  const handle = handles.get(state);
  const bytes = handle
    ? handle.complete_transport_networks()
    : getWasm().complete_transport_networks(getWorldJsbBytes(state));
  const next = decodeJsb(bytes) as WorldState;
  if (handle) {
    const t = state as unknown as Record<string, unknown>;
    const n = next as unknown as Record<string, unknown>;
    for (const k of Object.keys(t)) if (!(k in n)) delete t[k];
    for (const k of Object.keys(n)) t[k] = n[k];
    worldJsbBytes.set(state, bytes);
  } else {
    replaceInPlace(state, next, bytes);
  }
}

/** Completes transport networks directly from JSB bytes (zero JS decode/encode on transport worker). */
export function completeTransportNetworksFromJsb(bytes: Uint8Array): Uint8Array {
  return getWasm().complete_transport_networks(bytes);
}

/** Rescales a world to `mapWidthKm` (changes `state` in place and returns it). */
export function rescaleWorldState(state: WorldState, mapWidthKm: number): WorldState {
  const bytes = getWasm().rescale_world_state(getWorldJsbBytes(state), mapWidthKm);
  return replaceInPlace(state, decodeJsb(bytes) as WorldState, bytes);
}

/** Recomputes climate for a world (changes `state` in place and returns it). */
export function recomputeWorldClimate(
  state: WorldState,
  options: { climateBand: ClimateBandId; temperatureOffsetC: number },
): WorldState {
  const bytes = getWasm().recompute_world_climate(getWorldJsbBytes(state), encodeJsb(options));
  return replaceInPlace(state, decodeJsb(bytes) as WorldState, bytes);
}

/** Rotates a world by quarter turns clockwise (changes `state` in place and returns it). */
export function rotateWorldState(state: WorldState, quarterTurnsCw: 0 | 1 | 2 | 3): WorldState {
  const bytes = getWasm().rotate_world_state(getWorldJsbBytes(state), quarterTurnsCw);
  return replaceInPlace(state, decodeJsb(bytes) as WorldState, bytes);
}

/** Synthesizes street-level geometry for `settlement`. */
export function synthesizeSettlementGeometry(state: WorldState, settlement: Settlement): RealizedSettlementGeometry {
  const index = state.settlements.indexOf(settlement);
  if (index < 0) throw new Error(`synthesizeSettlementGeometry: settlement ${settlement.id} is not in this world`);
  return decodeJsb(handleOf(state).synthesize_settlement_geometry(index)) as RealizedSettlementGeometry;
}

/** Renders a `(width × height × 4)` RGBA hypsometric + hillshaded template preview. */
export function renderTemplatePreviewRgba(
  template: LandmassTemplate,
  width: number = 96,
  height: number = 54,
  seed: number = 2026,
): Uint8ClampedArray {
  const w = Math.max(8, Math.round(width));
  const h = Math.max(8, Math.round(height));
  const bytes = getWasm().render_template_preview_rgba(encodeJsb(template), w >>> 0, h >>> 0, seed >>> 0);
  return new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Generates a Markov word from `namebase` using Rust's Markov name generator. */
export function generateMarkovWord(
  namebase: Namebase,
  rng: Prng,
  usedNames?: Set<string>,
): string {
  const seed = rng.int(0, 0x7fffffff) >>> 0;
  const word = getWasm().generate_markov_word(
    encodeJsb(namebase),
    seed,
    encodeJsb(usedNames ? Array.from(usedNames) : []),
  );
  usedNames?.add(word);
  return word;
}

/** Generates a Markov word using the resident `WorldHandle`'s namebase (zero Namebase JSB encoding). */
export function generateMarkovWordForWorld(
  state: WorldState,
  namebase: Namebase,
  rng: Prng,
  usedNames?: Set<string>,
): string {
  const handle = handles.get(state);
  if (!handle) return generateMarkovWord(namebase, rng, usedNames);
  const seed = rng.int(0, 0x7fffffff) >>> 0;
  const word = handle.generate_markov_word_by_id(
    namebase.id,
    seed,
    encodeJsb(usedNames ? Array.from(usedNames) : []),
  );
  usedNames?.add(word);
  return word;
}

/** `synthesizeRuralSiteGeometry`. */
export function synthesizeRuralSiteGeometry(state: WorldState, site: RuralSite): RealizedRuralSiteGeometry {
  const index = (state.ruralSites ?? []).indexOf(site);
  if (index < 0) throw new Error(`synthesizeRuralSiteGeometry: rural site ${site.id} is not in this world`);
  return decodeJsb(handleOf(state).synthesize_rural_site_geometry(index)) as RealizedRuralSiteGeometry;
}

const EMPTY_U32 = new Uint32Array(0);

/** Fast flat-arena 2D polygon triangulation (`earcut`) running in Rust/WASM. */
export function earcutWasm(coords: Float64Array, holeIndices?: Uint32Array): Uint32Array {
  return getWasm().earcut_2d(coords, holeIndices ?? EMPTY_U32);
}
