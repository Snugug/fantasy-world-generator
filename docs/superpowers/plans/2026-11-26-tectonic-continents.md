# Plate-Tectonic Continents, Wilson-Cycle Templates & Geological Overlays Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the hill-blob/weak-strait `continents` generator (and the other 4 continental-scale templates) with a Super-Domain Kinematic Plate & Rifted-Continent tectonic engine, persisting lean tectonic/geological features on `WorldState` and exposing lazy, zero-cold-load `Volcanoes` and `Seismic Zones` overlays with inspector and legend support.

**Architecture:** All tectonic simulation runs in canonical landscape sheet space `[0, R] × [0, 1]` embedded inside an oversized super-domain `[-0.35 R, 1.35 R] × [-0.35, 1.35]` via `deriveSeed(worldSeed, 'stage:tectonics')`, guaranteeing determinism and invariance across `mapWidthKm`, `climateBand`, and `rotationQuarterTurns`. Five Wilson-cycle regimes (`continents`/`continent`, `pangea`, `old-world`, `shattered`, `fractious`) share one kinematic engine producing rifted conjugate margins, mid-ocean ridges, subduction cordilleras/trenches, collision belts, volcanic island arcs/isthmuses, transform faults, hotspot chains, named volcanoes, and a continuous per-cell `seismicHazard` field. Overlays compile lazily on first toggle (mirroring `religions`) so cold-load tile compilation incurs 0 ms overhead.

**Tech Stack:** TypeScript 5.9, pnpm monorepo (`@fantasy-maps/core`, `@fantasy-maps/generator`, `@fantasy-maps/tiles`, `@fantasy-maps/renderer`, `@fantasy-maps/app`), WebGL2 GLSL ES 3.00, Svelte 5 Runes, Vitest 2.1.

**Spec:** [docs/superpowers/specs/2026-11-26-tectonic-continents-design.md](../specs/2026-11-26-tectonic-continents-design.md)

## Global Constraints

- Work strictly inside the isolated worktree `.worktrees/tectonic-continents` on branch `feat/tectonic-continents`.
- Keep tectonic simulation 100% deterministic (`createPrng(deriveSeed(...))`) and invariant to `mapWidthKm`, `climateBand`, `temperatureOffsetC`, and `rotationQuarterTurns`.
- Plates carry lean engine metadata only (`id`, `name`, `crustKind`, `velocityX`, `velocityY`, `cellFraction`)—no `colorHex`, no plate-fill polygons, no plate map labels.
- Keep the 9 canonical regional/island templates (`mediterranean`, `peninsula`, `isthmus`, `archipelago`, `high-island`, `low-island`, `volcano`, `atoll`, `taklamakan`, plus legacy alias `inland-sea`) untouched.
- `continents` uses mixed/natural borders (super-domain crop) and allows both divergent ocean basins AND volcanic-arc isthmuses (North/Central/South America style) while preventing Pangea blob collapse.
- Target land shares stay in a single tunable `TECTONIC_REGIMES` table so they can be adjusted after visual render inspection.
- Overlays (`Volcanoes` and `Seismic Zones`) are independent, OFF by default, hidden when `hasTectonics` is false, and compiled lazily on first toggle with **0 ms** cold-load tile penalty and **0 bytes** added to base IndexedDB tiles.
- Performance budgets: `generateTectonicTopology` ≤ 60 ms at 32,000 cells (≤ 5 ms at 1,000 cells); first-time overlay toggle ≤ 40 ms.

---

### Task 1: Core Tectonic Data Model (`@fantasy-maps/core`)

**Files:**
- Create: `packages/core/src/tectonics.ts`
- Modify: `packages/core/src/index.ts`
- Modify: `packages/core/src/world-state.ts`
- Test: `packages/core/test/tectonics.test.ts`

