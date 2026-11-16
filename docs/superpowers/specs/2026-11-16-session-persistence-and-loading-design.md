# Session Persistence, Loading Experience & Load-Time Performance — Design

**Date:** 2026-11-16
**Status:** Draft for approval
**Package scope:** `@fantasy-maps/app`; `@fantasy-maps/generator` (progress hook + output-identical speedups). `@fantasy-maps/core` is not touched (Wave 0 is in progress there).
**Work location:** a dedicated git worktree/branch (a parallel agent is doing Wave 0 in `@fantasy-maps/core` on `main`)

## 1. Intent

Reloading the Cartography Studio today keeps only a dozen settings mirrored into the URL query string, and throws away everything else: which panels and popovers were open, the realm/settlement counts, layer toggles. And the first load sits on a blank map while the worker generates a 32k-cell world, showing nothing more than a small "Forging…" pill in the World Atlas header.

The user wants:

1. **Pick up exactly where you left off.** The full studio session — world settings, camera, style, and every opened/closed piece of UI — survives reloads, stored in IndexedDB.
   **IndexedDB replaces URL state entirely.** URL query persistence is removed outright (reading and writing). Reason: once worlds carry bespoke hand edits they are no longer reproducible from a seed, so a URL can't describe them; keeping a half-working URL path would be cruft. Sharing will return later as an explicit feature built on OPFS world saves.
