# Fantasy Maps — Project TODO & Roadmap

> **Authoritative Design Specification:** [2026-11-13-webgl-viewport-and-macro-generator-design.md](file:///home/snugug/Development/fantasy-maps/docs/superpowers/specs/2026-11-13-webgl-viewport-and-macro-generator-design.md)  
> This file tracks **remaining and in-progress work** only. Completed milestones live in git history.

## Legend & Parallelism Rules

- `[ ]` **Remaining work**
- **`[IN PROGRESS]`** — Actively being worked on in a branch/worktree
- **`[PARALLEL — Wave N, Track X]`** — Independent work stream with disjoint file ownership
- **`[SEQUENTIAL — Gate]`** — Shared contract or integration gate unlocking downstream work

---

## In Progress (Active Worktrees)

- [ ] **`[IN PROGRESS — fix/road-rail-zoom]` City street, road & rail zoom polish** — Active edits to city streets/buildings/landmarks/shaders on `.worktrees/fix-road-rail-zoom`.

---

## Immediate Fixes & Test Triage

- [x] **Speed up the Playwright E2E suite (20+ min -> ~5.2–5.8 min, 33/33 passing):** Eliminated major real-app startup/reload bottlenecks (byte-identical) and E2E overhead: pure-JS lossless PNG encoder for template previews (`20.1 s -> ~0.4 s`), WebGL2 shader program deduplication (`34 -> 7` unique programs, `3.1 s -> <35 ms`), persistent IndexedDB SDF glyph atlas cache (`17.4 s -> 0.4 s` warm reload), lazy `cells` overlay (0 ms/0 KB when hidden), `will-change: transform` on CSS spinners, pre-warmed IndexedDB E2E profile (`globalSetup` + isolated profile copies), `fullyParallel: true` (`workers: 5`), `reducedMotion: 'reduce'`, `--disable-gpu-compositing` (avoiding 5.8 s SwiftShader `RendererCompositor` stalls while keeping WebGL2 SwiftShader), pruned 4 redundant tests/merges, consolidated back-to-back 32k regens, and waited for world-cache writes before post-regen reloads.
- [ ] **Known test failures triaged (2026-11-26)** — Real defects first seen at `38137c4` (sea/river harbor resolution changed ports and traffic read by later stages):
  - [x] `rescale-2026-6000km` small cart-road loop (links 111 and 587 both into Silon from cell 11871): `rerouteOntoExistingRoad` now also tries each stretch of a single-user run between its ends and its junctions, and judges the link's limit on the rerouted line with doubled-back cells cut out. land-network 80/80 (uncommitted).
  - [x] Stop-short headings were read with north and south swapped (Mercator tangent against north-up km) in the planner (`rail-drawn-journeys.ts` `drawnStopShortEnds`) and the test (`rail-geometry.ts` `linesStoppingShort`); both read north up now. Mediterranean Zelia→Yarrosamelv was that bug (its line heads NNW). Owner-approved Mart→Augsburg and Grov→Kremenezhere were too and came off the list. The test's cone is 40° (`RAIL_SHAPE_LIMITS`): the least that still finds the owner's rejected bad-r5 lattice (Suvara 38° off Ornaia) with every good example clean. The planner stays at 30°: at 40° its run-ons broke far-round, crowding and seat rules on several worlds (15 failures).
  - [x] Stop-short ends: the planner's drawn check now flags ends within 40° (`drawnStopShortConeDeg`, as the test) so they get the run-on second try (archipelago Ropereyatkal, rescale Styub→Vyshl fixed); the test no longer counts a station across the sea as ahead (pangea Petalysapli, a port facing Zellenaia over 98% water). Run-ons are recorded in the plan report (`runOns`).
  - [x] Mediterranean Kergui–Takambor (owner 2026-11-27, passenger trains: "a gentler turn left and terminating at Takeo"): `squareEnds` ran the Dvarbhashti home line on past Takeo to Kergui (the 2026-11-22 run-on-to-a-line's-end rule). The run-on now applies only where trains coming in on that track cannot carry on through the station; at Takeo they carry on to the main line. Line is Dvarbhashti–Takambor–Takeo. Freight: Kergui's goods are its bulk line to Takeo along the coast; a chord for Takambor-side goods to Kergui only if that flow is regular (research 2026-11-27: Röll 1912 Verbindungsbahnen/Gleisdreieck; Droege 1912; Wellington 1887; Hayhill curve goods 1866 before passengers 1870; Japanese deltas lifted when freight ended). Not built.
  - [ ] Village layout over its 3 ms design budget (now a `pnpm bench` report, not a test): ~3.2–6 ms warmed up on this machine (load from other sessions swings it 2x). The bench village (Chaid, a capital with rail, scaled to 900 people) sites a station: ~1.7 ms of site context, station laid out up to 3 times (`layoutAt`, ~0.65–0.95 ms). Box checks in `street-networks.ts` and `site-context.ts` took it from ~6.8 ms.
  - [x] Tirilmar–Goslar joined (owner 2026-11-27: pass a village without calling only where there is no other way through; no sharper station turns; no reversing mid-line; bridges stay at 3 km; no precedent for swinging round in open country to enter a town from the far side). The last try at joining bordering capitals may pass villages (never a seat, a town of 5,000+, or a station), held as the second try's join is (crowding-exempt, checked on the drawn network). rescale: Breipzig–Erburt–Augsburt–Aachensc–Konsburt–Leig passing Magderfurg. Recorded in `villagesPassed`/`relaxedJoins`; the adjacency and crowding tests read them.
  - [ ] Seat lines dropped by the drawn checks: now logged in the plan report (`barredLines`). In mediterranean at 5 km bridges (not adopted), Dvarbhashti–Takambor–Takeo and Cantunhaquir–Ucan–Balak were dropped when the replans ran out (far round: Kergui~Takambor, Xunhak-Ha~Ucan); long late lines are blamed for faults all over the network (taking them away splits it). Proposed: out of rounds, a seat keeps its only line and the fault is reported. New replan round: a seat's late line with a stretch on no faster trade journey is barred from the station beyond it (rescale Vyshl–Brestrov–Puts after the Styub→Vyshl run-on).
  - [x] Clock tests replaced by a report (owner 2026-11-27: flaky timing tests are not useful tests): the four design time budgets (village 3 ms / metropolis 15 ms, religions 30 ms, zoom-16 city tile 12 ms, hit test 1 ms) are `*.bench.ts` files run by `pnpm bench`, which reports and never fails. Helpers moved to `test/helpers/city-test-states.ts`, `religion-worlds.ts` (generator) and `city-fixture.ts` (tiles).
- [ ] **Station & map UI small open checks:**
  - [ ] Locate/verify owner's note on `"rendering bugs in the lines"` at stations (unlocated after `1c43b70`).
  - [ ] Dark Map Key samples (coastline, paved-road kerb) are faint on the dark panel ([MapKeySample.svelte](file:///home/snugug/Development/fantasy-maps/packages/app/src/lib/components/MapKeySample.svelte)).
  - [ ] Bridge deck is drawn in metres so pixel-width service stripes can peek past bridge ends below ~z16 on busy lines; landmarks dropped when no clear site exists are not counted or reported.
  - [ ] Open-line passing loops and intermediate refuges exist as data (`railStretchCapacities(state)`) but are not drawn by tiles yet.
- [ ] **Test suite & audit follow-ups:**
  - [ ] Type-check tests (`tsconfig` currently covers `src` only).
  - [ ] Remove or use unused helpers in [rail-geometry.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/test/helpers/rail-geometry.ts) (`stepsOverRulingGradientOutsideTunnels`, `drawnStepsOverRulingGradientOutsideTunnels`).
  - [ ] **Owner rulings needed (from 2026-11-24 test audit):**
    - City spec says no city work below zoom 10, but code starts at zoom 7.
    - Travel speeds are `0.1–2000 km/h` (1 decimal) in the atlas spec, but `1` and whole numbers in code.
    - [site-context.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/src/city/site-context.ts) line 872 tests `Array.isArray(route.cellPath)` even though routes hold a `Uint32Array`, so "a route passes through this settlement's cell" may never fire.
    - `does not pave unclaimed land` (`economy-trade.test.ts`) may contradict road rework C.
    - Non-rail claims in `rail-engineering.test.ts` (sea lanes 85%, road detour 3×, two inland seats) and calibration thresholds (taverns, inns, river/lake counts, desert caps, land shares) have no written source.
    - `no tunnel is longer than its cap` vacuously passes on worlds that build no tunnel.
    - Clock budgets from the city spec can flake under load (zoom-16 tile < 12 ms, street hit test < 1 ms, city layout < 3 / 15 ms).
    - Check whether `Ocmula – Terald` reads right on the map (resize `continents` 2026 to 6,000 km).

---

## Rail, Roads & Generation Performance Backlog

- [ ] **Rail: several lines on one track keep their sides (owner 2026-11-24)** — Where multiple lines share open-line track at overview zoom, each should stay on the same side throughout with minimal crossings and overlap ([world-geojson.ts](file:///home/snugug/Development/fantasy-maps/packages/tiles/src/world-geojson.ts) currently assigns stretch slots independently).
- [ ] **Heavy-template generation time (18–25 s on `isthmus`, `peninsula`, `mediterranean`, `pangea-1`):**
  - [ ] Starting later rail re-plans from where the unchanged part of the plan ends: measured 2026-11-30 and not worth its risk as it stands. On `mediterranean` a world is planned 23 times (first plan ~4 s, each later one 0.6–1.2 s); only the rounds that bar a late line, a seat or a run-on leave the trunks and first branches unchanged, and those stages are about 11% of the rail stage. It would need the whole planner state copied and put back mid-plan. Local repair instead of a full re-plan would change rail output and needs owner sign-off. The checks on the drawn track between plans (`badMainLine`, `homeLinesFarRound`, `buildRailEconomy`: about a third of the rail stage) are the larger thing left.
  - [ ] Multi-core rail planning (not started; owner is open to a service worker for cross-origin isolation on GitHub Pages only if proved in Chrome). Would require helper workers against a shared/serializable copy of track state; earlier measurement showed leg-search parallelism alone leaves ~0.9 s/plan of serial bookkeeping.
- [ ] **Engine-independent math before `routes-economies`:** Topology, climate, mesh, cultures, and core geo helpers still use native `Math.*` trig/exp/log, so terrain and settlements can still differ between Chrome and Node. Fixing changes terrain for every seed (recipe bump); moving `det-math.ts` / `det-geo.ts` into `@fantasy-maps/core` is the owner's call.
- [ ] **Rail network & alignment open items:**
  - [ ] Far-round pair on seed 2026 at 6,000 cells (found 2026-11-30, needs an owner ruling): `Yingdunmin ~ Chaoxianch` are 208 km apart and 1,478 km apart by rail, on a world where the planner comes to its ring-detour fallback. Held as a known-failing test (`it.fails`) in [rail-plan.test.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/test/rail-plan.test.ts); the mark comes off when the planner is put right.
  - [ ] Huashan: decide whether a line there is wanted even though economics don't pick it.
  - [ ] Pangea has 7 fewer stations than `babf082` — examine them.
  - [ ] Owner world lost Bixian, Jingxianyuji, Utia, and Walbeck when junctions came in (detour-by-rail and ring refusals) — examine them.
  - [ ] Short services remain on `pangea` (Jakanatchee–Tulkas–Anoste, Oromenorome–Arendil), `rescale` (Lassa–Elephani–Hawara, Ningzi–Nan–Ang), and `archipelago` (Tan–Sharbing–Quangdan, Tan–Sharbing–Hanjingtia).
  - [ ] `Yara – Olena` tops out at 621 m (takes the saddle, which is that high).
  - [ ] Tunnels: none are built on current calibration worlds because laid lines find open ways — verify a mountain world still tunnels where it must.
  - [ ] Update planner's own through-running checks (`THROUGH_RUNNING_MAX_TURN_DEG`, read in [rail/plan-gaps.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/src/rail/plan-gaps.ts) and [rail/plan-tidy.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/src/rail/plan-tidy.ts)) from the old 60° platform-angle check to match services' 3 km / 90° junction rule.
  - [ ] Junction bends & sharp turns (> 60° within 3 km: 33 across six worlds, 8 on owner world including `Monks – Wintella` 117°, `Tanost – Fornorienel` 92°, `Okintelle – Pakanaskia` 61° where the junction cell starts 7 km out, `Kremenezhere` cricks, `Alinda – Tire` 64°).
  - [ ] Idle junction chords flagged by fastest-journey test: owner world `Changzi – Abilley`, archipelago `Acaia – Ornaia` (1.40× straight V round Balsaplia).
  - [ ] Remaining 150 km detours on owner world (`Tanascaid ~ Thal`, `Kasi ~ Toqua`, `Derdahlingk ~ Yara`) are network shapes rather than drawing faults.

---

## World Realism & Visual Generation Backlog

- [ ] **Farming, livestock, orchards, mining & rural/local industry:** Research historical and regional farming, livestock, orchard, mining, and related craft/processing techniques (baking, brewing, smithing, leatherworking, milling, etc. across climates, terrains, and cultural traditions), dynamically generating fields, pastures, orchards, mines, and rural/peri-urban industrial complexes around cities and throughout the countryside — including relevant functional buildings rendered on the map.
- [ ] **Scale-appropriate city & village layouts:** Research and design distinct settlement morphologies by settlement size — villages and small towns should not simply be tiny scaled-down versions of metropolises with the same shape unless research supports that for all architectural styles.
- [ ] **Realistic meandering & branching rivers:** Rework river geometry and rendering so rivers vary clearly in size/width, curve smoothly into natural meanders instead of straight lines and sharp corners, and split and rejoin (islands, braided channels, anabranches, deltas) where terrain and hydrology support it.
- [ ] **Continuous zoom-scaled road, rail & rail-line thickness:** Ensure roads, rail tracks, and rail service lines scale dynamically, appropriately, and seamlessly in thickness across all zoom levels — especially when transitioning into and interacting with city layouts — so the map feels like one continuous cartographic surface rather than jumping between discrete zoom tiers.

---

## Sub-project 1 — Remaining Roadmap (§10)

```mermaid
flowchart TD
    G1L["Group 1A [SEQUENTIAL - Gate]: Languages<br/>First-class Language, Dialects,<br/>Official & Liturgical Roles"]
    G1C["Group 1C [PARALLEL]: Cultures & Architecture<br/>Architectural Spheres, Multi-Epoch Spread,<br/>Extinct/Conquered Palimpsest & Overlay"]
    G1P["Group 1B [PARALLEL]: Provinces & Municipalities<br/>Subdivision Generation &<br/>Map Overlays / Labels"]
    G2E["Group 2: Entity Property Editing<br/>Modal Dialog (Countries · Cultures ·<br/>Languages · Religions), Save Recompute"]
    T2D["Remaining Track 2D & Wave 3<br/>Tech Level, Travel Speeds, Nomadic Camps,<br/>Selective Re-run & E2E"]
    W4G["Wave 4 Gate [SEQUENTIAL]<br/>Core POI & CoatOfArms Schema Seam"]
    T4A["Wave 4 Track 4A [PARALLEL]<br/>Procedural POIs (§10.8)"]
    T4B["Wave 4 Track 4B [PARALLEL]<br/>Armoria Heraldry (§10.9)"]
    W4I["Wave 4 Integration<br/>Tile POIs & Inspector Hookup"]
    SP3["Sub-project 3 [PARALLEL]<br/>Map-Drawing / Hand-Editing Suite"]
    SP4["Sub-project 4 [PARALLEL]<br/>Binary Codec & OPFS Saves"]
    SP5["Sub-project 5 [SEQUENTIAL]<br/>Embed Viewer & SVG/PNG Print Export"]

    G1L --> G1C & G1P
    G1C & G1P --> G2E
    G2E --> T2D
    T2D --> W4G
    W4G --> T4A & T4B
    T4A & T4B --> W4I
    W4I --> SP3 & SP4
    SP4 --> SP5
```

### Group 1 — World Model & Map Overlays Foundation *(Complete before Group 2 editing; 1A Languages merged in `894907c`)*
- [ ] **`[IN PROGRESS — feat/provinces-municipalities]` Group 1B — Provinces & Municipalities Generation and Map Overlays:**
  - [ ] Partition each polity into real `Province` subdivisions anchored on its `capital` and `provincial` seats (populating `WorldCells.provinceId` and `WorldState.provinces`) and `Municipality` subdivisions anchored on `municipal` seats (`WorldCells.municipalityId` / `WorldState.municipalities`), named via local `Namebase`.
  - [ ] Compile province & municipality polygon/border/label sources in `@fantasy-maps/tiles`, add toggleable map overlays in `@fantasy-maps/renderer` + `StyleAndLayersPanel.svelte` + Map Key, and display province/municipality membership in [FeatureInspector.svelte](file:///home/snugug/Development/fantasy-maps/packages/app/src/lib/components/FeatureInspector.svelte).
- [ ] **`[IN PROGRESS]` Group 1C — Cultures & Architectural Styles Overhaul** *(Research report: [Cultures, migration, and architectural palimpsest.md](file:///home/snugug/Development/fantasy-maps/reports/Cultures,%20migration,%20and%20architectural%20palimpsest.md))*:
  - [ ] Decouple macro-regional **Architectural Spheres** (2–5 per map, tone-aware) from individual cultures (remove `-100` forced style uniqueness and Earth-coded culture stems).
  - [ ] Implement multi-epoch culture history (`living` | `subsumed` | `extinct` precursor cultures, demic migration/refugia, elite-dominance conquest superstrates, and trade/immigration `cultureShares` per settlement).
  - [ ] Model contiguous **Settlement Architectural Palimpsest** (`primaryStyle`, optional `substrateStyle` + `substrateCultureId`, `layeringMode`: `native` | `conquest-overlay` | `reoccupied-ruin` | `syncretic`) in core, ontology, city synthesis, and inspector.
  - [ ] Add a zero-cold-load **Cultures** map overlay (matching the Religions overlay) so living cultures and substrate footprints are visible on the map.

### Group 2 — Entity Property Editing (Non-Map-Drawing) *(After Group 1)*
- **UX Model (owner approved 2026-11-26):** Native modal `<dialog>` with **Save / Cancel**, opened from an **Edit** button in [FeatureInspector.svelte](file:///home/snugug/Development/fantasy-maps/packages/app/src/lib/components/FeatureInspector.svelte) or a world directory button in the top-left Atlas (**Countries · Cultures · Languages · Religions** tabs). Downstream effects recompute on **Save**, with edits recorded in `world.recipe` and protected by `pinned`.
- [ ] **Country (`Polity`) Editor:**
  - [ ] Edit name (+ Reroll Name), map color (`colorHex`, **wired into WebGL map tiles/shaders** so countries visually recolor), regime, sovereignty & suzerain, capital reassignment (swapping `administrativeTier` and ★ marker), official languages (0+), official religions (0+), per-country transport tech toggles (`rail`, `airship`, `teleportation` — schema + generator gating), and `pinned`.
  - [ ] Cultures in a country: show cultural breakdown from settlements/cells; allow reassigning individual settlements' cultures, bulk-converting Culture A → Culture B within the country (updating settlements & cells), or converting the whole country to one culture, plus setting dominant culture.
- [ ] **Culture Editor:**
  - [ ] Edit name, architectural tradition/sphere, primary/secondary language, color, status/lineage, culture type & expansionism, and `pinned`.
  - [ ] Allow deleting a culture (reassigning its settlements and cells to a chosen target culture).
- [ ] **Language & Namebase Editor:**
  - [ ] Edit language name, parent language (dialect/variety), linked Namebase (pick from 40 built-ins), custom Namebase word stems / length bounds / repeatable letters / state suffix rules / regime titles, Reroll Name helper, and create/delete languages.
- [ ] **Religion Editor:**
  - [ ] Edit name, 16-swatch cartographic map color (updates Religions overlay), founding hearth city (`centerSettlementId`), holy cities/sees (`holySiteSettlementIds` add/remove), paradigm/form, exclusivity/outreach/expansionism/`isCult`, liturgical language, lineage/parents (`originKind`, `parentReligionId`, `secondaryParentReligionId`, `originCultureId`), sacred figures/deities CRUD, tenets CRUD, and `pinned`.
  - [ ] Allow creating new religions (pick a founding city) and deleting religions; recompute religious spread, holy-site badges, sacred wards, pilgrimage traffic, and Religions overlay on Save.
- [ ] **Worker Selective Recompute & Recipe Persistence:**
  - [ ] Wire selective re-run entrypoints (`cultures`, `religions` via `recomputeReligions`, `namebases`, `transport-networks`, city invalidation) in [index.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/src/index.ts), [world.worker.ts](file:///home/snugug/Development/fantasy-maps/packages/app/src/worker/world.worker.ts), and `world.recipe`.

### Remaining Track 2D & Wave 3 Items (§10.3, §10.6–10.7, §10.11)
- [ ] Surface `computeSettlementTechLevel(settlement.institutions)` (and `tradeThroughput` if desired) in [FeatureInspector.svelte](file:///home/snugug/Development/fantasy-maps/packages/app/src/lib/components/FeatureInspector.svelte).
- [ ] Consume `ui.travelSpeeds` (e.g. scale-bar travel time, settlement-to-settlement travel time, route planner).
- [ ] Drive nomadic seasonal camps vs. permanent trade towns in [settlement-ontology.ts](file:///home/snugug/Development/fantasy-maps/packages/generator/src/settlement-ontology.ts).
- [ ] Add remaining E2E assertions in [app.spec.ts](file:///home/snugug/Development/fantasy-maps/packages/app/e2e/app.spec.ts) for split country/city label layers and inspector telemetry; run `pnpm build`, `pnpm test`, `pnpm test:e2e`, and visual browser check.

### Wave 4 — `[DEFERRED / NON-BLOCKING]` Points of Interest (§10.8) & Armoria Heraldry (§10.9)
- **`[SEQUENTIAL — Wave 4 Gate]` Core POI & Heraldry Schema Seam (`@fantasy-maps/core`)**
  - [ ] Add `PointOfInterest` & `PoiKind` (`'ruins' | 'shrine' | 'mine' | 'battlefield' | 'landmark' | 'inn' | 'spring'`) with `generated` & `pinned` onto `WorldState.pois`, plus optional `CoatOfArms` schema onto `Polity` and `Settlement`.
- **`[PARALLEL — Wave 4, Track 4A]` Procedural Points of Interest (`packages/generator/src/pois.ts`)**
  - [ ] Deterministically generate macro `PointOfInterest` markers across terrain/historical/road contexts, named from the local cell's `Namebase`, with `generated: true` and `pinned` preservation.
- **`[PARALLEL — Wave 4, Track 4B]` Armoria-Style Heraldry Generator (`packages/generator/src/heraldry.ts`, `CoatOfArmsSvg.svelte`)**
  - [ ] Generate deterministic Armoria-style state coats of arms (tinctures honoring rule of tincture, divisions, ordinaries, charges, culturally matched shield shapes) and burg arms inherited with kinship variation + standalone SVG renderer component.
- **`[SEQUENTIAL — Wave 4 Integration]` Tile POI Indexing & Inspector Hookup**
  - [ ] Index `PointOfInterest` features into `@fantasy-maps/tiles` ([world-geojson.ts](file:///home/snugug/Development/fantasy-maps/packages/tiles/src/world-geojson.ts), [spatial-index.ts](file:///home/snugug/Development/fantasy-maps/packages/tiles/src/spatial-index.ts)) and display POIs + `CoatOfArmsSvg` inside [FeatureInspector.svelte](file:///home/snugug/Development/fantasy-maps/packages/app/src/lib/components/FeatureInspector.svelte), with E2E & visual verification.

---

## Future Multi-Phase Roadmap (Sub-projects 3–5)

### Sub-project 3: Interactive Hand-Editing Suite *(Can run in **`[PARALLEL]`** with Sub-project 4)*
- [ ] **`[PARALLEL — SP3, Track A]` Terrain, Climate & Biome Brushes** — Interactive sculpting respecting and toggling `PIN_ELEVATION`, `PIN_CLIMATE`, `PIN_BIOME` with selective downstream hydrology/biome recompute.
- [ ] **`[PARALLEL — SP3, Track B]` Polity, Culture & Religion Editors** — Border painting (`PIN_POLITY`, `PIN_CULTURE`, `PIN_RELIGION`) and full country/culture/religion drawer.
- [ ] **`[PARALLEL — SP3, Track C]` Vector Route, POI & Settlement Ontology Editors** — Spline route dragging/pinning, POI placement/editing (`generated: false`, `pinned`), and copy-on-edit settlement boundary/ward/institution/street editing.

### Sub-project 4: Compact Binary Persistence & Browser Storage *(Can run in **`[PARALLEL]`** with Sub-project 3)*
- [ ] **`[PARALLEL — SP4, Track A]` Columnar Binary Codec (`@fantasy-maps/core`)** — Compact binary serializer/deserializer (~300 KB editor saves with seeds/pins; ~1.5 MB fully baked snapshots).

### Sub-project 5: Play-Optimized Embed Viewer & Print Export *(Sequential after Sub-project 4 baked format)*
- [ ] **`[PARALLEL — SP5, Track A]` Standalone Embed Bundle (`@fantasy-maps/embed`)** — Read-only ~40 KB gzipped WebGL2 viewer shipping zero generator or editor code.
- [ ] **`[PARALLEL — SP5, Track B]` Viewport `<svg>` & High-DPI PNG Print Export** — Crisp vector SVG and print-resolution PNG export matching sheet format (`16:9`, `4:3`, `A4`, `Letter`) and active `MapStyleSpec`.
