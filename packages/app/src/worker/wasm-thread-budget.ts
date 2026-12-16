/**
 * Every worker that runs the world generator loads the multi-threaded WASM and starts its own Rayon
 * thread pool (`init-worldgen.ts`). A worker that calls into Rayon waits while its pool works, so the
 * threads that compute at once are the pools' threads; together they are kept to the machine's
 * `hardwareConcurrency`:
 *
 * - the world worker (`name: 'world'`): generation, edits and the tiles it compiles itself. Half the
 *   threads, at most 8 (generation gains little past that).
 * - the tile workers (`name: 'tile'`, `tileWorkers` of them): compile tiles once a world is shown.
 *   The other half, split evenly, at least two threads each where there are threads to spare.
 */
export interface WasmThreadBudget {
  /** Rayon threads of the world worker. */
  world: number;
  /** How many tile workers the world worker starts. */
  tileWorkers: number;
  /** Rayon threads of each tile worker. */
  tile: number;
}

/** The split of `hardwareConcurrency` (4 when the browser does not say) between the workers' pools. */
export function wasmThreadBudget(hardwareConcurrency: number | undefined): WasmThreadBudget {
  const cores = Math.max(2, Math.floor(hardwareConcurrency || 4));
  const world = Math.min(8, Math.floor(cores / 2));
  const rest = cores - world;
  const tileWorkers = Math.max(1, Math.min(4, Math.floor(rest / 2)));
  return { world, tileWorkers, tile: Math.floor(rest / tileWorkers) };
}

/** Rayon threads for the worker started with `name`. */
export function rayonThreadsFor(name: string, hardwareConcurrency: number | undefined): number {
  const budget = wasmThreadBudget(hardwareConcurrency);
  if (name === 'world') return budget.world;
  if (name === 'tile') return budget.tile;
  throw new Error(`[worldgen] No thread share for a worker named "${name}" (expected world or tile).`);
}
