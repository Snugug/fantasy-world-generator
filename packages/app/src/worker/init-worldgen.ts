import { getWasmThreadPoolSize, initWorldgen, waitForWasmThreadPool } from '@fantasy-maps/worldgen';
import { rayonThreadsFor } from './wasm-thread-budget.js';

/**
 * The unified world + GPU renderer worker runs multi-threaded WASM. This module is imported first:
 * its top-level await holds back subsequent modules (and message handlers) until WASM is
 * instantiated. Early messages (such as `attachCanvas` or `restore`) arriving meanwhile are held
 * and replayed in order once the worker's message handler is registered.
 *
 * The Rayon pool boots in the background (`deferThreadPool: true`) behind the single-threaded
 * `mesh` stage and WebGL2 shader compilation.
 */
const held: MessageEvent[] = [];
const hold = (event: MessageEvent): void => {
  event.stopImmediatePropagation();
  held.push(event);
};
self.addEventListener('message', hold);

const workerName = self.name || 'world';
await initWorldgen({
  threads: rayonThreadsFor(workerName, navigator.hardwareConcurrency),
  deferThreadPool: true,
});
void waitForWasmThreadPool().then(() => {
  console.info(`[${workerName} worker] WASM ready (threads=${getWasmThreadPoolSize()})`);
});

self.removeEventListener('message', hold);
// A task, not a microtask: the modules that import this one finish evaluating first.
setTimeout(() => {
  for (const e of held) {
    self.dispatchEvent(new MessageEvent('message', { data: e.data, ports: [...e.ports] }));
  }
  held.length = 0;
}, 0);