**Interfaces:**
- Produces:
  - `TectonicCrustKind`, `TectonicBoundaryKind`, `VolcanoKind`, `VolcanoActivity`, `VolcanoTectonicSetting`, `SeismicHazardLevel`
  - `TectonicPlate`, `TectonicBoundary`, `Volcano`
  - `classifySeismicHazard(hazard0to255: number): SeismicHazardLevel`
  - `WorldCells`: `plateId: Uint8Array`, `crustType: Uint8Array`, `seismicHazard: Uint8Array`
  - `WorldState`: `tectonicPlates: TectonicPlate[]`, `tectonicBoundaries: TectonicBoundary[]`, `volcanoes: Volcano[]`

- [ ] **Step 1: Write failing core tests (`packages/core/test/tectonics.test.ts`)**
  Test `classifySeismicHazard` thresholds (`0 -> minimal`, `65 -> moderate`, `125 -> high`, `190 -> severe`), `createEmptyWorldCells(100)` zero-initializes `plateId`, `crustType`, `seismicHazard` as `Uint8Array(100)`, and `createEmptyWorldState` initializes `tectonicPlates`, `tectonicBoundaries`, `volcanoes` as empty arrays.
- [ ] **Step 2: Run test to verify it fails**
  Run: `pnpm test packages/core/test/tectonics.test.ts`
- [ ] **Step 3: Implement `packages/core/src/tectonics.ts`, export in `index.ts`, extend `world-state.ts`**
  Ensure every `WorldState` literal in `packages/generator` and tests gets the 3 new arrays (`tectonicPlates: []`, `tectonicBoundaries: []`, `volcanoes: []`).
- [ ] **Step 4: Run core & topology tests to verify green**
  Run: `pnpm test packages/core/test/tectonics.test.ts packages/generator/test/mesh-and-topology.test.ts`
- [ ] **Step 5: Commit**
  `git commit -m "feat(core): add tectonic plate, boundary, volcano and seismic data model"`

---

### Task 2: Super-Domain Kinematic Plate & Rifted-Continent Engine (`@fantasy-maps/generator`)

**Files:**
- Create: `packages/generator/src/tectonics.ts`
- Modify: `packages/generator/src/topology.ts`
- Modify: `packages/generator/src/index.ts`
- Modify: `packages/generator/test/mesh-and-topology.test.ts`
- Test: `packages/generator/test/tectonics.test.ts`

**Interfaces:**
- Consumes: `TectonicPlate`, `TectonicBoundary`, `Volcano`, `classifySeismicHazard` from `@fantasy-maps/core`; `createNoise2D` from `./noise.js`; `chaikinSmoothOpen` from `./spline.js`; `cloneBuiltInNamebases` / `generateName` from `./namebases.js` & `./naming.js`.
- Produces:
  - `TECTONIC_TEMPLATES: ReadonlySet<LandmassTemplate>`
  - `TECTONIC_REGIMES: Record<TectonicTemplateId, TectonicRegimeConfig>`
  - `generateTectonicTopology(state: WorldState, gen: HeightmapGenerator, rng: Prng): [number, number]`
  - Updated `remapWorldGeometry` & `rotateWorldState` in `packages/generator/src/index.ts` remapping `tectonicBoundaries`, `volcanoes`, and rotating plate velocity vectors.

