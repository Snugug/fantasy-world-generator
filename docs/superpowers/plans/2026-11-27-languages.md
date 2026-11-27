# First-Class Languages, Sociolinguistic Roles & Zero-Cold-Load Overlay Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add first-class `Language` entities (languages, regional/cultural dialects, and classical liturgical parent tongues), sociolinguistic roles on `Culture`, `Polity` (official languages + co-official religions), and `Religion` (*lingua sacra*), per-settlement `languageShares` on Phase 1 routes, cell CSR projections, a zero-cold-load hatched **Languages** map overlay, and full Inspector/Map Key telemetry.

**Architecture:** Two-phase deterministic language generation (`seedLanguages` in Stage 4 right after `generateCultures`; `generateLanguagesSpread` in Stage 5 right after `generateReligions` reusing the Phase 1 pre-industrial settlement graph and Dial 4-bucket cell projection). Rendering generalizes the 64-bit 16-slot quantized hatched polygon overlay builder (`buildShareOverlayGeoJsonSource`) and WebGL2 fragment shader (`u_useLanguagePalette`) so cold loads pay 0 ms while the Languages layer is hidden, and tiles patch lazily on first toggle via `tilePolygonPatch`.

**Tech Stack:** TypeScript (strict), Vitest (`pnpm test -- <path>`), WebGL2 / GLSL ES 300, GeoJSON-VT + Earcut, Svelte 5 runes, Vite Web Workers, IndexedDB persistence.

