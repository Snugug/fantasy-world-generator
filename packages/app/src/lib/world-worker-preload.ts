import type { WorkerLike } from './worker-host.js';

let preloadedWorker: WorkerLike | null = null;
/** A load failure of the preloaded worker that came before anyone claimed it. */
let preloadFailure: ErrorEvent | null = null;

function createWorldWorker(): Worker {
  return new Worker(new URL('../worker/world.worker.ts', import.meta.url), { type: 'module', name: 'world' });
}

/** Spawns the world worker eagerly so WASM fetch & compile overlaps IDB hydration and mount. */
export function preloadWorldWorker(): void {
  if (preloadedWorker || typeof Worker === 'undefined') return;
  try {
    const w = createWorldWorker();
    preloadFailure = null;
    // A script that fails to load fires `error` once, possibly before the worker is claimed and
    // its owner's `onerror` is set; keep it so the owner still hears of the failure.
    w.addEventListener('error', (ev) => {
      if (preloadedWorker === w) preloadFailure = ev;
    });
    preloadedWorker = w;
  } catch {
    preloadedWorker = null;
  }
}

/**
 * Claims the preloaded world worker if available, or creates a fresh one. A preloaded worker that
 * already failed to load reports it to the `onerror` its owner sets on claiming it.
 */
export function takeOrCreateWorldWorker(): WorkerLike {
  if (preloadedWorker) {
    const w = preloadedWorker;
    const failure = preloadFailure;
    preloadedWorker = null;
    preloadFailure = null;
    if (failure) queueMicrotask(() => w.onerror?.(failure));
    return w;
  }
  return createWorldWorker();
}
