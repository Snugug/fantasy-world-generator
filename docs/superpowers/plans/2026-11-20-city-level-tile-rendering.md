# Sub-project 2 — Seamless Street-Level City Tile Rendering Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the brown settlement polygon blob with deterministic, tile-anchored, culture-specific street-level city geometry (buildings, blocks, walls, waterworks, streets, landmarks, micro-labels) synthesized lazily on demand and rendered seamlessly across `z10..z20` in WebGL2 across all 27 architectural styles and all 4 built-in map themes.

**Architecture:** `@fantasy-maps/core` defines the `RealizedSettlementGeometry` schema in `Int16` local tangent-plane meters (`0.25 m` resolution) and `SettlementGeometryResolver` boundary. `@fantasy-maps/generator` synthesizes all 27 architectural styles lazily from `settlement.citySeed`, incoming macro routes, waterbodies, and `smoothGroundElevation`. `@fantasy-maps/tiles` removes the `settlements` brown blob, raises `geojson-vt` to `z20`, projects city meters directly into GPU tile buffers (`city-ground`, `city-water`, `city-streets`, `city-walls`, `city-buildings`, `city-details`, `city-micro-labels`), and resolves ward/landmark/building hit-tests in `<1 ms`, while `@fantasy-maps/renderer` and `@fantasy-maps/app` drive theme-harmonized shaders, progressive `z10..z16` symbol fades, and inspector telemetry.

**Tech Stack:** TypeScript, WebGL2 / GLSL `300 es`, `earcut`, `geojson-vt`, `@mapbox/tiny-sdf`, `potpack`, `rbush`, `kdbush`, Svelte 5 Runes, Vitest, Playwright.

**Spec:** [2026-11-20-city-level-tile-rendering-design.md](../specs/2026-11-20-city-level-tile-rendering-design.md)

## Global Constraints

- **Worktree isolation:** All work happens inside `.worktrees/city-level-tiles` (`feat/city-level-tiles`). `packages/generator/src/rail.ts` and `packages/generator/test/rail-engineering.test.ts` remain untouched.
- **Zero macro perturbation:** `generateWorld()` leaves `Settlement.realizedGeometry` as `null` (`+0 ms` macro generation overhead, golden SHA-256 world hash unchanged).
- **Zero-generator tile boundary:** `@fantasy-maps/tiles` has zero runtime dependency on `@fantasy-maps/generator`; synthesis is injected via `SettlementGeometryResolver`.
- **Coordinate precision:** Local tangent-plane meters quantized as `Int16Array` at `CITY_METER_SCALE = 4` (`0.25 m` per unit, clamped to `[-32767, 32767]`).
- **27-style & scale fidelity:** Villages (`< 2,500`, non-municipal) and always-unwalled traditions (`maya`, `polynesian`, `hillside-burrow`, `sylvan-canopy`, `naga-amphibious`) emit `0` walls; `nomadic` walls only capital `baliq` cores; `central-mexican` emits `chinampa` canals strictly on wetland/canal sites.
- **Standard sandbox & uncommitted delivery during overnight run:** Run builds/tests inside standard sandbox (`BypassSandbox: false`) and leave all edits verified cleanly on disk without modifying files outside `.worktrees/city-level-tiles`.

---

### Task 1: `@fantasy-maps/core` — Quantized City Geometry Seam & `Settlement.realizedGeometry`

