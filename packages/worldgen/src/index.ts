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
import initWasm, * as wasm from '../wasm/fmg_wasm.js';
import { decodeJsb, encodeJsb } from './jsb.js';

export { decodeJsb, encodeJsb } from './jsb.js';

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
}

let ready: Promise<void> | null = null;

/**
 * Loads and instantiates the WASM module. `source` defaults to the module next to this package's
 * glue (a URL in browsers and workers; pass the bytes in Node).
 */
export function initWorldgen(source?: Parameters<typeof initWasm>[0]): Promise<void> {
  ready ??= initWasm(source === undefined ? undefined : { module_or_path: source } as never).then(() => undefined);
  return ready;
}

/** Replaces `target`'s own properties with `next`'s, keeping `target`'s identity. */
function replaceInPlace(target: WorldState, next: WorldState): WorldState {
  const t = target as unknown as Record<string, unknown>;
  const n = next as unknown as Record<string, unknown>;
  // The WASM copy made for city synthesis shows the old world now.
  releaseWorld(target);
  for (const k of Object.keys(t)) if (!(k in n)) delete t[k];
  for (const k of Object.keys(n)) t[k] = n[k];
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
  const bytes = wasm.generate_world(encodeJsb(options), hooks?.stopBeforeTransport === true, progress);
  return decodeJsb(bytes) as WorldState;
}

/** Completes transport networks (changes `state` in place). */
export function completeTransportNetworks(state: WorldState): void {
  replaceInPlace(state, decodeJsb(wasm.complete_transport_networks(encodeJsb(state))) as WorldState);
}

/** Rescales a world to `mapWidthKm` (changes `state` in place and returns it). */
export function rescaleWorldState(state: WorldState, mapWidthKm: number): WorldState {
  return replaceInPlace(state, decodeJsb(wasm.rescale_world_state(encodeJsb(state), mapWidthKm)) as WorldState);
}

/** Recomputes climate for a world (changes `state` in place and returns it). */
export function recomputeWorldClimate(
  state: WorldState,
  options: { climateBand: ClimateBandId; temperatureOffsetC: number },
): WorldState {
  return replaceInPlace(state, decodeJsb(wasm.recompute_world_climate(encodeJsb(state), encodeJsb(options))) as WorldState);
}

/** Rotates a world by quarter turns clockwise (changes `state` in place and returns it). */
export function rotateWorldState(state: WorldState, quarterTurnsCw: 0 | 1 | 2 | 3): WorldState {
  return replaceInPlace(state, decodeJsb(wasm.rotate_world_state(encodeJsb(state), quarterTurnsCw)) as WorldState);
}

/**
 * The WASM copy of a world, for city and rural-site synthesis: decoding a whole world for every
 * settlement would cost more than the synthesis. It reflects `state` as it was when made; a world
 * that changes afterwards needs a new handle (`releaseWorld` / the next call re-makes it).
 */
const handles = new WeakMap<WorldState, wasm.WorldHandle>();

function handleOf(state: WorldState): wasm.WorldHandle {
  let h = handles.get(state);
  if (!h) {
    h = new wasm.WorldHandle(encodeJsb(state));
    handles.set(state, h);
  }
  return h;
}

/** Drops the WASM copy of `state` (call after changing a world that cities were synthesized from). */
export function releaseWorld(state: WorldState): void {
  handles.get(state)?.free();
  handles.delete(state);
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
  const bytes = wasm.render_template_preview_rgba(encodeJsb(template), w >>> 0, h >>> 0, seed >>> 0);
  return new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Generates a Markov word from `namebase` using Rust's Markov name generator. */
export function generateMarkovWord(
  namebase: Namebase,
  rng: Prng,
  usedNames?: Set<string>,
): string {
  const seed = rng.int(0, 0x7fffffff) >>> 0;
  const word = wasm.generate_markov_word(
    encodeJsb(namebase),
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