2. **Hooks other agents can tap into.** Parallel tracks (Wave 2D's new atlas controls and inspector, future SP3 editors, the later OPFS world-save feature) must be able to persist their own state without editing a shared schema or each other's files.
3. **A faster app.** A comprehensive load-performance audit, followed by fixes that measurably reduce time-to-usable-map.
4. **A real loading state.** A clearly visible loading overlay that says what is happening now, with a progress bar and an estimated completion — replacing the "Forging…" pill as the primary indicator.

## 2. Goals, non-goals, anti-goals

**Goals**
- Every piece of user-facing studio state listed in §5.3 restores on reload.
- A typed, versioned, migration-safe persistence API that a new feature can adopt by adding one file.
- Generation reports real stage progress; the overlay shows stage name, a progress bar, and an ETA.
- An audit report with before/after numbers, and measurable load-time reduction.

**Non-goals (explicitly out of scope now)**
- **Saving generated worlds.** World saves will later live in **OPFS** (so they behave like files on disk), with only pointers/metadata in IndexedDB. That needs save/load UI/UX and is a separate project. This design must merely leave room for it (a future slice can hold the OPFS pointers).
- Multi-project libraries, import/export (SP4).
- Shareable links of any kind (comes back with OPFS world saves).
- Changing generation output or the default cell count (32k is intentional). Determinism is sacred: same seed + params must produce byte-identical worlds before and after perf work — speedups only, the map may not get worse.

**Anti-goals (would be a failure even if it "works")**
- Any leftover URL-state code path, compatibility shim, or dead helper after removal.
- A corrupt, old-schema, or unavailable IndexedDB (private mode, blocked storage) breaks or blanks the app. Persistence failure must degrade silently to defaults.
- Restored state flashes: the UI renders default panels and then visibly snaps to saved ones.
- Perf "wins" that change the generated map, or that are unmeasured.
- A loading overlay that blocks the user from seeing the previous map during quick non-destructive re-runs (rescale/climate/rotate) for longer than needed, or a progress bar that goes backwards.

## 3. Constraints

- Svelte 5 runes; `WorldStudioStore` (`packages/app/src/lib/worldStore.svelte.ts`) is the single store. Generation runs in `world.worker.ts`; the protocol lives in `worker/protocol.ts`.
- **File-ownership overlap with other tracks:** `worldStore.svelte.ts`, `protocol.ts`, `GeneratorPanel.svelte`, `StyleAndLayersPanel.svelte`, `FeatureInspector.svelte` belong to Track 2D; `generator/src/index.ts` and `world.worker.ts` belong to Wave 3. Edits there must be minimal and additive so later merges are trivial. New code goes in new files.
- No new runtime dependencies unless the audit justifies one (raw IndexedDB API wrapped in a tiny helper is enough).
- Existing tests (`pnpm test`, `pnpm test:e2e`) stay green, except URL-persistence tests, which are deleted (unit) or rewritten to assert IndexedDB reload restoration (e2e).
- Generator changes may touch any stage file for speed, but must be output-identical; edits to `generator/src/index.ts` stay small to ease the Wave 3 merge.

## 4. Approaches considered

| | Approach | Trade-off | Decision |
|---|---|---|---|
| 1 | **Slice registry** — features register named, versioned slices with defaults and migrations; each gets a reactive handle, hydrated before first render, debounce-saved to IndexedDB. | Small framework to build; but zero cross-feature schema coupling, built-in migration and load ordering. | **Chosen** by the user. |
| 2 | Single store snapshot — serialize `WorldStudioStore` as one object. | Simplest; but every feature edits one schema inside a Track 2D-owned file → guaranteed merge conflicts. | Rejected. |
| 3 | Change events + per-feature subscribers. | Flexible; but every feature re-implements IDB I/O, no coordinated hydration or migrations. | Rejected. |

**URL state** — the user first chose "URL with params wins, bare URL restores the session". Review then showed the app rewrites the URL after every generation (so a reload almost never has a bare URL) and that URLs can't represent hand-edited worlds. The user decided: **remove URL state entirely; IndexedDB is the single source of truth.** No read-once import, no fallback.

Loading progress has one sensible shape (callback from the generator, forwarded by the worker); no alternatives were seriously competitive.

## 5. Design

### 5.1 Persistence module (`packages/app/src/lib/persistence/`, new)

- `idb.ts` — tiny promise wrapper over one database (`fantasy-maps-studio`, object store `slices`, key = slice key). All calls guarded; any failure (no IDB, quota, blocked, corrupt record) logs once at `console.warn` and returns "no data".
- `registry.ts` — the public hook API:

  ```ts
  interface SliceDefinition<T> {
    key: string;              // globally unique, e.g. 'ui.panels', 'world.settings'
    version: number;          // bump on breaking shape change
    defaults: () => T;
    migrate?: (stored: unknown, fromVersion: number) => T | undefined; // undefined → defaults
    validate?: (value: unknown) => value is T; // reject malformed records
    debounceMs?: number;      // default ~250ms
  }

  interface PersistedSlice<T> {
    readonly value: T;        // reactive ($state-backed)
    set(next: T): void;
    update(fn: (draft: T) => void): void;
    reset(): void;
    flush(): Promise<void>;   // force-write now
    subscribe(fn: (value: T) => void): () => void; // for non-Svelte consumers
  }

  function defineSlice<T>(def: SliceDefinition<T>): PersistedSlice<T>;
  function hydrateAll(): Promise<void>; // reads every registered slice in one transaction
  ```

  Records are stored as `{ version, savedAt, value }`. Unknown keys are left untouched (forward-compat across branches).
- **Hydrate before mount:** `main.ts` awaits `hydrateAll()` (with a short timeout fallback to defaults, e.g. ~300 ms) before `mount(App)`, so restored panels never flash. Slices must therefore be defined at module top level (imported before hydration).
- **Flush on exit:** `pagehide` / `visibilitychange→hidden` triggers `flush()` on all dirty slices.
- **Docs for other agents:** a short `persistence/README.md` showing "add a slice in one file" and the rules (unique key prefix per feature, bump `version` + add `migrate` on shape change, never store world data — that is OPFS's job later).

### 5.2 How the studio uses it

Slices, each in its own file under `persistence/slices/`:

| Slice key | Contents |
|---|---|
| `world.settings` | seed, seedLocked, template, formatId, orientation, rotationQuarterTurns, mapWidthKm, climateBand, temperatureOffsetC, targetCellCount, polityCount, settlementCount |
| `view.camera` | lon, lat, zoom, plus a fingerprint of the world settings it was saved for |
| `view.style` | active style id + layer/overlay visibility overrides **keyed per style id** (switching styles and back keeps each style's toggles; overrides for layer ids a preset no longer has are dropped on load) |
| `ui.panels` | World Atlas expanded, Style & Layers expanded, Biome Guide open, Template Picker open, any other disclosure/popover open state |
| `ui.units` | distance unit, temperature unit |
| `perf.stageTimings` | rolling per-stage durations keyed by targetCellCount bucket, used for ETA |

`WorldStudioStore.init()` resolves initial state as **saved slices → defaults**. URL removal: delete `parseStudioUrlParams`, `serializeStudioUrlParams`, `StudioUrlParams`, `CameraBookmark`, `syncUrlState`/`scheduleUrlSync`, the `hasCameraBookmark`/`pendingInitialCamera` URL plumbing, and their unit tests. The value-validation/clamping rules inside the parser (seed range, template/format/climate enums, width clamps, cell-count bounds) move into the slices' `validate` functions so corrupt saves are still rejected.

**Camera rule:** the camera is saved on every pan/zoom (debounced). On load, if the saved camera's world fingerprint matches the restored world settings, the camera is restored; otherwise (or after any regeneration that produces a different world: New Map, seed, template, format) the camera fits to the world bounds as today. Rescale/climate/rotate keep their existing remap behavior. The `hasCameraBookmark` concept disappears.

The store's existing `$state` fields are kept (to keep Track 2D's diff small) and mirrored into slices via small `$effect`s rather than being restructured. Components that own their own open state (`BiomeInfoPopover`, `TemplatePicker`) read/write `ui.panels` directly. Popovers restored "open" are re-shown after mount.

### 5.3 Restored state — acceptance list

Seed & lock, template, format, orientation/rotation, map width, climate band, temperature offset, target cell count, polity count, settlement count, camera (center + zoom), active style, layer/overlay toggles, distance & temperature units, World Atlas expanded/collapsed, Style & Layers expanded/collapsed, Biome Guide open/closed, Template Picker open/closed.

### 5.4 Generation progress

- `generateWorld` gains an optional second argument `{ onProgress?: (e: { stage: GenerationStage; index: number; total: number }) => void }`. Stages are the existing calls in order: `mesh`, `topology`, `climate-hydrology`, `biomes`, `settlements-polities`, `routes-economies`. Purely additive; no output change. Same callback added to `rescaleWorldState` / `recomputeWorldClimate` / `rotateWorldState` where they have multiple stages.
- The worker times each stage with `performance.now()` and posts `{ type: 'progress', requestId, stage, index, total, elapsedMs }`; it also reports `tile-pipeline` and `spatial-index` construction as final stages.
- Optional sub-stage fraction for the dominant stage(s) if the audit shows one stage takes most of the time (so the bar doesn't stall).

### 5.5 Loading overlay (`LoadingOverlay.svelte`, new)

```
┌────────────────────────────────────────────┐
│                                            │
│             ◐  Forging your world          │
│                                            │
│   ✓ Laying the mesh                        │
│   ✓ Raising terrain                        │
│   ● Running climate & rivers …             │
│   ○ Painting biomes                        │
│   ○ Founding realms                        │
│   ○ Building roads & trade                 │
│   ○ Preparing map tiles                    │
│                                            │
│   ██████████████░░░░░░░░░░  48%   ~2s left │
└────────────────────────────────────────────┘
```

- **Initial load / new world:** full-viewport overlay above the canvas (dimmed backdrop), centered card, spinner, stage checklist, determinate progress bar, ETA. Stays up until the first set of visible tiles has rendered (not merely until `generated`), so the user never sees an empty canvas.
- **Non-destructive re-runs (rescale / climate / rotate):** compact version (card without backdrop) so the previous map stays visible.
- **ETA / progress weighting:** each stage's weight = its median duration from `perf.stageTimings` for the same cell-count bucket; first-ever run uses built-in default weights from the audit. ETA shown only when there's history; otherwise just the bar. Bar is monotonic.
- **Accessibility:** `role="status"` / `aria-live="polite"` announcing stage changes, `<progress>` element with label, respects `prefers-reduced-motion` (no spinner rotation).
- **Errors:** overlay switches to an error state with the message and a Retry button.
- The "Forging…" pill in the World Atlas header is removed in favor of the overlay; the New Map button still disables during generation.

### 5.6 Load-performance audit & optimization

**Audit (measured, recorded in `docs/perf/2026-11-16-load-audit.md`):**
- Production build (`vite build` + `preview`), Chrome DevTools trace + Lighthouse, desktop and throttled mobile.
- Metrics: bundle sizes (main, worker, CSS), external requests (Google Fonts Material Symbols), time to first paint, time to app interactive, worker boot, **per-stage generation time**, tile-pipeline/spatial-index build, time to first visible tiles rendered.
- Markers via `performance.mark/measure` added permanently (cheap, useful for future audits).

**Candidate fixes (applied only where the audit shows they matter):**
- Start the worker and kick off generation **before** the canvas/WebGL is ready (in parallel with mount + hydration), instead of after `attachCanvas`.
- Generator hot-path optimizations in the dominant stages (typed-array reuse, avoiding allocations in loops, algorithmic fixes). Allowed in any generator stage file. **Guarded by a golden determinism test written before any optimization:** hash the full `WorldState` (typed arrays + entities) for several seeds/templates at the default 32k cells on the pre-change code, and assert the optimized code produces identical hashes. Cell count is not reduced.
- Prioritize visible-viewport tiles first, raise tile concurrency if the worker is idle.
- Font loading: subset/self-host Material Symbols or use `font-display` and only the glyphs used; preload critical assets.
- Code-splitting rarely-used UI (Biome Guide, Template Picker previews).

**Success criterion:** a before/after table in the audit doc showing reduced time-to-first-rendered-map on the default world, with no change in generated output.

### 5.7 Testing

- Unit (vitest, `packages/app/test/`): slice registry — defaults, round-trip, version migration, validation rejection, IDB-unavailable fallback (fake-indexeddb as a dev dependency, or an injected in-memory backend); camera-fingerprint restore rule; per-style layer override pruning; ETA/weighting math. URL parse/serialize tests are deleted.
- Generator: golden determinism hashes (above); `generateWorld` with and without `onProgress` produces identical state and stages fire in order.
- E2E (Playwright): toggle panels/popovers, change settings, pan/zoom → reload → same state (replaces the URL-persistence assertions); test isolation clears IndexedDB per test; no query string is ever written; loading overlay appears with stage text and disappears once map renders.

## 6. Left to the builder

- Exact visual styling of the overlay within the existing studio tokens (`--accent-brass`, panel styles).
- Stage display copy (the strings above are a starting point).
- Debounce intervals, hydration timeout, cell-count bucket sizes.
- Which candidate perf fixes to apply, decided by audit data.
- Whether to use `fake-indexeddb` or an injectable backend for tests.