- [ ] **Step 1: Write failing tectonic generator tests (`packages/generator/test/tectonics.test.ts`)**
  Test:
  - Across 12 seeds (`2026`, `42`, `101`, `1..9`) for `continents`: ≥4 visible plates, both convergent & divergent boundaries, genuine multi-continent separation (either ≥2 distinct major land components ≥7% of land each, OR ≥2 distinct continental-crust plates linked only by a narrow volcanic-arc isthmus/strait), land fraction within regime range, lowland/mountain hypsometry, peaks 2,000–4,800 m, ≥8 named volcanoes sited on elevated arc/rift/hotspot cells, seismic hazard significantly higher near active boundaries than stable plate interiors.
  - All 5 Wilson-cycle regimes (`continents`, `pangea`, `old-world`, `shattered`, `fractious`) pass regime invariants (`pangea` single dominant landmass + sea-ringed; `shattered` ≥4 landmasses + sea-ringed; `old-world` & `fractious` touch edges).
  - Non-tectonic templates (`mediterranean`, `atoll`, `taklamakan`) leave `tectonicPlates = []`, `volcanoes = []`, `plateId` & `seismicHazard` all zero.
  - Scale, latitude, and rotation invariance (`550 km` vs `12,000 km`, `equatorial` vs `polar`, `rotationQuarterTurns` 0..3) and `rescaleWorldState`/`rotateWorldState` remapping of `tectonicBoundaries` and `volcanoes`.
  - Runtime budget check: 32,000-cell `generateTopology` completes cleanly and quickly.
- [ ] **Step 2: Run test to verify it fails**
  Run: `pnpm test packages/generator/test/tectonics.test.ts`
- [ ] **Step 3: Implement `packages/generator/src/tectonics.ts` and wire into `topology.ts` & `index.ts`**
  - Super-domain `[-0.35 R, 1.35 R] × [-0.35, 1.35]` multi-seed composite FBM-warped plate assignment.
  - Rigid + Euler-rotation velocity fields `(vx, vy)`.
  - Proto-continental block construction + retro-drifted sampling `p_retro = p - Δd_P * v_P(p)` with divergent-only spreading clearance, conjugate passive margins, passive continental shelves & slopes, mid-ocean ridges + thermal abyssal deepening.
  - Boundary classification (`convergent-collision`, `convergent-subduction`, `divergent-ridge`, `divergent-rift`, `transform`) + multi-source geodesic Dijkstra propagation for Andean cordilleras, offshore trenches, Himalayan ranges/plateaus, curved oceanic volcanic island arcs (capable of forming Central America-style isthmuses), continental rifts, transform scarps, and continuous `seismicHazard` (0..255).
  - Mantle hotspot chains (1–3 per world).
  - Smoothed boundary polyline tracing (`state.tectonicBoundaries`) and well-spaced named volcano placement (`state.volcanoes`).
  - Update `mesh-and-topology.test.ts` so `continents`/`continent` allow natural/mixed borders while `pangea`, `shattered`, `archipelago`, and island templates remain sea-ringed.
- [ ] **Step 4: Run tectonic & topology tests, inspect multi-seed ASCII/metrics output, and tune**
  Run: `pnpm test packages/generator/test/tectonics.test.ts packages/generator/test/mesh-and-topology.test.ts`
- [ ] **Step 5: Commit**
  `git commit -m "feat(generator): implement plate-tectonic engine for Wilson-cycle templates"`

---

### Task 3: Lazy Geological GeoJSON, SDF Volcano Glyphs, Tile Pipeline & Spatial Index (`@fantasy-maps/tiles`)

**Files:**
- Modify: `packages/tiles/src/sdf-atlas.ts`
- Modify: `packages/tiles/src/symbol-buffer.ts`
- Modify: `packages/tiles/src/world-geojson.ts`
- Modify: `packages/tiles/src/tile-pipeline.ts`
- Modify: `packages/tiles/src/spatial-index.ts`
- Modify: `packages/tiles/src/index.ts`
- Test: `packages/tiles/test/tectonics-tile.test.ts`

**Interfaces:**
- Consumes: `Volcano`, `TectonicBoundary`, `SeismicHazardLevel`, `classifySeismicHazard` from `@fantasy-maps/core`.
- Produces:
  - `VOLCANO_ACTIVE_CHAR = '\uE004'`, `VOLCANO_DORMANT_CHAR = '\uE005'` in `sdf-atlas.ts`
  - `buildVolcanoesGeoJsonSource(state)`, `buildSeismicZonesGeoJsonSource(state)`, `buildFaultLinesGeoJsonSource(state)` in `world-geojson.ts`
  - `TilePipeline.setVolcanoesSource(...)`, `setSeismicSources(zones, faults)`, `compileVolcanoesTile(coord)`, `compileSeismicTile(coord)`
  - `HitTestResult`: `volcano: Volcano | null`, `seismicHazard: number`, `seismicHazardLevel: SeismicHazardLevel`, `tectonicPlateName: string | null`

