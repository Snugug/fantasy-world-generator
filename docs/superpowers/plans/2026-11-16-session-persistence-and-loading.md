# Session Persistence, Loading Experience & Load-Time Performance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Persist the whole studio session (settings, camera, style, every open/closed UI element) in IndexedDB through a slice-registry API other agents can extend, remove URL state, show a real staged loading overlay with progress + ETA, and measurably reduce load time without changing generated output.

**Architecture:** A framework-free `persistence/` module (backend interface + slice registry) with a thin Svelte runes adapter; slices hydrate before `mount()`. The generator gets an additive `onProgress` hook; the worker forwards timed `progress` messages; a pure progress model computes weighted percent + ETA from stored stage timings; `LoadingOverlay.svelte` renders it. Perf work is audit-driven and guarded by golden world hashes captured before any generator change.

**Tech Stack:** Svelte 5 runes, Vite 6, TypeScript, Web Worker, IndexedDB (raw API, no new runtime deps), Vitest 2 (node env), Playwright.

**Spec:** `docs/superpowers/specs/2026-11-16-session-persistence-and-loading-design.md`

## Global Constraints

- All work happens in a git worktree on branch `worktree-session-persistence-loading` (already created). First commit adds the spec and this plan (`docs/superpowers/plans/2026-11-16-session-persistence-and-loading.md`).
- Do not modify `packages/core/**` (Wave 0 in progress on `main`).
- Generated output must be byte-identical for the same seed + params; default `targetCellCount` stays `DEFAULT_TARGET_CELL_COUNT` (32k). The map may not get worse.
- URL state is removed entirely: no reads, no writes, no compatibility shim, no dead helpers.
- No new runtime dependencies. Tests use an injected in-memory backend, not `fake-indexeddb`.
- Persistence failure (no IDB, quota, blocked, corrupt record) must never break the app: warn once, fall back to defaults.
- Keep edits to Track 2D files (`worldStore.svelte.ts`, `protocol.ts`, `GeneratorPanel.svelte`, `StyleAndLayersPanel.svelte`, `FeatureInspector.svelte`) and Wave 3 files (`generator/src/index.ts`, `world.worker.ts`) minimal and additive; put new logic in new files.
- Run unit tests from repo root: `pnpm test` (vitest, `packages/*/test/**/*.test.ts`). E2E: `pnpm test:e2e`. Build: `pnpm build`.

## Review Focus

