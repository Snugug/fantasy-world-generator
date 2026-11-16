# Persisted state

Small, per-feature UI state (settings, panel layout, last-used params) survives reloads via IndexedDB. Slices are hydrated before the app mounts and flushed on `pagehide` / tab hidden. If storage is unavailable, the app warns once and uses defaults.

## Add a slice (one file)

1. Create `slices/<feature>.ts`:

```ts
import { defineSlice } from '../registry';

export interface PanelPrefs {
  open: boolean;
  width: number;
}

export const panelPrefs = defineSlice<PanelPrefs>({
  key: 'ui.panelPrefs',
  version: 1,
  defaults: () => ({ open: true, width: 320 }),
  validate: (v): v is PanelPrefs =>
    typeof v === 'object' &&
    v !== null &&
    typeof (v as PanelPrefs).open === 'boolean' &&
    typeof (v as PanelPrefs).width === 'number',
  // Needed once version > 1; return undefined to fall back to defaults.
  // migrate: (stored, fromVersion) => ...,
});
```

2. Add `import './<feature>';` to `slices/index.ts`. Slices must be defined at module top level and imported there so they register before `registry.hydrate()` in `main.ts`. Defining a duplicate key throws.

## Rules

- Key naming: `<area>.<name>` (e.g. `ui.panelPrefs`, `generator.params`).
- Changing the stored shape: bump `version` and add `migrate(stored, fromVersion)`. Records with a different version and no `migrate` are dropped (defaults used).
- Always provide `validate`. Stored data is untrusted; invalid records fall back to defaults.
- Values must be structured-cloneable (plain data, no functions or class instances).
- Never store world data here. Future OPFS saves will keep only a pointer slice in this registry.

## API at a glance

`defineSlice<T>({ key, version, defaults, migrate?, validate?, debounceMs? })` returns a `PersistedSlice<T>`:

- `value`: current value (plain getter, not reactive)
- `set(next)`, `update(draft => { ... })` (mutates a cloned draft), `reset()`
- `subscribe(fn)`: returns an unsubscribe function
- `flush()`: write now (writes are otherwise debounced 250ms)

`registry.hydrate(timeoutMs = 300)` and `registry.flushAll()` are called by `main.ts`; feature code should not need them. Values changed before hydrate completes are not overwritten by stored data.

## Using a slice from Svelte

```svelte
<script lang="ts">
  // Illustrative paths: this component lives in packages/app/src/
  import { reactiveSlice } from './lib/persistence/svelte.svelte';
  import { panelPrefs } from './lib/persistence/slices/panel-prefs';

  const prefs = reactiveSlice(panelPrefs);
</script>

<button onclick={() => panelPrefs.update((p) => (p.open = !p.open))}>
  {prefs.current.open ? 'Close' : 'Open'}
</button>
```

- Read with `reactiveSlice(slice).current` (read-only, reactive). It subscribes only while an effect reads it and cleans up automatically, so it is safe in components and at module scope.
- Write with `slice.set(...)` / `slice.update(...)`, never by assigning to `.current`.

## Pending migration: `world.settings.settlementCount`

Once Wave 0 lands, `settlementCount` must also accept `'auto'`. Do that by bumping the `world.settings` slice to `version: 2`, widening `isWorldSettings`, and adding a `migrate(stored, 1)` that returns the stored v1 value unchanged (numbers stay valid). Not implemented yet.
