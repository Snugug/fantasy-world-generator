import type { WorkerLike } from './worker-host.js';

let preloadedWorker: WorkerLike | null = null;

/** Spawns the world worker eagerly so WASM fetch & compile overlaps IDB hydration and mount. */
export function preloadWorldWorker(): void {
  if (preloadedWorker || typeof Worker === 'undefined') return;
  try {
    preloadedWorker = new Worker(new URL('../worker/world.worker.ts', import.meta.url), { type: 'module', name: 'world' });
  } catch {
    preloadedWorker = null;
  }
}

/** Claims the preloaded world worker if available, or creates a fresh one. */
export function takeOrCreateWorldWorker(): WorkerLike {
  if (preloadedWorker) {
    const w = preloadedWorker;
    preloadedWorker = null;
    return w;
  }
  return new Worker(new URL('../worker/world.worker.ts', import.meta.url), { type: 'module', name: 'world' });
}
