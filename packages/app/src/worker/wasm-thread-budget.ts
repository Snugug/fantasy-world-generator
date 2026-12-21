/**
 * The unified world worker (`name: 'world'`) loads the multi-threaded WASM module and starts a
 * single shared Rayon thread pool (`init-worldgen.ts`) for world generation, GPU scene assembly,
 * and lazy on-demand city synthesis. Leaving one core free for the browser main thread & GPU
 * process keeps 60 fps interaction responsive while giving Rayon up to 8 threads.
 */
export interface WasmThreadBudget {
  /** Rayon threads of the unified world/renderer worker. */
  world: number;
  /** Legacy field retained for budget contract compatibility (no separate tile workers run). */
  tileWorkers: number;
  /** Legacy field retained for budget contract compatibility. */
  tile: number;
}

/** Rayon thread budget derived from `hardwareConcurrency` (defaults to 4 when unavailable). */
export function wasmThreadBudget(hardwareConcurrency: number | undefined): WasmThreadBudget {
  const cores = Math.max(2, Math.floor(hardwareConcurrency || 4));
  const world = Math.max(1, Math.min(8, cores - 1));
  return { world, tileWorkers: 1, tile: 1 };
}

/** Rayon threads for the worker started with `name`. */
export function rayonThreadsFor(name: string, hardwareConcurrency: number | undefined): number {
  const budget = wasmThreadBudget(hardwareConcurrency);
  if (name === 'world') return budget.world;
  if (name === 'tile') return budget.tile;
  throw new Error(`[worldgen] No thread share for a worker named "${name}" (expected world or tile).`);
}
