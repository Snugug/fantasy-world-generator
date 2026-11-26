# Staged World Reveal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show the map as soon as terrain, settlements, roads and sea lanes are ready, and add rail, airships and teleport when the rail planner finishes, with the finished world byte for byte what generation gives today.

**Architecture:** `generateWorld` can stop before the transport networks; `completeTransportNetworks(state)` adds them. The world worker shows the roads-only world, hands a copy to a second worker that completes it, then swaps the finished world in and rebuilds tiles. The store marks the world incomplete until the second `generated` reply and holds world-changing requests back meanwhile.

**Tech Stack:** TypeScript, Svelte 5 runes, Vite module workers, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-24-staged-world-reveal-design.md`

## Global Constraints

- The finished world is byte for byte what a one-go generation gives (same `hashWorldState`).
- Icon-only controls: words only in `aria-label` and `title`.
- No `process.env` in generator or app source (it crashes the browser).
- `world-summary`'s `data-settlements` is set only when the world is complete.
- A restore replay step (`deferBuild`) is never staged.

## Review Focus

- A second Regenerate, or a resize/climate/rotate, pressed while rail is being planned: it must not act on, or be overwritten by, the half-built world. (Task 3: store test "a request made while the world is incomplete is held until it is complete".)
- The transport worker crashes or cannot be created: the world must still complete (planned in the world worker) or show the existing error state with Retry. (Task 2: worker falls back inline; Task 3: store test for an `error` reply during completion.)
- A newer `generate` supersedes one whose transport is still being planned: the late finished world must be dropped, not swapped in. (Task 2: job id check; Task 3: store test "a finished world for a superseded request is ignored".)
- Reload during planning: the saved recipe replays as today and stages only its last step. (Task 3: existing replay tests keep passing; e2e persistence.)
- Rail switched off in settings: completion still runs (airships, teleport, ontology) and the indicator still clears. (Task 1: generator test with `rail: false`.)

---

### Task 1: Generator can stop before the transport networks and complete them later

**Files:**
- Modify: `packages/generator/src/routes.ts` (`generateRoutes`), `packages/generator/src/settlement-ontology.ts` (`generateRoutesAndEconomies`, new `completeTransportNetworks`), `packages/generator/src/index.ts` (`GenerateWorldOptions`, `generateWorld`)
- Test: `packages/generator/test/world-generation.test.ts`

**Interfaces:**
- Produces: `GenerateWorldOptions.stopBeforeTransport?: boolean`; `generateRoutes(state, opts?: { transport?: boolean })`; `completeTransportNetworks(state: WorldState): void` exported from `@fantasy-maps/generator`.

- [ ] **Step 1: Failing tests** in `world-generation.test.ts` (3,500-cell world, as that file's determinism test uses):

```ts
it('a world stopped before its transport networks has roads and sea lanes but no rail, airship or teleport routes', ...)
// expect routes.some(land) && routes.every(r => !['rail','airship','teleportation'].includes(r.medium))
it('completing the transport networks gives the same world as generating in one go', ...)
// hashWorldState(completeTransportNetworks(stopped)) === hashWorldState(generateWorld(same options))
it('completing a copy of the world gives the same world too', ...)
// structuredClone(stopped) completed hashes the same (the app completes a copy on another worker)
it('with rail switched off, completing still gives the one-go world', ...)
```

- [ ] **Step 2:** run `pnpm vitest run packages/generator/test/world-generation.test.ts`; the four fail (option and function missing).
- [ ] **Step 3:** implement. `generateRoutes` skips `generateTransportNetworks` when `opts.transport === false` (lengths and `state.routes` still set). `completeTransportNetworks` is `rebuildTransportNetworks(state, 'rail')`. `generateWorld` passes the option through; the `routes-economies` stage still reports start and end.
- [ ] **Step 4:** tests pass. Then hash all 23 worlds staged against the baseline hashes with the scratch harness (`check.ts` with a `STAGED` switch that generates stopped, `structuredClone`s, completes); every hash must match.
- [ ] **Step 5:** no commit unless the owner asks.

### Task 2: Workers stage the world

**Files:**
- Create: `packages/app/src/worker/transport.worker.ts`
- Modify: `packages/app/src/worker/protocol.ts`, `packages/app/src/worker/world.worker.ts`
- Test: `packages/app/test/worker-host.test.ts` is unaffected; behaviour is covered in Task 3 (store) and e2e.

**Interfaces:**
- Consumes: Task 1's `stopBeforeTransport`, `completeTransportNetworks`.
- Produces: `WorkerResponse` `generated` gains `complete: boolean`; `LoadStage` gains `'transport-networks'`; `transport.worker.ts` takes `{ jobId: number; state: WorldState }` and replies `{ jobId: number; state: WorldState }` or `{ jobId: number; error: string }`.

- [ ] **Step 1:** `transport.worker.ts`: on message, `completeTransportNetworks(state)`, post the state back.
- [ ] **Step 2:** `world.worker.ts`, `generate` without `deferBuild`: generate with `stopBeforeTransport`, build pipeline and index, post `generated` with `complete: false`; start a transport job (`jobId` = the request id) on a nested module worker made with `new Worker(new URL('./transport.worker.ts', import.meta.url), { type: 'module' })`. On its reply, if `jobId` is still the current generate request: replace `currentState`, clear the city cache, rebuild pipeline (reusing the glyph atlas) and index under the `transport-networks`, `tile-pipeline` and `spatial-index` progress stages, post `generated` with `complete: true`. A stale `jobId` is dropped. If the nested worker cannot be created or errors, complete inline in the world worker and post the complete reply.
- [ ] **Step 3:** every other `generated` reply (`deferBuild` paths, rescale, climate, rotate, the no-world fallbacks) posts `complete: true`.
- [ ] **Step 4:** `pnpm --filter @fantasy-maps/app build` succeeds and emits the second worker chunk.

### Task 3: Store, summary and indicator

**Files:**
- Modify: `packages/app/src/lib/worldStore.svelte.ts`, `packages/app/src/App.svelte`, `packages/app/src/lib/loading-progress.ts`, the Atlas components that read `store.isGenerating`, `packages/app/index.html` (icon subset) if a new icon is used
- Create: `packages/app/src/lib/staged-world.ts` (pure decisions, unit-tested)
- Test: `packages/app/test/staged-world.test.ts`, `packages/app/test/loading-progress.test.ts`

**Interfaces:**
- Consumes: `generated.complete`.
- Produces: `store.worldComplete: boolean`; `store.worldBusy` (= generating or incomplete) used by the controls; `world-summary` attributes `data-map-shown="true"` once a world is shown and `data-settlements` only when complete; an element `data-testid="transport-pending"` shown while incomplete.

- [ ] **Step 1: Failing unit tests** for the pure helper in `staged-world.ts`:

```ts
// Values below are the design's, not the code's.
it('a first reply for a staged generate shows the map and leaves the world incomplete', ...)
it('the complete reply for the same request finishes the world without moving the camera', ...)   // action: 'swap-tiles'
it('a finished world for a superseded request is ignored', ...)
it('a request made while the world is incomplete is held until it is complete', ...)
it('an error while completing leaves the shown map and reports the error', ...)
```

- [ ] **Step 2:** run; they fail.
- [ ] **Step 3:** implement the helper and wire the store: on `complete: false` do today's `generated` handling and set `worldComplete = false`; on the later `complete: true` for the same request, set the summary, `clearTiles()`, re-upload the atlas, request tiles, keep the camera, set `worldComplete = true`, and send any held request. Controls use `store.worldBusy`. The loading overlay ends at first tiles of the first reply, as today.
- [ ] **Step 4:** indicator: a small icon-only badge beside the scale HUD while `!worldComplete` (Material Symbols `train`, spinning ring, `aria-label`/`title` "Planning railways"), `data-testid="transport-pending"`.
- [ ] **Step 5:** `loading-progress.ts`: `transport-networks` is not part of the overlay's stage list; `DEFAULT_STAGE_WEIGHTS_MS['routes-economies']` becomes the roads-only time measured in Chrome.
- [ ] **Step 6:** unit tests pass; `pnpm vitest run packages/app` passes.

### Task 4: End-to-end and browser verification

**Files:**
- Modify: `packages/app/e2e/helpers.ts` only if a helper must wait on `data-map-shown`; add one test to `packages/app/e2e/persistence.spec.ts`.

- [ ] **Step 1:** e2e test "the map is shown before rail is planned, then rail arrives": `data-map-shown` appears, `transport-pending` is visible, then `data-settlements` appears and `transport-pending` is gone.
- [ ] **Step 2:** `PLAYWRIGHT_PORT=4174 pnpm exec playwright test --workers=1` from `packages/app` after `pnpm build`: all pass.
- [ ] **Step 3:** Chrome on `:5173` (confirm the served source has `completeTransportNetworks`): cold-load default, mediterranean and peninsula; record time to map shown and time to complete; pan during planning and confirm tiles keep arriving; screenshot before and after rail.
- [ ] **Step 4:** update `TODO.md` and the stage weights with the measured times.