1. **IndexedDB unavailable or throwing** (private window, blocked storage, `indexedDB.open` error) → app loads with defaults, no unhandled rejection, overlay still works. Test in Task 3 (`registry falls back to defaults when backend throws`).
2. **Saved record from an older/foreign shape** (wrong version, missing fields, out-of-range values) → migrated or replaced by defaults, never fed to the generator. Tests in Task 3 (migration) and Task 5 (validators reject each bad field).
3. **Rapid regenerations** (New Map clicked while a generation is running) → progress messages from the superseded request are ignored; bar never goes backwards within a request and resets cleanly for the new one. Test in Task 7 (`ignores progress for stale requestId`).
4. **Generation error mid-load** → overlay shows the error with Retry; Retry regenerates; app never stuck behind an overlay. E2E in Task 8 (forced error via a worker test hook is overkill — unit-test the progress model's `error` state transition in Task 7 and check the overlay renders `role="alert"` content for it).
5. **Reload mid-pan or immediately after a settings change** (debounce not yet fired) → `pagehide` flush persists the latest state. E2E in Task 9 (`change setting then reload immediately restores it`).

---

### Task 1: Golden determinism baseline

Must land before any generator change (including Task 2).

**Files:**
- Create: `packages/generator/test/helpers/hash-world.ts`
- Create: `packages/generator/test/golden-determinism.test.ts`
- Create: `packages/generator/test/fixtures/golden-world-hashes.json`

**Interfaces:**
- Produces: `hashWorldState(state: WorldState): string` — SHA-256 hex (node `crypto`) over a canonical walk: object keys sorted; typed arrays hashed as their raw bytes prefixed by constructor name + length; numbers written as Float64 bytes (so `-0`/`NaN` are distinguished); strings UTF-8 with length prefix; `null`/`undefined`/booleans as tagged bytes; arrays with length prefix.

- [ ] **Step 1: Write the hashing helper and the golden test**

Cases (all default 32k cells): `{seed: 2026, template: 'continents'}`, `{seed: 7, template: 'archipelago'}`, `{seed: 424242, template: 'mediterranean', formatId: 'a4', orientation: 'portrait'}`, plus one per non-generate path: `rescaleWorldState(generateWorld({seed:2026}), 6000)`, `recomputeWorldClimate(..., {climateBand: 'subarctic', temperatureOffsetC: -5})`, `rotateWorldState(..., 1)`. Template ids are from `CANONICAL_LANDMASS_TEMPLATES` in `@fantasy-maps/core`. Test name: `golden world hashes are unchanged`. If the fixture file is missing an entry, the test writes it and fails with "golden recorded — re-run"; otherwise `expect(hash).toBe(fixture[caseName])`.

- [ ] **Step 2: Run to record goldens on unmodified code**

Run: `pnpm vitest run packages/generator/test/golden-determinism.test.ts` → FAIL "golden recorded"; run again → PASS. Run a third time → PASS (proves the hash is stable).

- [ ] **Step 3: Commit**

```bash
git add packages/generator/test/helpers packages/generator/test/golden-determinism.test.ts packages/generator/test/fixtures/golden-world-hashes.json
git commit -m "test(generator): golden world hashes guarding output-identical changes"
```

---

### Task 2: Generator progress hook

**Files:**
- Modify: `packages/generator/src/index.ts` (`generateWorld` only)
- Test: `packages/generator/test/generation-progress.test.ts`

**Interfaces:**
- Produces (exported from `@fantasy-maps/generator`):
  ```ts
  export type GenerationStage = 'mesh' | 'topology' | 'climate-hydrology' | 'biomes' | 'settlements-polities' | 'routes-economies';
  export const GENERATION_STAGES: readonly GenerationStage[]; // in that order
  export interface GenerationProgressEvent { stage: GenerationStage; index: number; total: number; phase: 'start' | 'end' }
  export interface GenerateWorldOptions { onProgress?: (e: GenerationProgressEvent) => void }
  export function generateWorld(options: Partial<WorldGenerationParams> & { worldSeed: number }, hooks?: GenerateWorldOptions): WorldState;
  ```

- [ ] **Step 1: Failing tests** — `emits start/end for every stage in order` (12 events, `index` 0..5, `total` 6); `output identical with and without onProgress` (`hashWorldState` equal for seed 2026).
- [ ] **Step 2: Run** `pnpm vitest run packages/generator/test/generation-progress.test.ts` → FAIL.
- [ ] **Step 3: Implement** — wrap each existing stage call in `generateWorld` with start/end emits; no other change.
- [ ] **Step 4: Run** the new test and `golden-determinism.test.ts` → PASS.
- [ ] **Step 5: Commit** `feat(generator): optional onProgress hook for generateWorld stages`

---

### Task 3: Persistence core (backend + slice registry)

**Files:**
- Create: `packages/app/src/lib/persistence/backend.ts`
- Create: `packages/app/src/lib/persistence/idb-backend.ts`
- Create: `packages/app/src/lib/persistence/registry.ts`
- Create: `packages/app/src/lib/persistence/index.ts` (re-exports)
- Test: `packages/app/test/persistence-registry.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // backend.ts
  export interface StoredRecord { version: number; savedAt: number; value: unknown }
  export interface PersistenceBackend {
    readAll(keys: readonly string[]): Promise<Map<string, StoredRecord>>;
    write(key: string, record: StoredRecord): Promise<void>;
    remove(key: string): Promise<void>;
  }
  export class MemoryBackend implements PersistenceBackend { /* + `records: Map<string, StoredRecord>` public for tests */ }
  // idb-backend.ts — DB 'fantasy-maps-studio', version 1, object store 'slices' (out-of-line keys)
  export class IdbBackend implements PersistenceBackend {}
  export function createDefaultBackend(): PersistenceBackend; // IdbBackend if indexedDB exists, else MemoryBackend
  // registry.ts
  export interface SliceDefinition<T> { key: string; version: number; defaults: () => T; migrate?: (stored: unknown, fromVersion: number) => T | undefined; validate?: (v: unknown) => v is T; debounceMs?: number }
  export interface PersistedSlice<T> { readonly key: string; readonly value: T; set(next: T): void; update(fn: (draft: T) => void): void; reset(): void; flush(): Promise<void>; subscribe(fn: (v: T) => void): () => void }
  export class SliceRegistry {
    constructor(backend: PersistenceBackend);
    define<T>(def: SliceDefinition<T>): PersistedSlice<T>; // throws on duplicate key
    hydrate(timeoutMs?: number): Promise<void>;           // default 300
    flushAll(): Promise<void>;
  }
  export const registry: SliceRegistry;                  // app singleton on createDefaultBackend()
  export const defineSlice: <T>(def: SliceDefinition<T>) => PersistedSlice<T>; // = registry.define bound
  ```
- Semantics: `value` returns defaults until hydrated. On hydrate: same version → `validate` (if present) else accept; different version → `migrate` (absent or returns `undefined` → defaults); invalid → defaults. `set`/`update` notify subscribers synchronously and schedule a debounced write (default 250ms). `update` operates on a `structuredClone` then calls `set`. Any backend rejection → `console.warn` once per registry, value unaffected. `hydrate` resolves with defaults if the backend hasn't answered within `timeoutMs`; a late answer is then ignored (never overwrites values the user may already have changed).

- [ ] **Step 1: Failing tests** (all with `MemoryBackend` and `vi.useFakeTimers()`):
  - `returns defaults before and without hydration`
  - `round-trips a value through flush and a fresh registry hydrate`
  - `debounces writes: 5 sets within 250ms → 1 backend write with last value`
  - `migrates older version via migrate()`; `drops to defaults when migrate returns undefined`
  - `rejects record failing validate()`
  - `registry falls back to defaults when backend throws` (backend whose methods reject; `hydrate` resolves, `set` doesn't throw, `console.warn` called once)
  - `hydrate times out to defaults and ignores late result`
  - `throws on duplicate slice key`
  - `subscribe fires on set and unsubscribe stops it`
- [ ] **Step 2: Run** `pnpm vitest run packages/app/test/persistence-registry.test.ts` → FAIL.
- [ ] **Step 3: Implement** backend.ts, registry.ts, idb-backend.ts (idb-backend is exercised by e2e only).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(app): IndexedDB slice registry for session persistence`

---

### Task 4: Svelte adapter, hydrate-before-mount, flush-on-exit, docs for other agents

**Files:**
- Create: `packages/app/src/lib/persistence/svelte.svelte.ts`
- Create: `packages/app/src/lib/persistence/README.md`
- Modify: `packages/app/src/main.ts`

**Interfaces:**
- Consumes: `PersistedSlice<T>`, `registry` (Task 3).
- Produces: `export function reactiveSlice<T>(slice: PersistedSlice<T>): { readonly current: T }` — `$state` mirror updated via `subscribe`; `current` is read-only (writes go through `slice.set/update`).
- `main.ts`: `import './lib/persistence/slices/index.js'` (Task 5) before `await registry.hydrate()`, then `mount(App)`. Register `pagehide` and `visibilitychange` (when `document.visibilityState === 'hidden'`) → `void registry.flushAll()`.
- README covers: one-file slice recipe (`slices/<feature>.ts` + add to `slices/index.ts`), key naming `<area>.<name>`, bump `version` + add `migrate` on shape change, provide `validate`, never store world data (future OPFS saves will store only a pointer slice here), import slices before hydrate (module top level).

- [ ] **Step 1:** Implement adapter + main.ts changes + README (adapter is covered by e2e in Task 9; logic lives in the tested registry).
- [ ] **Step 2: Verify** `pnpm --filter @fantasy-maps/app build` succeeds.
- [ ] **Step 3: Commit** `feat(app): hydrate persisted slices before mount and flush on pagehide`

---

### Task 5: Studio slice definitions with validators

**Files:**
- Create: `packages/app/src/lib/persistence/slices/world-settings.ts`, `view-camera.ts`, `view-style.ts`, `ui-panels.ts`, `ui-units.ts`, `perf-stage-timings.ts`, `index.ts`
- Test: `packages/app/test/persistence-slices.test.ts`

**Interfaces:**
- Consumes: `defineSlice` (Task 3).
- Produces (each file exports its type, a pure `isX(v): v is X` validator, and the slice):
  ```ts
  interface WorldSettings { seed: number; seedLocked: boolean; template: LandmassTemplate; formatId: MapFormatId; orientation: MapOrientation; rotationQuarterTurns: 0|1|2|3; mapWidthKm: number; climateBand: ClimateBandId; temperatureOffsetC: number; targetCellCount: number; polityCount: number; settlementCount: number }
  export const worldSettingsSlice; // key 'world.settings', v1, defaults = current store defaults (seed 2026, 'continents', '16:9', 'landscape', 0, DEFAULT_MAP_WIDTH_KM, 'temperate', 0, DEFAULT_TARGET_CELL_COUNT, 8, 80)
  interface ViewCamera { lon: number; lat: number; zoom: number; worldFingerprint: string }
  export const viewCameraSlice;    // key 'view.camera', v1, default null-ish: { lon: 0, lat: 41, zoom: 5, worldFingerprint: '' }
  export function worldFingerprint(s: WorldSettings): string; // JSON of [seed, template, formatId, rotationQuarterTurns, mapWidthKm, climateBand, temperatureOffsetC, targetCellCount, polityCount, settlementCount]
  interface ViewStyle { activeStyleId: string; layerVisibility: Record<string /*styleId*/, Record<string /*layerId*/, boolean>> }
  export const viewStyleSlice;     // key 'view.style', v1, default { activeStyleId: CLEAN_ATLAS_STYLE.id, layerVisibility: {} }
  export function applyStyleOverrides(style: MapStyleSpec, overrides: Record<string, boolean> | undefined): { style: MapStyleSpec; pruned: Record<string, boolean> } // drops unknown layer ids
  interface UiPanels { atlasExpanded: boolean | null; layersExpanded: boolean; biomeGuideOpen: boolean; templatePickerOpen: boolean }
  export const uiPanelsSlice;      // key 'ui.panels', v1; atlasExpanded null = "use viewport default" (current ≥768px rule)
  interface UiUnits { distanceUnit: DistanceUnit; tempUnit: TemperatureUnit }
  export const uiUnitsSlice;       // key 'ui.units', v1, { 'metric', 'celsius' }
  interface StageTimings { samples: Record<string /*cell bucket*/, Record<string /*stage*/, number[] /*ms, last 5*/>> }
  export const perfStageTimingsSlice; // key 'perf.stageTimings', v1
  ```
- Validators port the exact rules from today's `parseStudioUrlParams`: seed integer 0..0xffffffff; template ∈ `CANONICAL_LANDMASS_TEMPLATES`; format ∈ `MAP_FORMAT_IDS`; orientation ∈ `MAP_ORIENTATIONS` and consistent with rotation parity; width `MIN_MAP_WIDTH_KM..MAX_MAP_WIDTH_KM`; climate ∈ `CLIMATE_BAND_IDS`; temp offset finite −20..20; cells integer 1000..200000; camera lat within ±`MAX_MERCATOR_LAT`, lon ±180, zoom 1..20; style id ∈ `BUILT_IN_STYLES`; units ∈ their enums; polity/settlement counts positive integers (settlement count also accepts `'auto'` once Wave 0 lands — leave a `migrate` note in README, do not add now).

- [ ] **Step 1: Failing tests** — for each validator: accepts defaults; rejects each out-of-range/unknown field individually (table-driven, one row per rule above). `worldFingerprint` differs when any listed field changes and is equal otherwise. `applyStyleOverrides` applies known ids, prunes unknown ids, doesn't mutate input.
- [ ] **Step 2: Run** `pnpm vitest run packages/app/test/persistence-slices.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(app): studio persistence slices with validation`

---

### Task 6: Wire the store and components to slices; remove URL state

**Files:**
- Modify: `packages/app/src/lib/worldStore.svelte.ts`
- Modify: `packages/app/src/lib/studioHelpers.ts` (delete `StudioUrlParams`, `CameraBookmark`, `parseStudioUrlParams`, `serializeStudioUrlParams`, and the `VALID_*` sets if no longer used)
- Modify: `packages/app/test/studio-helpers.test.ts` (delete the "URL query parameter parsing & serialization" describe block and its imports)
- Modify: `packages/app/src/lib/components/BiomeInfoPopover.svelte`, `TemplatePicker.svelte`
- Test: `packages/app/test/camera-restore.test.ts`

**Interfaces:**
- Consumes: all slices (Task 5), `reactiveSlice` (Task 4).
- Produces:
  - Pure helper in `packages/app/src/lib/persistence/camera-restore.ts`: `export function resolveInitialCamera(saved: ViewCamera, settings: WorldSettings): { lon: number; lat: number; zoom: number } | null` → saved camera when `saved.worldFingerprint === worldFingerprint(settings)` and non-empty, else `null` (= fit bounds).
  - Store keeps its existing `$state` fields. `init()` reads `worldSettingsSlice.value`, `uiUnitsSlice.value`, `uiPanelsSlice.value`, `viewStyleSlice.value` (via `applyStyleOverrides`) instead of URL. `$effect.root` mirrors fields → slices. Camera saves on `onCameraMoved()` with the current fingerprint. `pendingInitialCamera` is set from `resolveInitialCamera`; `hasCameraBookmark`, `scheduleUrlSync`, `syncUrlState`, `urlSyncTimer`, and `window.history.replaceState` are deleted. `selectBuiltInStyle` applies that style's saved overrides; `toggleOverlay`/`toggleLayer` record into `layerVisibility[activeStyleId]`.
  - Popovers: on `toggle` event write `uiPanelsSlice.update(...)`; in `onMount`, if the slice says open, `showPopover()`. Because both are `popover="auto"`, restoring both opens only the last one shown; restore TemplatePicker after BiomeGuide and accept that only one survives (record this in the commit body).

- [ ] **Step 1: Failing test** `camera-restore.test.ts`: restores on matching fingerprint; `null` on mismatch; `null` on empty fingerprint.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** helper, store wiring, deletions, component changes.
- [ ] **Step 4: Verify** `pnpm test` → PASS; `grep -rn "location.search\|replaceState\|UrlParams" packages/app/src` → no matches; `pnpm --filter @fantasy-maps/app build` succeeds.
- [ ] **Step 5: Commit** `feat(app)!: persist studio session in IndexedDB and remove URL state`

---

### Task 7: Worker progress protocol and progress model

**Files:**
- Modify: `packages/app/src/worker/protocol.ts`, `packages/app/src/worker/world.worker.ts`
- Create: `packages/app/src/lib/loading-progress.ts`
- Test: `packages/app/test/loading-progress.test.ts`

**Interfaces:**
- Consumes: `GenerationStage`, `generateWorld(..., { onProgress })` (Task 2); `perfStageTimingsSlice` (Task 5).
- Produces:
  ```ts
  // protocol.ts
  export type LoadStage = GenerationStage | 'remap' | 'climate' | 'tile-pipeline' | 'spatial-index' | 'first-tiles';
  WorkerResponse |= { type: 'progress'; requestId: number; stage: LoadStage; phase: 'start' | 'end'; elapsedMs: number }
  // loading-progress.ts (pure, no Svelte)
  export const STAGE_LABELS: Record<LoadStage, string>; // 'Laying the mesh', 'Raising terrain', 'Running climate & rivers', 'Painting biomes', 'Founding realms', 'Building roads & trade', 'Reshaping the map', 'Recomputing climate', 'Preparing map tiles', 'Indexing features', 'Drawing the map'
  export function stagesForMode(mode: WorkerGenerationMode): LoadStage[]; // generate → 6 gen stages + tile-pipeline, spatial-index, first-tiles; rescale/rotate → remap + those 3; recomputeClimate → climate + those 3
  export const DEFAULT_STAGE_WEIGHTS_MS: Record<LoadStage, number>; // filled from Task 10 baseline numbers
  export function cellBucket(targetCellCount: number): string; // power-of-two-ish bucket, e.g. '32k'
  export interface ProgressState { requestId: number; mode: WorkerGenerationMode; stages: LoadStage[]; current: LoadStage | null; done: Set<LoadStage>; percent: number; etaMs: number | null; error: string | null; startedAt: number }
  export function startProgress(requestId: number, mode: WorkerGenerationMode, weights: Record<LoadStage, number>, now: number): ProgressState;
  export function applyProgress(s: ProgressState, ev: { requestId: number; stage: LoadStage; phase: 'start'|'end'; elapsedMs: number }, now: number): ProgressState; // ignores stale requestId; percent monotonic
  export function failProgress(s: ProgressState, message: string): ProgressState;
  export function weightsFromTimings(t: StageTimings, bucket: string): { weights: Record<LoadStage, number>; hasHistory: boolean }; // median of samples, defaults fill gaps
  export function recordTimings(t: StageTimings, bucket: string, durations: Partial<Record<LoadStage, number>>): StageTimings; // keeps last 5 per stage
  ```
  - `percent` = (sum of done-stage weights + current stage weight × min(0.95, elapsed-in-stage / its weight)) / total weight. `etaMs` = remaining weighted ms scaled by (actual/expected) ratio of completed stages; `null` when `hasHistory` is false.
  - Worker: for `generate`, pass `onProgress` and post `progress` with `performance.now()` deltas; wrap `rescaleWorldState`/`recomputeWorldClimate`/`rotateWorldState`, `new TilePipeline`, `new SpatialQueryEngine` with start/end posts. `first-tiles` is posted by the store, not the worker (Task 8).

- [ ] **Step 1: Failing tests** — `stagesForMode` lists; `percent is monotonic across a full event sequence`; `ignores progress for stale requestId`; `etaMs null without history, positive and decreasing with history`; `weightsFromTimings uses median and fills gaps with defaults`; `recordTimings keeps last 5`; `failProgress sets error and keeps percent`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `pnpm test` → PASS.
- [ ] **Step 5: Commit** `feat(app): staged generation progress over the worker protocol`

---

### Task 8: Loading overlay

**Files:**
- Create: `packages/app/src/lib/components/LoadingOverlay.svelte`
- Modify: `packages/app/src/App.svelte` (mount overlay above canvas), `packages/app/src/lib/worldStore.svelte.ts` (progress state + first-tiles signal + retry), `packages/app/src/lib/components/GeneratorPanel.svelte` (remove `Forging…` status pill; keep button disabled + its label)

**Interfaces:**
- Consumes: `ProgressState`, `startProgress`, `applyProgress`, `failProgress`, `STAGE_LABELS`, `weightsFromTimings`, `recordTimings`, `cellBucket` (Task 7).
- Produces on the store: `progress = $state<ProgressState | null>(null)`; `loadingVisible = $derived(...)`; `retryGeneration(): void` (re-posts the last request). `progress` starts in every place `preparePipelineTransition()` runs (pass mode), is updated in `handleWorkerMessage` for `progress`, and on `error` → `failProgress`. After `generated`, the store emits a synthetic `first-tiles` start; `first-tiles` end fires when the tile queue and in-flight count first reach 0 after that, or after 10s, whichever first. Then durations are recorded via `perfStageTimingsSlice.update(t => recordTimings(...))` and `progress` is cleared.
- Overlay markup/behavior:
  - `data-testid="loading-overlay"`, `data-mode`, `data-stage` attributes for e2e.
  - Full mode (`mode === 'generate'`): fixed full-viewport dimmed backdrop, centered `.studio-panel` card, spinner, title "Forging your world", checklist of `stages` (✓ done / ● current / ○ pending, using Material Symbols `check_circle`, `progress_activity`, `radio_button_unchecked`), `<progress max="100" value={percent}>` with visible `NN%` and `~Ns left` when `etaMs !== null`.
  - Compact mode (rescale/climate/rotate): same card, no backdrop, anchored top-center, map stays interactive-visible behind it.
  - `role="status"` + `aria-live="polite"` on the current-stage line; `prefers-reduced-motion` disables spinner rotation.
  - Error: card shows message in `role="alert"` and a `Retry` button (`data-testid="loading-retry"`) calling `store.retryGeneration()`.
  - Styling uses existing tokens (`--panel-bg`, `--accent-brass`, `--text-*`).

- [ ] **Step 1: Implement** overlay + store wiring + pill removal.
- [ ] **Step 2: Verify** `pnpm test` PASS and `pnpm --filter @fantasy-maps/app build` succeeds; run `pnpm dev`, open the app and confirm visually (full overlay on load with stages ticking; compact overlay on climate change). Use the `run` skill / chrome-devtools screenshot.
- [ ] **Step 3: Commit** `feat(app): staged loading overlay with progress bar and ETA`

---

### Task 9: End-to-end coverage for persistence and loading

**Files:**
- Modify: `packages/app/e2e/app.spec.ts`
- Create: `packages/app/e2e/persistence.spec.ts`

**Interfaces:**
- Consumes: test ids `loading-overlay`, `loading-retry`, existing ids (`toggle-generator-panel`, `toggle-style-panel`, `biome-info-button`, `climate-band-select`, `temp-offset-select`, `seed-input`, `seed-lock-button`, `distance-unit-*`, `temp-unit-*`), canvas `data-center-lon/lat`, `data-zoom`.

- [ ] **Step 1: Update `app.spec.ts`** — replace every `page.url()` assertion: after click-to-center, wait ≥400ms (debounce), `page.reload()`, assert camera restored (same tolerances as today). Replace `toContain('temp=-5')` with: reload → `temp-offset-select` has value `-5`. Replace `not.toContain('lat=')` after rotate with: reload → camera equals fit-to-bounds result (center lat/lon equal to the pre-reload values right after rotate). Add `expect(new URL(page.url()).search).toBe('')` at the end. Rename the test title's "URL persistence" → "IndexedDB session persistence".
- [ ] **Step 2: Write `persistence.spec.ts`:**
  - `restores panels, popover, units, style, overlays and world settings after reload` — collapse atlas, expand layers, pick `fantasy-parchment`, untick one overlay, imperial/°F, climate `subarctic`, open Biome Guide → reload → all equal.
  - `change setting then reload immediately restores it` — select climate then `page.reload()` with no wait.
  - `per-style overlay toggles survive style switching` — untick overlay on style A, switch to B and back → still unticked.
  - `loading overlay shows stages and progress then hides` — on `goto('/')` overlay visible with `data-mode="generate"`, a stage label visible, `<progress>` present; then hidden once map loaded.
  - `compact overlay on climate change` — `data-mode="recomputeClimate"`, no backdrop element.
  - `loads with defaults when IndexedDB is unavailable` — `page.addInitScript(() => { Object.defineProperty(window, 'indexedDB', { value: undefined }) })` → app generates, no page errors.
  - Each test starts from a fresh browser context (Playwright default) so IndexedDB is clean.
- [ ] **Step 3: Run** `pnpm test:e2e` → PASS.
- [ ] **Step 4: Commit** `test(app): e2e coverage for session persistence and loading overlay`

---

### Task 10: Load-performance audit (baseline)

**Files:**
- Create: `packages/app/src/lib/perf-marks.ts` — `markLoad(name: string)` / `measureLoad(name, start, end)` wrappers over `performance.mark/measure` with `fm:` prefix.
- Modify: `main.ts` (marks: `fm:boot`, `fm:hydrated`, `fm:mounted`), worldStore (`fm:worker-ready`, `fm:generate-posted`, `fm:generated`, `fm:first-tiles`), worker (per-stage measures posted already via progress — also mirror into store marks).
- Create: `docs/perf/2026-11-16-load-audit.md`
- Create: `packages/generator/test/bench/stage-timings.bench.ts` (vitest `bench`, not run by `pnpm test`)

- [ ] **Step 1:** Add marks.
- [ ] **Step 2: Measure baseline** on the production build (`pnpm --filter @fantasy-maps/app build && pnpm --filter @fantasy-maps/app preview`): Chrome DevTools performance trace + Lighthouse (desktop and mobile throttled) via chrome-devtools MCP; bundle sizes from `vite build` output (main JS, worker JS, CSS, gz); external requests (Material Symbols font size); per-stage generation times (5 runs, median) from `pnpm vitest bench packages/generator/test/bench`; worker boot; `fm:first-tiles` − navigation start.
- [ ] **Step 3: Write** the audit doc: baseline table, ranked list of hotspots with evidence, chosen fixes for Task 11/12 with expected gain. Fill `DEFAULT_STAGE_WEIGHTS_MS` (Task 7) from the medians.
- [ ] **Step 4: Commit** `perf(app): load instrumentation and baseline audit`

---

### Task 11: App-side load optimizations

Apply each fix that the Task 10 audit ranks as material; skip any it shows is negligible, and record the decision in the audit doc. Candidates, in expected-impact order:

- Start the worker and post `generate` in the store constructor (after hydrate, before canvas attach); `attachCanvas` then only applies the already-arrived summary/camera. Generation then overlaps mount + WebGL init.
- Material Symbols: request only used glyphs via the Google Fonts `icon_names=` parameter (sorted list of every icon name used in `src/`), add `display=block`/`swap` per audit, and `<link rel="preload">` for it; or self-host the subset if the API can't serve it.
- Tile scheduling: request tiles intersecting the viewport at the target zoom first; raise `MAX_CONCURRENT_TILE_REQUESTS` if the trace shows the worker idle between tile jobs.
- Lazy-load `BiomeInfoPopover` content and `TemplatePicker` previews via dynamic `import()` if they're material in the main chunk.

- [ ] **Per fix:** implement → `pnpm test` + `pnpm test:e2e` PASS → re-measure the affected metric → commit `perf(app): <fix>` with before/after in the body.

---

### Task 12: Generator hot-path optimizations (output-identical)

**Files:** whichever generator stage files the audit ranks highest (`mesh.ts`, `topology.ts`, `hydrology.ts`, `climate.ts`, `biomes.ts`, `polities.ts`, `routes.ts`, `rail.ts`, `settlement-ontology.ts`); plus `packages/tiles/src/tile-pipeline.ts` / `spatial-index.ts` if construction is material.

Loop per hotspot, in audit order:

- [ ] **Profile** the stage (`node --cpu-prof` on a script calling `generateWorld({worldSeed: 2026})`, or the bench) and identify the function.
- [ ] **Change** only performance characteristics: hoist allocations, reuse typed arrays, replace O(n²)/repeated searches with indexed lookups, avoid closures/arrays in inner loops. Do not reorder floating-point accumulation or PRNG draws (that changes output).
- [ ] **Verify** `pnpm vitest run packages/generator/test/golden-determinism.test.ts` PASS (never update the fixture), then `pnpm test` PASS.
- [ ] **Measure** with the bench; keep only if faster.
- [ ] **Commit** `perf(generator): <stage> <what> (Xms → Yms, output identical)`

Stop when the remaining stages are each below ~10% of total or further changes would require changing output.

---

### Task 13: Final verification and audit results

- [ ] **Step 1:** `pnpm build` — succeeds.
- [ ] **Step 2:** `pnpm test` — all pass, including golden hashes.
- [ ] **Step 3:** `pnpm test:e2e` — all pass.
- [ ] **Step 4:** Re-run the Task 10 measurements; add the "after" column and summary to `docs/perf/2026-11-16-load-audit.md`; update `DEFAULT_STAGE_WEIGHTS_MS` to the new medians.
- [ ] **Step 5:** Visual check in the browser: fresh load (overlay → map), reload (state restored, no panel flash), climate change (compact overlay).
- [ ] **Step 6:** Update `TODO.md` Part 3 SP4 Track B note only if it's tracked in git at that point; otherwise leave it.
- [ ] **Step 7: Commit** `docs(perf): load audit results`