**Files:**
- Create: `packages/core/src/city-geometry.ts`
- Modify: `packages/core/src/ontology.ts:825`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/city-geometry.test.ts`

**Interfaces:**
- Consumes: `offsetLonLatMeters`, `degToRad`, `EARTH_RADIUS_METERS` from `./geo.js`; `ArchitecturalStyle`, `InstitutionKind`, `InstitutionScale`, `Settlement`, `SettlementScaleBand`, `UrbanDensity`, `WallMaterial`, `WardLandUse`, `WealthStratum` from `./ontology.js`; `WorldState` from `./world-state.js`.
- Produces: `CITY_METER_SCALE`, `CITY_MAX_QUANTIZED`, `ARCHITECTURAL_LABEL_EXTRA_CHARS`, `RealizedSettlementGeometry`, `SettlementGeometryResolver`, `quantizeCityMeters`, `dequantizeCityMeters`, `localMetersToLonLat`, `lonLatToLocalMeters`, `encodeMeterRing`, `decodeMeterRing`, `encodeMeterPolyline`, `decodeMeterPolyline`, `computeQuantizedBoundsMeters`, `pointInQuantizedRing`, `pointInQuantizedPolygon`.

- [ ] **Step 1: Write failing core tests (`packages/core/test/city-geometry.test.ts`)**

Test quantization round-trip (`|dequantizeCityMeters(quantizeCityMeters(m)) - m| <= 0.125`), clamping at `±32767`, `localMetersToLonLat` ↔ `lonLatToLocalMeters` accuracy `< 0.05 m` at `0°`, `41°`, and `62°` latitudes, `encodeMeterRing`/`decodeMeterRing`, `pointInQuantizedPolygon` with courtyard holes, and verify `ARCHITECTURAL_LABEL_EXTRA_CHARS` covers every non-ASCII codepoint returned by `resolveInstitutionLabel` across all 27 styles × 48 institution kinds × 4 scales.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --dir .worktrees/city-level-tiles exec vitest run packages/core/test/city-geometry.test.ts`
Expected: FAIL because `city-geometry.ts` does not exist yet.

- [ ] **Step 3: Implement `packages/core/src/city-geometry.ts`, update `ontology.ts` & `index.ts`**

Implement all types verbatim from Spec §1.3, coordinate helpers (`CITY_METER_SCALE = 4`, `quantizeCityMeters` clamping to `[-32767, 32767]` with `-0` normalization, tangent-plane `lonLatToLocalMeters` / `localMetersToLonLat`, `Int16Array` ring/polyline encoders & decoders, ray-casting `pointInQuantizedPolygon`), export `ARCHITECTURAL_LABEL_EXTRA_CHARS = 'āēīōūĀĒĪŌŪöüäÖÜÄéʻ’–—'`, update `Settlement.realizedGeometry: RealizedSettlementGeometry | null`, and export from `packages/core/src/index.ts`.

- [ ] **Step 4: Build & verify core tests pass**

Run:
`pnpm --dir .worktrees/city-level-tiles --filter @fantasy-maps/core build`
`pnpm --dir .worktrees/city-level-tiles exec vitest run packages/core/test/city-geometry.test.ts packages/core/test/world-state.test.ts packages/core/test/prng-and-geo.test.ts`
Expected: PASS (0 failures).

---

### Task 2: `@fantasy-maps/generator` — Site Context, 2D Geometry Helpers & 27 Architectural Profiles

**Files:**
- Create: `packages/generator/src/city/geom-helpers.ts`
- Create: `packages/generator/src/city/site-context.ts`
- Create: `packages/generator/src/city/style-profiles.ts`
- Test: verified via Task 4 test suite (`packages/generator/test/city-synthesis.test.ts`)

**Interfaces:**
- Consumes: `ARCHITECTURAL_STYLES`, `lonLatToLocalMeters`, `localMetersToLonLat`, `resolveSettlementScaleBand`, `ArchitecturalStyle`, `Settlement`, `WorldState` from `@fantasy-maps/core`; `getArchitecturalStyleSpec` from `../architectural-styles.js`; `groundElevationAt` from `../terrain-ground.js`.
- Produces: `CitySiteContext`, `buildCitySiteContext(state, settlement)`, `CITY_STYLE_PROFILES`, `CityStyleProfile`, plus pure 2D polygon/clipping helpers (`rectPoly`, `regularPoly`, `ellipsePoly`, `annularRingWithHole`, `lShapePoly`, `uShapePoly`, `gearPoly`, `teardropPoly`, `pointInPoly`, `clipPolylineAgainstPolys`, `ensureClosedUniqueRing`, `polygonCentroid`, `polygonSignedArea`).

- [ ] **Step 1: Implement `geom-helpers.ts`** — pure 2D meter-plane geometry builders, point-in-polygon, segment intersection, polyline-against-polygon clipping, ring inset, centroid/area, and degenerate ring sanitation.
- [ ] **Step 2: Implement `site-context.ts`** — converts `settlement.boundaryPolygon` into local meters scaled by `footprintScaleMultiplier`, builds nearby waterbody rings (`waterPolygons`), computes `isInWater(x, y)` and shoreline bearing, extracts incoming `land` / `rail` / `water` route approach bearings, clips nearby `state.rivers` segments, and builds a `17×17` `groundElevationAt` grid with `sampleElevation(x, y)`, `uphillAngleRad`, and `contourAngleRad`.
- [ ] **Step 3: Implement `style-profiles.ts`** — defines `CITY_STYLE_PROFILES` for all 27 `ArchitecturalStyle` values, encoding each tradition's `buildingArchetype`, `buildingKind`, street widths, block scale, courtyard probability, density, plaza/wall shapes, fort node style, subsurface flavor, and waterworks flavor matching Spec §2.5.

