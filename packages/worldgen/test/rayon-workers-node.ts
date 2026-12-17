/**
 * Node stand-in for wasm-bindgen-rayon's thread helper (`wasm/snippets/wasm-bindgen-rayon-*` /
 * `workerHelpers.js`), which listens on a worker's `self` as it loads. Node has no Web Workers, so
 * tests start no Rayon pool and the generator runs Rayon on the calling thread. `vitest.config.ts`
 * loads this module in the helper's place.
 */
export function startWorkers(): never {
  throw new Error('Rayon thread pools need Web Workers; in Node the generator runs on the calling thread.');
}
