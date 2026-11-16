import { createSubscriber } from 'svelte/reactivity';
import type { PersistedSlice } from './registry';

/**
 * Reactive read-only view of a slice. Subscribes only while an effect reads
 * `current` and unsubscribes automatically. Write through slice.set/update.
 */
export function reactiveSlice<T>(slice: PersistedSlice<T>): { readonly current: T } {
  const subscribe = createSubscriber((update) => slice.subscribe(() => update()));
  return {
    get current() {
      subscribe();
      return slice.value;
    },
  };
}
