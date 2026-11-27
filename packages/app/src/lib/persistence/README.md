# Persisted state

Small, per-feature UI state (settings, panel layout, last-used params) survives reloads via IndexedDB. Slices are hydrated before the app mounts and flushed on `pagehide` / tab hidden. If storage is unavailable (blocked, missing, or failing to open or read), hydrate fails and the boot prompt says the saved session could not be opened; nothing is written until the user chooses to start a new world.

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

2. Add `import './<feature>';` to `slices/index.ts`. Slices must be defined at module top level and imported there so they register before `registry.hydrate()` in `main.ts`; a slice defined after hydrate keeps its defaults and logs a one-time warning. Defining a duplicate key throws.

## Rules

- Key naming: `<area>.<name>` (e.g. `ui.panelPrefs`, `generator.params`).
- Changing the stored shape: bump `version` and add `migrate(stored, fromVersion)`. Records with a different version and no `migrate` are dropped (defaults used).
- Always provide `validate`. Stored data is untrusted; invalid records fall back to defaults.
- Values must be structured-cloneable (plain data, no functions or class instances).
- Never store world data here. Saved worlds live in OPFS (`saves/<uuid>.fantasymap.json`); the registry keeps only the `world.currentSave` pointer slice, `{ id: string } | null`, naming the save the open world came from.

## API at a glance

`defineSlice<T>({ key, version, defaults, migrate?, validate?, debounceMs? })` returns a `PersistedSlice<T>`:

- `value`: current value (plain getter, not reactive)
- `set(next)`, `update(draft => { ... })` (mutates a cloned draft), `reset()`
- `subscribe(fn)`: returns an unsubscribe function
- `flush()`: write now (writes are otherwise debounced 250ms)

`registry.hydrate()` and `registry.flushAll()` are called by `main.ts`; feature code should not need them. `hydrate()` has no timeout: it resolves with `{ ok: true }` or `{ ok: false, error }` when the storage read settles, and writes wait for it so stored data is never clobbered. Values changed before hydrate completes are not overwritten by stored data. After a failed read the registry is read-only (`registry.writable === false`): `flush()` keeps slices dirty and writes nothing, so defaults never replace a stored session. `registry.abandonHydrate()` stops waiting (a late read is ignored) and enables writes; `registry.setWritable(true)` re-enables writes; `registry.writeAll()` marks every slice dirty and flushes, for a tab taking ownership of the session.

## Tabs

The tab used last owns the session. After boot, `session-owner.ts` claims on start when the tab is visible, on window focus and when the tab becomes visible: it enables writes, broadcasts `claim` on the `fantasy-maps-session` channel and calls `registry.writeAll()`, so the claiming tab's whole state is what reloads. A tab that hears another tab's claim calls `setWritable(false)` and stops writing (its `pagehide` flush becomes a no-op) until it is focused again. A tab opened in the background does not claim on start: it calls `setWritable(false)` and stays read-only until it claims on focus or when first shown, so it cannot overwrite the owner's session. A tab whose boot failed never claims. Without `BroadcastChannel` the single tab simply stays the owner.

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

## World recipe (`world.recipe`)

`world.settings` holds the current settings, which the UI reads. It is not enough to rebuild the world: climate, width and rotation changes edit the current world in place, so a fresh generate from the final settings gives a different world. `world.recipe` (version 4, `slices/world-recipe.ts`) stores how the on-screen world was made:

- `base`: the settings of the last full `generate`.
- `edits`: the in-place edits since then, in order, with the worker payloads: `{type:'recomputeClimate', climateBand, temperatureOffsetC}`, `{type:'rescale', mapWidthKm}`, `{type:'rotate', quarterTurnsCw}`.
- `null` (the default) means no recipe.

It is a separate slice, not a v2 of `world.settings`, so each validator checks one shape and `world.settings` needs no migration.

`recipe.ts` holds the logic. `worldStore.postPipeline` records every request (`recordPipelineRequest`): a generate starts a new recipe, and an edit is appended. Changing a setting never rebuilds the world: the store keeps the settings the world was built with (`builtSettings`, from `builtSettingsOf(recipe)` on restore), shows the Atlas's Regenerate button with a dot while `world.settings` differs (`pendingRequestFor`), and the button applies the change (the in-place edit where only the width, climate or rotation changed, else a full generate). On restore, a valid recipe is replayed even if `world.settings` has moved on since; those changes stay waiting. The store posts `generate(base)` and every edit at once (`replaySteps` in `replay.ts`) and keeps them in one full-mode overlay run. Every step but the last carries `deferBuild`, so the worker applies it, skips the tile pipeline and spatial index, and replies `replayed`; only the shown world is built. Without a valid recipe it generates from `world.settings`.

Edits are never merged. The generator's in-place edits are not bit-exact when combined: rotate 1 + rotate 1 differs from rotate 2, and two climate or width edits differ from the last one alone. To keep the list bounded, a recipe that would exceed `MAX_RECIPE_EDITS` (64) is dropped (`null`). Restore then falls back to generating from the settings until the next full generate.

## Slice versions

- `world.settings` v2: `settlementCount` is `number | 'auto'` (default `'auto'`, matching the generator). `migrate(stored, 1)` keeps every v1 field and sets `settlementCount: 'auto'`: v1 could only hold the old fixed default (80), never a user choice.
- `world.recipe` v4: bumped to v2 when the Wave 1 merge changed generator output, to v3 when the Wave 2A road economy did, and to v4 when the Wave 2A road rework (whole-link upgrades, graded road cost) did. An older recipe cannot replay to the world it recorded, so it has no migration; it hydrates to `null` and restore generates from `world.settings`. Bump this slice's version again whenever generator output changes for the same inputs.
