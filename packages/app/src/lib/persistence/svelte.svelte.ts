import type { PersistedSlice } from './registry';

/** Reactive read-only mirror of a slice. Write through slice.set/update. */
export function reactiveSlice<T>(slice: PersistedSlice<T>): { readonly current: T } {
  let current = $state.raw(slice.value);
  slice.subscribe((v) => {
    current = v;
  });
  return {
    get current() {
      return current;
    },
  };
}
