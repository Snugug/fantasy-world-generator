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
- Where the defaults would silently replace what the user had, set `unusableStoredFailsHydrate: true`: a stored record the slice cannot use (fails `validate`, or `migrate` cannot take its version) then fails hydrate, so the boot prompt says the saved session could not be opened and the registry stays read-only, as with a failed read. Only `world.recipe` sets it.
- Values must be structured-cloneable (plain data, no functions or class instances).
- Never store world data here. Saved worlds live in OPFS as `saves/<id>.fantasymap.json`, where the id is the slug of the save's name (lowercase ASCII words joined by hyphens, `worldSlug` in `saves/format.ts`), with `-2`, `-3`, … on a clash with another save; saves stored before that under a uuid keep their uuid id until they are saved over. An id can be reused (a save renamed away, another saved under the old name), so each save also has an identity: a `uuid` field given when it is stored and kept through every overwrite, rename and move (a save stored under a uuid has that uuid; a save stored before identities gets one when next written). A downloaded file leaves the identity out, and an uploaded one is given a new one. The registry keeps only the `world.currentSave` pointer slice, `{ id: string; uuid?: string | null } | null`, naming the save the open world came from by file and identity, and the `world.name` slice, `{ name: string | null } | null`: the world's name, shown as the Atlas title (`name: null`, shown as "Atlas", until it is named). The slice is `null` only while the session has never stored a name; a session from before worlds had names then takes its current save's name, once (`worldNameOnStart`), and a name cleared since stays cleared. A save stores the name in its `name` field and opening a save restores it; a world renamed since its save counts as unsaved; saving over a save whose world was renamed moves it to the new name's file (and the pointer with it), as renaming it in the Saves dialog does. A save moved by another tab is followed by its identity, so the pointer keeps it. Overwrite, rename and delete refuse (`NoSuchSaveError`) when the file at the id is not the save meant; Save then shows that the world's save was deleted or replaced, unlinks the world from it and offers Save as a new copy, writing nothing over. New world clears the name and the pointer. Choosing a save's file and writing it happen under one Web Lock (`fantasy-maps-saves`, `navigator.locks`), so two tabs saving one name at once get two saves, never one written over the other; listing and reading saves hold it too, so a save being written is never read half-made (and skipped as if deleted). Without Web Locks (or without OPFS) saving is unavailable: Save is disabled with the reason "Saving isn't available in this browser".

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

`world.settings` holds the current settings, which the UI reads; they may be ahead of the world shown (changes waiting for Regenerate). `world.recipe` (version 8, `slices/world-recipe.ts`) stores the settings the on-screen world was built with. Identical settings make the identical world whatever order they were changed in (owner 2026-11-27), so the recipe is settings-only:

- `base`: the settings the world was built with.
- `edits`: the hand edits made to the world, as a canonical list (`isWorldEdits` in `@fantasy-maps/core`): at most one `paintBiome` record, first, then `rename` records by country id, each country once. One list per set of edits, so the same settings and edits give the same keys.

Two keys come from a recipe. `recipeCacheKey` covers the settings and every edit: it is the identity of the world, and decides whether the world shown is the saved one. `generationKey` covers the settings and only the edits generation reads (paint): it is the key a finished world is kept under, because a rename is applied to the finished world and a kept world is moved to the recipe's renames when it opens. With no edits the two are equal, and equal to the key worlds were kept under before edits existed.

Every pipeline request and `restore` carries the recipe's edits in an optional `edits` field (absent means none). A save file with no biome paint is `formatVersion` 2; a version 1 file has no hand edits and opens with `[]`. A save that holds biome paint is `formatVersion` 3: the paint record's `cells` and `biomes` are written as one `packed` base64 string (`packPaint` in `@fantasy-maps/core`: runs of neighbouring cells or one bit a cell, and runs of one biome or half a byte each), so the largest world painted cell by cell is a file of about 135 KB instead of 6 MB. Version 2 files with paint written out as number lists still open.
- `null` (the default) means no recipe.

It is a separate slice, not a v2 of `world.settings`, so each validator checks one shape and `world.settings` needs no migration.

`recipe.ts` holds the logic. Every pipeline request (`generate`, `rescale`, `recomputeClimate`) carries the same body, the whole target settings (`requestFor(type, settings)`); its `type` only labels progress. `worldStore.postPipeline` records every request (`recordPipelineRequest`), which sets the recipe to the settings it builds. Changing a setting never rebuilds the world: the store keeps the settings the world was built with (`builtSettings`, from `builtSettingsOf(recipe)` on restore), shows the Atlas's Regenerate button with a dot while `world.settings` differs (`pendingRequestFor`), and the button posts the request for the wanted settings, labelled `rescale` where only the width changed, `recomputeClimate` where only the climate changed, else `generate`. Rotation is a generation input, so a rotation change is a full `generate`. Retry reposts the failed request as it was, unrecorded (`retryRequest`). The worker builds every request's world from its settings by one fixed route (`WorldStages` in `worker/world-stages.ts`): the base world (seed, template, format, cells, realms, settlements, transport, rotation) at 3200 km, temperate, 0 °C, then Width (rescale) when it differs, then Latitude/Regime (climate redone) when they differ, resuming from the latest world it keeps of each stage. So identical settings give the identical world whatever order they were changed in, and every request's world is kept, and tile-cached, under the recipe's key (`keptWorldKey`); a world opened from the kept worlds is kept as its settings' last stage, so later changes resume from it. On restore the worker opens the world kept under the recipe's `generationKey` (which includes the recipe slice version) and brings it to the recipe's renames if it has it; otherwise the store posts one generate of the recipe's settings (`replaySteps` in `replay.ts`). A valid recipe is restored even if `world.settings` has moved on since; those changes stay waiting. With no recipe stored (`null`) it generates from `world.settings`. A stored recipe that cannot be used (invalid, or too old to migrate) fails hydrate (`unusableStoredFailsHydrate`): the boot prompt says the saved session could not be opened, and nothing is rebuilt from `world.settings` unless the user starts a new world.

## Slice versions

- `world.settings` v2: `settlementCount` is `number | 'auto'` (default `'auto'`, matching the generator). `migrate(stored, 1)` keeps every v1 field and sets `settlementCount: 'auto'`: v1 could only hold the old fixed default (80), never a user choice.
- `world.recipe` v9: bumped to v2 when the Wave 1 merge changed generator output, to v3 when the Wave 2A road economy did, to v4 when the Wave 2A road rework (whole-link upgrades, graded road cost) did, to v5 to v7 for the Wave 2A merge, Wave 2B religions and Group 1A languages, to v8 when the recipe became settings-only, and to v9 when every world came to be built by one fixed route from its settings (a v8 recipe's settings migrate unchanged, and a v8 save opens with the version notice, since at a non-default Width or Latitude it may now be another world). Up to v7 a recipe was a generate plus in-place edits (`rescale`, `recomputeClimate`, `rotate`) in order; a v7 recipe migrates by folding its edits into its settings (`settingsAfterV7Edits`), and a v7 save file is opened the same way, with the version notice. A recipe older than v7 cannot be rebuilt as it was, so it has no migration; like an invalid recipe, it fails hydrate and the boot prompt says the saved session could not be opened. Bump this slice's version again whenever generator output, or the route the worker builds a world by, changes for the same inputs; the version is part of the kept-world key, so a bump stops older kept worlds from opening. The world fingerprint that kept worlds and saves are stamped with (`scripts/cache-fingerprints.ts`) covers `core`, `generator` and the route (`worker/world-stages.ts`), so a change to any of them stops older kept worlds from opening and gives older saves the version notice.
