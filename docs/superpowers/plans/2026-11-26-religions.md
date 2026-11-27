# Fantasy Religions, Multi-Faith Spread & Zero-Cold-Load Map Layer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a non-Earth-bound 8-paradigm fantasy religions subsystem (`@fantasy-maps/core`, `@fantasy-maps/generator`, `@fantasy-maps/tiles`, `@fantasy-maps/renderer`, `@fantasy-maps/app`) with pre-industrial route-weighted multi-faith spread, emergent schisms & syncretism, pilgrimage routing, proportional city institutions/wards, inspector telemetry, and a zero-cold-load lazy-compiled hatched map layer.

**Architecture:** Religions seed and spread on the Phase 1 settlement route graph (`land`, `river`, `sea`) in `< 30 ms`, emitting normalized per-settlement `religionShares` summing strictly to `1.0` plus compact primary/secondary cell arrays (`160 KB`). Phase 2 transport (`rail`, `airship`, `teleportation`) only re-routes pilgrimage traffic (`computePilgrimageTraffic`), preserving staged-reveal byte identity. The Religions map overlay is off by default and compiled lazily on first toggle via in-place GPU polygon buffer patching (`patchTilePolygon`), adding `0 ms` to cold-load tile compilation while rendering multi-faith regions via zero-extra-geometry screen-space shader hatching.

**Tech Stack:** TypeScript 5.9, Vitest 2.1, WebGL2 GLSL ES 3.00, `geojson-vt` + `earcut`, Svelte 5 runes, Vite 6, Playwright.