---

### Task 3: `@fantasy-maps/generator` — Spatial Wards, 17 Street Patterns, Fortifications & Waterworks

**Files:**
- Create: `packages/generator/src/city/wards-and-blocks.ts`
- Create: `packages/generator/src/city/street-networks.ts`
- Create: `packages/generator/src/city/walls-and-water.ts`

**Interfaces:**
- Consumes: `CitySiteContext` (`site-context.ts`), `CityStyleProfile` (`style-profiles.ts`), `geom-helpers.ts`, `encodeMeterRing`, `encodeMeterPolyline`, `WardSpatialScoring`, `createPrng`, `deriveSeed`.
- Produces: `partitionCityWards(ctx, profile, rng)`, `generateStreetNetwork(ctx, profile, wards, rng)`, `generateWallsAndWater(ctx, profile, streets, wards, rng)`.

- [ ] **Step 1: Implement `wards-and-blocks.ts`** — Voronoi/sector partitioning of the settlement envelope matched to `settlement.wards` via `WardSpatialScoring` (`centerBias`, `plazaBias`, `wallEdgeBias`, `waterBias`, `elevationBias`, `routeApproachBias`), dry-land clipped (allowing `naga-amphibious` water overlap), plus central plaza, parks, gardens, fields, terraces, and canopy-zone crown discs.
- [ ] **Step 2: Implement `street-networks.ts`** — explicit network generators for all 17 `StreetNetworkPattern` archetypes with style differentiation, incoming road bearing snapping, river-crossing `'bridge'` generation, `'rail-spur'` generation for rail-connected settlements, `'canopy-walk'` for sylvan canopy, and `'subterranean'` corridors for subsurface traditions.
- [ ] **Step 3: Implement `walls-and-water.ts`** — fortification circuit generator obeying `wallTopology`, `scaleBand !== 'village'`, always-unwalled style exemptions, and nomadic capital-only `baliq` rule; gatehouses at arterial intersections; evenly spaced towers/bastions; plus moats, canals, site-gated *chinampas*, *barays*, *stepwells*, *aguadas*, tidal pools, aqueducts, and shoreline/river quays.

---

### Task 4: `@fantasy-maps/generator` — Landmarks (48 Kinds), Building Grammars & Synthesizer Orchestrator

**Files:**
- Create: `packages/generator/src/city/landmarks.ts`
- Create: `packages/generator/src/city/buildings.ts`
- Create: `packages/generator/src/city/synthesize-city.ts`
- Create: `packages/generator/src/city/index.ts`
- Modify: `packages/generator/src/index.ts` (barrel export + clear unpinned `s.realizedGeometry = null` in `remapWorldGeometry`)
- Test: `packages/generator/test/city-synthesis.test.ts`

**Interfaces:**
- Consumes: `@fantasy-maps/core` types + `selectStyleSignatureInstitutions`, `resolveInstitutionLabel`, `buildCitySiteContext`, `partitionCityWards`, `generateStreetNetwork`, `generateWallsAndWater`.
- Produces: `synthesizeSettlementGeometry(state: WorldState, settlement: Settlement): RealizedSettlementGeometry` exported from `@fantasy-maps/generator`.

- [ ] **Step 1: Write failing generator tests (`packages/generator/test/city-synthesis.test.ts`)**

