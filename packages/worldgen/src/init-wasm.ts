import initWasmSt, * as wasmSt from '../wasm/fmg_wasm.js';

export type WasmApi = typeof wasmSt;
export type WasmWorldHandle = wasmSt.WorldHandle;

export interface InitWorldgenOptions {
  source?: Parameters<typeof initWasmSt>[0];
  /** Opt in to the Rayon multi-threaded WASM build (only used inside cross-origin-isolated Web Workers). */
  multiThreaded?: boolean;
  /** Override Rayon worker thread count (defaults to `clamp(hardwareConcurrency, 2..8)`). */
  threads?: number;
  /**
   * When true, `initWorldgen` resolves as soon as the WASM module is instantiated while the Rayon
   * worker pool boots in parallel in the background. Call `waitForWasmThreadPool()` before the first
   * parallel stage (`topology` onward); single-threaded `mesh` can run immediately.
   */
  deferThreadPool?: boolean;
}

let ready: Promise<void> | null = null;
let poolReady: Promise<void> = Promise.resolve();
let wasmReady = false;
let wasm: WasmApi = wasmSt;

function isInitOptions(value: unknown): value is InitWorldgenOptions {
  return (
    typeof value === 'object' &&
    value !== null &&
    !(value instanceof ArrayBuffer) &&
    !(value instanceof Uint8Array) &&
    !(value instanceof URL) &&
    !(typeof Response !== 'undefined' && value instanceof Response) &&
    !(typeof WebAssembly !== 'undefined' && value instanceof WebAssembly.Module) &&
    ('multiThreaded' in value || 'threads' in value || 'source' in value || 'deferThreadPool' in value)
  );
}

function canUseMultiThreadedWasm(): boolean {
  const g = globalThis as {
    crossOriginIsolated?: boolean;
    SharedArrayBuffer?: unknown;
    WorkerGlobalScope?: new (...args: unknown[]) => unknown;
    navigator?: { hardwareConcurrency?: number };
  };
  const inWorker = typeof g.WorkerGlobalScope !== 'undefined' && globalThis instanceof g.WorkerGlobalScope;
  return (
    inWorker &&
    g.crossOriginIsolated === true &&
    typeof g.SharedArrayBuffer !== 'undefined' &&
    (g.navigator?.hardwareConcurrency ?? 1) > 1
  );
}

async function initWorldgenImpl(arg?: Parameters<typeof initWasmSt>[0] | InitWorldgenOptions): Promise<void> {
  const opts: InitWorldgenOptions = isInitOptions(arg) ? arg : { source: arg };
  if (opts.multiThreaded && opts.source === undefined && canUseMultiThreadedWasm()) {
    try {
      const mt = await import('../wasm-mt/fmg_wasm.js');
      await mt.default();
      const hw = (globalThis as { navigator?: { hardwareConcurrency?: number } }).navigator?.hardwareConcurrency ?? 4;
      const numThreads = opts.threads ?? Math.max(2, Math.min(hw, 8));
      wasm = mt as unknown as WasmApi;
      wasmReady = true;
      poolReady = mt.initThreadPool(numThreads).catch((err: unknown) => {
        console.warn('[worldgen] Rayon thread pool init failed:', err);
      });
      if (!opts.deferThreadPool) {
        await poolReady;
      }
      return;
    } catch (err) {
      console.warn('[worldgen] Multi-threaded WASM init failed; falling back to single-threaded build:', err);
    }
  }
  await initWasmSt(opts.source === undefined ? undefined : ({ module_or_path: opts.source } as never));
  wasm = wasmSt;
  wasmReady = true;
  poolReady = Promise.resolve();
}

export function initWorldgen(arg?: Parameters<typeof initWasmSt>[0] | InitWorldgenOptions): Promise<void> {
  ready ??= initWorldgenImpl(arg);
  return ready;
}

export function waitForWasmThreadPool(): Promise<void> {
  return poolReady;
}

export function isWasmReady(): boolean {
  return wasmReady;
}

export function getWasm(): WasmApi {
  return wasm;
}

export function getWasmThreadPoolSize(): number {
  return wasmReady ? wasm.thread_pool_size() : 0;
}
