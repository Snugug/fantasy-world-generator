import { initWorldgen } from '@fantasy-maps/worldgen';

/**
 * Multi-threaded WASM initializer for `world.worker.ts`. Holds incoming messages until the
 * Rayon shared-memory thread pool (or single-threaded fallback) is ready, then replays them
 * in order after `world.worker` attaches its message handlers.
 */
const canHold = typeof self !== 'undefined' && typeof self.addEventListener === 'function';
const held: MessageEvent[] = [];
const hold = (event: MessageEvent): void => {
  event.stopImmediatePropagation();
  held.push(event);
};
if (canHold) self.addEventListener('message', hold);

await initWorldgen({ multiThreaded: true, deferThreadPool: true });

if (canHold) {
  self.removeEventListener('message', hold);
  setTimeout(() => {
    for (const e of held) self.dispatchEvent(new MessageEvent('message', { data: e.data, ports: [...e.ports] }));
    held.length = 0;
  }, 0);
}
