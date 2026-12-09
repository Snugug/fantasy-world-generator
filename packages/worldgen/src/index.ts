/**
 * The Rust/WASM world generator, with the API of `@fantasy-maps/generator`.
 *
 * Every function gives exactly the world the TypeScript generator gives (same keys, same order,
 * same typed arrays, same numbers to the bit); only faster. Worlds cross into WASM as JSB bytes
 * (`./jsb.ts`). Call `initWorldgen()` once (e.g. at the top of a worker) before the rest.
 *
 * Functions the TypeScript generator documents as changing `state` in place do so here too: the
 * world's top-level properties are replaced by the new world's.
 */
import type {
  ClimateBandId,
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

/**
 * `true`: turn off the generator's deliberate fixes, for output byte-identical to
 * `@fantasy-maps/generator` (the differential checks). Default `false`: the fixes apply.
 */
export function setTsCompat(on: boolean): void {
  wasm.set_ts_compat(on);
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

/** `generateWorld` of `@fantasy-maps/generator`. */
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

/** `completeTransportNetworks` of `@fantasy-maps/generator` (changes `state` in place). */
export function completeTransportNetworks(state: WorldState): void {
  replaceInPlace(state, decodeJsb(wasm.complete_transport_networks(encodeJsb(state))) as WorldState);
}

/** `rescaleWorldState` of `@fantasy-maps/generator` (changes `state` in place and returns it). */
export function rescaleWorldState(state: WorldState, mapWidthKm: number): WorldState {
  return replaceInPlace(state, decodeJsb(wasm.rescale_world_state(encodeJsb(state), mapWidthKm)) as WorldState);
}

/** `recomputeWorldClimate` of `@fantasy-maps/generator` (changes `state` in place and returns it). */
export function recomputeWorldClimate(
  state: WorldState,
  options: { climateBand: ClimateBandId; temperatureOffsetC: number },
): WorldState {
  return replaceInPlace(state, decodeJsb(wasm.recompute_world_climate(encodeJsb(state), encodeJsb(options))) as WorldState);
}

/** `rotateWorldState` of `@fantasy-maps/generator` (changes `state` in place and returns it). */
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

/** `synthesizeSettlementGeometry` of `@fantasy-maps/generator`. */
export function synthesizeSettlementGeometry(state: WorldState, settlement: Settlement): RealizedSettlementGeometry {
  const index = state.settlements.indexOf(settlement);
  if (index < 0) throw new Error(`synthesizeSettlementGeometry: settlement ${settlement.id} is not in this world`);
  return decodeJsb(handleOf(state).synthesize_settlement_geometry(index)) as RealizedSettlementGeometry;
}

/** `synthesizeRuralSiteGeometry` of `@fantasy-maps/generator`. */
export function synthesizeRuralSiteGeometry(state: WorldState, site: RuralSite): RealizedRuralSiteGeometry {
  const index = (state.ruralSites ?? []).indexOf(site);
  if (index < 0) throw new Error(`synthesizeRuralSiteGeometry: rural site ${site.id} is not in this world`);
  return decodeJsb(handleOf(state).synthesize_rural_site_geometry(index)) as RealizedRuralSiteGeometry;
}
