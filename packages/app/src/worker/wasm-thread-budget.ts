/**
 * Rayon threads of the world worker, which generates worlds, assembles the GPU scene and
 * synthesizes cities on one shared pool: every core but one (left to the page's main thread and
 * the GPU process, so interaction stays smooth), at most 8. `hardwareConcurrency` counts as 4
 * where the browser does not report it.
 */
export function worldRayonThreads(hardwareConcurrency: number | undefined): number {
  const cores = Math.max(2, Math.floor(hardwareConcurrency || 4));
  return Math.min(8, cores - 1);
}