**Spec:** [2026-11-26-religions-design.md](file:///home/snugug/Development/fantasy-maps/.worktrees/wave-2b-religions/docs/superpowers/specs/2026-11-26-religions-design.md)

## Global Constraints

- **Worktree:** All edits and commands execute inside `/home/snugug/Development/fantasy-maps/.worktrees/wave-2b-religions` (branch `feat/wave-2b-religions`).
- **8 Paradigms (decoupled from `ArchitecturalStyle`):** `'pantheon' | 'sovereign' | 'animism' | 'veneration' | 'patron' | 'discipline' | 'communion' | 'mystery'`. Never hard-code paradigm selection to `ArchitecturalStyle`.
- **Cross-engine determinism:** All math inside `religions.ts` uses `det-math.ts` / `det-geo.ts` (or pure arithmetic) and `deriveSeed(state.meta.worldSeed, 'stage:religions')`.
- **Staged-reveal invariance:** `generateWorld(opts, { stopBeforeTransport: true })` followed by `completeTransportNetworks(state)` MUST equal one-go `generateWorld(opts)` for `state.religions`, `settlement.religionShares`, `polity.stateReligionId`, and `cells.religionId`.
- **Zero cold-load penalty:** `buildWorldGeoJsonSources` and default `TilePipeline.getTile` MUST NOT dissolve or triangulate `religions`. `generateReligions(state)` MUST stay `< 30 ms` on the default 32,000-cell world.
- **Icon font subset:** Any new Material Symbols Outlined glyph used in Svelte components MUST be added to `packages/app/index.html`'s `icon_names` query parameter (alphabetically sorted).
- **TDD:** Write failing tests first for every task, verify they fail for the expected reason, implement minimal clean code, verify passing, and commit.

---

## File Map

- **Modify:** `packages/core/src/ontology.ts` — 8-paradigm `RELIGION_FORMS`, `RELIGION_EXCLUSIVITIES`, `RELIGION_OUTREACHES`, `RELIGION_ORIGIN_KINDS`, `SacredFigureKind`, `Deity`, `Religion`, `RELIGION_PALETTE`.
- **Modify:** `packages/core/src/world-state.ts` — `PIN_RELIGION = 1 << 5`, `WorldCells.religionId`, `secondaryReligionId`, `secondaryReligionShare`, `createEmptyWorldCells`.
- **Modify:** `packages/core/test/world-state.test.ts` — tests for new `Religion` types, `PIN_RELIGION`, and cell arrays.
- **Modify:** `packages/generator/src/naming.ts` — updated `generateDeitySet`, new `generateReligionName` and `generateReligionTenets`.
- **Modify:** `packages/generator/test/naming.test.ts` — tests for all 8 paradigms' figures, names, and tenets.
- **Create:** `packages/generator/src/religions.ts` — `generateReligions`, `recomputeReligions`, `computePilgrimageTraffic`, `projectReligionsToCells`.
- **Create:** `packages/generator/test/religions.test.ts` — unit, behavioral, pin-preservation, staged-reveal, and timing tests.
- **Modify:** `packages/generator/src/settlement-ontology.ts` — wire `generateReligions`, replace `'Poseidon'` stub with proportional faith institutions & sacred wards, call `computePilgrimageTraffic`.
- **Modify:** `packages/generator/src/index.ts` — export `./religions.js`.
- **Modify:** `packages/app/src/lib/persistence/slices/world-recipe.ts` — bump `world.recipe` version `5 -> 6` (plus matching test update).
- **Modify:** `packages/tiles/src/world-geojson.ts` — export standalone `buildReligionGeoJsonSource(state)`.
- **Modify:** `packages/tiles/src/tile-pipeline.ts` — lazy `setReligionsSource` + `compileReligionsTile` + conditional inclusion in `getTile`.
- **Modify:** `packages/tiles/src/spatial-index.ts` — O(1) `religion` and `secondaryReligion` hit-test resolution.
- **Create:** `packages/tiles/test/religions-tile.test.ts` — cold-load zero-cost, lazy compilation, hatching metadata, and hit-test tests.
- **Modify:** `packages/renderer/src/default-shaders.ts` — `u_useReligionPalette`, 16-color `religionColor`, diagonal hatching in `POLYGON_DEFAULT_FRAGMENT_GLSL`.
- **Modify:** `packages/renderer/src/themes/{clean-atlas,fantasy-parchment,hypsometric-relief,biomes-climate}.ts` — add `religions` layer (`visible: false`).
- **Modify:** `packages/renderer/src/tile-cache.ts` — add `coords(): TileCoord[]`.
- **Modify:** `packages/renderer/src/map-renderer.ts` — add `getCachedTileCoords()` and `patchTilePolygon(coord, source, raw)`.
- **Modify:** `packages/renderer/test/camera-cache-shader.test.ts` & `packages/renderer/test/map-renderer.test.ts` — shader uniform/hatch & `patchTilePolygon` tests.
- **Modify:** `packages/app/src/worker/protocol.ts`, `tile.worker.ts`, `world.worker.ts`, `tile-cache-db.ts` — lazy overlay streaming (`enableReligionsOverlay` / `tilePolygonPatch`), `WorldSummary.religions`, content fingerprint.
- **Modify:** `packages/app/src/lib/studioHelpers.ts`, `worldStore.svelte.ts`, `map-legend.ts` — `'religions'` overlay definition, lazy trigger & patch handler, Map Key entries.
- **Modify:** `packages/app/src/lib/components/MapKeySample.svelte`, `BiomeInfoPopover.svelte`, `FeatureInspector.svelte`, `packages/app/index.html` — hatched legend sample, inspector faith breakdown, holy center callout, state religion, open-ground faith.
- **Modify / Create:** `packages/app/test/religions-ui.test.ts` — legend, overlay helper, and recipe tests.

---

### Task 1: Core Religion Ontology, Cell Arrays & Pinning (`@fantasy-maps/core`)

**Files:**
- Modify: `packages/core/src/ontology.ts:86-115`
- Modify: `packages/core/src/world-state.ts:19-24,335-380,490-550`
- Test: `packages/core/test/world-state.test.ts`

**Interfaces:**
- Produces:
  - `RELIGION_FORMS`, `ReligionForm` (`'pantheon' | 'sovereign' | 'animism' | 'veneration' | 'patron' | 'discipline' | 'communion' | 'mystery'`)
  - `RELIGION_EXCLUSIVITIES`, `ReligionExclusivity` (`'exclusive' | 'pluralist' | 'syncretic'`)
  - `RELIGION_OUTREACHES`, `ReligionOutreach` (`'missionary' | 'communal' | 'insular'`)
  - `RELIGION_ORIGIN_KINDS`, `ReligionOriginKind` (`'original' | 'schism' | 'syncretic'`)
  - `SACRED_FIGURE_KINDS`, `SacredFigureKind` (`'deity' | 'patron' | 'spirit' | 'ancestor' | 'master' | 'chorus' | 'covenant'`)
  - `RELIGION_PALETTE: readonly string[]` (16 hex colors) and `RELIGION_PALETTE_RGB: readonly [number, number, number][]`
  - Extended `Deity` (`kind: SacredFigureKind`) and `Religion` (`exclusivity`, `outreach`, `originKind`, `parentReligionId?`, `secondaryParentReligionId?`, `tenets`, `holySiteSettlementIds`)
  - `PIN_RELIGION = 1 << 5`
  - `WorldCells.religionId: Uint16Array`, `WorldCells.secondaryReligionId: Uint16Array`, `WorldCells.secondaryReligionShare: Uint8Array`

- [ ] **Step 1: Write failing tests in `packages/core/test/world-state.test.ts`**
  Add tests asserting:
  - `RELIGION_FORMS` contains exactly the 8 paradigms (`pantheon`, `sovereign`, `animism`, `veneration`, `patron`, `discipline`, `communion`, `mystery`).
  - `RELIGION_PALETTE` has 16 valid `#rrggbb` hex strings and matches `RELIGION_PALETTE_RGB`.
  - `PIN_RELIGION` is `1 << 5` and disjoint from `PIN_ELEVATION | PIN_CLIMATE | PIN_BIOME | PIN_POLITY | PIN_CULTURE`.
  - `createEmptyWorldCells(16)` allocates `religionId` (`Uint16Array(16)`), `secondaryReligionId` (`Uint16Array(16)`), and `secondaryReligionShare` (`Uint8Array(16)`), all zero-initialized.
  - A full `Religion` object with the new fields (`exclusivity`, `outreach`, `originKind`, `tenets`, `holySiteSettlementIds`, `deities` with `kind`) type-checks cleanly.

- [ ] **Step 2: Run `@fantasy-maps/core` tests to confirm failure**
  Run: `pnpm --filter @fantasy-maps/core test`
  Expected: FAIL on missing exports (`PIN_RELIGION`, `RELIGION_PALETTE`, `RELIGION_EXCLUSIVITIES`, wrong `RELIGION_FORMS`).

- [ ] **Step 3: Implement core schema updates in `packages/core/src/ontology.ts` and `packages/core/src/world-state.ts`**
  - Update `RELIGION_FORMS`, add the 3 lever arrays/types, `SACRED_FIGURE_KINDS`, `RELIGION_PALETTE` (16 distinct muted-rich cartographic colors), `RELIGION_PALETTE_RGB`, `Deity.kind`, and extended `Religion`.
  - Update `PIN_RELIGION = 1 << 5`, `WorldCells`, and `createEmptyWorldCells`.
  - Ensure `packages/core/src/index.ts` re-exports everything from `ontology.js` and `world-state.js` (already uses `export *`).

- [ ] **Step 4: Build core and run core tests**
  Run: `pnpm --filter @fantasy-maps/core build && pnpm --filter @fantasy-maps/core test`
  Expected: PASS (0 failures).

- [ ] **Step 5: Commit Task 1**
  ```bash
  git add packages/core/src/ontology.ts packages/core/src/world-state.ts packages/core/test/world-state.test.ts
  git commit -m "feat(core): add 8-paradigm religion ontology, levers, palette, and cell arrays"
  ```

---

### Task 2: Culturally Grounded Sacred Figures, Religion Names & Tenets (`packages/generator/src/naming.ts`)

**Files:**
- Modify: `packages/generator/src/naming.ts:29-135,759-850`
- Test: `packages/generator/test/naming.test.ts`

**Interfaces:**
- Consumes: `ReligionForm`, `ReligionExclusivity`, `ReligionOutreach`, `ReligionOriginKind`, `Deity`, `Namebase`, `Biome`, `Prng` from `@fantasy-maps/core`.
- Produces:
  - `export interface ReligionNamingContext { biome?: Biome; hasHarbor?: boolean; hasRiver?: boolean; isHighland?: boolean; hearthName?: string; parentName?: string; secondaryParentName?: string; }`
  - `export function generateDeitySet(base: Namebase, form: ReligionForm, rng: Prng, context?: ReligionNamingContext): Deity[]`
  - `export function generateReligionName(base: Namebase, form: ReligionForm, originKind: ReligionOriginKind, deities: readonly Deity[], rng: Prng, context?: ReligionNamingContext, usedNames?: Set<string>): string`
  - `export function generateReligionTenets(form: ReligionForm, exclusivity: ReligionExclusivity, outreach: ReligionOutreach, rng: Prng, context?: ReligionNamingContext): string[]`

- [ ] **Step 1: Update & write failing tests in `packages/generator/test/naming.test.ts`**
  - Update any existing tests referencing the removed 5 old `ReligionForm` names to test all 8 new `RELIGION_FORMS`.
  - Verify `generateDeitySet` emits valid non-empty `Deity[]` with the expected `kind` per paradigm (`deity` for `pantheon`/`sovereign`, `spirit` for `animism`, `ancestor` for `veneration`, `patron` for `patron`, `master` for `discipline`, `chorus` for `communion`, `covenant` for `mystery`), and distinct names across different `Namebase`s.
  - Verify `generateReligionName` returns unique, non-empty, title-cased names for all 8 paradigms + `schism` and `syncretic` origins without collisions when `usedNames` is passed.
  - Verify `generateReligionTenets` returns 2–3 distinct non-empty tenet strings reflecting paradigm/levers.

- [ ] **Step 2: Run naming tests to verify failure**
  Run: `pnpm --filter @fantasy-maps/generator test -- test/naming.test.ts`
  Expected: FAIL (`generateReligionName` / `generateReligionTenets` not exported; `generateDeitySet` missing new paradigms & `kind`).

- [ ] **Step 3: Implement updated `generateDeitySet`, `generateReligionName`, and `generateReligionTenets` in `packages/generator/src/naming.ts`**
  - Ensure `sovereign` rolls either 1 supreme `deity` (70%) or 2 opposing supreme `deity` figures (30%, cosmic dualism).
  - Ensure `animism` incorporates hearth ecology (`hasHarbor`, `hasRiver`, `isHighland`, `biome`) into its spirit spheres.
  - Ensure `pantheon` keeps 1 supreme + 3–5 lesser deities drawn from `PANTHEON_SPHERES`.
  - Ensure `patron`, `veneration`, `discipline`, `communion`, and `mystery` each draw Markov stems from `base` and pair them with fitting epithets/spheres and `kind`.
  - Deduplicate religion names cleanly via `usedNames` with deterministic fallback patterns.

- [ ] **Step 4: Build generator and run naming tests**
  Run: `pnpm --filter @fantasy-maps/generator build && pnpm --filter @fantasy-maps/generator test -- test/naming.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit Task 2**
  ```bash
  git add packages/generator/src/naming.ts packages/generator/test/naming.test.ts
  git commit -m "feat(generator): support 8 religion paradigms in deity, name, and tenet generation"
  ```

---

### Task 3: Religions Seeding, 8-Paradigm Spread, Schisms, Pilgrimage & Cell Projection (`packages/generator/src/religions.ts`)

**Files:**
- Create: `packages/generator/src/religions.ts`
- Modify: `packages/generator/src/index.ts` (export `./religions.js`)
- Test: `packages/generator/test/religions.test.ts`

**Interfaces:**
- Consumes: `WorldState`, `Religion`, `ReligionForm`, `ReligionExclusivity`, `ReligionOutreach`, `RELIGION_PALETTE`, `PIN_RELIGION`, `BIOMES`, `createPrng`, `deriveSeed` from `@fantasy-maps/core`; `detHaversineMeters`, `detExp`, `detLog1p` from `./det-geo.js` / `./det-math.js`; `MinHeap` from `./min-heap.js`; `generateDeitySet`, `generateReligionName`, `generateReligionTenets` from `./naming.js`.
- Produces:
  - `export function generateReligions(state: WorldState): void`
  - `export function recomputeReligions(state: WorldState): void`
  - `export function computePilgrimageTraffic(state: WorldState): void`
  - `export function projectReligionsToCells(state: WorldState): void`

- [ ] **Step 1: Write failing tests in `packages/generator/test/religions.test.ts`**
  Cover all behavioral & performance invariants:
  1. **Determinism & validity:** Same seed produces byte-exact identical `religions`, `religionShares`, `stateReligionId`, `cells.religionId`; every settlement's `religionShares` is non-empty, all values in `(0, 1]`, and sums to `1.0 ± 1e-6`.
  2. **Paradigm diversity & decoupling:** Across multiple seeds/templates, worlds generate multiple distinct paradigms without hard-locking paradigms to `ArchitecturalStyle`.
  3. **All 8 paradigm behavioral mechanics (targeted synthetic fixtures + generated worlds):**
     - `animism`: spreads significantly farther/stronger into matching-biome settlements than alien-biome settlements at equal route distance, and retains a homeland floor even under a rival `sovereign` state religion.
     - `veneration`: spreads significantly stronger into same-culture settlements (including across sea lanes) than foreign-culture settlements at equal distance, and retains a cultural homeland floor.
     - `patron`: exhibits steep radial dominance near `centerSettlementId`, sharp decay across oceans, and generates higher route `traffic.pilgrimage` than an equivalent non-`patron` faith.
     - `discipline`: achieves higher share in large/scholarly/highland hubs than in small lowland villages at comparable distance, and coexists syncretically with local faiths.
     - `communion`: exhibits network-density reinforcement — a settlement connected to multiple `communion` neighbors holds a substantially higher share than an equally distant settlement connected to only one.
     - `mystery`: holds `0` share in small villages (`pop < 2500`), reaches high-traffic cities/ports, and stays capped at `<= 0.25` unless adopted as `stateReligionId`.
     - `sovereign`: responds strongly to `stateReligionId` (stronger in `theocracy` than `republic`) and spawns a `schism` in a wealthy distant city when widespread.
     - `pantheon`: coexists smoothly with plural/syncretic faiths and can crystallize a `syncretic` branch at a contested trade crossroads.
  4. **Post-spread holy sites & pilgrimage:** Widespread faiths promote 1–3 secondary `holySiteSettlementIds` distinct from `centerSettlementId`; `computePilgrimageTraffic` routes positive `route.traffic.pilgrimage` along paths toward holy sites without modifying `religionShares` or pinned routes.
  5. **Pin preservation (`recomputeReligions`):** Preserves pinned `Religion`, pinned polity's `stateReligionId`, pinned settlement's `religionShares`, and `PIN_RELIGION` cells.
  6. **Cell projection & performance:** 100% of dry land cells get valid `religionId > 0`, water cells get `0`, `secondaryReligionShare` is `0` when `secondaryReligionId === 0`; `generateReligions(state)` finishes in `< 30 ms` on a 32,000-cell world.

- [ ] **Step 2: Run religions test to verify failure**
  Run: `pnpm --filter @fantasy-maps/generator test -- test/religions.test.ts`
  Expected: FAIL (module `./religions.js` not found).

- [ ] **Step 3: Implement `packages/generator/src/religions.ts` and export in `packages/generator/src/index.ts`**
  Structure `religions.ts` cleanly into focused helpers:
  - `buildSettlementGraph(state, includeModernTransit)` — builds adjacency list from `land`/`river`/`sea` routes (or all active routes when `includeModernTransit = true` for `computePilgrimageTraffic`), plus nearest-neighbor overland/open-sea fallback for isolated towns.
  - `seedFoundingReligions(state, graph, rng)` — preserves pinned religions, selects max-min spaced hearths, chooses geography/regime-weighted paradigms with variety guard, assigns `exclusivity`/`outreach`/palette color/deities/name/tenets, assigns unpinned polities' `stateReligionId`.
  - `computeRawInfluences(state, graph, religions)` — fast per-religion Dijkstra on the settlement graph (~50–250 nodes) with paradigm-specific edge costs, state-religion hierarchy, `animism` biome floor, `veneration` culture/diaspora affinity, `patron` radial gravity, `discipline` hub bonus, `communion` 2-pass neighbor-consensus reinforcement, and `mystery` urban-only leap.
  - `spawnEmergentReligions(state, graph, religions, pass1Shares, rng)` — spawns 0–2 `schism` faiths and 0–2 `syncretic` branches between Pass 1 and Pass 2.
  - `normalizeSettlementShares(state, religions, rawInfluences)` — applies `exclusivity` exponent, enforces `mystery` `0.05..0.25` cap, drops `< 0.03` dust, normalizes strictly to `1.0`, respects pinned settlements.
  - `assignHolySites(state, religions)` — elevates 0–3 secondary `holySiteSettlementIds` per widespread faith.
  - `computePilgrimageTraffic(state)` — shortest-path routing on all active routes toward `centerSettlementId` (weight `1.0`, `1.6×` for `patron`) and `holySiteSettlementIds` (weight `0.45`), log-scaling into `route.traffic.pilgrimage`.
  - `projectReligionsToCells(state)` — single multi-source BFS on dry land cells from settlements (with mild polity-boundary resistance and `PIN_RELIGION` guard) writing `religionId`, `secondaryReligionId`, `secondaryReligionShare`.
  - `generateReligions(state)` and `recomputeReligions(state)` orchestrating the pipeline deterministically.

- [ ] **Step 4: Build generator and run religions tests**
  Run: `pnpm --filter @fantasy-maps/generator build && pnpm --filter @fantasy-maps/generator test -- test/religions.test.ts`
  Expected: PASS (all behavioral, pin, and `< 30 ms` timing tests green).

- [ ] **Step 5: Commit Task 3**
  ```bash
  git add packages/generator/src/religions.ts packages/generator/src/index.ts packages/generator/test/religions.test.ts
  git commit -m "feat(generator): implement 8-paradigm religion seeding, route-weighted spread, schisms, and pilgrimage"
  ```

---

### Task 4: Pipeline Wiring, Proportional City Institutions, Sacred Wards & Recipe Bump

**Files:**
- Modify: `packages/generator/src/settlement-ontology.ts:360-400,630-768`
- Modify: `packages/app/src/lib/persistence/slices/world-recipe.ts:75-85`
- Modify: `packages/app/test/` (any test asserting `world.recipe` version 5)
- Test: `packages/generator/test/religions.test.ts`, `packages/generator/test/world-generation.test.ts`, `packages/generator/test/engine-independence.test.ts`

**Interfaces:**
- Consumes: `generateReligions`, `computePilgrimageTraffic` from `./religions.js`.
- Produces:
  - `generateWorld` populates `state.religions`, `polity.stateReligionId`, `settlement.religionShares`, `cells.religionId/secondaryReligionId/secondaryReligionShare`, proportional faith-tagged religious `Institution`s, faith-named `sacred` `Ward`s, and real `route.traffic.pilgrimage`.
  - `world.recipe` bumped to version `6`.

- [ ] **Step 1: Write failing integration tests in `packages/generator/test/religions.test.ts`**
  Add tests verifying:
  - `generateWorld({ worldSeed: 2026 })` populates `state.religions.length >= 4`, passes `validateSettlementInvariants` for 100% of settlements, contains zero `'Poseidon'` institution tags, tags religious institutions with real generated religion/deity names, gives `pantheon` harbors sea-sphere temples when present, gives multi-faith cities (`>= 2` faiths >= 15%) multiple faith-tagged institutions, and gives holy centers `sacred` wards and `economy.sectors.pilgrimage > 0`.
  - **Staged-reveal byte identity:** `const staged = generateWorld({ worldSeed: 2026 }, { stopBeforeTransport: true }); completeTransportNetworks(staged);` produces identical `religions`, `settlement.religionShares`, `polity.stateReligionId`, and `cells.religionId` to `generateWorld({ worldSeed: 2026 })`, AND rail routes near holy centers carry positive `traffic.pilgrimage`.

- [ ] **Step 2: Run integration tests to confirm failure**
  Run: `pnpm --filter @fantasy-maps/generator test -- test/religions.test.ts`
  Expected: FAIL (`generateWorld` still leaves `state.religions` empty and `'Poseidon'` tags).

- [ ] **Step 3: Wire `generateReligions`, proportional institutions, sacred wards, and `computePilgrimageTraffic` into `packages/generator/src/settlement-ontology.ts`, and bump `world.recipe` to v6**
  - In `generateRoutesAndEconomies(state, opts)`: run `generateRoutes(state, opts)`, then `generateReligions(state)`, then `synthesizeSettlementOntologies(state)`.
  - In `synthesizeSettlementOntologies(state)`:
    - Replace lines 361–395 (`'Poseidon'` stub) with `synthesizeReligiousInstitutions(s, state, religionById, features, polity, nextInstId)` implementing the paradigm-matched primary + minority (`>= 15%`, or `mystery >= 8%` in cities `>= 6k`) institution rules and pantheon sphere-matching.
    - Update `sacred` ward creation (lines 632–656) so holy centers (`centerSettlementId` / `holySiteSettlementIds`), `theocracy` capitals, and cities `> 12k` receive a faith-named `sacred` ward anchoring the primary faith's grand temples/monasteries, while minority temples anchor in `marketWard` or `craftWard`.
    - Drive `rawSectors['pilgrimage']` from real holy-site status (`centerSettlementId` → `0.55` or `0.80` for `patron`, `holySiteSettlementIds` → `0.35`, major temple → `0.15`).
    - Call `computePilgrimageTraffic(state)` at the end of `synthesizeSettlementOntologies` (replacing the naive endpoint-max pilgrimage loop, while keeping `r.traffic.military` untouched). Because `rebuildTransportNetworks` calls `synthesizeSettlementOntologies` at the end, Phase 2 rail/airship/teleport routes automatically receive pilgrimage traffic without re-running `generateReligions`!
  - Bump `worldRecipeSliceDef.version` from `5` to `6` in `packages/app/src/lib/persistence/slices/world-recipe.ts` and update any recipe-version unit tests in `packages/app/test/`.

- [ ] **Step 4: Run generator + app tests**
  Run: `pnpm --filter @fantasy-maps/generator build && pnpm --filter @fantasy-maps/generator test -- test/religions.test.ts test/world-generation.test.ts test/engine-independence.test.ts && pnpm --filter @fantasy-maps/app test`
  Expected: PASS.

- [ ] **Step 5: Commit Task 4**
  ```bash
  git add packages/generator/src/settlement-ontology.ts packages/generator/test/religions.test.ts packages/app/src/lib/persistence/slices/world-recipe.ts packages/app/test/
  git commit -m "feat(generator): wire religions into world pipeline, city institutions, and pilgrimage"
  ```

---

### Task 5: Zero-Cold-Load Religions GeoJSON Source, Lazy TilePipeline & Spatial Index (`@fantasy-maps/tiles`)

**Files:**
- Modify: `packages/tiles/src/world-geojson.ts`
- Modify: `packages/tiles/src/tile-pipeline.ts`
- Modify: `packages/tiles/src/spatial-index.ts`
- Create: `packages/tiles/test/religions-tile.test.ts`

**Interfaces:**
- Consumes: `WorldState`, `Religion`, `RELIGION_PALETTE` from `@fantasy-maps/core`.
- Produces:
  - `export function buildReligionGeoJsonSource(state: WorldState): GeoJSON.FeatureCollection` (in `world-geojson.ts`, re-exported from `packages/tiles/src/index.ts`).
  - `TilePipeline.setReligionsSource(collection: GeoJSON.FeatureCollection | null): void`
  - `TilePipeline.compileReligionsTile(coord: TileCoord): { buffer: PolygonGpuBuffers; transferables: ArrayBuffer[] }`
  - `TilePipelineInitOptions.religionsSource?: GeoJSON.FeatureCollection`
  - `HitTestResult.religion: Religion | null` and `HitTestResult.secondaryReligion: { religion: Religion; share: number } | null`

- [ ] **Step 1: Write failing tests in `packages/tiles/test/religions-tile.test.ts`**
  Verify:
  1. **Zero cold-load overhead:** `new TilePipeline(state).getTile({ z: 3, x: 4, y: 2 }).payload.polygons.religions` is `undefined`, and `buildWorldGeoJsonSources(state)` has no `religions` key.
  2. **Lazy compilation:** Calling `const src = buildReligionGeoJsonSource(state); pipeline.setReligionsSource(src);` produces valid triangulated `PolygonGpuBuffers` from both `pipeline.compileReligionsTile(coord)` and subsequent `pipeline.getTile(coord).payload.polygons.religions`, with zero `NaN`/`Infinity`, valid palette indices in `category`/`scalarA`, and `scalarB` in `[0, 0.5]`.
  3. **Spatial index:** `spatialIndex.queryFeaturesAt(s.lon, s.lat, 8)` returns non-null `religion` matching the settlement's top faith (and `secondaryReligion` when runner-up `>= 0.20`), and open-ground land queries resolve `cells.religionId` in `< 1 ms`.

- [ ] **Step 2: Run tiles test to confirm failure**
  Run: `pnpm --filter @fantasy-maps/tiles test -- test/religions-tile.test.ts`
  Expected: FAIL (`buildReligionGeoJsonSource`, `setReligionsSource`, `compileReligionsTile` not defined).

- [ ] **Step 3: Implement `buildReligionGeoJsonSource`, lazy `TilePipeline` methods, and `SpatialIndex` lookups**
  - In `world-geojson.ts`: implement `buildReligionGeoJsonSource(state)` using `buildVoronoiTopology(state)` + `extractSmoothedRegionGraph`. Encode each land cell's composite region key as `(primaryIdx << 12) | (secondaryIdx << 4) | shareBucket` (where `primaryIdx` / `secondaryIdx` are `1..16` palette indices derived from `religion.id` / `colorHex`, and `shareBucket` quantizes `secondaryShare >= 0.20` into 4 clean visual steps: `0`, `0.25`, `0.35`, `0.45` so polygons dissolve into clean regions instead of noisy single-cell shards!). Emit `properties: { category: primaryIdx, scalarA: secondaryIdx, scalarB: quantizedShare }`.
  - In `tile-pipeline.ts`: store optional `private religionsVtIndex: ReturnType<typeof geojsonvt> | null = null`. Populate only via `options?.religionsSource` or `setReligionsSource(collection)`. Implement `compileReligionsTile(coord)` and conditionally include `polygons.religions` in `getTile` ONLY when `this.religionsVtIndex !== null`.
  - In `spatial-index.ts`: build `religionById = new Map<number, Religion>()` in constructor, resolve `religion` & `secondaryReligion` from `bestSettlement.religionShares` (or `cells.religionId[cellId]` / `cells.secondaryReligionId[cellId]` / `cells.secondaryReligionShare[cellId]` for open ground).

- [ ] **Step 4: Build tiles and run tiles tests**
  Run: `pnpm --filter @fantasy-maps/tiles build && pnpm --filter @fantasy-maps/tiles test`
  Expected: PASS.

- [ ] **Step 5: Commit Task 5**
  ```bash
  git add packages/tiles/src/world-geojson.ts packages/tiles/src/tile-pipeline.ts packages/tiles/src/spatial-index.ts packages/tiles/src/index.ts packages/tiles/test/religions-tile.test.ts
  git commit -m "feat(tiles): add zero-cold-load lazy religion GeoJSON source, tile compiler, and spatial hit-test"
  ```

---

### Task 6: Multi-Faith Hatched Shader, 4 Themes & In-Place Tile Patching (`@fantasy-maps/renderer`)

**Files:**
- Modify: `packages/renderer/src/default-shaders.ts:221-280`
- Modify: `packages/renderer/src/themes/clean-atlas.ts`
- Modify: `packages/renderer/src/themes/fantasy-parchment.ts`
- Modify: `packages/renderer/src/themes/hypsometric-relief.ts`
- Modify: `packages/renderer/src/themes/biomes-climate.ts`
- Modify: `packages/renderer/src/tile-cache.ts`
- Modify: `packages/renderer/src/map-renderer.ts`
- Test: `packages/renderer/test/camera-cache-shader.test.ts`, `packages/renderer/test/map-renderer.test.ts`

**Interfaces:**
- Consumes: `RELIGION_PALETTE_RGB` from `@fantasy-maps/core`.
- Produces:
  - `u_useReligionPalette` uniform + 16-color `religionColor(float)` + screen-space diagonal hatching in `POLYGON_DEFAULT_FRAGMENT_GLSL`.
  - `'religions'` polygon layer (`visible: false`) in all 4 built-in themes.
  - `TileGpuCache.coords(): TileCoord[]`
  - `MapRenderer.getCachedTileCoords(): TileCoord[]`
  - `MapRenderer.patchTilePolygon(coord: TileCoord, source: string, raw: RawIndexedBuffers): boolean`

- [ ] **Step 1: Write failing tests in `packages/renderer/test/camera-cache-shader.test.ts` and `packages/renderer/test/map-renderer.test.ts`**
  - Verify all 4 built-in themes include a `religions` polygon layer with `visible: false` and `u_useReligionPalette: 1`.
  - Verify `TileGpuCache.coords()` returns cached coordinates.
  - Verify `MapRenderer.patchTilePolygon(coord, 'religions', raw)` attaches/replaces the polygon VBO on an already-cached tile without disposing its `terrainTex` or other layers, updates `rawTileRetention`, and returns `false` for uncached coords.

- [ ] **Step 2: Run renderer tests to confirm failure**
  Run: `pnpm --filter @fantasy-maps/renderer test`
  Expected: FAIL (`religions` layer missing; `patchTilePolygon` / `getCachedTileCoords` not defined).

- [ ] **Step 3: Implement shader palette + hatching, 4 theme layers, and in-place tile patching**
  - In `default-shaders.ts`: add `uniform float u_useReligionPalette;` and `vec3 religionColor(float rawIdx)` matching `RELIGION_PALETTE_RGB` (1-based index `1..16` mapped to `0..15`). When `u_useReligionPalette > 0.5`:
    ```glsl
    vec3 primary = religionColor(v_meta.y);
    if (v_meta.z > 0.5 && v_meta.w >= 0.20) {
      float period = 10.0 * max(u_pixelRatio, 1.0);
      float band = fract((gl_FragCoord.x + gl_FragCoord.y) / period);
      float w = clamp(v_meta.w, 0.20, 0.50);
      rgb = band < w ? religionColor(v_meta.z) : primary;
    } else {
      rgb = primary;
    }
    ```
  - Add the `religions` layer (`visible: false`, `stencilMode: 'test-mask'`, right after `polities`) to all 4 themes.
  - In `tile-cache.ts`: add `coords(): TileCoord[]` returning `[...this.map.values()].map((r) => r.coord)`.
  - In `map-renderer.ts`: implement `getCachedTileCoords()` and `patchTilePolygon(coord, source, raw)` — disposes any previous VAO/VBO/IBO for `source`, uploads only `raw` (or deletes `source` if empty), and updates `this.rawTileRetention.get(key)?.tile.polygons[source]`.

- [ ] **Step 4: Build renderer and run renderer tests**
  Run: `pnpm --filter @fantasy-maps/renderer build && pnpm --filter @fantasy-maps/renderer test`
  Expected: PASS.

- [ ] **Step 5: Commit Task 6**
  ```bash
  git add packages/renderer/src/ packages/renderer/test/
  git commit -m "feat(renderer): add hatched religion shader, theme layers, and in-place tile polygon patching"
  ```

---

### Task 7: Lazy Overlay Streaming, Map Key & Feature Inspector UI (`@fantasy-maps/app`)

**Files:**
- Modify: `packages/app/src/worker/protocol.ts`
- Modify: `packages/app/src/worker/tile.worker.ts`
- Modify: `packages/app/src/worker/world.worker.ts`
- Modify: `packages/app/src/worker/tile-cache-db.ts`
- Modify: `packages/app/src/lib/studioHelpers.ts`
- Modify: `packages/app/src/lib/worldStore.svelte.ts`
- Modify: `packages/app/src/lib/map-legend.ts`
- Modify: `packages/app/src/lib/components/MapKeySample.svelte`
- Modify: `packages/app/src/lib/components/BiomeInfoPopover.svelte`
- Modify: `packages/app/src/lib/components/FeatureInspector.svelte`
- Modify: `packages/app/index.html` (only if a new Material Symbols glyph is added)
- Create: `packages/app/test/religions-ui.test.ts`

**Interfaces:**
- Consumes: `Religion`, `RELIGION_FORMS` from `@fantasy-maps/core`; `buildReligionGeoJsonSource`, `TilePipeline.setReligionsSource`, `TilePipeline.compileReligionsTile` from `@fantasy-maps/tiles`; `MapRenderer.getCachedTileCoords`, `MapRenderer.patchTilePolygon` from `@fantasy-maps/renderer`.
- Produces:
  - `WorldSummary.religions: Religion[]`
  - `WorkerRequest` variant: `{ type: 'enableReligionsOverlay'; epoch: number; coords: TileCoord[] }`
  - `WorkerResponse` variant: `{ type: 'tilePolygonPatch'; epoch: number; coord: TileCoord; source: 'religions'; buffer: PolygonGpuBuffers }`
  - `TileWorkerRequest` variant: `{ type: 'setReligionsSource'; worldGen: number; source: GeoJSON.FeatureCollection }`
  - `'religions'` overlay pill in `CARTOGRAPHIC_OVERLAYS`
  - Religions legend section + hatched swatch sample in `MapKeySample.svelte`
  - Settlement faiths breakdown + Holy Center / Patron's Seat callout + Realm State Religion + Open-ground local faith in `FeatureInspector.svelte`

- [ ] **Step 1: Write failing unit tests in `packages/app/test/religions-ui.test.ts`**
  Verify:
  - `CARTOGRAPHIC_OVERLAYS` includes `'religions'` (`label: 'Religions'`, `layerIds: ['religions']`).
  - `mapLegend(style, tech, religions)` includes a `religions` section with solid + hatched multi-faith key entries and each religion's color swatch, name, and paradigm description.
  - `computeWorldContentFingerprint` changes when `cells.religionId` changes.

- [ ] **Step 2: Run app unit tests to confirm failure**
  Run: `pnpm --filter @fantasy-maps/app test -- test/religions-ui.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement worker lazy overlay streaming, store hookup, Map Key, and FeatureInspector**
  - **Worker protocol & pool:**
    - Add `religions: Religion[]` to `WorldSummary` (and populate in `world.worker.ts` `buildSummary`).
    - In `world.worker.ts`: keep `let religionsOverlayEnabledGen = -1;` and `let cachedReligionsSource: GeoJSON.FeatureCollection | null = null;`. Reset both when a new world is generated/restored.
    - On `enableReligionsOverlay`: if `cachedReligionsSource` isn't built for `worldGeneration`, compute `buildReligionGeoJsonSource(activeState)` once, call `tilePipeline.setReligionsSource(cachedReligionsSource)`, broadcast `{ type: 'setReligionsSource', worldGen: worldGeneration, source: cachedReligionsSource }` to every ready `poolSlot` (and send to newly-ready slots in `ready` handler while `religionsOverlayEnabledGen === worldGeneration`), then for each requested `coord` call `tilePipeline.compileReligionsTile(coord)` and post `{ type: 'tilePolygonPatch', epoch, coord, source: 'religions', buffer }` with transferables!
    - In `deliverTilePayload`: before queueing into `tileCacheDb.queueTileSave`, strip `religions` from the persisted copy so IndexedDB base tiles remain identical and compact when the overlay is off.
    - In `tile-cache-db.ts`: include `cells.religionId[i]!` in `computeWorldContentFingerprint`.
  - **Store (`worldStore.svelte.ts`):**
    - Track `private religionsOverlayRequestedGen = 0;` (reset on new world arrival).
    - Add helper `ensureReligionsOverlayLoaded()`: when `isOverlayChecked(this.activeStyle, 'religions')` is true and `this.summary` exists and `religionsOverlayRequestedGen !== currentWorldCounter`, post `{ type: 'enableReligionsOverlay', epoch: this.tileEpoch, coords: this.renderer.getCachedTileCoords() }`.
    - Call `ensureReligionsOverlayLoaded()` from `toggleOverlay('religions', true)`, `selectBuiltInStyle`, and on `generated` arrival (if persisted style already has `religions` visible!). Also if a tile arrives from IndexedDB cache (`msg.fromCache`) while `religions` is visible and lacks `msg.payload.polygons.religions`, request a patch for that single coord.
    - Handle `tilePolygonPatch`: call `this.renderer?.patchTilePolygon(msg.coord, msg.source, msg.buffer)` and `this.requestRender()`.
  - **UI (`studioHelpers.ts`, `map-legend.ts`, `MapKeySample.svelte`, `BiomeInfoPopover.svelte`, `FeatureInspector.svelte`):**
    - Add `'religions'` to `CARTOGRAPHIC_OVERLAYS`.
    - Add `{ kind: 'swatch-hatch'; color: string; accent: string }` to `LegendSample`, render in `MapKeySample.svelte`, and emit the `religions` section in `mapLegend(style, tech, religions)`.
    - In `FeatureInspector.svelte`:
      - **Realm view:** show `State Religion` chip (with faith color dot + name + paradigm, or *Secular / Pluralist*).
      - **Settlement view:** add a compact `Faiths` section (`data-testid="inspector-religions"`) listing sorted `religionShares` with color swatch, religion name, paradigm badge, and `%`, plus a **Hearth / Holy City / Patron's Seat** callout showing supreme figure & tenets when the settlement is in `r.centerSettlementId` or `r.holySiteSettlementIds`.
      - **Open ground view:** show dominant local faith (and runner-up `%` when mixed) in the context line.
      - Stick to glyphs already in `packages/app/index.html` (or add `auto_awesome` alphabetically and verify).

- [ ] **Step 4: Build entire workspace and run all unit tests + E2E smoke check**
  Run:
  ```bash
  pnpm build
  pnpm --filter @fantasy-maps/core test
  pnpm --filter @fantasy-maps/tiles test
  pnpm --filter @fantasy-maps/renderer test
  pnpm --filter @fantasy-maps/app test
  pnpm --filter @fantasy-maps/generator test -- test/religions.test.ts test/naming.test.ts test/world-generation.test.ts test/engine-independence.test.ts test/cultures-and-burgs.test.ts test/city-synthesis.test.ts
  ```
  Expected: 100% PASS, 0 build errors, `generateReligions` `< 30 ms`.

- [ ] **Step 5: Commit Task 7 & update `TODO.md`**
  ```bash
  git add packages/app/ TODO.md
  git commit -m "feat(app): add zero-cold-load religions map overlay, legend, and inspector telemetry"
  ```

---

## Reviewer Amendments (Applied Before Implementation)

1. **Staged-reveal surface invariance (`religions.ts`):** `buildSettlementGraph(state, false)` MUST read `r.surfaceBeforeRail ?? r.surface` so one-go and staged-reveal worlds see identical pre-rail road surfaces.
2. **Two-pass `computePilgrimageTraffic`:** Pass A routes over Phase 1 surface routes (`land`/`river`/`sea`, using `r.surfaceBeforeRail ?? r.surface`) and writes `r.traffic.pilgrimage` ONLY for unpinned surface routes (preserving `economy-trade.test.ts:762-773` surface-route invariance); Pass B (if transit routes exist) routes over all active routes and writes `r.traffic.pilgrimage` ONLY for unpinned `rail`/`airship`/`teleportation` routes. Run Dijkstra *from* holy sites (`O(R · E log V)`).
3. **Deterministic math:** Use `haversineMeters` from `det-geo.ts` and add `detPow(base, exp)` (`base <= 0 ? 0 : detExp(exp * detLog(base))`) to `det-math.ts`.
4. **`projectReligionsToCells`:** Use flat typed arrays + `MinHeap.popId()` (zero object churn) plus nearest-settlement fallback for uninhabited islands so 100% of dry land cells get `religionId > 0`. Only scan landmass components in `buildSettlementGraph` if a degree-0 settlement exists.
5. **Independent `sacred` and `academic` wards (`settlement-ontology.ts`):** Do not let `isScholarlyHub` suppress `sacredWard`; anchor primary `temple`/`monastery`/`necropolis` in `sacredWard`; handle `state.religions.length === 0` gracefully for standalone `synthesizeSettlementOntologies` callers.
6. **Worker/Store lazy-overlay races closed:**
   - Preserve `cachedReligionsSource` across `adoptCompleteWorld` when Religions is active (pass `{ religionsSource }` into `new TilePipeline`), invalidate on `generate`/`restore`/`rescale`/`recomputeClimate`/`rotate`/`postReplayed`.
   - Patch missing `payload.polygons.religions` inline inside `world.worker.ts` `deliverTilePayload` when `religionsOverlayEnabledGen === worldGeneration`, and pass a shallow `{ ...payload, polygons: withoutReligions(payload.polygons) }` to `tileCacheDb.queueTileSave` without mutating `payload.polygons`.
   - Order `coords` with visible tiles first; patch first batch immediately and yield between remaining cached batches; guard `epoch < this.tileEpoch` and use `scheduleTileRender()` in `worldStore`.
   - Call `ensureReligionsOverlayLoaded()` before `requestRender()` on `generated`, plus from `toggleOverlay`, `toggleLayer`, and `selectBuiltInStyle`; reset tracking on `generated`, `finishShownWorld`, and `handleWorkerCrash`.
7. **Renderer details:** Use `tileCache.peek(coord)` + `if (this.contextLost)` guard + optional chaining on `rawTileRetention` in `patchTilePolygon`; interpolate `RELIGION_PALETTE_RGB` into GLSL; anti-alias diagonal hatch with `smoothstep` and guard `abs(v_meta.z - v_meta.y) > 0.5`; place `religions` layer after `polities` and before `terrain`.
8. **App guardrails:** `mapLegend(style, tech, religions = [])` keeps 3rd arg optional; update `packages/app/test/world-recipe.test.ts` for v6; keep all `.svelte` CSS in `rem` (`css-units.test.ts`); keep `packages/app/index.html` icon subset synced with `scripts/icon-names.mjs` (`icon-names.test.ts`); render open-ground local faith on its own compact line in `.ground`.
