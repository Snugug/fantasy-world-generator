# First-Class Languages, Sociolinguistic Roles & Zero-Cold-Load Map Overlay Design

**Date:** 2026-11-27  
**Group:** Group 1A (`[SEQUENTIAL — Gate]` before parallel Group 1C Cultures & Architecture and Group 1B Provinces & Municipalities)  
**Extends:** [2026-11-13-webgl-viewport-and-macro-generator-design.md §10.4](file:///home/snugug/Development/fantasy-maps/docs/superpowers/specs/2026-11-13-webgl-viewport-and-macro-generator-design.md#L591-L597), [2026-11-26-religions-design.md](file:///home/snugug/Development/fantasy-maps/docs/superpowers/specs/2026-11-26-religions-design.md)

---

## 1. Goals & Non-Goals

### Goals
1. **First-class `Language` entity decoupled from 1:1 Culture and Country:** Model in-world languages, regional/cultural dialects (`parentLanguageId`), and extinct/classical liturgical parent tongues (`status: 'living' | 'liturgical' | 'extinct'`) backed by the 40 Earth-labeled `Namebase` sound presets (`namebaseId`).
2. **Earth-labeled sound presets vs. in-world language names:** Preserve Earth-labeled `Namebase` names (e.g., *Classical Greek*, *Old Norse*, *Classical Chinese*) so players immediately know how a tongue sounds, while giving every generated `Language` its own Markov-derived in-world name (e.g., *Tirilmic*, *Coastal Tirilmic*, *Classical Tirilmic*).
3. **Sociolinguistic roles across Culture, Polity, and Religion:**
   * **Cultures** carry a `primaryLanguageId` (and optional `secondaryLanguageIds`). Multiple cultures can share a language or speak distinct dialect varieties of a parent language.
   * **Countries (`Polity`)** carry `officialLanguageIds: number[]` supporting a realistic mix of monolingual official, bilingual/multilingual official, and *de facto* only (`[]`), plus `officialReligionIds: number[]` (0 = secular, 1 = single state faith, 2+ = co-official faiths; keeping `stateReligionId` strictly synced to `officialReligionIds[0] ?? null`).
   * **Religions** carry an optional `liturgicalLanguageId` (*lingua sacra*), preferring classical/liturgical parent tongues for organized faiths.
4. **Multi-language settlement compositions & cell projection:** Compute normalized `Settlement.languageShares` (summing strictly to `1.0` across living languages) on Phase 1 pre-industrial routes from local vernacular + official administrative prestige + trade/port/border contact, and project onto `WorldCells` CSR typed arrays respecting `PIN_LANGUAGE`.
5. **Zero cold-load rendering penalty:** Generalize the Religions lazy hatched overlay builder/shader into a shared multi-share overlay path and add an off-by-default **Languages** map overlay compiled lazily on first toggle (`0 ms` cold-load overhead), plus full `FeatureInspector.svelte` and Map Key integration.
6. **Clean gate seam for downstream tracks:** Provide `recomputeLanguages(state)` and complete core schemas so Group 1C (Cultures & Architectural Palimpsest), Group 1B (Provinces & Municipalities), and Group 2 (Entity Property Editing) build cleanly without breaking schema changes.

### Non-Goals
- Interactive Language / Country / Culture / Religion editing dialog UI (deferred to Group 2).
- Overhauling Culture generation, Architectural Spheres, or settlement `cultureShares` (Group 1C, directly downstream of this spec).
- Full linguistic phonology, grammar, or translatable dictionaries (explicitly out of scope per main spec §10.4).
- Modern transit (`rail`, `airship`, `teleportation`) altering everyday spoken `languageShares` (Phase 1 pre-industrial invariance applies).

---

## 2. Core Data Model (`@fantasy-maps/core`)

### 2.1 `Language` Entity & Palette (`packages/core/src/ontology.ts`)

```ts
export const LANGUAGE_KINDS = ['language', 'dialect'] as const;
export type LanguageKind = (typeof LANGUAGE_KINDS)[number];

export const LANGUAGE_STATUSES = ['living', 'liturgical', 'extinct'] as const;
export type LanguageStatus = (typeof LANGUAGE_STATUSES)[number];

/** 16 perceptually distinct cartographic language colors shared across generator, renderer shader, and UI. */
export const LANGUAGE_PALETTE = [
  '#3b7ea1',
  '#c96846',
  '#4e9368',
  '#b98b2f',
  '#7b5db8',
  '#2d9699',
  '#b8557f',
  '#6e8f3d',
  '#9e6b43',
  '#4f62b5',
  '#c25656',
  '#3d8572',
  '#c49a45',
  '#8c5a9c',
  '#557d9e',
  '#7d7a47',
] as const;

export const LANGUAGE_PALETTE_RGB: readonly (readonly [number, number, number])[] =
  LANGUAGE_PALETTE.map((hex) => [
    parseInt(hex.slice(1, 3), 16) / 255,
    parseInt(hex.slice(3, 5), 16) / 255,
    parseInt(hex.slice(5, 7), 16) / 255,
  ]);

export interface Language {
  id: number;
  name: string;
  kind: LanguageKind;
  status: LanguageStatus;
  parentLanguageId?: number;
  namebaseId: string;
  originCultureId?: number;
  colorHex: string;
  pinned: boolean;
}
```

* **Tree invariants:**
  * `parentLanguageId`, when set, references another `Language.id` in `WorldState.languages` with strictly acyclic ancestry (enforced during seeding and validated in tests).
  * A `'dialect'` always carries a valid `parentLanguageId`.
  * A `'liturgical'` or `'extinct'` language may serve as `parentLanguageId` for living daughter languages/dialects and as `Religion.liturgicalLanguageId`, but never appears in everyday spoken `Settlement.languageShares` (unless a world has zero living languages).

### 2.2 Extensions to Existing Entities (`packages/core/src/ontology.ts`)

* **`Culture`:**
  * `primaryLanguageId: number` — ID of the culture's primary language (`0` only before `seedLanguages` runs or in legacy minimal fixtures).
  * `secondaryLanguageIds?: number[]` — optional bilingual/contact tongues carried by the culture.
  * `namebaseId: string` — kept in sync with the primary language's `namebaseId` for backward compatibility.
* **`Polity`:**
  * `officialLanguageIds: number[]` — `[]` = no *de jure* official language (*de facto* spoken only); `[id]` = monolingual official; `[id1, id2, ...]` = bilingual/multilingual official.
  * `officialReligionIds: number[]` — `[]` = secular; `[id]` = single state religion; `[id1, id2, ...]` = co-official religions.
  * `stateReligionId: number | null` — always synced to `officialReligionIds[0] ?? null`.
* **`Religion`:**
  * `liturgicalLanguageId?: number` — *lingua sacra* used in sacred ritual/scripture.
* **`Settlement`:**
  * `languageShares: Record<number, number>` — normalized spoken language composition (`languageId -> share`, strictly summing to `1.0` when `state.languages.length > 0`).

### 2.3 `WorldState`, `WorldCells` & Invariants (`packages/core/src/world-state.ts`)

* Add `export const PIN_LANGUAGE = 1 << 6;`.
* Add `languages: Language[]` on `WorldState` (initialized to `[]` in `createEmptyWorldState`).
* Extend `WorldCells`:
  * `languageId: Uint16Array` — dominant spoken language ID for dry-land cells (`0` for water/unassigned).
  * `languageShareOffsets: Uint32Array` — CSR offsets (length `cellCount + 1`) into `languageShareIds` / `languageShareWeights`.
  * `languageShareIds: Uint16Array` — living language IDs present on each cell.
  * `languageShareWeights: Uint8Array` — quantized `0..255` shares corresponding to `languageShareIds`.
* Extend `validateSettlementInvariants(settlement)`: when `Object.keys(settlement.languageShares).length > 0`, require all values to be finite in `[0, 1]` and sum to `1.0` (±`0.002`).

---

## 3. In-World Language Naming (`packages/generator/src/naming.ts`)

Add `generateLanguageName(base, rng, usedNames, options?)`:
* **Standalone / root living language:** Generate a Markov stem from `base` (using existing `generateMarkovWord` mechanics with `minLength` / `maxLength`), trim conflicting trailing vowels, and append a phonologically harmonized glottonym suffix (`-ic`, `-an`, `-ian`, `-ish`, `-i`, `-ese`, `-u` selected deterministically based on trailing letter and RNG). Never emit Earth nationality strings.
* **Classical / liturgical parent (`status: 'liturgical'`):** Prefix a root language name with `"Classical"`, `"Old"`, or `"High"` (e.g., `"Classical Tirilmic"`, `"Old Vaeloran"`).
* **Dialect / variety (`kind: 'dialect'`):** Given `parentName` and optional `cultureType` / geographic cue:
  * 60% regional/variety qualifier + parent name (mapped from `cultureType`: `naval` → `Coastal`/`Maritime`/`Pelagic`, `highland` → `Highland`/`Upland`, `river` → `River`/`Valley`, `lake` → `Lakeshore`/`Basin`, `nomadic` → `Steppe`/`Plains`, `hunting` → `Forest`/`Woodland`, `generic` → `Low`/`Court`/`Marcher`/`Northern`/`Southern`), e.g., `"Coastal Tirilmic"`.
  * 40% distinct Markov stem from the same `Namebase` (e.g., `"Sildaric"`, whose `parentLanguageId` points to `"Tirilmic"` — modeling distinct named varieties like *Québécois* or *Scots*).
* All generated names are deduplicated against `usedNames` with deterministic fallback suffixes.

---

## 4. Two-Phase Generator Pipeline (`@fantasy-maps/generator`)

All numeric math in `packages/generator/src/languages.ts` uses `det-math.ts` / `det-geo.ts` and scoped PRNGs (`stage:languages:seed`, `stage:languages:spread`) so Chrome and Node produce bit-identical worlds.

### 4.1 Phase A — `seedLanguages(state)` (Stage 4, right after `generateCultures`)

Called at the end of `generateCultures(state)` (before `generateSettlementsAndPolities` names polities, burgs, and rivers):
1. Retain all `pinned` languages already in `state.languages`; reserve their IDs, names, and palette colors.
2. Group unpinned cultures by `namebaseId`:
   * **Single culture with a `namebaseId`:**
     * Assign a standalone living `Language` (`kind: 'language'`, `status: 'living'`).
     * If this culture is a major heartland culture (`expansionism >= 1.15`) and RNG rolls `< 0.45`, create a `'liturgical'` classical parent tongue (`kind: 'language'`, `status: 'liturgical'`) above it (`parentLanguageId`).
   * **Multiple cultures sharing a `namebaseId` (2+):**
     * Always create an ancestral parent `Language`: either `'liturgical'` (`60%` when 2+ cultures share the group, modeling a classical prestige tongue like Latin/Sanskrit/Classical Arabic) or `'living'` (`40%`, anchored on the largest/earliest culture, modeling a living metropolitan standard with regional dialects).
     * For each remaining culture in the group:
       * If adjacent on the mesh and same `cultureType` and RNG `< 0.35`, share the living parent/sibling language directly (two cultures sharing one tongue).
       * Otherwise, create a child variety (`kind: 'dialect'`, `status: 'living'`, `parentLanguageId`) so each distinct geographic/cultural branch has its own named dialect under the shared parent.
   * **Large multi-basin culture split:** If a single living language ends up covering 100% of all cultures on a multi-culture map (edge case on tiny worlds), keep it valid without forcing artificial splits.
3. Assign `culture.primaryLanguageId` for every culture, sync `culture.namebaseId` from the language's `namebaseId`, and optionally attach a border-contact `secondaryLanguageIds` entry (`1` neighbor language) for minority cultures adjacent to a major heartland.
4. Assign palette slots from `LANGUAGE_PALETTE` deterministically (`colorHex`), keeping child dialects distinct from neighboring languages while reserving slot variety across the 16-color palette.
5. Update `polities.ts` and `religions.ts` namebase lookup helper to resolve `Culture -> Language -> Namebase` (falling back gracefully to `culture.namebaseId` if `state.languages` is empty in unit tests).

### 4.2 Phase B — `generateLanguagesSpread(state)` (Stage 5, right after `generateReligions`)

Called inside `generateRoutesAndEconomies(state)` immediately after `generateReligions(state)` (before Phase 2 rail/airship/teleportation):

1. **Country Official Religions (`Polity.officialReligionIds`, wired in `religions.ts`):**
   * Extend `assignStateReligions` so every polity receives `officialReligionIds: number[]`:
     * If `polity.pinned`, preserve `officialReligionIds` (filtering deleted religion IDs) and sync `stateReligionId = officialReligionIds[0] ?? null`.
     * If `stateReligionId === null`, set `officialReligionIds = []`.
     * Otherwise start with `[stateReligionId]`. If the primary faith is not `'exclusive'` and the polity's regime is `confederation`, `republic`, or `oligarchy` (or primary faith is `'syncretic'`/`'pluralist'`), check whether a second non-mystery, non-exclusive faith holds `≥ 25%` of the polity's settlement population; if so, add it as a co-official religion (`[primaryId, secondaryId]`).
     * Sync `polity.stateReligionId = polity.officialReligionIds[0] ?? null`.
   * Inside religious spread (`computeRawInfluences`), grant full state sponsorship bonus to `officialReligionIds[0]` and half sponsorship bonus (`0.5×`) to any additional co-official religion IDs.

2. **Religion Liturgical Languages (`assignLiturgicalLanguages`):**
   * For each religion (skip if `r.pinned && r.liturgicalLanguageId !== undefined` and that language ID exists):
     * Find the founding settlement (`r.centerSettlementId`) and its culture's `primaryLanguageId`.
     * Walk up `parentLanguageId` (bounded to depth 8) looking for an ancestor with `status === 'liturgical'` or `status === 'extinct'`.
     * For organized/doctrinal forms (`sovereign`, `pantheon`, `discipline`, `veneration`, `communion`), adopt the classical ancestor when present; otherwise use the founding living language (or its living parent for `sovereign` if the founding tongue is a local dialect).
     * For `animism` and `mystery`, prefer the local living language/dialect directly (falling back to parent only if none exists).

3. **Country Official Languages (`assignOfficialLanguages`):**
   * For each polity (if `polity.pinned` and `polity.officialLanguageIds` is already valid, preserve it):
     * Aggregate polity settlement population by `Culture.primaryLanguageId` (using living languages).
     * Sort living languages spoken in the polity descending by population share (`topShare`, `secondShare`, `thirdShare`).
     * **De facto only (`officialLanguageIds = []`):** If `regime` is `'republic' | 'confederation' | 'oligarchy'` and `topShare >= 0.72` and RNG `< 0.25` (yielding roughly 10–15% of realms overall), leave `officialLanguageIds = []`.
     * **Bilingual / Multilingual:**
       * Start with `[topLangId]`.
       * Add `secondLangId` when `secondShare >= 0.20` (or `secondShare >= 0.12` for `confederation` / `republic`).
       * Add `thirdLangId` when `thirdShare >= 0.15` in a `confederation`.
       * In a `theocracy` or `magocracy`, if the top language has a `'liturgical'` parent tongue (or the polity's primary state religion has a `'liturgical'` `liturgicalLanguageId`) and RNG `< 0.45`, include that classical tongue as a co-official administrative language alongside the vernacular.
     * **Monolingual official:** `[topLangId]` otherwise.

4. **Spoken `Settlement.languageShares` (on Phase 1 pre-industrial `SettlementGraph`):**
   * Reuse the Phase 1 route graph builder (exported as a shared helper from `religions.ts` or extracted to a small shared module `settlement-graph.ts` — `buildSettlementGraph(state, false)` using `land`, `river`, `sea` routes with `surfaceBeforeRail ?? surface`, completely independent of `transportTech`).
   * Build `livingIds` = set of all languages with `status === 'living'` (fallback to all languages if none are `'living'`).
   * For each unpinned settlement `s`:
     * Initialize raw weights `w = Map<number, number>()`:
       1. **Local vernacular:** `+1.0` to local `culture.primaryLanguageId` (if living; else nearest living descendant/fallback); `+0.15` to each living language in `culture.secondaryLanguageIds`.
       2. **Official / administrative prestige:** For each living language `langId` in `polity.officialLanguageIds` (if non-empty), add tier-weighted prestige:
          * `capital`: `0.35`, `provincial`: `0.22`, `municipal`: `0.12`, `none` (village): `0.05` (split `1.0 / 0.6 / 0.4` across primary/2nd/3rd co-official languages).
       3. **Trade-route, port & border contact:** Across 1-hop (and attenuated 2-hop for major ports/capitals) neighbors `nb` on the Phase 1 `SettlementGraph`:
          * Edge weight `contact = detExp(-edgeCost / 420) * (0.4 + 0.6 * tradeFactor) * sqrt(nb.population / max(500, s.population))`, clamped to `[0, 0.45]`.
          * Add `contact * 0.42` toward `nb`'s primary living language.
          * Give an extra `1.35×` contact multiplier on sea/river port edges (`harbor` / maritime routes) and cross-polity border edges so ports and border towns reliably develop realistic multilingual minorities.
     * Prune entries whose normalized share is `< 0.04` (keeping at least the top language) and re-normalize to 4 decimal places summing strictly to `1.0` (absorbing rounding remainder into the largest share).

5. **Cell Projection (`projectLanguagesToCells(state)`):**
   * Mirror `projectReligionsToCells(state)` exactly: Dial's 4-bucket integer Dijkstra over dry-land cells seeded from settlements, writing `cells.languageId`, `cells.languageShareOffsets`, `cells.languageShareIds`, and `cells.languageShareWeights`, with uninhabited-island nearest-settlement fallback so 100% of dry-land cells have `languageId > 0`.
   * Respects `PIN_LANGUAGE`: pinned cells retain their prior `languageId` and CSR share entries untouched.

6. **Selective Recompute (`recomputeLanguages(state)`):**
   * Exported from `packages/generator/src/languages.ts` and re-exported from `packages/generator/src/index.ts`.
   * Recomputes official languages (unpinned polities), liturgical languages (unpinned religions), spoken `languageShares` (unpinned settlements), and cell projection (`PIN_LANGUAGE`) from the existing `state.languages` without re-seeding or deleting user-edited languages. Falls back to `seedLanguages` + `generateLanguagesSpread` if `state.languages.length === 0`.

---

## 5. Tiles, Renderer & Spatial Index (`@fantasy-maps/tiles`, `@fantasy-maps/renderer`)

### 5.1 Generalized Zero-Cold-Load Hatched Overlay (`packages/tiles/src/world-geojson.ts`)
* Extract `buildShareOverlayGeoJsonSource(state, config)` from `buildReligionGeoJsonSource`:
  * Takes `palette: readonly string[]`, `colorById: Map<number, string>`, `primaryIdArr: Uint16Array`, `shareOffsets: Uint32Array`, `shareIds: Uint16Array`, `shareWeights: Uint8Array`, `seedKey: string`, `minStripeShare = 0.1`.
  * Packs quantized 4-bit weights (`0..10`) for all 16 palette slots into `category`, `scalarA`, and `scalarB` (64 exact bits in IEEE-754 float32) — supporting unbounded overlapping languages per region.
* Export `buildLanguageGeoJsonSource(state: WorldState): GeoJSON.FeatureCollection` delegating to `buildShareOverlayGeoJsonSource` with `LANGUAGE_PALETTE` and `seedKey: 'tiles:languages'`.
* **Zero cold-load cost:** `buildLanguageGeoJsonSource` is NOT called by `buildWorldGeoJsonSources`.

### 5.2 Tile Pipeline (`packages/tiles/src/tile-pipeline.ts`)
* Extend `TilePipelineInitOptions` with `languagesSource?: GeoJSON.FeatureCollection | null`.
* Add `setLanguagesSource(collection: GeoJSON.FeatureCollection)` and `compileLanguagesTile(coord: TileCoord)` mirroring `setReligionsSource` / `compileReligionsTile`.
* When `languagesVtIndex` is set, include `polygons.languages` in `compileTile(coord)`.

### 5.3 WebGL2 Renderer & Themes (`packages/renderer/src/`)
* **`default-shaders.ts`:**
  * Generate `LANGUAGE_COLOR_GLSL` from `LANGUAGE_PALETTE_RGB` alongside `RELIGION_COLOR_GLSL`.
  * Add uniform `u_useLanguagePalette` (`0` by default) to `POLYGON_FRAGMENT_GLSL` so both `u_useReligionPalette > 0.5` and `u_useLanguagePalette > 0.5` share the exact same 16-slot diagonal-hatched multi-share fragment logic, differing only in palette lookup (`languageColor(idx)` vs `religionColor(idx)`).
* **Themes (`clean-atlas.ts`, `fantasy-parchment.ts`, `hypsometric-relief.ts`, `biomes-climate.ts`):**
  * Add a `languages` polygon layer right alongside `religions`:
    ```ts
    {
      id: 'languages',
      source: 'languages',
      primitive: 'polygon',
      stencilMode: 'test-mask',
      visible: false,
      opacity: 0.48,
      uniforms: {
        u_useLanguagePalette: 1,
        u_useReligionPalette: 0,
        u_useCategoryPalette: 0,
        u_useBiomePalette: 0,
        u_fillColor: [1, 1, 1, 1],
      },
    }
    ```
* **`map-renderer.ts`:** `patchTilePolygon(coord, source, raw)` already accepts any `source: string`; add unit test coverage for patching `'languages'`.

### 5.4 Spatial Hit-Testing (`packages/tiles/src/spatial-index.ts`)
* Extend `HitTestResult` with `languages: Array<{ language: Language; share: number }>`.
* On settlement hits, resolve from `bestSettlement.languageShares`; on open-ground land hits, resolve from `cells.languageShareOffsets` / `Ids` / `Weights` (fallback to `cells.languageId`), sorted descending by share.

---

## 6. Worker Protocol, Persistence & Studio UI (`@fantasy-maps/app`)

### 6.1 Worker Protocol & Lazy Patching (`protocol.ts`, `world.worker.ts`, `tile.worker.ts`)
* Extend `WorldSummary` with:
  * `languages: Language[]`
  * `namebaseNames: Record<string, string>` (maps `namebaseId -> Namebase.name` for displaying Earth sound-preset hints in the UI without transferring Markov word lists).
* Extend `WorkerRequest` with `{ type: 'enableLanguagesOverlay'; epoch: number; coords: TileCoord[] }`.
* Extend `tilePolygonPatch` response `source` union to `'religions' | 'languages'`.
* Mirror `religionsOverlayActive` / `cachedReligionsSource` in `world.worker.ts` and `tile.worker.ts` for `languages` (including clearing/preserving across world generation, cache restore, and tile pool broadcast).

### 6.2 Persistence (`world-recipe.ts`)
* Bump `world.recipe` slice version from `6` to `7` (because `WorldState` now includes `languages`, `languageShares`, `officialLanguageIds`, `officialReligionIds`, and `liturgicalLanguageId`, altering generated output).

### 6.3 Style & Layers, Map Key & Feature Inspector
* **Overlay Toggle ([studioHelpers.ts](file:///home/snugug/Development/fantasy-maps/packages/app/src/lib/studioHelpers.ts), `StyleAndLayersPanel.svelte`, `worldStore.svelte.ts`):**
  * Add `'languages'` overlay definition (`id: 'languages'`, `label: 'Languages'`, `inputId: 'overlay-toggle-languages'`, `testId: 'overlay-toggle-languages'`, `layerIds: ['languages']`).
  * Off by default; enabling it sends `enableLanguagesOverlay` with visible/cached tile coordinates so tiles patch in place with 0 ms cold-load penalty.
* **Map Key ([map-legend.ts](file:///home/snugug/Development/fantasy-maps/packages/app/src/lib/map-legend.ts)):**
  * Include a **Languages** swatch/hatch entry in the Map Key when the Languages overlay is visible (matching the Religions key entry).
* **Feature Inspector ([FeatureInspector.svelte](file:///home/snugug/Development/fantasy-maps/packages/app/src/lib/components/FeatureInspector.svelte)):**
  * **Realm (Country) section:**
    * **Official Language(s)** row (`data-testid="inspector-realm-languages"`, Material Symbol `translate`): lists each official language name (with color dot); if `officialLanguageIds` is empty, displays `"De facto: <dominant spoken language>"`.
    * **Official Religion(s)** row (`data-testid="inspector-realm-religion"`): renders every entry in `officialReligionIds` (or `"Secular / Pluralist"` when empty).
  * **Settlement section:**
    * **Spoken Languages** block (`data-testid="inspector-languages"`): segmented proportion bar + sorted list (color swatch, in-world language name, subtle metadata showing parent dialect relation + sound preset e.g. `Dialect of Tirilmic · Medieval Romance` or `Medieval Romance`, and `%` share).
    * **Liturgical Language** inside holy-site / faith detail: when a religion's `liturgicalLanguageId` differs from the settlement's primary spoken language, display a concise line `"Liturgical: <LanguageName>"`.
  * **Open ground section:**
    * When `!hit.settlement && hit.languages.length > 0`, show ground spoken languages proportion bar + list (`data-testid="inspector-ground-languages"`), matching the ground faiths block.

---

## 7. Testing & Verification Plan

1. **Core (`packages/core/test/world-state.test.ts`):**
   * `createEmptyWorldState` initializes `languages: []` and `languageId` / `languageShare*` typed arrays; `PIN_LANGUAGE` bitflag is distinct from `PIN_ELEVATION..PIN_RELIGION`; `validateSettlementInvariants` catches bad `languageShares` sums and passes valid sums.
2. **Generator (`packages/generator/test/languages.test.ts`, `engine-independence.test.ts`):**
   * Byte-exact determinism across repeated runs & 1-ULP `det-math` perturbation.
   * Acyclic `parentLanguageId` trees; every `'dialect'` has a valid parent; every `Culture.primaryLanguageId` exists and matches `culture.namebaseId`; no Earth nationality strings on generated `Language.name`.
   * Every settlement's `languageShares` sums to `1.0` (±0.002) using only `'living'` languages; 100% of dry-land cells have `languageId > 0`.
   * Across calibration worlds: mix of monolingual, bilingual/multilingual, and *de facto* polities; `officialReligionIds[0] ?? null === stateReligionId`; ports/border towns exhibit multilingual shares; liturgical languages prefer classical parents when available.
   * Phase 1 invariance: toggling `transportTech.rail`, `airship`, `teleportation` leaves `settlement.languageShares` and `cells.languageId` unchanged.
   * Pinning & `recomputeLanguages`: pinned languages, polities (`officialLanguageIds`, `officialReligionIds`), religions (`liturgicalLanguageId`), settlements (`languageShares`), and `PIN_LANGUAGE` cells survive recompute intact.
   * Performance sanity check (generation + cell projection well within budget).
3. **Tiles & Renderer (`packages/tiles/test/languages-tile.test.ts`, `packages/renderer/test/map-renderer.test.ts`):**
   * Cold-load `buildWorldGeoJsonSources` does NOT emit `'languages'` features (`0 ms` overhead).
   * `buildLanguageGeoJsonSource` packs multi-language shares into 64-bit properties accurately and handles empty/edge worlds cleanly.
   * `SpatialHitIndex.hitTest` returns sorted `languages` on both settlements and open ground.
   * `MapRenderer.patchTilePolygon` attaches `'languages'` polygon buffers cleanly in place.
4. **App (`packages/app/test/languages-ui.test.ts`, `world-recipe.test.ts`, `map-legend.test.ts`):**
   * `world.recipe` v7 migration/validation; `Languages` overlay toggle & Map Key entry; Inspector helper formatting for official/de facto languages, co-official religions, dialects, and liturgical languages.
5. **Verification before completion:** `pnpm build`, `pnpm test`, and live browser visual inspection of the Languages overlay, multilingual ports/capitals, dialect/liturgical inspector readouts, and zero console errors.