- [ ] **Step 1: Write failing tiles tests (`packages/tiles/test/tectonics-tile.test.ts`)**
  Test:
  - Cold-load `TilePipeline` omits `polygons['seismic-zones']`, `lines['fault-lines']`, and `symbols['volcanoes']` (`undefined`).
  - `buildVolcanoesGeoJsonSource`, `buildSeismicZonesGeoJsonSource`, `buildFaultLinesGeoJsonSource` produce valid GeoJSON features for tectonic worlds and empty collections for non-tectonic worlds.
  - Calling `setVolcanoesSource` / `setSeismicSources` enables `compileVolcanoesTile`, `compileSeismicTile`, and subsequent `getTile` payloads with non-empty vertex/index buffers.
  - `SpatialIndex.hitTest` finds volcanoes near their `(lon, lat)` and reports `seismicHazard`, `seismicHazardLevel`, and `tectonicPlateName` on ground hits.
- [ ] **Step 2: Run test to verify it fails**
  Run: `pnpm test packages/tiles/test/tectonics-tile.test.ts`
- [ ] **Step 3: Implement SDF glyphs, symbol layout categories 30–33, lazy GeoJSON builders, `TilePipeline` hooks, and `SpatialIndex` indexing**
- [ ] **Step 4: Run tile tests to verify pass**
  Run: `pnpm test packages/tiles/test/`
- [ ] **Step 5: Commit**
  `git commit -m "feat(tiles): add lazy volcano and seismic zone tile builders and hit-testing"`

---

### Task 4: Renderer Shaders, All 4 Themes & In-Place Tile Patching (`@fantasy-maps/renderer`)

**Files:**
- Modify: `packages/renderer/src/default-shaders.ts`
- Modify: `packages/renderer/src/map-renderer.ts`
- Modify: `packages/renderer/src/themes/clean-atlas.ts`
- Modify: `packages/renderer/src/themes/fantasy-parchment.ts`
- Modify: `packages/renderer/src/themes/hypsometric-relief.ts`
- Modify: `packages/renderer/src/themes/biomes-climate.ts`

**Interfaces:**
- Consumes: `polygons['seismic-zones']` (categories `1..3`), `lines['fault-lines']`, `symbols['volcanoes']` (categories `30..33`).
- Produces:
  - `POLYGON_DEFAULT_FRAGMENT_GLSL` uniform `u_useSeismicPalette` (amber → burnt orange → crimson ramp).
  - `SYMBOL_DEFAULT_FRAGMENT_GLSL` active/dormant volcano icon coloring (category `32` dormant charcoal-ochre, category `33` active crimson-ember).
  - `MapRenderer.patchTileLine(coord, source, raw)` and `MapRenderer.patchTileSymbol(coord, source, raw)`.
  - Theme layers `seismic-zones`, `fault-lines`, and `volcanoes` (all `visible: false` by default) in all 4 built-in themes.

- [ ] **Step 1: Add shader uniforms & volcano symbol coloring in `default-shaders.ts`**
- [ ] **Step 2: Add `patchTileLine` and `patchTileSymbol` in `map-renderer.ts`**
  Update both live GPU VAOs/VBOs and `rawTileRetention` for WebGL context-loss recovery.
- [ ] **Step 3: Add `seismic-zones`, `fault-lines`, and `volcanoes` layers to all 4 built-in themes**
- [ ] **Step 4: Build renderer and run renderer tests**
  Run: `pnpm --filter @fantasy-maps/renderer build && pnpm test packages/renderer/test/`
