# Fantasy Maps — Master Project TODO & Parallel Execution Roadmap

> **Authoritative Design Specification:** [2026-11-13-webgl-viewport-and-macro-generator-design.md](file:///home/snugug/Development/fantasy-maps/docs/superpowers/specs/2026-11-13-webgl-viewport-and-macro-generator-design.md)  
> Previously, only an internal session checklist existed (`task.md` in agent scratch storage). This file is the canonical on-disk checklist for completed work, **Sub-project 1 (§10)** additions, and **Sub-projects 2–5**.

## Legend & Parallelism Rules

- `[x]` **Completed & verified** (baseline through commit `2eefde5` / spec revision `28df581`, plus **Wave 0** on `feat/wave-0-core-ontology`)
- `[ ]` **Remaining work**
- **`[PARALLEL — Wave N, Track X]`** — Independent work stream that can run concurrently with every other track in **Wave N**. Tracks in the same wave have **disjoint file ownership** so parallel agents/worktrees/branches can execute simultaneously with zero merge conflicts.
- **`[SEQUENTIAL — Gate]`** — Shared contract or final integration step that unlocks the next parallel wave or merges a completed wave.

---

## Part 1 — Completed Milestones (Sub-project 1 Baseline + FMG Fidelity, Climate & Transit Engineering)

*All items below are implemented, built, and verified through commit `2eefde5` (`89/89` unit tests across 11 suites + Playwright WebGL2 E2E passing).*

- [x] **Monorepo, Spherical Geo Math & Authoritative `WorldState` (`@fantasy-maps/core`)** — `8a8df20`, `370fd23`
  - Spherical `(lon, lat)` & Web Mercator coordinate conversion, haversine distance, configurable `planetRadiusMeters`.
  - Scoped `sfc32` PRNG (`deriveSeed(parentSeed, scopeKey)`) guaranteeing cross-stage determinism.
  - `MeshGraph` CSR dual mesh topology, `WorldCells` typed arrays, cell-level `pinnedMask` bitflags (`PIN_ELEVATION`, `PIN_CLIMATE`, `PIN_BIOME`, `PIN_POLITY`) and entity `pinned` flags.
  - Orthogonal `Polity`, `Settlement`, `Institution`, `Ward`, `Route`, and `River` ontology schemas, 11 pole-to-pole latitude bands (`68°N..68°S`), and 4 print/screen formats (`16:9`, `4:3`, `A4`, `Letter`) × landscape/portrait orientations.
- [x] **Dual Mesh, 14 FMG Templates, Physical Climate, Hydrology & Biomes (`@fantasy-maps/generator`)** — `df9391d`, `12d0f87`, `370fd23`, `2eefde5`
  - 32,000-cell coastal/valley-densified Voronoi/Delaunay mesh (`mesh.ts`) + cached $\lceil\sqrt{N}\rceil \times \lceil\sqrt{N}\rceil$ exact spatial grid lookup (`voronoi-geom.ts`).
  - All 14 canonical Azgaar FMG heightmap templates (`topology.ts`: organic margins, `Mediterranean` crooked ocean strait, `Taklamakan` endorheic basin & Lop-Nur terminal salt lake, `Atoll`, etc.).
  - Mesh-resolution-invariant 2D atmospheric advection + ITCZ/monsoon/eddy dispersion + Foehn rain-shadow precipitation solver (`climate.ts`).
  - Barnes two-queue Priority-Flood depression filling and Chaikin-smoothed meandering rivers with vertex discharge tapering (`hydrology.ts`).
  - Köppen-Whittaker PET aridity, riparian corridor moisture, treeline/snowline belts, and speck cleanup (`biomes.ts`).
- [x] **Initial Polities, Harbor Snapping, 6-Tier Organic Transport Hierarchy & Settlement Ontologies (`@fantasy-maps/generator`)** — `e2edb39`, `1af4fed`, `6b875dd`, `2eefde5`
  - Shoreline/estuary harbor snapping & initial settlement placement (`polities.ts`) and 2-ring commodity production scoring (`grain`, `timber`, `mining`, `livestock`, `maritime` in `rail.ts`).
  - Full 6-tier organic transport hierarchy (`trail` → `unpaved-road` → `paved-road` → `rail` → `airship` → `teleportation`):
    - Shared planar land roads with inductive dry-land Chaikin smoothing (`routes.ts`). *Superseded by Track 2A:* the paved trunk MST / King's Roads are gone; every land surface now comes from traffic (trail web, cart roads and paved roads built where traffic repays their cost — see Track 2A).
    - Ocean-basin Maritime Spanning Trees + navigable river-estuary shipping lanes (`routes.ts`).
    - Engineered cross-border planar railways with ruling grades, alpine/glacier avoidance, 2-ring anti-parallel buffers, shared mainlines, tangent wyes, capital terminus hubs, and commodity spurs (`rail.ts`). *Since the Track 2A rail rework:* rail is a planned network of lines through stations, independent of roads; tracks meet only at stations (no wyes or turnouts), one route per stretch between consecutive stations, one network per landmass plus standalone bulk lines.
    - Wealth × size × distance Gravity Airship Skyways between skyports (`transport-networks.ts`). *Since Track 2A:* a skyport needs a rail station (a road component when rail is off), so a world may have few or no skyports.
    - Complete capital-to-capital straight-line Teleportation Circle mesh (`traffic.trade = 0`) + multi-link qualifying metropolises (`routes.ts`).
  - Initial `Settlement` ontology synthesis (`wards`, `institutions` including `rail-station`/`skyport`/`granary`/`warehouse`/`park`/`tavern`/`inn`, `physicalForm`, `boundaryPolygon`, `economy`).
- [x] **Dynamic GPU Tile Pipeline & Spatial Hit-Testing (`@fantasy-maps/tiles`)** — `90514ad`, `3072210`, `70e7c55`
  - `258×258` $C^1$ Hermite skirted `terrain-field` tiles, border-free Chaikin coastlines & smooth polygon `earcut` triangulation, MapLibre-style miter/bevel line extrusion with tapered river discharge.
  - `tiny-sdf` + `potpack` SDF glyph quads (`512` tile buffer), zoom-scaled up to 36px city labels, and `<1ms` `rbush`/`kdbush` hit-testing aligned across transforms.
- [x] **WebGL2 Viewport, Public GLSL Shader Spec & 4 Built-in Themes (`@fantasy-maps/renderer`)** — `77126e8`, `3072210`, `2eefde5`
  - Float64-relative `u_tileMatrix` across `z0..z20`, 256-tile LRU quadtree cache with parent/child fallback, public `MapStyleSpec` (`layers[]` + `postProcess[]`), GLSL error isolation, and WebGL2 context-loss recovery.
  - 4 built-in themes (`clean-atlas`, `fantasy-parchment`, `hypsometric-relief`, `biomes-climate`) with all-zoom Sobel ridge shading, map neatlines, and accessible transit shaders (`╫—╫—╫` rail, `━━ ◆ ━━` skyways, continuous luminous filament + sigil Teleportation Circles).
- [x] **Svelte 5 Cartography Studio UI/UX & Verification (`@fantasy-maps/app`)** — `c6d8b11`, `370fd23`, `70e7c55`, `2eefde5`
  - Worker RPC coordinator, Top-Layer CSS Anchor Positioned `TemplatePicker` with spectral hypsometric previews, non-destructive `Map Width` / `Latitude Band` / `Regime` / `Rotate` controls, compact `38×38px` collapsible panels, zero-layout-shift `FeatureInspector`, `Biome Guide` popover, spherical `ScaleHud` (metric/imperial + °C/°F), multi-touch gestures, and URL query state persistence *(URL state since removed; replaced by IndexedDB session persistence below)*.
- [x] **Session Persistence, Loading Experience & Load Performance (`@fantasy-maps/app`, `@fantasy-maps/generator`)** — merged to `main` (fast-forward through `b55886f`, branch `worktree-session-persistence-loading`) ([spec](file:///home/snugug/Development/fantasy-maps/docs/superpowers/specs/2026-11-16-session-persistence-and-loading-design.md), [audit](file:///home/snugug/Development/fantasy-maps/docs/perf/2026-11-16-load-audit.md))
  - Full studio session in IndexedDB (`fantasy-maps-studio` / `slices`) via a versioned slice registry: `world.settings` (v2, `settlementCount: number | 'auto'`), `world.recipe` (v2, base generate + ordered in-place edits replayed on reload), `view.camera`, `view.style` (per-style layer overrides), `ui.panels` (open/closed panels & popovers), `ui.units`, `perf.stageTimings`. URL query state removed entirely.
  - **Hook for other agents:** add a slice with `defineSlice` / `reactiveSlice` in `packages/app/src/lib/persistence/slices/` — see [persistence README](file:///home/snugug/Development/fantasy-maps/packages/app/src/lib/persistence/README.md). Any change that alters generator output for the same inputs must bump `world.recipe`'s version.
  - Generator `onProgress` stage hook, worker progress messages, full-screen "Forging your world" / compact "Redrawing the map" `LoadingOverlay` with stage checklist, weighted progress bar, ETA, Retry/Dismiss, and worker-crash recovery.
  - Golden SHA-256 world-hash test (`packages/generator/test/golden-determinism.test.ts`) guarding output-identical perf work; built-rail half-edge flags; Material Symbols subset; time to map ≈24 s → ≈7 s (desktop).
- [ ] **Session persistence follow-ups (`@fantasy-maps/app`)**
  - [ ] Hydrate timeout (300 ms): a slow IndexedDB open starts with defaults and can overwrite the saved session.
  - [ ] Retrying a failed replay edit regenerates from settings instead of the edited world.
  - [ ] Multi-tab: two tabs overwrite each other's slices (no `BroadcastChannel`/locking).
  - [ ] Unit tests for the store ignoring stale worker replies.
  - [ ] `WorkerHost` edge cases: messages from a crashed worker are applied until replaced; a throwing `Worker` constructor leaves the host inconsistent; a crash while idle shows no Retry.
  - [ ] Add `svelte-check` (no type checking of `.svelte` files today).
  - [ ] Perf: `segmentStaysOcean` (sea-lane checks via `findNearestCell`) is now ≈27% of generation time; needs a cheaper *exact* ocean-segment test (memoization measured at 10% hit rate).

---

## Part 2 — Sub-project 1 (§10: Peoples, Religion, Economy, Transport Tech, Atlas & Deferred POIs/Heraldry)

Execution is structured into **5 dependency waves** matching [Spec §10](file:///home/snugug/Development/fantasy-maps/docs/superpowers/specs/2026-11-13-webgl-viewport-and-macro-generator-design.md#L532-L674). Tracks inside Wave 1 (**4 concurrent agents**), Wave 2 (**3 concurrent agents**), and deferred Wave 4 (**2 concurrent agents**) modify completely disjoint files.

```mermaid
flowchart TD
    W0["Wave 0 [COMPLETED - Gate]<br/>Core Schema & Ontology Seam<br/>(@fantasy-maps/core)"]
    T1A["Wave 1 Track 1A [COMPLETED]<br/>40 Markov Namebases (§10.4)"]
    T1B["Wave 1 Track 1B [COMPLETED]<br/>27 Tile-Anchored Architectural Styles (§10.3)"]
    T1C["Wave 1 Track 1C [COMPLETED]<br/>Split Labels & Uniform Burg Zoom (§10.2)"]
    T1D["Wave 1 Track 1D [COMPLETED]<br/>Culture Spread & Auto Burgs (§10.1, §10.3)"]
    T2A["Wave 2 Track 2A [PARALLEL]<br/>Raw+Mfg Demand/Trade Economy & Tech (§10.6, §10.7)"]
    T2B["Wave 2 Track 2B [PARALLEL]<br/>Religions & Route Spread (§10.5)"]
    T2C["Wave 2 Track 2C [COMPLETED]<br/>Tabbed Atlas, Realms & Units UI (§10.1, §10.7)"]
    T2D["Wave 2 Track 2D [DEFERRED]<br/>Inspector Telemetry, Polity Edits, Per-Country Tech"]
    W3["Wave 3 [SEQUENTIAL - Gate]<br/>Pipeline Wiring & §10.11 Verification"]
    W4G["Wave 4 Gate [SEQUENTIAL]<br/>Core POI & CoatOfArms Schema Seam"]
    T4A["Wave 4 Track 4A [PARALLEL]<br/>Procedural POIs (§10.8)"]
    T4B["Wave 4 Track 4B [PARALLEL]<br/>Armoria Heraldry (§10.9)"]
    W4I["Wave 4 Integration<br/>Tile POIs & Inspector Hookup"]

    W0 --> T1A & T1B & T1C & T1D
    T1A --> T2B & T2C
    T1B --> T2A & T2C
    T1C --> T2C
    T1D --> T2A & T2B & T2C
    T2A & T2B & T2C --> T2D
    T2A & T2B & T2C --> W3
    W3 --> W4G
    W4G --> T4A & T4B
    T4A & T4B --> W4I
```

### Wave 0 — `[SEQUENTIAL — Gate]` Shared Core Schema & Ontology Seam (§10.3–10.7, §10.10)

*Completed in isolated worktree `.worktrees/wave-0-core-ontology` (`feat/wave-0-core-ontology`). Non-blocking POIs (§10.8) and Armoria Heraldry (§10.9) were intentionally moved out of Wave 0 into Wave 4.*

- **File ownership:** [ontology.ts](file:///home/snugug/Development/fantasy-maps/packages/core/src/ontology.ts), [world-state.ts](file:///home/snugug/Development/fantasy-maps/packages/core/src/world-state.ts), [index.ts](file:///home/snugug/Development/fantasy-maps/packages/core/src/index.ts), [world-state.test.ts](file:///home/snugug/Development/fantasy-maps/packages/core/test/world-state.test.ts), plus downstream strict-type alignment in `packages/generator` (`polities.ts`, `settlement-ontology.ts`, `index.ts`, `topology.ts`, `mesh-and-topology.test.ts`, `climate-hydrology-biomes.test.ts`).
- [x] Add all 18 global `ArchitecturalStyle` values (`ARCHITECTURAL_STYLES`: `greco-roman`, `medieval-european`, `norse-scandinavian`, `eastern-slavic`, `islamic-persianate`, `egyptian-mesopotamian`, `south-asian`, `southeast-asian`, `east-asian`, `nomadic`, `west-african`, `east-southern-african`, `mississippian`, `puebloan`, `central-mexican`, `maya`, `andean`, `polynesian`), `CultureType` (`CULTURE_TYPES`), `Culture` interface, `PIN_CULTURE`, and `WorldCells.cultureId: Uint16Array`.
- [x] Add `Namebase` & `StateSuffixRule` interfaces (`id`, `name`, `architecturalStyleHint?`, `words`, `minLength`, `maxLength`, `repeatableLetters`, `stateSuffixRules`, `regimeTitles`, `pinned?`).
- [x] Add `ReligionForm` (`RELIGION_FORMS`: `'polytheism' | 'monotheism' | 'dualism' | 'pantheism' | 'non-theism'`), `Deity`, and `Religion` interface (`id`, `name`, `form`, `deities`, `centerSettlementId`, `originCultureId?`, `expansionism`, `colorHex`, `isCult`, `pinned`).
- [x] Normalize `InstitutionKind` across all 5 domains to 48 canonical functional concepts (including `plaza`, `racecourse`, `arena`, `theater`, `bathhouse`, `waterworks`, `citadel`, `manufactory`, `teleportation-circle`), implement `resolveInstitutionLabel(kind, architecturalStyle, scale)` for culture- and size-specific skins, add `SETTLEMENT_SCALE_BANDS`, `WallMaterial`, `resolveSettlementScaleBand`, and `resolveStyleDefaultWallTopology`, and implement `computeSettlementTechLevel(institutions)` across 7 tiers (`SETTLEMENT_TECH_LEVELS`).
- [x] Add 9 raw commodities (`RAW_TRADE_GOODS`: `grain`, `fish`, `livestock`, `salt`, `timber`, `stone`, `ore`, `wool`, `spices`) + 7 manufactured goods (`MANUFACTURED_TRADE_GOODS`: `textiles`, `metalware`, `pottery`, `leatherwork`, `spirits`, `glassware`, `paper`) with `TRADE_GOOD_SPECS` metadata (`inputs`, `primarySector`, `valueToWeight`) and `SettlementEconomy` (`production`, `demand`, `surplusDeficit`, `tradeThroughput`).
- [x] Extend `Polity` (`dominantCultureId`, `stateReligionId`), `Settlement` (`cultureId`, `religionShares`), `WorldState` (`cultures`, `religions`, `namebases`), `createEmptyWorldState`, and `WorldGenerationParams` (`settlementCount: number | 'auto'` defaulting to `'auto'`, `transportTech: { rail, airship, teleportation }`), updating `validateSettlementInvariants` and unit tests (`94/94` passing, `pnpm build` green).

---

### Wave 1 — 4 Concurrent Disjoint Tracks *(Completed on `feat/wave-1`)*

#### Track 1A: `[PARALLEL — Wave 1, Track 1A]` Languages, Word Lists & Markov Namebase Engine (§10.4)
- **File ownership (exclusive):** [namebases.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/src/namebases.ts), [naming.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/src/naming.ts), [naming.test.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/test/naming.test.ts)
- [x] Build 40 curated ancient (`sanskrit`, `ancient-hebrew`, `classical-arabic`, `akkadian-sumerian`, `ancient-egyptian`, `classical-greek`, `classical-latin`, `classical-nahuatl`, `classic-mayan`, `imperial-quechua`, etc.), global historical, and Tolkien/classic fantasy (`sylvan-elven`, `high-elvish`, `khuzdul-dwarven`, `black-orcish`, `draconic`, `shire-halfling`, `goblinoid`, `underdark-drow`, `giant-jotun`, `celestial-empyrean`, `infernal-abyssal`, `axiomatic-modron`, `xianxia-immortal`, `abyssal-naga`, `primordial-titan`, `chitin-hive`, `verdant-flora`) `Namebase` word lists covering all 27 styles with user-editable stem arrays.
- [x] Implement deterministic Markov syllable-chain name generator honoring per-base `minLength`, `maxLength`, and `repeatableLetters`.
- [x] Implement per-namebase state-name suffix rules (`-tlan`, `-guk`, `-land`, default `-ia`), government-form title templates (`Kingdom`, `Khaganate`, `Most Serene Republic`, etc.), and supreme/lesser deity naming generators replacing the global `PREFIXES`/`ROOTS` list.

#### Track 1B: `[PARALLEL — Wave 1, Track 1B]` Tile-Anchored Architectural Style Rules & Urban Grammars (§10.3)
- **File ownership (exclusive):** [architectural-styles.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/src/architectural-styles.ts), [architectural-styles.test.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/test/architectural-styles.test.ts)
- [x] Codify declarative specs for all **27 `ArchitecturalStyle` traditions** (`18` historical cited + `9` fantasy/non-human including `subterranean-hold`, `hillside-burrow`, `sylvan-canopy`, `xianxia-celestial`, `naga-amphibious`, `cyclopean-primordial`, `insectoid-hive`, `living-flora`, `clockwork-automaton`) for seamless `z14..z20` in-map `(lon, lat)` tile rendering inside `Settlement.boundaryPolygon`:
  - Tile-anchoring rules: incoming route attachment, shoreline/river conformance, elevation contour behavior, footprint scale multipliers, and subterranean layers.
  - Ward lists and per-ward spatial placement scoring rules (distance to center, plaza, wall, water).
  - Multi-scale degradation & terrain-feature rules across `SETTLEMENT_SCALE_BANDS` (`village` -> `town` -> `city` -> `metropolis`) and site features (`harbor`, `river-crossing`, `bluffs`, `canals`, `wetland`/arid waterworks).
  - Normalized signature `InstitutionKind` rules and localized names (`resolveInstitutionLabel`) per architectural style with inline citations.

#### Track 1C: `[PARALLEL — Wave 1, Track 1C]` Uniform Burg Label Zoom & Country/City Layer Split (§10.2)
- **File ownership (exclusive):** [world-geojson.ts](file:///home/snugug/Development/fantasy-maps/packages/tiles/src/world-geojson.ts), [symbol-buffer.ts](file:///home/snugug/Development/fantasy-maps/packages/tiles/src/symbol-buffer.ts), [tile-pipeline.ts](file:///home/snugug/Development/fantasy-maps/packages/tiles/src/tile-pipeline.ts), [themes/*.ts](file:///home/snugug/Development/fantasy-maps/packages/renderer/src/themes/clean-atlas.ts), [studioHelpers.ts](file:///home/snugug/Development/fantasy-maps/packages/app/src/lib/studioHelpers.ts), [symbols-and-hit-test.test.ts](file:///home/snugug/Development/fantasy-maps/packages/tiles/test/symbols-and-hit-test.test.ts)
- [x] Split `country-labels` and `city-labels` into distinct tile symbol sources and independent `StyleLayerSpec` entries across all 4 themes (`clean-atlas`, `fantasy-parchment`, `hypsometric-relief`, `biomes-climate`), removing the `maxZoom: 7.5` hard cutoff on country labels.
- [x] Make **all non-capital burgs appear at the same zoom level** (capitals may appear earlier), removing population/tier-staggered `minZoom` and priority staggering in `world-geojson.ts` while resolving overlaps symmetrically at that shared zoom.

#### Track 1D: `[PARALLEL — Wave 1, Track 1D]` Culture Spread Engine & Adaptive `Auto`/Manual Burg Placement (§10.1, §10.3)
- **File ownership (exclusive):** [cultures.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/src/cultures.ts), [polities.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/src/polities.ts), [cultures-and-burgs.test.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/test/cultures-and-burgs.test.ts)
- [x] Implement `generateCultures` in `cultures.ts`: seed independent `Culture` entities from the combined 27 historical+fantasy pool, assign origin-cell `CultureType` (`naval`, `highland`, `river`, `lake`, `nomadic`, `hunting`, `generic`) + `expansionism` + `ArchitecturalStyle` + `namebaseId`, and run FMG-style biome/elevation/water/river cost-bounded flood fill into `WorldCells.cultureId` (crossing polity borders and respecting `PIN_CULTURE`), while enforcing the `> 50%` primary-culture majority invariant in `polities.ts`.
- [x] Implement `settlementCount: 'auto' | number` in `polities.ts`: compute `auto` from habitable cells (`habitableCells / 42 / (cellCount / 10000)^0.8`, tuned to mesh) and replace the fixed `townSpacing` cap (~52 burgs) with target-adaptive spacing so placement reliably hits requested counts like 80+.

---

### Wave 2 — 3 Concurrent Disjoint Tracks (After Wave 1)

#### Track 2A: `[PARALLEL — Wave 2, Track 2A]` Demand & Goods-Flow Trade Economy (Raw + Manufactured), Multi-Pass Stage 5 & World Transport Tech (§10.6, §10.7)
- **Depends on:** Wave 0 + Track 1B
- **File ownership (exclusive):** `packages/generator/src/economy-trade.ts` (new), [routes.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/src/routes.ts), [rail.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/src/rail.ts), [settlement-ontology.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/src/settlement-ontology.ts), [rail-engineering.test.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/test/rail-engineering.test.ts)
- [x] Add production & demand scoring across all **16 `TRADE_GOODS`** (9 raw commodities + 7 manufactured goods via `TRADE_GOOD_SPECS` raw-input conversion in urban `manufactory` / `guildhall` workshops) to populate `Settlement.economy.production`, `demand`, and `surplusDeficit`.
  - Done in `economy-trade.ts`: base population from hinterland food and tier, raw yields from the two-ring hinterland, input-limited workshops in tiered towns, per-head demand baskets.
- [x] Route goods flow from surplus to deficit over King's Roads, river lanes, sea lanes, and candidate new links (weighting value-to-weight tiers `bulk`/`medium`/`high`); add/upgrade paved roads strictly where flow volume justifies them (replacing the static `isStrategicCommodityTown` flag) and drive `Route.traffic.trade` from actual flow.
  - Done: King's Roads replaced by a traffic-driven hierarchy. Trail web (Urquhart + long Delaunay edges); market and neighbour traffic (falling off with delivered cost) goes by land wherever a land path exists, goods and state traffic take the cheapest of land, river and sea with quay and break-of-load charges; cart roads where tonnage repays the build, paved roads funded by polity budgets from the second pass (`land-network.ts`, `road-economy.ts`, `land-routes.ts`). Design: `docs/superpowers/specs/2026-11-17-wave-2a-economy-and-road-hierarchy-design.md` (see its §10 for the amendments, including the final fix pass and the roads rework).
  - Done (roads rework after owner review): upgrades are whole links (every edge of the link's line at the tier, or nothing); steepness is a cost (switchbacks plus rise and fall) with an absolute grade limit per tier instead of a hard ruling grade; edges into unclaimed land are paved at the end polities' cost; paving grows outward from capitals and provincial seats; post roads join bordering capitals by cart road after the passes. The exact pre-search gate (`upgrade-gate.ts`) is deleted.
  - Done (fix round 1, duplicate roads): a link is not upgraded while its ends are joined by road of the tier within 75% detour; line searches prefer existing road and go through towns they pass; candidates are decided best benefit per cost first; road no link needs falls back to trail; `tidyRoads` removes stretches later lines made redundant. Whole-world checks: no redundant paved or cart-or-better route (25% test), no paved line skirting a town on paved road.
  - Done (fix round 2, small loops): a link gives up road only it uses when existing road of its surface joins the ends within the detour (or closes a loop under 7 median edges); whole-world check: no paved or cart-or-better loop under 7 median edges round without a settlement inside.
- [x] Feed `economy.tradeThroughput` (amplifying break-of-bulk ports, confluences, crossings, junctions) into `prosperity`, `wealthShares`, `sectors`, commercial institutions (`customs-house`, `warehouse`, `caravanserai`, `market`, `manufactory`, `guildhall`), and `wards`; iterate King's Roads → production/demand → goods-flow routes → economy/ontology across a fixed small number of passes.
  - Done: three fixed passes; population grows with throughput; prosperity follows income per head (production value + trade margin); institutions granted by throughput, mode changes and manufactured output (`settlement-commerce.ts`).
- [x] Make the routes stage engine-independent: Chrome built a different road network than Node from the same source, because the engines disagree in the last digits of `Math.sin`/`cos`/`exp`/`log`/`atan2` and friends. `routes-economies` and `rebuildTransportNetworks` now use `det-math.ts` / `det-geo.ts` (deterministic replacements, including shadows of core's `haversineMeters`, `offsetLonLatMeters` and the Mercator conversions); `engine-independence.test.ts` nudges every such `Math` function by one ulp during the stage and requires a bit-identical world. Seed 2026 keeps its Node network (Tirilmar on no paved road), which the app now shows too.
  - [ ] Remaining risk: the stages before `routes-economies` (topology, climate, mesh, cultures; core's geo helpers called from polities, cultures, hydrology and `createWorldMeta`/`computeWorldBounds`) still use the engine-dependent functions, so terrain and settlements can still differ between engines. Fixing them changes terrain for every seed (recipe bump); moving the deterministic geo helpers into `packages/core` is the owner's call. Non-integer `Math.pow` (10 sites in the routes stage) agrees in Chrome and Node today but is not guaranteed by the spec.
- [x] Rail rework (owner review of seed 2026: two-station strays, one-way Y forks in open country, spaghetti between Dahlia, Xylena and Dewlemagnol). `rail.ts` `generateEngineeredRailRoutes` now plans lines in order: bulk exporters to the nearest port or river port (≤160 km), each capital (or a polity's largest port where its capital is on another landmass) to every provincial seat and large towns (≥10k) by gravity, then to its two largest ports and one frontier town per bordering polity, bordering networks joined at their nearest stations, remaining pieces joined, and bulk lines within 320 km tied in. Every non-bulk line starts at a network station. New track may meet existing track only at a settlement cell, so tracks fork only at stations; a line calls at towns near its path when the detour is within 10% (village) to 35% (capital) of its length, always at a town within two cells, and is spliced through any town in the next cell. Rail reads no roads (road-component gate and paved-road bonus removed). Turnout/wye/shared-throat geometry deleted. `RAIL_NETWORK_RULES` holds the limits; `transportTech.rail` is still the only world setting. Whole-world tests in `rail-network.test.ts`. Report: `.superpowers/sdd/2026-11-17-wave-2a-economy-and-road-hierarchy/rail-rework-report.md`.
  - [x] Rail fix round 2 (owner review: sharp turns at stations, steep lines, spaghetti between Tianming and Jingxianyuji and round Towasi and Okintelle). A station is a point on a line: every station has one axis and every track leaves along it, new track through a station turns at most 60°, and a new line may leave a station only as the continuation of a track already there (carrying on from a line's end, or branching from a through station as the continuation of the track towards its capital; up to 96° when no station lets it start straighter). A line is searched as one alignment through all its calls; a call that would bend it is dropped. No hook near a station, no stretch longer than 1.4 × straight, no track beside other track. `rulingGradient` is 3% and a hard limit outside summit tunnels; grade costs steeply from 1.25% and each metre of climb costs 75 m of track. Bordering networks are joined before port and frontier lines. Tests: `rail-through-running.test.ts`, `rail-traceable.test.ts`. Report: `.superpowers/sdd/2026-11-17-wave-2a-economy-and-road-hierarchy/rail-through-running-report.md`.
  - [x] Rail round 3 (owner review: more rail than paved road, lines not chosen by what they carry, no roads to stations). `transportTech.railMaturity` (default 0.5) caps main-line rail per polity at 5% / 50% / 100% of its paved length; `transportTech.railTunnels` (default true). Lines are ranked by tonnes they would carry per kilometre of cost, from the road economy's demand rebuilt over the routes (`rail-economics.ts`), and laid best first within the cap; one network per landmass grows from its best line; a line ends only at a capital, provincial seat, port town or bulk exporter. Steps over 3% are built only as tunnels within a length cap, written to `Route.tunnelSpans`. Rail routes carry assigned traffic. Settlements within 15 km of a station get a cart road to it, undone and redone on rebuild. Tests: `rail-economics.test.ts`. Report: `.superpowers/sdd/2026-11-17-wave-2a-economy-and-road-hierarchy/rail-economics-report.md`.
  - [x] Rail round 4 (round 3 not accepted: the default gave 0.19 of paved road; one network per landmass left Tirilmar and Goslar without rail). Each landmass gets rail up to `railShare(railMaturity)` × its paved road, at most a tenth over, bulk lines included (default lands at 0.44–0.50 of paved on the six calibration worlds, maturity 1 at 0.89–0.97). A network seeds at every capital whose polity has paved road; joins between bordering polities' networks, a polity's own lines and bulk exporters' lines are ranked together by tonnes per kilometre of cost; room is kept for each capital's first line. No junction at a smaller town while its polity's capital, or a capital one stretch away, is the end of a line; no place under 5,000 ends a line while a seat of its polity has no station; a line calls at a seat within two cells or stays clear. Rail costs 0.04 per tonne-km (a tenth of wagon haulage) and 8 per tonne at each station; traffic divides between rail and the present way by cost (`shareByRail`). Station feeders reach 30 km. Tests: `rail-economics.test.ts`, `rail-network.test.ts`, `rail-traceable.test.ts` (also at maturity 1). Report: `.superpowers/sdd/2026-11-17-wave-2a-economy-and-road-hierarchy/rail-round4-report.md`.
  - [ ] Open (round 4): the rail stage takes about 1.25 s on seed 2026 at the default (0.35 s before the round), and 26 s on the mediterranean world at maturity 1; seven pairs of bordering capitals are not joined at maturity 1 (listed in `rail-economics.test.ts`, `BORDERING_CAPITALS_NOT_JOINED`; none shown to be forbidden by the ground); station feeders add no cart road on any calibration world because no settlement lies within 30 km of another by road (nearest is about 65 km); tunnels: one on seed 2026 at maturity 1, none elsewhere; trunks are long stretches with few calls (Wuwei–Dahlia on seed 2026 has none); on rescale-2026-6000km Tirilmar has no rail at any maturity and three two-station bulk lines stand alone at the default.
  - [x] Rail round 5 (rounds 3–4 rule-patching replaced): the mature network is planned top-down — a trunk graph over capitals and places of 20,000 or more (minimum spanning tree of the build-cost neighbour graph, a second trunk for capitals, relative-neighbourhood extras), corridors that call at every seat or town of 5,000 or more within 20 km, then branches and links by tonnes per km of cost — and cut into one build list; `railMaturity` builds a first part of it, so a lower maturity's rail is part of a higher one's. Feeders: every trail from a station to a road neighbour becomes a cart road. Tests: `rail-plan.test.ts` (density, rings, neighbour detour, pass-by, subset, capitals on trunks, no lone two-station lines, feeders). Report: `.superpowers/sdd/2026-11-17-wave-2a-economy-and-road-hierarchy/rail-round5-report.md`.
  - [x] Rail round 5 fix 2:
    - head-on termini at capitals (owner ruling, one capital in six rounded up);
    - the spaghetti measure fitted to labelled fixtures (`rail-shapes.test.ts`): junction density, neighbour detour, far round 220 km / 3×, rings;
    - joins between pieces with bordering capitals;
    - capitals' first rail built shortest first.

    Report: `.superpowers/sdd/2026-11-17-wave-2a-economy-and-road-hierarchy/rail-round5-fix2-report.md`.
  - [ ] Open (round 5 fix 2): see the fix 2 report's concerns. Still failing:
    - capital spurs: Tianming, Izbov, Vorlathreno, Pukhovl, Yaraia;
    - bordering capitals at maturity 1 (Syra–Smolots, Nurg–Havn, shattered landmass 11, where the joins do not fit the share: needs a ruling);
    - capitals without rail at the default (Vorlathreno, Izbov on rescale);
    - reaching another capital without reversing (Syra, Tianming on rescale);
    - far round on archipelago-7 and mediterranean at maturity 1;
    - feeder cart-km limit and three road invariants;
    - rail stage time (about 3.9 s on the owner world at the default; 6.6–6.9 s at maturity 1 on mediterranean and rescale).
  - [ ] Rail rounds 6–7 and train services (in progress; owner rulings R53–R58 and 2026-11-19 late entries in the ledger): one network at the default; services read off the finished track as long through-runs, min 4 stations, none a subset of another (`rail-services.ts`, Train Routes layer); triangle chords at three-way junctions away from interchanges, sharing track via `Route.sharedSpans` (`rail-triangles.ts`); bridges over ≤ 3 km of water; tunnels laid from the drawn line; lines call at major places within 60 km and major places without rail are joined. Open: Puts without rail; archipelago-7 bulk-line detours; Shengwu/Wutuo density; remaining rail-suite failures (see ledger); commit.
  - [ ] Open (round 5, superseded in part by fix 2): 24 tests fail (listed in the round 5 report): local track density at lone three-way junctions (2–7% over), capitals at the end of a spur where no second trunk can be laid (Tianming, Izbov, Pukhovl, Celdir, …), bordering capitals not joined at maturity 1 on four worlds, capitals without rail at the default on three, and five road tests (`land-network.test.ts`, `economy-trade.test.ts`) that the new feeder rule breaks (feeder cart roads are redundant or close small loops; on archipelago-7 cart roads outgrow trails). Rail stage about 0.9 s on the owner's world at the default (target 0.5 s) and up to 4.5 s on the mediterranean and rescale worlds at maturity 1 (target 3 s).
  - [ ] Open (round 2, superseded in part by the cap): neighbouring stations under 150 km apart are often more than twice as far by rail (40 of 144 pairs on seed 2026), because the network is a tree of lines; closing the gaps with extra links tangled it. A capital whose first two lines fix its axis can be left unjoined to a seat beside it (Izbov and Ugano on seed 2026). Destinations no line within the rules reaches get no rail (`railPlanReportFor(state).unreached`): some provincial seats on five of six calibration worlds. Towns a line passes two cells away without a station (Bixian, Henyuan on seed 2026). Polities' inland towns below 10k get no rail unless a line passes them.
  - [ ] Open (owner review 2026-11-20, commits 6fe4f29, 98502d2): Dahlia–Ugano link, Wintella on a line, Yanovgorskol on the Grov line, Orcus–Derdahlingk–Dewlemagnol–Petara done. Owner accepted the black line ending at Elvanthorcu (line-end and stop-short tests flag it). Relief now shades the real elevation only (16fa1b2). Drawn track now keeps to the true ground within the ruling grade (3bd9439; the climbing cost already exceeds Wellington's rise-and-fall figure, ruling grade kept at 3% by owner). Open: two long descents just over 3% on the true ground (Huashan–Bixian 3.14%, mediterranean Kaan–Toniche 3.05%) — their planned cells come down ~3%; relief now the smooth true ground with no facets or seams (cdd008f); Amana spur dropped (51f4658); spur rule widened (owner 2026-11-20, Kashaalassha and Pukhov): a triangle's curve no longer excuses a spur, a junction with one other track counts, and a dropped spur's first step is barred and the network re-planned so the town may be joined where trains run on (Pukhov now on Puts–Yanovgorskol–Pukhov–Term; Peng on the Pelenoron line; Kashaalassha's turn at Nerelagia 102°→67°; Grov's 105°→66°; Maotai loses rail; a seat no re-plan can join another way and that a line passes within two cells of keeps its spur (rescale's Breipzig); shattered's Jingdunhua regains rail as a Wuchan shuttle); Cells overlay added (outlines only, owner 2026-11-20); drawn grades on the new ground fixed by planning, drawing, measuring and re-planning without the step too steep as drawn (Huashan–Bixian, Yingzixiangz–Hendangsong, mediterranean Kaan–Toniche now within 3%; no station, track or service changed on any seed; owner world's roads & trade step ~6 s → ~10.6 s in the browser, worlds without a breach unchanged); shuttles and parallel lines on other seeds (archipelago 4, mediterranean 5, rescale 5, pangea 3 short lines); mediterranean stop-short Perrak→Atheb. Free alignment on the real ground (plan 2026-11-20, in progress): task 1 done, `rail-ground.ts` `groundProfileOfPiece` measures a piece's climb, sustained grade, highest point and tunnel metres on `groundElevationAt`. Task 2 done: stage 1 half-edge metrics (`rawSlope`, `steep`, elevation tier, climb charge, tunnel metres) now read the ground profile of the straight piece between cell centres (`halfEdgeMetricsFor` test seam); the owner world's rail rebuild 6.3 s -> 6.9 s; rail suite 47 -> 49 failures (7 new, 5 newly passing); a drawn tunnel over the cap now bars the planned step beside it and re-plans (continents-2026, pangea-1 fixed); the 7 left come from the ground profile's tunnel metres putting steps over the cap (rail on continents-2026 12,433 -> 9,432 km), left to the free-alignment stages.
- [x] Gate `rail`, `airship`, and `teleportation` route generation and `rail-station`/`skyport`/`teleportation-circle` institutions on `params.transportTech`, plus selective rebuild entrypoints when toggles change without disturbing unrelated networks.
  - Done: `transport-networks.ts` stages and `rebuildTransportNetworks(state, from)`; teleportation circles are granted to teleport endpoints.

**Contract notes for Tracks 2B / 2C / Wave 3** (from Track 2A):
- Several land `Route`s may share a settlement pair: one route per maximal single-surface run between consecutive settlements on a link. Along a link the surface changes only at a settlement or where another link's line joins (a shared stretch carries the best tier of the links using it). Abandoned road left by a rerouted link is also emitted.
- A land route's `cellPath` need not start or end at its `fromSettlementId` / `toSettlementId` cells: routes are single-surface runs, so a run that changes surface mid-link (at a junction) ends where the surface changes, and the two ids name the settlements before and after it on the link. Consecutive runs chain end to end.
- Abandoned-trail routes (network edges on no link) are attributed to the nearest settlement over the road network from each end (the far end excluding the near end's settlement; by straight-line distance if that settlement is the only one it can reach).
- `Route.traffic.trade` and `traffic.administrative` are log-scaled tonnage in 0..1: `log1p(t) / log1p(max)`, where `max` is the total tonnage (market + goods + state) of the single busiest route of the world, land route piece or sea/river lane. On a land route `trade` is its length-weighted market + goods tonnage and `administrative` its state tonnage; on a sea or river route `trade` is the lane's market + goods tonnage and `administrative` its state tonnage. Pinned routes are not rewritten. `pilgrimage` / `military` on land, sea and river routes are still set by the ontology; rail, airship and teleportation routes keep their constant traffic values.
- Pinned settlements are left as they are by the road economy: they keep their `population` and receive no `economy.production`, `demand`, `surplusDeficit` or `tradeThroughput` from it (whatever they held before stays).
- `Settlement.economy.tradeThroughput` is tonnes per year; `production`, `demand` and `surplusDeficit` are tonnes per year per `TradeGood`. `prosperity` derives from income per head (`prosperityFromIncome` in `road-economy.ts`) plus the capital bonus.
- `transportTech` has `railTunnels` and `railMaturity`; a world saved without them takes the defaults (true, 0.5). `Route.tunnelSpans` is filled for rail. Rail routes' `traffic.trade` and `traffic.administrative` are assigned tonnage on the land routes' log scale. A land route that comes after a rail, airship or teleportation route in `state.routes` is a cart road made for a station (it was a trail before rail). `railPlanReportFor(state)` lists the lines laid with their scores, the lines skipped and why, and each polity's cap.
- Rail geometry: at a station every track leaves along the station's one axis, so two routes that continue each other share a tangent there (within 12°); routes that leave the same end of a station run together briefly, then part. `railPlanReportFor(state)` lists destinations left without rail.
- Rail does not depend on roads. Every rail route runs from its `fromSettlementId` cell to its `toSettlementId` cell and passes no other settlement cell; no two rail routes share a station pair or a non-settlement cell; tracks fork only at settlement cells; every settlement on or next to track is a station. Skyports require a rail station (or, with rail off, a road component shared with at least one other settlement, `roadComponents(state)` in `land-routes.ts`).
- `rebuildTransportNetworks(state, from)` cascades rail → airship → teleportation, leaves land/sea/river routes untouched, and equals a fresh generation with the same toggles.
- A world may have no paved road in some polities, little rail and no skyports; consumers must not assume any of them exist.
- Every paved component holds at least two settlements and a capital or provincial seat; every paved route ends at a settlement or on another paved route. No road route has a parallel alternative of its class within 25% of its length, no road loop is shorter than 7 median mesh edges round unless a settlement lies inside it, and a paved line passing next to a settlement on paved road goes through it.
- `getRoadEconomy(state).postRoads` lists, per bordering capital pair on one landmass, whether the post road found it already joined (`road`), water-linked (`water`), built it (`built`) or was blocked by a link no cart road can be built on (`blocked`).
- Known open weaknesses of the road economy (after the roads rework):
  - Capital Tirilmar (continents-2026, polity 1) is on no paved road. Its coast link to Pelenoron is cart road: Pelenoron's state traffic to the capital (about 18,000 t/yr) goes by sea, and what stays on land (benefit 213k/yr) does not repay paving (358k/yr); polity 1's budget is not the limit.
  - Paved roads still climb a few uplands where a whole link climbs gently: Tascahotley–Cussee on shattered-215935 rises about 540 m over 80 km (mesh grade about 0.008 per edge).
  - Every polity now has some paved road (design §8 asked for some without); about two in five workable bordering-capital pairs are joined by paved road (the post road guarantees cart road only).
  - archipelago-7 is about 37% paved (target band 10–30%, met by the other five calibration worlds) and has more paved than cart road.
  - Upgrades still only see traffic already on a link, so they cannot count traffic a new road would draw off the sea.
  - The tidying steps (bends through towns, giving up redundant stretches and single-link runs, paving a cart road that replaces a paved stretch) are not charged to any budget.
  - Road no link needs falls back to trail, so an upgrade can be undone between passes; `world.recipe` stays at v4 (generator output changed again on this unmerged branch).
- `world.recipe` is now v4 (generator output changed); older recipes hydrate to `null`.
- Timing assertions in other tracks' tests: `packages/generator/test/mesh-and-topology.test.ts` "rasterizes … previews … rapidly" now takes the fastest of up to five rounds against its 350 ms budget, so full-suite load no longer fails it. `packages/tiles` "answers queryFeaturesAt in <1ms" is unchanged and can still fail under full-suite load; it passes when its file is run alone.
- New internal generator modules (not exported from the package): `economy-trade.ts` (population, production/demand, demand pairs, transport-graph assignment, upgrade arithmetic, budgets), `land-network.ts` (per-tier terrain and build costs, trail web), `road-economy.ts` (transport graph, whole-link upgrade line search, cart/paved steps, the three-pass loop, post roads, prosperity), `bulk-exporters.ts` (the bulk-exporter rail-spur rule), `land-routes.ts` (land route emission, traffic scaling, `roadComponents`, `getRoadEconomy`), `transport-networks.ts` (rail/airship/teleportation stages and rebuild order), `settlement-commerce.ts` (trade contexts, prosperity, commercial grants), `road-graph.ts` (shared mesh search and planar road graph), `det-math.ts` / `det-geo.ts` (engine-independent maths and geo helpers; use them, not `Math.sin`/`cos`/`exp`/`log`/`atan2`/… or core's geo helpers, in any code that runs in the routes stage).

#### Track 2B: `[PARALLEL — Wave 2, Track 2B]` Religions, Route-Weighted Spread & Multi-Faith Composition (§10.5)
- **Depends on:** Wave 0 + Tracks 1A, 1D
- **File ownership (exclusive):** `packages/generator/src/religions.ts` (new), `packages/generator/test/religions.test.ts` (new)
- [ ] Generate `Religion` entities (`polytheism`, `monotheism`, `dualism`, `pantheism`, `non-theism`, `isCult`), founding holy centers, `expansionism`, and Namebase-derived supreme/lesser deities.
- [ ] Compute per-settlement `religionShares` summing to `1.0` weighted by polity state religion, local culture, trade contact (`Route.traffic`), pilgrimage affinity, and FMG-calibrated route costs (`road ≈ 1`, `sea route ≈ 50`, `open sea ≈ 500`), including selective recomputation from edited polity/culture pins.

#### Track 2C: `[PARALLEL — Wave 2, Track 2C]` Tabbed World Atlas, Realm Controls & Units Tab (§10.1, §10.7)
- **Depends on:** Wave 0 + Tracks 1C, 1D
- **Spec:** [2026-11-17-atlas-tabs-design.md](file:///home/snugug/Development/fantasy-maps/docs/superpowers/specs/2026-11-17-atlas-tabs-design.md) — merged to `main` (branch `feat/wave-2c-atlas-ui`)
- **File ownership (exclusive):** [GeneratorPanel.svelte](file:///home/snugug/Development/fantasy-maps/packages/app/src/lib/components/GeneratorPanel.svelte), `packages/app/src/lib/components/atlas/*` (new), [StyleAndLayersPanel.svelte](file:///home/snugug/Development/fantasy-maps/packages/app/src/lib/components/StyleAndLayersPanel.svelte), [studioHelpers.ts](file:///home/snugug/Development/fantasy-maps/packages/app/src/lib/studioHelpers.ts), [worldStore.svelte.ts](file:///home/snugug/Development/fantasy-maps/packages/app/src/lib/worldStore.svelte.ts), `packages/app/src/lib/persistence/slices/*`, [studio-helpers.test.ts](file:///home/snugug/Development/fantasy-maps/packages/app/test/studio-helpers.test.ts), [app.spec.ts](file:///home/snugug/Development/fantasy-maps/packages/app/e2e/app.spec.ts)
- [x] Split the World Atlas into accessible **Geography · Realms · Units** tabs (active tab persisted in `ui.panels` v2); Geography holds Seed/lock/New Map, template, dimensions, map width, latitude band and regime.
- [x] Realms tab: **Number of states** (`polityCount`), **Burgs** (`settlementCount`, **Auto** with manual override), and world-level **Transport Technology** toggles (`Rail`, `Airships`, `Teleportation Circles`); `world.settings` v3 (+`transportTech`, with `migrate`) and `world.recipe` v3 (migrating `base`).
- [x] Units tab: move distance & temperature units out of `StyleAndLayersPanel.svelte`; add editable per-mode **travel speeds** (sea, river, trail, unpaved, paved, rail, airship) in km/h or mph, stored in a new `ui.travelSpeeds` slice (not consumed yet).
- [x] Remove the `"N realms · N settlements · N rivers"` summary text from both expanded and collapsed `World Atlas` (keeping the hidden `world-summary` data element) and update E2E assertions.
- [x] ~~Replace combined label toggle with independent **Country Labels** and **City Labels** layer toggles~~ — already delivered by Track 1C.

#### Track 2D: `[DEFERRED — after 2A/2B]` Feature Inspector Telemetry, Polity Editing, Per-Country Tech & Travel Speed Usage (§10.3, §10.5–10.7)
- **Depends on:** Tracks 2A, 2B, 2C
- **File ownership:** [FeatureInspector.svelte](file:///home/snugug/Development/fantasy-maps/packages/app/src/lib/components/FeatureInspector.svelte), [protocol.ts](file:///home/snugug/Development/fantasy-maps/packages/app/src/worker/protocol.ts), [world.worker.ts](file:///home/snugug/Development/fantasy-maps/packages/app/src/worker/world.worker.ts) (coordinate with Wave 3), plus core/generator files for per-country tech
- [ ] Add `cultures` (and later `religions`) to `WorldSummary`; show settlement `computeSettlementTechLevel(settlement.institutions)`, local `Culture` & `ArchitecturalStyle`, `religionShares` composition, and trade `surplusDeficit`/`tradeThroughput` in `FeatureInspector.svelte`.
- [ ] Polity edit controls for dominant culture `architecturalStyle`, name stems, and `stateReligionId`, triggering downstream spread regeneration while respecting pins.
- [ ] Per-country transport technology (core `Polity` schema + generator gating in `rail.ts`/`routes.ts`), surfaced in the Atlas Realms tab.
- [ ] Use `ui.travelSpeeds` (e.g. scale-bar travel time, settlement-to-settlement travel time, route planner).

---

### Wave 3 — `[SEQUENTIAL — Gate]` Pipeline Wiring & End-to-End Verification (§10.11)

- **File ownership:** [index.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/src/index.ts), [world.worker.ts](file:///home/snugug/Development/fantasy-maps/packages/app/src/worker/world.worker.ts), [world-generation.test.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/test/world-generation.test.ts), [app.spec.ts](file:///home/snugug/Development/fantasy-maps/packages/app/e2e/app.spec.ts)
- [ ] Wire full Stage 0..5 pipeline and selective re-run entrypoints (`cultures`, `religions`, multi-pass `economy-trade` ↔ `routes`, `namebases`) in `packages/generator/src/index.ts` and `world.worker.ts`.
- [ ] Feed local `Namebase` naming into polities, burgs, rivers, provinces, and deities; drive nomadic seasonal camps vs. permanent trade towns and style-signature/religion-proportional institutions + sacred wards in `settlement-ontology.ts`.
- [ ] Add §10.11 verification tests: byte-exact determinism across cultures/religions/namebases/trade routes, 100% land `cultureId` validity, `religionShares` sum `=== 1.0`, Auto/manual burg count tolerance, flow-volume road upgrades, and isolated `transportTech` toggle behavior.
- [ ] Update [app.spec.ts](file:///home/snugug/Development/fantasy-maps/packages/app/e2e/app.spec.ts) for removed summary line, Auto/manual burgs, transport tech toggles, split country/city label layers, and inspector telemetry; run `pnpm build`, `pnpm test`, `pnpm test:e2e`, and visual browser check.

---

### Wave 4 — `[DEFERRED / NON-BLOCKING]` Points of Interest (§10.8) & Armoria Heraldry (§10.9)

*Intentionally deferred out of Wave 0–3 so non-blocking surface additions never delay core culture/naming/religion/economy delivery.*

- **`[SEQUENTIAL — Wave 4 Gate]` Core POI & Heraldry Schema Seam (`@fantasy-maps/core`)**
  - [ ] Add `PointOfInterest` & `PoiKind` (`'ruins' | 'shrine' | 'mine' | 'battlefield' | 'landmark' | 'inn' | 'spring'`) with `generated` & `pinned` onto `WorldState.pois`, plus optional `CoatOfArms` schema onto `Polity` and `Settlement`.
- **`[PARALLEL — Wave 4, Track 4A]` Procedural Points of Interest (`packages/generator/src/pois.ts`)**
  - [ ] Deterministically generate macro `PointOfInterest` markers across terrain/historical/road contexts, named from the local cell's `Namebase`, with `generated: true` and `pinned` preservation.
- **`[PARALLEL — Wave 4, Track 4B]` Armoria-Style Heraldry Generator (`packages/generator/src/heraldry.ts`, `CoatOfArmsSvg.svelte`)**
  - [ ] Generate deterministic Armoria-style state coats of arms (tinctures honoring rule of tincture, divisions, ordinaries, charges, culturally matched shield shapes) and burg arms inherited with kinship variation + standalone SVG renderer component.
- **`[SEQUENTIAL — Wave 4 Integration]` Tile POI Indexing & Inspector Hookup**
  - [ ] Index `PointOfInterest` features into `@fantasy-maps/tiles` (`world-geojson.ts`, `spatial-index.ts`) and display POIs + `CoatOfArmsSvg` inside `FeatureInspector.svelte`, with E2E & visual verification.

---

## Part 3 — Future Multi-Phase Roadmap (Sub-projects 2–5)

*See [Spec §1](file:///home/snugug/Development/fantasy-maps/docs/superpowers/specs/2026-11-13-webgl-viewport-and-macro-generator-design.md#L11-L18).*

### Sub-project 2: Seamless Street-Level Settlements (`z14..z20`)
- [ ] **`[SEQUENTIAL — Gate]` Street/Block Copy-on-Edit Seam (`@fantasy-maps/core`)** — Replace `realizedGeometry: null` placeholder with deterministic lazy micro-geometry synthesis + `Int16` materialized copy-on-edit contract.
- [ ] **`[PARALLEL — SP2, Track A]` Architectural Street & Building Generators (`@fantasy-maps/generator`)** — Procedural street/parcel/building synthesis driven by Wave 1's **18 academic architectural grammars** across scale bands (`village`–`metropolis`), site terrain features, `wards[]`, `institutions[]`, `physicalForm`, incoming macro routes, and nomadic seasonal camps.
- [ ] **`[PARALLEL — SP2, Track B]` High-Zoom Street/Building Shaders & Hit-Testing (`@fantasy-maps/tiles`, `@fantasy-maps/renderer`)** — Zoom `z14..z20` ward walls, gates, bridges, rooftops, sacred precincts, and `<1ms` building/ward hit-testing.

### Sub-project 3: Interactive Hand-Editing Suite *(Can run in **`[PARALLEL]`** with Sub-project 4 after Sub-project 2)*
- [ ] **`[PARALLEL — SP3, Track A]` Terrain, Climate & Biome Brushes** — Interactive sculpting respecting and toggling `PIN_ELEVATION`, `PIN_CLIMATE`, `PIN_BIOME` with selective downstream hydrology/biome recompute.
- [ ] **`[PARALLEL — SP3, Track B]` Polity, Culture & Religion Editors** — Border painting (`PIN_POLITY`, `PIN_CULTURE`) and full country/culture/religion drawer.
- [ ] **`[PARALLEL — SP3, Track C]` Vector Route, POI & Settlement Ontology Editors** — Spline route dragging/pinning, POI placement/editing (`generated: false`, `pinned`), and settlement boundary/ward/institution/street editing.

### Sub-project 4: Compact Binary Persistence & Browser Storage *(Can run in **`[PARALLEL]`** with Sub-project 3)*
- [ ] **`[PARALLEL — SP4, Track A]` Columnar Binary Codec (`@fantasy-maps/core`)** — Compact binary serializer/deserializer (~300 KB editor saves with seeds/pins; ~1.5 MB fully baked snapshots).
- [ ] **`[PARALLEL — SP4, Track B]` Workspace Persistence (`@fantasy-maps/app`)** — Multi-project library and file import/export.
  - [x] Session autosave (settings, edit recipe, camera, style, panels, units) in IndexedDB — see Part 1, *Session Persistence, Loading Experience & Load Performance*.
  - [ ] World saves stored in **OPFS** so they save/load like files on disk, with pointers/index kept in IndexedDB; needs save/load UI/UX.

### Sub-project 5: Play-Optimized Embed Viewer & View Print Export *(Sequential after Sub-project 4 baked format)*
- [ ] **`[PARALLEL — SP5, Track A]` Standalone Embed Bundle (`@fantasy-maps/embed`)** — Read-only ~40 KB gzipped WebGL2 viewer shipping zero generator or editor code.
- [ ] **`[PARALLEL — SP5, Track B]` Viewport `<svg>` & High-DPI PNG Print Export** — Crisp vector SVG and print-resolution PNG export matching sheet format (`16:9`, `4:3`, `A4`, `Letter`) and active `MapStyleSpec`.