Test determinism, all 27 architectural styles × 4 scale bands, non-degenerate closed rings, scaling building counts (`village` 30–80, `town` 120–350, `city` 400–900, `metropolis` 900–1,800), wall exemptions (all villages, 5 always-unwalled styles, nomadic non-capital vs capital), dry-land shoreline clipping vs `naga-amphibious`, site-gated `chinampa` canals on `central-mexican`, subterranean corridors, `footprintScaleMultiplier` ordering, incoming rail spur + station alignment, localized labels, and `< 15 ms` metropolis synthesis timing.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --dir .worktrees/city-level-tiles exec vitest run packages/generator/test/city-synthesis.test.ts`
Expected: FAIL because `synthesizeSettlementGeometry` does not exist yet.

- [ ] **Step 3: Implement `landmarks.ts`, `buildings.ts`, `synthesize-city.ts`, `city/index.ts`, and `packages/generator/src/index.ts` updates**

- `landmarks.ts`: places every `settlement.institutions` item + deduplicated eligible `selectStyleSignatureInstitutions` in its assigned `wardId`, with multi-part architectural footprints covering all 48 `InstitutionKind`s styled per tradition and named via `resolveInstitutionLabel`.
- `buildings.ts`: fast cell-bucket spatial grid filling blocks/lanes with style-specific footprints (`insulae`, burgage ribbons, inward courtyard houses, longhouses, *ger* tent circles, terraced roomblocks + sunken *kivas*, turf *smials*, canopy decks, Voronoi/hex hive cells, Fibonacci flora pods, gear modules, `3.2×` cyclopean monoliths) plus dense urban block/pad ground patches.
- `synthesize-city.ts`: orchestrates all stages deterministically, computes tight `boundsMeters`, emits `'ward'` (`minZoom: 14`) and `'landmark'` (`minZoom: 15..16`) micro-labels.
- `packages/generator/src/index.ts`: exports `./city/index.js` and resets `if (!s.pinned) s.realizedGeometry = null;` in `remapWorldGeometry`.

- [ ] **Step 4: Build & verify generator tests pass**

Run:
`pnpm --dir .worktrees/city-level-tiles --filter @fantasy-maps/core build`
`pnpm --dir .worktrees/city-level-tiles --filter @fantasy-maps/generator build`
`pnpm --dir .worktrees/city-level-tiles exec vitest run packages/generator/test/city-synthesis.test.ts packages/generator/test/architectural-styles.test.ts packages/generator/test/world-generation.test.ts`
Expected: PASS (0 failures).

---

### Task 5: `@fantasy-maps/tiles` — Remove Brown Blob, Raise Ceiling to `z20` & Direct City Tile Compiler

**Files:**
- Create: `packages/tiles/src/city-tile.ts`
- Modify: `packages/tiles/src/world-geojson.ts` (remove `settlementFootprints` / `settlements` property)
- Modify: `packages/tiles/src/tile-pipeline.ts` (remove `'settlements'`, add city sources, `geojsonvt` `maxZoom: 20`, append `ARCHITECTURAL_LABEL_EXTRA_CHARS` + ward names to glyph atlas, wire `SettlementGeometryResolver`, build settlement `RBush`)
- Modify: `packages/tiles/src/symbol-buffer.ts` (emit burg icons as `category = 10 + category`, support `category = 20` ward & `category = 21` landmark micro-labels without fixed `zoomGrow` bloat at `z14+`)
- Modify: `packages/tiles/src/index.ts` (export `./city-tile.js`)
- Modify: `packages/tiles/test/terrain-and-geometry.test.ts` (update GeoJSON source assertions without `settlements`)
- Test: `packages/tiles/test/city-tile.test.ts`

**Interfaces:**
- Consumes: `RealizedSettlementGeometry`, `SettlementGeometryResolver`, `ARCHITECTURAL_LABEL_EXTRA_CHARS`, `dequantizeCityMeters`, `localMetersToLonLat`, `tileXYToBounds`, `lonLatToTileLocal` from `@fantasy-maps/core`; `extrudeVtLines`, `triangulateVtPolygons`, `layoutTileSymbols`.
- Produces: `SettlementBBoxIndex`, `buildSettlementBBoxIndex(state)`, `compileCityTileLayers(state, coord, index, atlas, resolveGeometry)` producing `{ polygons: Record<string, PolygonGpuBuffers>; lines: Record<string, LineGpuBuffers>; symbols: Record<string, SymbolGpuBuffers> }`.

- [ ] **Step 1: Write failing tests in `packages/tiles/test/city-tile.test.ts` & update `terrain-and-geometry.test.ts`**

Assert `buildWorldGeoJsonSources` no longer emits `settlements`, `TilePipeline` emits `city-ground`, `city-water`, `city-buildings`, `city-streets`, `city-walls`, `city-details`, `city-micro-labels`, `z < 10` returns empty city buffers, `z >= 10` compiles non-empty progressive city geometry through `z20`, cross-tile clipping preserves geometry cleanly across adjacent tiles, and `glyphAtlas` covers `ARCHITECTURAL_LABEL_EXTRA_CHARS`.

- [ ] **Step 2: Implement `city-tile.ts`, update `world-geojson.ts`, `tile-pipeline.ts`, `symbol-buffer.ts`, `index.ts`**

Implement Sutherland-Hodgman polygon clipping, Liang-Barsky polyline clipping, exact Mercator meter-to-tile projection, drop-shadow + roof + outline emission with Spec §3.3 attribute packing (`a_meta`), and `z10..z20` LOD filtering.

- [ ] **Step 3: Build & verify tile tests pass**

Run:
`pnpm --dir .worktrees/city-level-tiles --filter @fantasy-maps/tiles build`
`pnpm --dir .worktrees/city-level-tiles exec vitest run packages/tiles/test/city-tile.test.ts packages/tiles/test/terrain-and-geometry.test.ts`
Expected: PASS.

---

### Task 6: `@fantasy-maps/tiles` — Street-Level Spatial Hit-Testing (`SpatialQueryEngine`)

**Files:**
- Modify: `packages/tiles/src/spatial-index.ts`
- Modify: `packages/tiles/test/symbols-and-hit-test.test.ts`

**Interfaces:**
- Consumes: `Culture`, `CityBuildingKind`, `InstitutionKind`, `InstitutionScale`, `RealizedSettlementGeometry`, `SettlementGeometryResolver`, `UrbanDensity`, `WardLandUse`, `WealthStratum`, `lonLatToLocalMeters`, `pointInQuantizedPolygon`, `pointInQuantizedRing` from `@fantasy-maps/core`.
- Produces: Extended `HitTestResult` (`culture`, `ward`, `landmark`, `building`) and `new SpatialQueryEngine(state, resolveSettlementGeometry?)`.

- [ ] **Step 1: Update `symbols-and-hit-test.test.ts` with failing tests for removed `settlements` source + `<1 ms` ward, landmark, and building hit-testing at `z >= 11` (and `null` micro hits below `z11`)**
- [ ] **Step 2: Extend `SpatialQueryEngine` in `packages/tiles/src/spatial-index.ts`** — resolve `culture` from `settlement.cultureId ?? cells.cultureId[cellId]`; when `zoom >= 11` and inside a settlement, convert `(lon, lat)` to local meters and test `landmarks` -> `buildings` -> `wards`.
- [ ] **Step 3: Build & verify `symbols-and-hit-test.test.ts` passes**

Run:
`pnpm --dir .worktrees/city-level-tiles --filter @fantasy-maps/tiles build`
`pnpm --dir .worktrees/city-level-tiles exec vitest run packages/tiles/test/symbols-and-hit-test.test.ts`
Expected: PASS (`<1 ms` hit-test latency).

---

### Task 7: `@fantasy-maps/renderer` — City Shaders (27-Style Palette LUT), Symbol Fades, `z20` Tiles & Themes

**Files:**
- Create: `packages/renderer/src/city-shaders.ts`
- Modify: `packages/renderer/src/default-shaders.ts` (category buckets in `SYMBOL_VERTEX_GLSL` / `SYMBOL_DEFAULT_FRAGMENT_GLSL` for burg icons `11..14`, macro city text `1..4`, realm `5`, ward/landmark micro-labels `20..21`)
- Modify: `packages/renderer/src/map-renderer.ts:446` (`visibleTiles(20)`)
- Modify: `packages/renderer/src/themes/clean-atlas.ts`
- Modify: `packages/renderer/src/themes/fantasy-parchment.ts`
- Modify: `packages/renderer/src/themes/hypsometric-relief.ts`
- Modify: `packages/renderer/src/themes/biomes-climate.ts`
- Modify: `packages/renderer/src/index.ts`
- Modify: `packages/renderer/test/map-renderer.test.ts`

- [ ] **Step 1: Update `packages/renderer/test/map-renderer.test.ts` for removed `settlements`, new `city-*` layers across all 4 themes, `visibleTiles(20)`, and `city-shaders.ts` GLSL validation**
- [ ] **Step 2: Create `packages/renderer/src/city-shaders.ts`** — `CITY_POLYGON_VERTEX_GLSL`, `CITY_POLYGON_FRAGMENT_GLSL` (27-style architectural LUT + `u_themeMode` 0..3 harmonization + zoom fade), `CITY_LINE_VERTEX_GLSL`, `CITY_LINE_FRAGMENT_GLSL` (physical width extrusion, street casings, bridge decks, dashed subsurface lines, wall materials, crisp building outlines), `CITY_MICRO_SYMBOL_VERTEX_GLSL` / `SYMBOL_*` updates.
- [ ] **Step 3: Update `default-shaders.ts`, `map-renderer.ts` (`visibleTiles(20)`), `index.ts`, and all 4 theme specs** — replace `settlements` with `city-ground`, `city-water`, `city-streets`, `city-walls`, `city-buildings`, `city-details`, and add `city-micro-labels` after `city-labels`.
- [ ] **Step 4: Build & verify renderer tests pass**

Run:
`pnpm --dir .worktrees/city-level-tiles --filter @fantasy-maps/renderer build`
`pnpm --dir .worktrees/city-level-tiles exec vitest run packages/renderer/test/map-renderer.test.ts packages/renderer/test/camera-cache-shader.test.ts`
Expected: PASS (0 shader diagnostics across all 4 themes).

---

### Task 8: `@fantasy-maps/app` — Worker LRU Cache, Protocol `cultures`, Overlays & `FeatureInspector`

**Files:**
- Modify: `packages/app/src/worker/protocol.ts` (`WorldSummary.cultures`)
- Modify: `packages/app/src/worker/world.worker.ts` (24-city LRU cache shared between `TilePipeline` & `SpatialQueryEngine`, cleared on `generate` / `rescale` / `recomputeClimate` / `rotate`, emit `cultures`)
- Modify: `packages/app/src/lib/studioHelpers.ts` (`city-labels` overlay toggles `['city-labels', 'city-micro-labels']`)
- Modify: `packages/app/src/lib/components/FeatureInspector.svelte` (display architectural style & culture, localized institution labels via `resolveInstitutionLabel`, hovered ward/landmark/building readout inside scrollable `settlement-card`)
- Modify: `packages/app/test/studio-helpers.test.ts`

- [ ] **Step 1: Update `packages/app/test/studio-helpers.test.ts` for `['city-labels', 'city-micro-labels']`**
- [ ] **Step 2: Update `protocol.ts`, `world.worker.ts`, `studioHelpers.ts`, and `FeatureInspector.svelte`**
- [ ] **Step 3: Build & verify all `@fantasy-maps/app` unit tests pass**

Run:
`pnpm --dir .worktrees/city-level-tiles --filter @fantasy-maps/app build`
`pnpm --dir .worktrees/city-level-tiles exec vitest run packages/app/test/*.test.ts`
Expected: PASS.

---

### Task 9: End-to-End Browser Verification & Visual Inspection

**Files:**
- Modify / Create: `packages/app/e2e/city-tiles.spec.ts` (verify no brown blob at `z8`, progressive city appearance across `z11..z18`, theme switching to `Fantasy Parchment`, `FeatureInspector` architectural style + ward/landmark hover telemetry, `0` console/page errors, capture PNG screenshots to inspect visually)

- [ ] **Step 1: Build full monorepo**

Run: `pnpm --dir .worktrees/city-level-tiles build`

- [ ] **Step 2: Run E2E suites (existing `app.spec.ts` + new `city-tiles.spec.ts`)**

Run: `pnpm --dir .worktrees/city-level-tiles test:e2e`
Expected: PASS with `0` console/page errors.

- [ ] **Step 3: Visually inspect rendered screenshots via `read_file`**

Capture screenshots at `z8` (confirm no brown blob), `z12` (transitioning city plan), `z16` (buildings, streets, walls, waterworks, micro-labels in `Political` and `Fantasy Parchment`), and across multiple cultures; inspect each image directly and fix any visual defects found.

- [ ] **Step 4: Run final full package verification across `@fantasy-maps/core`, `@fantasy-maps/tiles`, `@fantasy-maps/renderer`, `@fantasy-maps/app`, and non-rail `@fantasy-maps/generator` suites, confirm root checkout and `rail.ts` are untouched, and report exact results.**
