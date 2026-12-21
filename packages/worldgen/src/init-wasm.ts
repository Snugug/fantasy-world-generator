import initWasm, * as wasmModule from '../wasm/fmg_wasm.js';
import type { InitInput } from '../wasm/fmg_wasm.js';

export type WasmApi = typeof wasmModule;
export type WasmWorldHandle = wasmModule.WorldHandle;
export type WasmRendererEngine = wasmModule.BakeoffWebGl2GpuEngine;

/** What the module is loaded from: its bytes, a URL, a `Response` or a compiled module. */
type WasmSource = InitInput;

export interface InitWorldgenOptions {
  /** The compiled module; by default it is fetched from beside the glue (`fmg_wasm_bg.wasm`). */
  source?: WasmSource;
  /**
   * Rayon threads to start (`initThreadPool`), each a Web Worker sharing the module's memory. Node,
   * which has no Web Workers, starts none: Rayon then runs on the calling thread.
   */
  threads?: number;
  /**
   * When true, `initWorldgen` resolves as soon as the module is instantiated while the Rayon threads
   * start in the background. Call `waitForWasmThreadPool()` before anything that may use them; the
   * single-threaded `mesh` stage can run at once.
   */
  deferThreadPool?: boolean;
}

let ready: Promise<void> | null = null;
let poolReady: Promise<void> = Promise.resolve();
let wasmReady = false;

function isInitOptions(value: unknown): value is InitWorldgenOptions {
  return (
    typeof value === 'object' &&
    value !== null &&
    !(value instanceof ArrayBuffer) &&
    !ArrayBuffer.isView(value) &&
    !(value instanceof URL) &&
    !(typeof Response !== 'undefined' && value instanceof Response) &&
    !(typeof WebAssembly !== 'undefined' && value instanceof WebAssembly.Module) &&
    ('threads' in value || 'source' in value || 'deferThreadPool' in value)
  );
}

/**
 * The module's memory is shared between threads (`SharedArrayBuffer`), which a browser allows only
 * on a cross-origin-isolated page (COOP `same-origin` + COEP `require-corp`). Node has no such
 * flag and always allows it.
 */
function assertCrossOriginIsolated(): void {
  if ((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === false) {
    throw new Error(
      '[worldgen] The world generator needs a cross-origin-isolated page (headers ' +
        '`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`): ' +
        'its WASM shares memory between threads.',
    );
  }
}

async function initWorldgenImpl(arg?: WasmSource | InitWorldgenOptions): Promise<void> {
  const opts: InitWorldgenOptions = isInitOptions(arg) ? arg : { source: arg };
  assertCrossOriginIsolated();
  await initWasm(opts.source === undefined ? undefined : { module_or_path: opts.source });
  wasmReady = true;
  if (opts.threads === undefined) return;
  poolReady = wasmModule.initThreadPool(opts.threads) as Promise<void>;
  if (!opts.deferThreadPool) await poolReady;
}

/** Loads the generator once (later calls return the first call's promise). */
export function initWorldgen(arg?: WasmSource | InitWorldgenOptions): Promise<void> {
  ready ??= initWorldgenImpl(arg);
  return ready;
}

/** Resolves once the Rayon threads `initWorldgen` started are running (at once if it started none). */
export function waitForWasmThreadPool(): Promise<void> {
  return poolReady;
}

export function isWasmReady(): boolean {
  return wasmReady;
}

export function getWasm(): WasmApi {
  return wasmModule;
}

export function getWasmThreadPoolSize(): number {
  return wasmReady ? wasmModule.thread_pool_size() : 0;
}