- [ ] **Step 5: Commit**
  `git commit -m "feat(renderer): add seismic palette, volcano markers, theme layers and tile patching"`

---

### Task 5: Worker RPC, Store, Overlay Toggles, Feature Inspector & Map Legend (`@fantasy-maps/app`)

**Files:**
- Modify: `packages/app/src/worker/protocol.ts`
- Modify: `packages/app/src/worker/tile.worker.ts`
- Modify: `packages/app/src/worker/world.worker.ts`
- Modify: `packages/app/src/lib/worldStore.svelte.ts`
- Modify: `packages/app/src/lib/studioHelpers.ts`
- Modify: `packages/app/src/lib/components/StyleAndLayersPanel.svelte`
- Modify: `packages/app/src/lib/components/FeatureInspector.svelte`
- Modify: `packages/app/src/lib/map-legend.ts`
- Modify: `packages/app/src/lib/components/BiomeInfoPopover.svelte`
- Modify: `packages/app/src/lib/components/MapKeySample.svelte`
- Modify: `packages/app/src/lib/persistence/slices/world-recipe.ts`

**Interfaces:**
- Consumes: Lazy tile builders & `HitTestResult` fields from `@fantasy-maps/tiles`; `patchTileLine` & `patchTileSymbol` from `@fantasy-maps/renderer`; `Volcano` from `@fantasy-maps/core`.
- Produces:
  - Worker RPC: `enableVolcanoesOverlay`, `enableSeismicOverlay`, `tileLinePatch`, `tileSymbolPatch`.
  - UI overlays: `volcanoes` (`Volcanoes`) and `seismic-zones` (`Seismic Zones`) hidden when `!hasTectonics`.
  - `FeatureInspector` volcano detail card + seismic hazard readout on ground/settlement views.
  - `map-legend` volcano and seismic hazard legend entries.
  - `world.recipe` version `6 → 7`.

- [ ] **Step 1: Wire worker protocol, `tile.worker.ts`, `world.worker.ts`, and `worldStore.svelte.ts`**
  Keep base IndexedDB tiles clean (strip `seismic-zones`, `fault-lines`, `volcanoes` before caching base tile payload, just like `religions`).
- [ ] **Step 2: Wire `studioHelpers.ts`, `StyleAndLayersPanel.svelte`, `FeatureInspector.svelte`, `map-legend.ts`, `BiomeInfoPopover.svelte`, `MapKeySample.svelte`, and bump `world-recipe.ts` version to 7**
- [ ] **Step 3: Build app and run app unit tests**
  Run: `pnpm --filter @fantasy-maps/app build && pnpm test packages/app/test/`
- [ ] **Step 4: Commit**
  `git commit -m "feat(app): wire lazy volcano and seismic overlays, inspector and legend"`

---

### Task 6: Full Suite Verification, `owner-approved.ts` Reconciliation & Visual Render Inspection

**Files:**
- Modify (if stale entries exist): `packages/generator/test/helpers/owner-approved.ts`

- [ ] **Step 1: Run full monorepo build and test suite**
  Run: `pnpm -r build && pnpm test`
- [ ] **Step 2: Reconcile any stale Pangea-specific `continents-2026` expectations**
  Verify whether `owner-approved.ts` or any other calibration test fails solely due to the old Pangea settlement names in `continents-2026` vs. genuine generator issues; fix any genuine issues and clean up stale `owner-approved.ts` lines.
- [ ] **Step 3: Generate visual PNG renders for user inspection**
  Render hypsometric + relief PNGs (into scratch/artifacts directory) for `continents` across seed `2026` plus 5–6 diverse seeds (including checking ocean separation, conjugate margins, mountain belts, and Americas-like volcanic-arc bridges) and the other 4 Wilson-cycle templates (`pangea`, `old-world`, `shattered`, `fractious`), plus report generation timings and land-share stats so the user can inspect and tune land percentages if desired.
- [ ] **Step 4: Re-verify full build & test suite after any final adjustments and commit**
