import { getWasmThreadPoolSize, initWorldgen, waitForWasmThreadPool } from '@fantasy-maps/worldgen';
import { rayonThreadsFor } from './wasm-thread-budget.js';

/**
 * The world generator is multi-threaded WASM. Every worker that calls it imports this module first:
 * its top-level await holds back the worker's other modules (and so its message handlers) until the
 * module is instantiated. Messages that arrive meanwhile would find no handler and be lost, so they
 * are held here and delivered again, in order, once the worker's own modules have set their handlers.
 *
 * Each worker starts a Rayon pool of its share of the machine's threads, by the `name` it was
 * started with (`wasm-thread-budget.ts`). The world worker opens as soon as the module is
 * instantiated and lets its pool start behind the single-threaded `mesh` stage
 * (`waitForWasmThreadPool`); the others wait for their pool, as anything they run may use it.
 */
const held: MessageEvent[] = [];
const hold = (event: MessageEvent): void => {
  event.stopImmediatePropagation();
  held.push(event);
};
self.addEventListener('message', hold);

await initWorldgen({
  threads: rayonThreadsFor(self.name, navigator.hardwareConcurrency),
  deferThreadPool: self.name === 'world',
});
void waitForWasmThreadPool().then(() => {
  console.info(`[${self.name} worker] WASM ready (threads=${getWasmThreadPoolSize()})`);
});

self.removeEventListener('message', hold);
// A task, not a microtask: the modules that import this one finish evaluating first.
setTimeout(() => {
  for (const e of held) self.dispatchEvent(new MessageEvent('message', { data: e.data, ports: [...e.ports] }));
  held.length = 0;
}, 0);
