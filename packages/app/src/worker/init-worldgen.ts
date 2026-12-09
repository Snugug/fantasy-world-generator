import { initWorldgen } from '@fantasy-maps/worldgen';

/**
 * The world generator is WASM. Every worker that calls it imports this module first: its top-level
 * await holds back the worker's other modules (and so its message handlers) until the module is
 * instantiated. Messages that arrive meanwhile would find no handler and be lost, so they are held
 * here and delivered again, in order, once the worker's own modules have set their handlers.
 */
const held: MessageEvent[] = [];
const hold = (event: MessageEvent): void => {
  event.stopImmediatePropagation();
  held.push(event);
};
self.addEventListener('message', hold);

await initWorldgen();

self.removeEventListener('message', hold);
// A task, not a microtask: the modules that import this one finish evaluating first.
setTimeout(() => {
  for (const e of held) self.dispatchEvent(new MessageEvent('message', { data: e.data, ports: [...e.ports] }));
  held.length = 0;
}, 0);
