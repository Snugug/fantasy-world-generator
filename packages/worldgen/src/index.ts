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
  WorldEdit,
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
import { editsJsb } from './world-edits.js';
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
  getWasm,
  getWasmThreadPoolSize,
  initWorldgen,
  isWasmReady,
  waitForWasmThreadPool,
  type InitWorldgenOptions,
} from './init-wasm.js';
export type {
  WasmLineGpuBuffers,
  WasmStaticVectorTileBuffers,
  WasmTileBundleBuffers,
} from './river-triangulate-decode.js';
export {
  prewarmDefaultGlyphs,
  worldGlyphAtlas,
  type GlyphAtlasMetrics,
  type GlyphMetrics,
} from './glyph-atlas.js';
export {
  attachWorldToRendererWasm,
  compileTileBundleWasm,
  decodeWorldFromJsb,
  getCachedWorldJsbBytes,
  getDeferredRiverCounts,
  getWorldJsbBytes,
  hasDeferredHeavyGeometry,
  hasResidentWorldHandle,
  hitTestWasm,
  hydrateDeferredWorldGeometry,
  registerWorldJsbBytes,
  releaseWorld,
  worldExtraCharsWasm,
  type DeferredRiverCounts,
} from './tile-accel.js';

export {
  computePolityGeoSummaries,
  computeTerritoryGeographySummaries,
  extractCityA11yDetails,
  extractNaturalLandmarks,
  labelAnchorsWasm,
  municipalityLabelAnchorsWasm,
  polityLabelAnchorsWasm,
  provinceLabelAnchorsWasm,
  type CityA11yLandmark,
  type CityA11yWard,
  type NaturalLandmarkKind,
  type NaturalLandmarksBundle,
  type NaturalLandmarkSummary,
  type PolityGeoSummary,
  type TerritoryGeographySummary,
} from './world-summaries.js';

export {
  finishEditsOf,
  landFingerprintOf,
  orphanedEditsOf,
  renameWorldOnRenderer,
  setFinishEdits,
  validateEditsWasm,
} from './world-edits.js';
export {
  decodeWorldSnapshot,
  encodeWorldSnapshot,
  looksLikeWorldSnapshot,
  MAX_SNAPSHOT_PACKED_BYTES,
  SnapshotError,
} from './world-snapshot.js';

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
  /** Runs synchronously on the worker thread while awaiting Rayon pool boot (hides cold-start JS work). */
  onIdleWhilePoolBoots?: () => void;
  /**
   * When true, omits heavy vector geometry (`landmassPolygons`, `rivers[i].waterPolygons`,
   * `rivers[i].channels`) from initial JSB decode; call `hydrateDeferredWorldGeometry(state)`
   * after first paint (or before reading those fields in JS).
   */
  deferHeavyGeometry?: boolean;
  /**
   * When true (with `deferHeavyGeometry`), the world's render scene starts building on the
   * thread pool as soon as generation ends, so it is ready (or nearly) when the world is attached
   * to the renderer. For a world that is about to be shown.
   */
  warmRenderer?: boolean;
  /** The recipe's edits: paint is applied before biomes are classified, renames to the finished world. */
  edits?: readonly WorldEdit[];
  /** Optional cancellation probe checked after async awaits before running heavy synchronous stages. */
  isCancelled?: () => boolean;
}

/** Thrown by `generateWorldAsync` when `isCancelled()` reports the request was superseded. */
export class GenerationCancelledError extends Error {
  constructor() {
    super('World generation cancelled');
    this.name = 'GenerationCancelledError';
  }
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

/** Generates a full world. */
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
  const handle = getWasm().WorldHandle.generate(encodeJsb(options), progress, editsJsb(hooks?.edits));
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
  if (hooks?.isCancelled?.()) {
    handle.free();
    throw new GenerationCancelledError();
  }
  handle.finish_generate(progress, editsJsb(hooks?.edits));
  if (hooks?.deferHeavyGeometry) {
    const counts = handle.deferred_river_counts();
    const lightBytes = handle.encode_world_light_jsb();
    if (hooks.warmRenderer) handle.start_render_warmup();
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

/** Synthesizes street-level geometry for `settlement`. */
export function synthesizeSettlementGeometry(state: WorldState, settlement: Settlement): RealizedSettlementGeometry {
  const index = state.settlements.indexOf(settlement);
  if (index < 0) throw new Error(`synthesizeSettlementGeometry: settlement ${settlement.id} is not in this world`);
  return decodeJsb(handleOf(state).synthesize_settlement_geometry(index)) as RealizedSettlementGeometry;
}

export {
  renderTemplatePreviewBatchRgba,
  renderTemplatePreviewRgba,
  type TemplatePreviewSheetOptions,
} from './template-preview.js';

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

/**
 * Fill triangles of many polygons in one WASM call. `coords` holds every point as `x, y`; ring `r`
 * ends (exclusive) at point `ringEnds[r]` and polygon `k` at ring `polygonEnds[k]`; a polygon's first
 * ring is its outline and the rest its holes. Returns triangles as indices into the points.
 */
export function fillPolygonsWasm(coords: Float64Array, ringEnds: Uint32Array, polygonEnds: Uint32Array): Uint32Array {
  return getWasm().fill_polygons(coords, ringEnds, polygonEnds);
}