**Spec:** [docs/superpowers/specs/2026-11-27-languages-design.md](file:///home/snugug/Development/fantasy-maps/docs/superpowers/specs/2026-11-27-languages-design.md)

## Global Constraints

- **Determinism:** All math in `packages/generator/src/languages.ts`, `packages/generator/src/settlement-graph.ts`, and `packages/generator/src/religions.ts` MUST use `./det-math.js` / `./det-geo.js` (`haversineMeters`, polynomial `cosLat` — never `Math.cos` or `@fantasy-maps/core`'s `haversineMeters`) and scoped PRNGs (`stage:languages:seed`, `stage:languages:spread`) so Chrome and Node produce bit-identical worlds.
- **Phase 1 invariance:** Spoken `Settlement.languageShares` and `WorldCells.languageId` MUST read only Phase 1 pre-industrial routes (`land`, `river`, `sea` using `surfaceBeforeRail ?? surface`) and MUST remain invariant to `transportTech` (`rail`, `airship`, `teleportation`) toggles.
- **Zero cold-load overhead:** `buildLanguageGeoJsonSource` MUST NOT be invoked by `buildWorldGeoJsonSources`; the `languages` layer starts `visible: false` in all 4 themes and compiles lazily on first toggle.
- **Naming rule:** Keep Earth-coded labels strictly on `Namebase.name` (sound presets); generated in-world `Language.name` values MUST come from Markov stems + glottonym/dialect rules, never Earth nationality labels.
- **Backward compatibility:** `Polity.stateReligionId` MUST always stay strictly synced to `Polity.officialReligionIds[0] ?? null`. `Culture.namebaseId` MUST stay synced to its primary language's `namebaseId`.
- **Pinning:** Pinned `Language`, `Polity`, `Religion`, `Settlement` records, languages referenced by pinned `Culture` records, and `PIN_LANGUAGE` cells MUST be preserved intact under `seedLanguages` / `recomputeLanguages`.
- **Recipe version:** Bump `world.recipe` slice version from `6` to `7`.
- **Test runner:** Subpackages have no `"test"` script; ALWAYS run targeted Vitest via root `pnpm test -- packages/<pkg>/test/<file>.test.ts` (never `pnpm --filter ... test`).
- **Worktree isolation:** Implement in an isolated git worktree (`.worktrees/languages`, branch `feat/languages`) off `main` (`9c47368`); verify `node_modules` / `pnpm install --offline` if needed.

---

## File Structure

| Package | Action | File | Responsibility |
| :--- | :--- | :--- | :--- |
| `@fantasy-maps/core` | Modify | `packages/core/src/ontology.ts` | `LANGUAGE_KINDS`, `LANGUAGE_STATUSES`, `LANGUAGE_PALETTE`, `LANGUAGE_PALETTE_RGB`, `Language`, extensions on `Culture`, `Polity`, `Religion`, `Settlement` |
| `@fantasy-maps/core` | Modify | `packages/core/src/world-state.ts` | `PIN_LANGUAGE = 1 << 6`, `WorldCells.languageId` + CSR `languageShare*`, `WorldState.languages`, `createEmptyWorldCells`, `createEmptyWorldState`, `validateSettlementInvariants` |
| `@fantasy-maps/core` | Modify | `packages/core/test/world-state.test.ts` | Unit tests for `Language` schema, `PIN_LANGUAGE`, `languageShares` invariant |
| `@fantasy-maps/generator` | Modify | `packages/generator/src/naming.ts` | `generateLanguageName(base, rng, usedNames, options?)` |
| `@fantasy-maps/generator` | Create | `packages/generator/src/settlement-graph.ts` | Shared Phase 1 `buildSettlementGraph`, `isSurfaceRoute`, `GraphEdge`, `SettlementGraph` |
| `@fantasy-maps/generator` | Create | `packages/generator/src/languages.ts` | `seedLanguages`, `generateLanguagesSpread`, `projectLanguagesToCells`, `recomputeLanguages`, `resolveCultureLanguageNamebase` |
| `@fantasy-maps/generator` | Modify | `packages/generator/src/cultures.ts` | Call `seedLanguages(state)` at end of `generateCultures`; initialize `primaryLanguageId: 0` |
| `@fantasy-maps/generator` | Modify | `packages/generator/src/polities.ts` | Resolve namebase via `Language -> Namebase`; initialize `officialLanguageIds: []`, `officialReligionIds: []`, `languageShares: {}` |
| `@fantasy-maps/generator` | Modify | `packages/generator/src/topology.ts` | Strict-type alignment (`languages: []` on `WorldState` literal at line 1870) |
| `@fantasy-maps/generator` | Modify | `packages/generator/src/religions.ts` | Import `buildSettlementGraph` from `settlement-graph.ts`; populate/honor `Polity.officialReligionIds` with Pass 2 re-spread; resolve namebase via `Language -> Namebase` |
| `@fantasy-maps/generator` | Modify | `packages/generator/src/settlement-ontology.ts` | Call `generateLanguagesSpread(state)` right after `generateReligions(state)` |
| `@fantasy-maps/generator` | Modify | `packages/generator/src/index.ts` | Initialize `languages: []` on `WorldState`; re-export `./languages.js` |
| `@fantasy-maps/generator` | Create | `packages/generator/test/languages.test.ts` | End-to-end generator tests for languages, dialects, official/liturgical roles, spread, Phase 1 invariance, pinning |
| `@fantasy-maps/tiles` | Modify | `packages/tiles/src/world-geojson.ts` | Shared `buildShareOverlayGeoJsonSource` + `buildLanguageGeoJsonSource` (lazy) |
| `@fantasy-maps/tiles` | Modify | `packages/tiles/src/tile-pipeline.ts` | `languagesSource`, `setLanguagesSource`, `compileLanguagesTile`, conditional `polygons['languages']` |
| `@fantasy-maps/tiles` | Modify | `packages/tiles/src/spatial-index.ts` | `HitTestResult.languages` resolution in `SpatialQueryEngine.queryFeaturesAt` for settlements and open ground |
| `@fantasy-maps/tiles` | Create | `packages/tiles/test/languages-tile.test.ts` | Zero cold load, 64-bit share packing, `compileLanguagesTile`, `SpatialQueryEngine.queryFeaturesAt` |
| `@fantasy-maps/renderer` | Modify | `packages/renderer/src/default-shaders.ts` | `LANGUAGE_COLOR_GLSL` + `u_useLanguagePalette` in `POLYGON_DEFAULT_FRAGMENT_GLSL` |
| `@fantasy-maps/renderer` | Modify | `packages/renderer/src/themes/{clean-atlas,fantasy-parchment,hypsometric-relief,biomes-climate}.ts` | Add `languages` polygon layer (`visible: false`) |
| `@fantasy-maps/renderer` | Modify | `packages/renderer/test/map-renderer.test.ts` | Test `patchTilePolygon(coord, 'languages', buf)` and theme layer defaults |
| `@fantasy-maps/app` | Modify | `packages/app/src/worker/protocol.ts` | `WorldSummary.{languages, namebaseNames}`, `enableLanguagesOverlay`, `tilePolygonPatch.source` union |
| `@fantasy-maps/app` | Modify | `packages/app/src/worker/world.worker.ts`, `tile.worker.ts`, `tile-cache-db.ts` | Lazy `languagesOverlayActive`, `cachedLanguagesSource` (preserved ONLY in `adoptCompleteWorld`), generalized overlay stripping in IDB cache, pool broadcast, fingerprint hashing |
| `@fantasy-maps/app` | Modify | `packages/app/src/lib/persistence/slices/world-recipe.ts` | Bump `world.recipe` version `6 -> 7` |
| `@fantasy-maps/app` | Modify | `packages/app/src/lib/studioHelpers.ts` & `worldStore.svelte.ts` | `'languages'` in `CartographicOverlayId` / `CARTOGRAPHIC_OVERLAYS` + `ensureLanguagesOverlayLoaded()` |
| `@fantasy-maps/app` | Modify | `packages/app/src/lib/map-legend.ts` & `BiomeInfoPopover.svelte` | Languages legend section (matching Religions convention: shown when `languages.length > 0`) |
| `@fantasy-maps/app` | Modify | `packages/app/src/lib/components/FeatureInspector.svelte` | Realm official/de facto languages & co-official religions; Settlement spoken languages & liturgical language; Open-ground languages |
| `@fantasy-maps/app` | Create | `packages/app/test/languages-ui.test.ts` | UI/store/legend/inspector tests for Languages |

---

### Task 1: Core Language Schema, Palette, Cell CSR Arrays & Invariants (`@fantasy-maps/core`)

**Files:**
- Modify: `packages/core/src/ontology.ts:55-205,870-895`
- Modify: `packages/core/src/world-state.ts:19-26,336-380,522-600`
- Modify: `packages/generator/src/index.ts:98-112` (`languages: []`)
- Modify: `packages/generator/src/topology.ts:1870-1883` (`languages: []`)
- Modify: `packages/generator/src/cultures.ts:998-1009` (`primaryLanguageId: 0`)
- Modify: `packages/generator/src/polities.ts:460-476,895-915` (`officialLanguageIds: []`, `officialReligionIds: []`, `languageShares: {}`)
- Modify (test fixtures): `packages/generator/test/city-synthesis.test.ts`, `climate-hydrology-biomes.test.ts`, `cultures-and-burgs.test.ts`, `economy-trade.test.ts`, `mesh-and-topology.test.ts`, `religions.test.ts`, `world-generation.test.ts`, `packages/app/test/religions-ui.test.ts`
- Test: `packages/core/test/world-state.test.ts`

**Interfaces:**
- Consumes: Existing `Culture`, `Polity`, `Religion`, `Settlement`, `WorldCells`, `WorldState` in `@fantasy-maps/core`.
- Produces:
  - `LANGUAGE_KINDS`, `LanguageKind`, `LANGUAGE_STATUSES`, `LanguageStatus`, `LANGUAGE_PALETTE`, `LANGUAGE_PALETTE_RGB`, `Language`
  - `Culture.primaryLanguageId: number`, `Culture.secondaryLanguageIds?: number[]`
  - `Polity.officialLanguageIds: number[]`, `Polity.officialReligionIds: number[]`
  - `Religion.liturgicalLanguageId?: number`
  - `Settlement.languageShares: Record<number, number>`
  - `PIN_LANGUAGE = 1 << 6`
  - `WorldCells.{languageId, languageShareOffsets, languageShareIds, languageShareWeights}`
  - `WorldState.languages: Language[]`
  - `validateSettlementInvariants(settlement, { requireReligionShares?, requireLanguageShares? })`

- [ ] **Step 1: Write failing tests in `packages/core/test/world-state.test.ts`**

Import `createEmptyWorldState`, `LANGUAGE_PALETTE`, `LANGUAGE_PALETTE_RGB`, `PIN_LANGUAGE`, `type MeshGraph`, add a small local `makeTinyMesh(cellCount: number): MeshGraph` helper, add `languageShares: { 1: 1.0 }` to `validCity`, and test:
- `PIN_LANGUAGE` distinct from `PIN_ELEVATION..PIN_RELIGION` and `LANGUAGE_PALETTE` / `LANGUAGE_PALETTE_RGB` have length 16 in `[0, 1]`.
- `createEmptyWorldState` initializes `languages: []` and `cells.languageId`, `languageShareOffsets`, `languageShareIds`, `languageShareWeights`.
- `validateSettlementInvariants` validates `languageShares` sum (`1.0`), rejects negative shares, and rejects empty shares when `{ requireLanguageShares: true }`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- packages/core/test/world-state.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement core schema updates and align all constructors & fixtures**

Implement `Language`, `LANGUAGE_KINDS`, `LANGUAGE_STATUSES`, `LANGUAGE_PALETTE`, `LANGUAGE_PALETTE_RGB`, entity field extensions, `PIN_LANGUAGE`, `WorldCells` language CSR arrays, `WorldState.languages`, and `validateSettlementInvariants` updates; align `packages/generator/src/{index,topology,cultures,polities}.ts` and the 8 test fixture files.

- [ ] **Step 4: Build all packages and run core tests**

Run: `pnpm build && pnpm test -- packages/core/test/world-state.test.ts`
Expected: Build green across all 5 packages and `world-state.test.ts` PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core packages/generator packages/app/test/religions-ui.test.ts
git commit -m "feat(core): add Language entity, sociolinguistic fields, PIN_LANGUAGE, and cell CSR arrays"
```

---

### Task 2: In-World Language Naming, Shared Phase 1 Graph & Polity Official Religions (`@fantasy-maps/generator`)

**Files:**
- Modify: `packages/generator/src/naming.ts`
- Create: `packages/generator/src/settlement-graph.ts`
- Modify: `packages/generator/src/religions.ts`
- Test: `packages/generator/test/naming.test.ts`, `packages/generator/test/religions.test.ts`

**Interfaces:**
- Consumes: `Namebase`, `CultureType`, `LanguageKind`, `LanguageStatus`, `Polity`, `WorldState` from `@fantasy-maps/core`.
- Produces:
  - `generateLanguageName(base: Namebase, rng: Prng, usedNames: Set<string>, options?: { kind?: LanguageKind; status?: LanguageStatus; parentName?: string; cultureType?: CultureType }): string` in `packages/generator/src/naming.ts`
  - `GraphEdge`, `SettlementGraph`, `isSurfaceRoute(r: Route): boolean`, `buildSettlementGraph(state: WorldState, includeTransit: boolean): SettlementGraph` in `packages/generator/src/settlement-graph.ts`
  - `assignStateReligions` + `assignCoOfficialReligions` populating `Polity.officialReligionIds` (synced with `stateReligionId`) and triggering a Pass 2 `computeRawInfluences` + `normalizeSettlementShares(..., true)` re-spread whenever any polity's `officialReligionIds` changes so `0.5×` co-official sponsorship takes effect in both `generateReligions` and `recomputeReligions`.

- [ ] **Step 1: Write failing tests in `packages/generator/test/naming.test.ts` and `packages/generator/test/religions.test.ts`**

Test `generateLanguageName` determinism, distinct root/classical/dialect forms, and zero Earth nationality leaks; test `Polity.officialReligionIds` sync with `stateReligionId`, co-official adoption with real `0.5×` spread boost on a pluralist confederation, and pinned `officialReligionIds` preservation across `recomputeReligions`.

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm test -- packages/generator/test/naming.test.ts packages/generator/test/religions.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `generateLanguageName`, extract `settlement-graph.ts`, and wire `officialReligionIds` with Pass 2 re-spread in `religions.ts`**

In `packages/generator/src/religions.ts`:
- Move `GraphEdge`, `SettlementGraph`, `isSurfaceRoute`, `surfaceCostPerKm`, `buildSettlementGraph` into `packages/generator/src/settlement-graph.ts` (using `./det-geo.js` and `./det-math.js`) and import them in `religions.ts`.
- In `assignStateReligions`: sanitize/sync `p.officialReligionIds` and `p.stateReligionId`.
- Add `assignCoOfficialReligions(state, religions): boolean` (returns `true` if any polity's `officialReligionIds` changed).
- Inside `runSpreadAndFinalize`:
  1. Run Pass 1 `computeRawInfluences` -> `normalizeSettlementShares(..., false)` (to get shares for emergence + co-official check).
  2. Call `const coOfficialChanged = assignCoOfficialReligions(state, religions);`.
  3. If `allowEmergence`, run `spawnEmergentReligions(...)`.
  4. If `spawned || coOfficialChanged`, run Pass 2 `computeRawInfluences` -> `normalizeSettlementShares(..., true)` so co-official religions actually receive their `0.5×` sponsorship bonus; else finalize Pass 1 shares onto `settlements`.
- In `computeRawInfluences`: inspect `pol.officialReligionIds` (`1.0×` `stateHierarchyBonus` for index `0`, `0.5×` for index `> 0`; fallback to `pol.stateReligionId` if `officialReligionIds` is empty in legacy test inputs).

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm test -- packages/generator/test/naming.test.ts packages/generator/test/religions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/generator/src/naming.ts packages/generator/src/settlement-graph.ts packages/generator/src/religions.ts packages/generator/test/naming.test.ts packages/generator/test/religions.test.ts
git commit -m "feat(generator): add language naming, shared settlement graph, and Polity.officialReligionIds"
```

---

### Task 3: Two-Phase Language Generator (`seedLanguages`, `generateLanguagesSpread`, `recomputeLanguages`) (`@fantasy-maps/generator`)

**Files:**
- Create: `packages/generator/src/languages.ts`
- Modify: `packages/generator/src/cultures.ts:1095-1167` (call `seedLanguages(state)` at end of `generateCultures`)
- Modify: `packages/generator/src/polities.ts:335-352` (resolve Namebase through `resolveCultureLanguageNamebase`)
- Modify: `packages/generator/src/religions.ts:216-232` (resolve Namebase through `resolveCultureLanguageNamebase`)
- Modify: `packages/generator/src/settlement-ontology.ts:908-913` (call `generateLanguagesSpread(state)` right after `generateReligions(state)`)
- Modify: `packages/generator/src/index.ts:38-48` (export `./languages.js`)
- Test: `packages/generator/test/languages.test.ts`, `packages/generator/test/engine-independence.test.ts`

**Interfaces:**
- Consumes: `Language`, `LANGUAGE_PALETTE`, `PIN_LANGUAGE`, `WorldState` from `@fantasy-maps/core`; `buildSettlementGraph` from `./settlement-graph.js`; `generateLanguageName` from `./naming.js`; `detExp` from `./det-math.js`; `haversineMeters` from `./det-geo.js`.
- Produces:
  - `resolveCultureLanguageNamebase(state: WorldState, cultureId: number): Namebase`
  - `seedLanguages(state: WorldState): void`
  - `generateLanguagesSpread(state: WorldState): void`
  - `projectLanguagesToCells(state: WorldState): void`
  - `recomputeLanguages(state: WorldState): void`

- [ ] **Step 1: Write comprehensive failing tests in `packages/generator/test/languages.test.ts`**

Cover all Spec §2, §4, and §7.2 assertions:
- Byte-exact determinism on repeated generation.
- Acyclic `parentLanguageId` trees; valid dialects; every culture's `primaryLanguageId` exists and matches `culture.namebaseId`; zero Earth namebase strings in `Language.name`.
- Living-only `settlement.languageShares` summing to `1.0` and 100% dry-land `cells.languageId > 0` coverage.
- Monolingual / bilingual / *de facto* polity official language mix across worlds; `officialReligionIds[0] ?? null === stateReligionId`.
- Liturgical languages assigned to every religion (preferring classical parent tongues when available).
- Multilingual ports/border towns exist where trade/border contact crosses languages.
- Phase 1 invariance: toggling `transportTech` leaves `settlement.languageShares` and `cells.languageId` identical.
- Pinning & `recomputeLanguages`: pinned languages, languages referenced by pinned cultures, pinned polities/religions/settlements, and `PIN_LANGUAGE` cells survive intact; `recomputeLanguages` falls back cleanly when `state.languages` is empty.

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm test -- packages/generator/test/languages.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `packages/generator/src/languages.ts` and wire pipeline hooks**

Key implementation details:
- Use ONLY `./det-math.js` (`detExp`), `./det-geo.js` (`haversineMeters`), and polynomial `cosLat` (`1 - x^2/2 + x^4/24`, matching `religions.ts:1571-1573`) — zero native `Math.cos`/`Math.exp` or `@fantasy-maps/core` `haversineMeters`.
- In `seedLanguages(state)`: retain all `l.pinned` languages AND any language referenced by a `pinned` culture (`primaryLanguageId` / `secondaryLanguageIds`) so pinned cultures never lose their language link.
- In `assignLiturgicalLanguages(state)` (runs BEFORE `assignOfficialLanguages`): walk `parentLanguageId` (max depth 8) for classical `'liturgical' | 'extinct'` ancestors for organized forms (`sovereign`, `pantheon`, `discipline`, `veneration`, `communion`), local living tongue for `animism` / `mystery`.
- In `assignOfficialLanguages(state, rng)`: support *de facto* (`[]`), monolingual (`[top]`), bilingual/multilingual (`>= 20%` or `>= 12%` in `confederation`/`republic`; 3rd `>= 15%` in `confederation`), and classical co-official liturgical tongue in `theocracy`/`magocracy` (`45%`).
- In `computeSpokenLanguageShares(state, graph)`: detect harbor/port edges via `edge.medium === 'sea' || edge.medium === 'river'` OR settlement adjacent ocean cells (`waterbodyId === 0`), since `generateLanguagesSpread` runs before `synthesizeSettlementOntologies` sets `terrainFeatures`. Apply `1.35×` multiplier on maritime/river and cross-polity border edges. Prune `< 0.04` and normalize to 4 decimals summing strictly to `1.0`.
- In `projectLanguagesToCells(state)`: 4-bucket Dial Dijkstra CSR projection + uninhabited-island nearest-settlement fallback respecting `PIN_LANGUAGE`.
- Wire `seedLanguages(state)` at end of `generateCultures`, `resolveCultureLanguageNamebase` in `polities.ts` and `religions.ts`, `generateLanguagesSpread(state)` in `settlement-ontology.ts` right after `generateReligions(state)`, and `export * from './languages.js'` in `index.ts`.

- [ ] **Step 4: Run generator tests including `engine-independence.test.ts`**

Run: `pnpm build && pnpm test -- packages/generator/test/languages.test.ts packages/generator/test/religions.test.ts packages/generator/test/cultures-and-burgs.test.ts packages/generator/test/engine-independence.test.ts packages/generator/test/world-generation.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/generator
git commit -m "feat(generator): add two-phase language seeding, spread, official/liturgical roles, and cell projection"
```

---

### Task 4: Generalized Zero-Cold-Load Hatched Overlay & Spatial Hit-Testing (`@fantasy-maps/tiles`)

**Files:**
- Modify: `packages/tiles/src/world-geojson.ts:1825-1959`
- Modify: `packages/tiles/src/tile-pipeline.ts:25-185`
- Modify: `packages/tiles/src/spatial-index.ts:1-65,625-705`
- Modify: `packages/tiles/src/index.ts` (re-export `buildLanguageGeoJsonSource`)
- Test: `packages/tiles/test/languages-tile.test.ts`

**Interfaces:**
- Consumes: `LANGUAGE_PALETTE`, `Language`, `WorldState` from `@fantasy-maps/core`.
- Produces:
  - `buildLanguageGeoJsonSource(state: WorldState): GeoJSON.FeatureCollection`
  - `TilePipelineInitOptions.languagesSource?: GeoJSON.FeatureCollection | null`
  - `TilePipeline.setLanguagesSource(collection: GeoJSON.FeatureCollection | null): void`
  - `TilePipeline.compileLanguagesTile(coord: TileCoord): { buffer: PolygonGpuBuffers; transferables: ArrayBuffer[] }`
  - `HitTestResult.languages: Array<{ language: Language; share: number }>` returned by `SpatialQueryEngine.queryFeaturesAt(lon, lat, zoom)`

- [ ] **Step 1: Write failing tests in `packages/tiles/test/languages-tile.test.ts`**

Use `SpatialQueryEngine` + `.queryFeaturesAt(lon, lat, zoom)` and derive the center tile coordinate dynamically from `world.meta.bounds` (matching `religions-tile.test.ts:34-41, 65-84`). Assert:
- `buildWorldGeoJsonSources(world)` does NOT contain `'languages'`.
- `buildLanguageGeoJsonSource(world)` produces non-empty features with valid packed 64-bit weights.
- `TilePipeline.getTile(centerCoord).payload.polygons['languages']` is `undefined` before `setLanguagesSource` and populated with `indices.length > 0` after `setLanguagesSource` / `compileLanguagesTile`.
- `SpatialQueryEngine.queryFeaturesAt` returns sorted `languages` summing to ~`1.0` on settlements, non-empty on dry land, and `[]` on out-of-bounds / ocean hits.

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm test -- packages/tiles/test/languages-tile.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement shared `buildShareOverlayGeoJsonSource`, `TilePipeline` language methods, and `SpatialQueryEngine.queryFeaturesAt` languages**

- Refactor `buildReligionGeoJsonSource` in `packages/tiles/src/world-geojson.ts` to delegate to shared `buildShareOverlayGeoJsonSource` and export `buildLanguageGeoJsonSource`.
- Add `languagesSource` / `setLanguagesSource` / `compileLanguagesTile` / conditional `polygons['languages']` in `packages/tiles/src/tile-pipeline.ts`.
- Add `languageById` map and `languages` resolution in `SpatialQueryEngine.queryFeaturesAt` (`packages/tiles/src/spatial-index.ts`), including OOB empty array `languages: []`.

- [ ] **Step 4: Run tiles tests**

Run: `pnpm build && pnpm test -- packages/tiles/test/languages-tile.test.ts packages/tiles/test/religions-tile.test.ts packages/tiles/test/symbols-and-hit-test.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/tiles
git commit -m "feat(tiles): add lazy buildLanguageGeoJsonSource, TilePipeline support, and SpatialQueryEngine languages"
```

---

### Task 5: WebGL2 Hatched Language Shader & Theme Layer Integration (`@fantasy-maps/renderer`)

**Files:**
- Modify: `packages/renderer/src/default-shaders.ts:1-15,215-347`
- Modify: `packages/renderer/src/themes/clean-atlas.ts`
- Modify: `packages/renderer/src/themes/fantasy-parchment.ts`
- Modify: `packages/renderer/src/themes/hypsometric-relief.ts`
- Modify: `packages/renderer/src/themes/biomes-climate.ts`
- Test: `packages/renderer/test/map-renderer.test.ts`

**Interfaces:**
- Consumes: `LANGUAGE_PALETTE_RGB` from `@fantasy-maps/core`; existing `POLYGON_DEFAULT_FRAGMENT_GLSL` and `MapRenderer.patchTilePolygon`.
- Produces:
  - `u_useLanguagePalette` uniform + `languageColor(float rawIdx)` in `POLYGON_DEFAULT_FRAGMENT_GLSL`
  - `languages` layer (`visible: false`, `stencilMode: 'test-mask'`, `u_useLanguagePalette: 1`) in all 4 built-in themes.

- [ ] **Step 1: Write failing tests in `packages/renderer/test/map-renderer.test.ts`**

Test that all 4 themes define a `languages` polygon layer right after `religions` with `visible: false` and `uniforms.u_useLanguagePalette === 1`, and that `MapRenderer.patchTilePolygon(coord, 'languages', raw)` attaches `'languages'` in place and returns `true`.

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm test -- packages/renderer/test/map-renderer.test.ts`
Expected: FAIL.

- [ ] **Step 3: Update `POLYGON_DEFAULT_FRAGMENT_GLSL` and all 4 themes**

- In `packages/renderer/src/default-shaders.ts`: import `LANGUAGE_PALETTE_RGB`, emit `LANGUAGE_COLOR_GLSL`, add `languageColor(float rawIdx)` + `uniform float u_useLanguagePalette;`, and generalize the hatched multi-share branch in `POLYGON_DEFAULT_FRAGMENT_GLSL` for `u_useReligionPalette > 0.5 || u_useLanguagePalette > 0.5`.
- Add the `languages` layer immediately after `religions` in `clean-atlas.ts`, `fantasy-parchment.ts`, `hypsometric-relief.ts`, and `biomes-climate.ts`.

- [ ] **Step 4: Build & run renderer tests**

Run: `pnpm build && pnpm test -- packages/renderer/test/map-renderer.test.ts packages/renderer/test/camera-cache-shader.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/renderer
git commit -m "feat(renderer): add hatched language shader palette and languages overlay layer to all themes"
```

---

### Task 6: Worker Protocol, Lazy Overlay Patching, Cache Fingerprinting & Recipe v7 (`@fantasy-maps/app`)

**Files:**
- Modify: `packages/app/src/worker/protocol.ts`
- Modify: `packages/app/src/worker/world.worker.ts`
- Modify: `packages/app/src/worker/tile.worker.ts`
- Modify: `packages/app/src/worker/tile-cache-db.ts`
- Modify: `packages/app/src/lib/persistence/slices/world-recipe.ts`
- Test: `packages/app/test/world-recipe.test.ts`, `packages/app/test/tile-cache-and-scheduler.test.ts`

**Interfaces:**
- Consumes: `Language` from `@fantasy-maps/core`; `buildLanguageGeoJsonSource` and `TilePipeline.{setLanguagesSource, compileLanguagesTile}` from `@fantasy-maps/tiles`.
- Produces:
  - `WorldSummary.languages: Language[]` and `WorldSummary.namebaseNames: Record<string, string>`
  - `WorkerRequest` variant `{ type: 'enableLanguagesOverlay'; epoch: number; coords: TileCoord[] }`
  - `WorkerResponse` `tilePolygonPatch.source: 'religions' | 'languages'`
  - `world.recipe` slice version `7`

- [ ] **Step 1: Write failing test in `packages/app/test/world-recipe.test.ts`**

Expect `worldRecipeSliceDef.version === 7` and verify v6 recipes migrate to `undefined`.

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm test -- packages/app/test/world-recipe.test.ts`
Expected: FAIL.

- [ ] **Step 3: Wire protocol, `world.worker.ts`, `tile.worker.ts`, `tile-cache-db.ts`, and `world-recipe.ts`**

- `protocol.ts`: add `languages: Language[]` and `namebaseNames: Record<string, string>` to `WorldSummary`; add `enableLanguagesOverlay` to `WorkerRequest`; widen `tilePolygonPatch.source` to `'religions' | 'languages'`.
- `tile.worker.ts`: add `languagesSource?: GeoJSON.FeatureCollection | null` to `initWorld` and `setLanguagesSource` message handling.
- `world.worker.ts`:
  - Generalize `withoutReligionsPolygon` → `withoutLazyOverlayPolygons` stripping both `'religions'` and `'languages'` before IDB tile cache save.
  - Mirror `languagesOverlayActive`, `languagesOverlayEnabledGen`, `cachedLanguagesSource` across `deliverTilePayload`, `createPoolSlot`, `ensurePoolHydratedForCurrentWorld`, `postReplayed` (clear), `buildWorldSummary` (populate `languages` & `namebaseNames`), `initWorldState` (preserve `cachedLanguagesSource` ONLY when `preserveLanguagesSource` is true, i.e., in `adoptCompleteWorld` — NEVER across `rescale`, `rotate`, or `recomputeClimate`!), and `enableLanguagesOverlay` handler.
- `tile-cache-db.ts`: include `state.languages.length`, `cells.languageId`, `cells.languageShareIds`, and `cells.languageShareWeights` in `computeWorldContentFingerprint`.
- `world-recipe.ts`: bump `version: 7`.

- [ ] **Step 4: Build & run worker/cache/recipe tests**

Run: `pnpm build && pnpm test -- packages/app/test/world-recipe.test.ts packages/app/test/tile-cache-and-scheduler.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/app/src/worker packages/app/src/lib/persistence/slices/world-recipe.ts packages/app/test/world-recipe.test.ts
git commit -m "feat(app): wire lazy languages overlay worker patching, cache fingerprint, and recipe v7"
```

---

### Task 7: Studio UI — Languages Overlay Toggle, Map Key, Feature Inspector & Verification (`@fantasy-maps/app`)

**Files:**
- Modify: `packages/app/src/lib/studioHelpers.ts`
- Modify: `packages/app/src/lib/worldStore.svelte.ts`
- Modify: `packages/app/src/lib/map-legend.ts`
- Modify: `packages/app/src/lib/components/BiomeInfoPopover.svelte`
- Modify: `packages/app/src/lib/components/FeatureInspector.svelte`
- Modify (if needed for `translate` icon): `packages/app/index.html` (check `icon-names.test.ts`)
- Test: `packages/app/test/languages-ui.test.ts`, `packages/app/test/map-legend.test.ts`, `packages/app/test/studio-helpers.test.ts`, `packages/app/test/icon-names.test.ts`

**Interfaces:**
- Consumes: `WorldSummary.{languages, namebaseNames}`, `HitTestResult.languages`, `Polity.{officialLanguageIds, officialReligionIds}`, `Religion.liturgicalLanguageId`, `enableLanguagesOverlay` worker request.
- Produces:
  - `'languages'` in `CartographicOverlayId` / `CARTOGRAPHIC_OVERLAYS` (`overlay-toggle-languages`)
  - `formatLanguageMeta` and `resolveDeFactoPolityLanguage` helpers in `studioHelpers.ts`
  - Languages legend section in `mapLegend` (shown when `languages.length > 0`, matching Religions convention)
  - Inspector displays:
    - Realm: Official Language(s) (`data-testid="inspector-realm-languages"`, `"De facto: <Name>"` fallback) & all Official Religions (`data-testid="inspector-realm-religion"`).
    - Settlement: Spoken Languages proportion bar + list (`data-testid="inspector-languages"`, dialect/parent + sound preset hint) & Liturgical Language on holy-site callouts when distinct from primary spoken language.
    - Open ground: Spoken Languages proportion bar + list (`data-testid="inspector-ground-languages"`).

- [ ] **Step 1: Write failing UI/helper tests in `packages/app/test/languages-ui.test.ts` and `packages/app/test/map-legend.test.ts`**

Test:
1. `CARTOGRAPHIC_OVERLAYS` includes `'languages'` (`overlay-toggle-languages`, `layerIds: ['languages']`), initially unchecked on all 4 themes, toggled cleanly by `applyOverlayVisibility`.
2. `mapLegend(style, tech, religions, languages)` emits a `'languages'` section with `'Multilingual borderland'` hatched sample + living languages (omitted when `languages` is empty).
3. `formatLanguageMeta` formats dialects (`"Dialect of Tirilmic · Medieval Romance"`), standalone living languages (`"Medieval Romance"`), and classical liturgical tongues (`"Classical · Medieval Romance"`).
4. `resolveDeFactoPolityLanguage` picks the population-weighted dominant living language for a polity with `officialLanguageIds: []`.

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm test -- packages/app/test/languages-ui.test.ts packages/app/test/map-legend.test.ts packages/app/test/studio-helpers.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement overlay toggle, store lazy hook, Map Key section, and Feature Inspector UI**

- Update `CartographicOverlayId` & `CARTOGRAPHIC_OVERLAYS` + add `formatLanguageMeta` & `resolveDeFactoPolityLanguage` in `packages/app/src/lib/studioHelpers.ts`.
- Add `languagesOverlayRequestedWorldSeq` & `ensureLanguagesOverlayLoaded()` in `packages/app/src/lib/worldStore.svelte.ts`.
- Extend `mapLegend` in `packages/app/src/lib/map-legend.ts` and pass `store.summary?.languages ?? []` from `BiomeInfoPopover.svelte`.
- Update `FeatureInspector.svelte` for Realm official/de facto languages & co-official religions, Settlement spoken languages & liturgical language callout, and Open-ground spoken languages (ensuring any Material Symbol icon used is included in the font subset verified by `icon-names.test.ts`).

- [ ] **Step 4: Run full build and test verification**

Run: `pnpm build && pnpm test -- packages/core/test packages/tiles/test packages/renderer/test packages/app/test packages/generator/test/languages.test.ts packages/generator/test/religions.test.ts packages/generator/test/naming.test.ts packages/generator/test/cultures-and-burgs.test.ts packages/generator/test/world-generation.test.ts packages/generator/test/engine-independence.test.ts`
Expected: Build green and all tests PASS.

- [ ] **Step 5: Visual browser verification & Commit**

Start Vite dev server in the worktree and inspect via Chrome DevTools MCP:
- Verify cold load has Languages overlay OFF and zero console/page errors.
- Toggle Languages overlay ON -> verify multi-language hatching renders smoothly on land with zero water bleed, and Map Key shows Languages section.
- Inspect a Realm, a multilingual port/capital, a dialect settlement, a holy site with a classical liturgical language, and open ground -> verify Inspector layout, typography, and readability.

```bash
git add packages/app
git commit -m "feat(app): add Languages overlay toggle, Map Key section, and Feature Inspector telemetry"
```
