# Cartography, Azgaar FMG Fidelity, Shaders & UI Overhaul Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate circular/boxy landmass generation, pixelated coastlines, straight-line roads/rivers/borders, low-resolution pimpled relief shading, jagged biome honeycombs, border-drawn coastlines, square map dimensions, `"FMG"` style labels, `Jump & Inspect Capital`, and the GLSL Studio UI across the monorepo, defaulting maps to crisp 25,000-cell widescreen (`16:9`) cartography verified in real Chrome via DevTools MCP.

**Architecture:**
1. `@fantasy-maps/core` & `@fantasy-maps/generator` adopt widescreen `16:9` Mercator bounds (`[-30..30, 28..54]`), `25,000` default cells with fast allocation-free mesh relaxation, Azgaar FMG's true FIFO-BFS & frontier-march `HeightmapGenerator` engine with cell-count-invariant decay across **all 14 FMG landmass templates**, 2-pass ecological biome despiking, and centripetal Catmull-Rom cubic spline geometry for coastlines, rivers, land roads, sea lanes, and settlement footprints.
2. `@fantasy-maps/tiles` upgrades terrain tiles to `258×258` (`256` inner + `1px` skirt) using cached `d3-delaunay` C1 Hermite gradient interpolation (zero `1/u^2` Voronoi cell pimples), lowers `geojson-vt` simplification `tolerance` to `0.25`, adds bounded `map-ocean` & `map-frame` vector sources, strips `meta.bounds` segments from `coastlines`, and dissolves/smooths `biomes`, `polities`, and `borders` via shared topological edge chains.
3. `@fantasy-maps/renderer` renames all built-in styles without `"FMG"` (`Political Atlas`, `Ancient Parchment`, `Hypsometric Relief`, `Biomes & Climate`), renders a distinct neutral studio matte outside `meta.bounds` with a crisp `map-frame` neatline, replaces the boxy 12-ray `max()` coastal shelf pass with a smooth 24-tap multi-ring weighted bathymetric shelf gated strictly inside `meta.bounds`, and renders high-resolution multi-directional ridge hillshading above `biomes` and `polities` at all zoom levels.
4. `@fantasy-maps/app` deletes `ShaderStudioPanel.svelte` and the `Jump & Inspect Capital` button, exposes all 14 landmass templates and a `10,000–60,000` cell slider (`25,000` default), and verifies all interactions in unit and Playwright E2E suites plus live Chrome DevTools inspection.

**Tech Stack:** TypeScript 5.7, pnpm workspaces, `d3-delaunay`, `geojson-vt`, `earcut`, `kdbush`, `rbush`, WebGL2 (`#version 300 es`), Svelte 5 Runes, Vite 6, Vitest, Playwright, Chrome DevTools MCP.

**Spec:** `docs/superpowers/specs/2026-11-13-webgl-viewport-and-macro-generator-design.md`

## Global Constraints

- `@fantasy-maps/core` has zero external runtime dependencies.
- `@fantasy-maps/renderer` depends only on `@fantasy-maps/core` (zero generator/tile-builder dependencies); keep `MapStyleSpec` programmatic shader support intact in `@fantasy-maps/renderer` while removing all GLSL Studio UI from `@fantasy-maps/app`.
- Preserve all orthogonal settlement ontology invariants (`wealthShares` sum to `1.0`, zero `x-y` doublets, zero `grand-*` scale prefixes, no `'fortress'` `MilitaryInstitutionKind`, no `'citadel'` `WallTopology`).
- None of the built-in style display names or IDs may contain `"FMG"`.
- Default `targetCellCount` must be `25_000`, and `@fantasy-maps/core` + `@fantasy-maps/app` must support selectable cartographic sheet dimensions (`16:9` Widescreen, `4:3` Classic Atlas, ISO `A4` Landscape & Portrait, and `US Letter` Landscape & Portrait) via `MAP_ASPECT_PRESETS` and `computeBoundsForAspect`.

---

### Task 1: Core & Generator — Widescreen 16:9 Bounds, 25k Fast Mesh, Azgaar FMG 14-Template Heightmap Engine, Curved Splines & Biome Despiking

**Files:**
- Modify: `packages/core/src/world-state.ts`
- Modify: `packages/core/test/world-state.test.ts`
- Create: `packages/generator/src/spline.ts`
- Modify: `packages/generator/src/mesh.ts`
- Modify: `packages/generator/src/topology.ts`
- Modify: `packages/generator/src/biomes.ts`
- Modify: `packages/generator/src/hydrology.ts`
- Modify: `packages/generator/src/routes.ts`
- Modify: `packages/generator/src/settlement-ontology.ts`
- Modify: `packages/generator/src/index.ts`
- Modify: `packages/generator/test/mesh-and-topology.test.ts`
- Modify: `packages/generator/test/climate-hydrology-biomes.test.ts`
- Modify: `packages/generator/test/world-generation.test.ts`

**Interfaces:**
- Produces in `@fantasy-maps/core`:
  - `export const LANDMASS_TEMPLATES = ['continents', 'continent', 'old-world', 'pangea', 'archipelago', 'shattered', 'fractious', 'mediterranean', 'inland-sea', 'peninsula', 'isthmus', 'high-island', 'low-island', 'volcano', 'atoll', 'taklamakan'] as const;`
  - `export type LandmassTemplate = (typeof LANDMASS_TEMPLATES)[number];`
  - `createDefaultGenerationParams(seed)` -> `bounds: { minLon: -30, minLat: 28, maxLon: 30, maxLat: 54 }`, `targetCellCount: 25_000`, `template: 'continents'`.
- Produces in `@fantasy-maps/generator`:
  - `sampleCentripetalCatmullRom(points: ReadonlyArray<readonly [number, number]>, subdivisionsPerSegment: number, closed?: boolean): Array<[number, number]>`
  - `chaikinSmoothOpen(points: ReadonlyArray<readonly [number, number]>, iterations: number): Array<[number, number]>`
  - `chaikinSmoothClosed(ring: ReadonlyArray<readonly [number, number]>, iterations: number): Array<[number, number]>`
  - `generateTopology` supporting all 16 `LandmassTemplate` values (14 canonical FMG templates + `'continent'` & `'inland-sea'` aliases) using true FIFO BFS `addHill`/`addPit`, frontier-march `addRange`/`addTrough`, curved variable-width `addStrait`, `mask(power)`, `invert(prob, axes)`, `modify(range, add, mult)`, `smooth(fr)`, and cell-count-scaled decay (`Math.pow(basePower, Math.sqrt(5000 / Math.max(500, n)))`).

- [ ] **Step 1: Write failing tests in `packages/core/test/world-state.test.ts` and `packages/generator/test/*.test.ts`**
  - Assert default `bounds` has ~`16:9` Mercator aspect ratio (`1.70 <= mercatorSpanX / mercatorSpanY <= 1.85`), `targetCellCount === 25_000`, `template === 'continents'`, and `LANDMASS_TEMPLATES` includes all 14 canonical templates (`continents`, `old-world`, `pangea`, `archipelago`, `shattered`, `fractious`, `mediterranean`, `peninsula`, `isthmus`, `high-island`, `low-island`, `volcano`, `atoll`, `taklamakan`) plus backward-compatible `'continent'` and `'inland-sea'`.
  - Assert `buildMesh` generates `25,000` cells deterministically in `< 500ms`.
  - Assert all 14 FMG landmass templates produce valid distinct land fractions (`0.03 <= landFraction <= 0.88`), non-circular silhouettes (coastal perimeter irregularity / multi-basin variance), and allow boundary-touching land on `peninsula`, `isthmus`, `mediterranean`, `old-world`, and `taklamakan`.
  - Assert `sampleCentripetalCatmullRom` produces smooth curved multi-point polylines for rivers, roads, sea lanes, coastlines, and settlement boundaries (`settlement.boundaryPolygon.length >= 24`, road vertex count `>= 6 * (cellPath.length - 1)`, dry-land road segment safety preserved).
  - Assert 2-pass biome despiking eliminates isolated single-cell biome speckles on non-pinned homogeneous neighborhoods while preserving `PIN_BIOME`.

- [ ] **Step 2: Run Vitest on `core` and `generator` to verify failure**
  - Run: `pnpm --filter @fantasy-maps/core exec vitest run`
  - Run: `pnpm --filter @fantasy-maps/generator exec vitest run`

- [ ] **Step 3: Implement `world-state.ts`, `spline.ts`, `mesh.ts`, `topology.ts`, `biomes.ts`, `hydrology.ts`, `routes.ts`, and `settlement-ontology.ts`**
  - Update `packages/core/src/world-state.ts` with `LANDMASS_TEMPLATES`, widescreen `16:9` bounds `{ minLon: -30, minLat: 28, maxLon: 30, maxLat: 54 }`, and `targetCellCount: 25_000`.
  - Implement `packages/generator/src/spline.ts` with centripetal Catmull-Rom (`alpha = 0.5`) open and closed curve samplers plus Chaikin helpers.
  - Optimize `packages/generator/src/mesh.ts` to compute Lloyd centroids in-place from `voronoi.cellPolygon(c)` (1 relaxation pass when `cellCount >= 18_000`, 2 passes below `18_000`) and integer-grid numeric hash vertex deduplication.
  - Rewrite `packages/generator/src/topology.ts` with Azgaar FMG's full `HeightmapGenerator` step DSL (true FIFO BFS queue index `let head = 0; while (head < queue.length)`, cell-count-invariant `blobPower` & `linePower`, curved `addRange`/`addTrough`/`addStrait`, `invert`, `modify`, `smooth`, elliptical/domain-warped `mask`) and authentic multi-step recipes for all 14 FMG landmass templates + multi-scale coastal domain-warped FBM. Do NOT clamp `cellBoundaryFlags` to ocean on boundary-spanning templates (`old-world`, `mediterranean`, `inland-sea`, `peninsula`, `isthmus`, `taklamakan`, `fractious`).
  - Add 2-pass neighbor majority-vote despiking to `packages/generator/src/biomes.ts` (respecting `PIN_BIOME`, ocean, and lakes).
  - Upgrade `hydrology.ts` coastline/lake contour smoothing (preserving straight segments where both vertices lie on `meta.bounds`, applying fractal midpoint displacement + centripetal Catmull-Rom smoothing on interior shore edges) and river meander + Catmull-Rom splines (dry-land verified, monotonic discharge).
  - Upgrade `routes.ts` (`buildSafeLandCoordinates` and `buildSafeSeaCoordinates`) with terrain-deflected midpoint offsets + centripetal Catmull-Rom splines (`8` subdivisions per cell step, dry-land / ocean segment verified with safe local fallback).
  - Smooth `buildSettlementBoundary` in `settlement-ontology.ts` via closed centripetal Catmull-Rom (`3` subdivisions per control segment -> `36` smooth vertices).

- [ ] **Step 4: Run Vitest on `core` and `generator` and verify 100% pass**
  - Run: `pnpm --filter @fantasy-maps/core exec vitest run`
  - Run: `pnpm --filter @fantasy-maps/generator exec vitest run`

- [ ] **Step 5: Commit Task 1**
  - Commit `packages/core` and `packages/generator` changes.

---

### Task 2: Tiles — `258×258` Delaunay C1 Hermite Terrain Tiles, Topological Shared-Chain Region/Border Smoothing, Bounded `map-ocean` & `map-frame`, Interior-Only Coastlines

**Files:**
- Modify: `packages/tiles/package.json`
- Modify: `packages/tiles/src/terrain-tile.ts`
- Modify: `packages/tiles/src/world-geojson.ts`
- Modify: `packages/tiles/src/tile-pipeline.ts`
- Modify: `packages/tiles/test/terrain-and-geometry.test.ts`
- Modify: `packages/tiles/test/symbols-and-hit-test.test.ts`

**Interfaces:**
- Consumes from Task 1: `WorldState`, `GeoBounds` (`[-30..30, 28..54]`).
- Produces in `@fantasy-maps/tiles`:
  - `export const TERRAIN_TILE_INNER = 256;`
  - `export const TERRAIN_TILE_SIZE = 258;`
  - `sampleWorldTerrainAt(state, kd, lon, lat)` (retains `kd: KDBush` parameter for backward-compatible signature while also using a `WeakMap<WorldState, CachedTerrainInterpolator>` backed by `Delaunay` + cell gradients for C1 Hermite barycentric interpolation with zero `1/u^2` Voronoi cell-center flat plateaus!).
  - `buildWorldGeoJsonSources(state)` emitting `map-ocean`, `map-frame`, `landmass`, `lakes`, `coastlines` (stripped of `meta.bounds` frame segments + including lake shorelines), smooth dissolved `biomes` polygons, smooth dissolved `polities` polygons, and smooth curved `borders` polylines.
  - `TilePipeline` indexing `'map-ocean'` in `POLYGON_SOURCES` and `'map-frame'` in `LINE_SOURCES` with `tolerance: 0.25`, `indexMaxZoom: 7`, `indexMaxPoints: 200_000`.

- [ ] **Step 1: Write failing tests in `packages/tiles/test/terrain-and-geometry.test.ts`**
  - Assert `TERRAIN_TILE_INNER === 256` and `TERRAIN_TILE_SIZE === 258`, with exact `1px` skirt seam equality across adjacent tiles.
  - Assert `sampleWorldTerrainAt` matches exact cell elevation at Voronoi cell centers AND has **non-zero smooth gradient across mountain slopes** (no `1/u^2` flat plateau around cell centers: sampling at `1e-3°` left and right of an inclined cell center produces opposite-signed elevation deltas rather than symmetric pimple dips!).
  - Assert `buildWorldGeoJsonSources` emits `'map-ocean'` and `'map-frame'`.
  - Assert on boundary-touching templates (`peninsula`, `isthmus`, `mediterranean`), **zero** `coastlines` segments have both endpoints lying on `meta.bounds`, while interior land-water shores and lake shores ARE emitted in `coastlines`.
  - Assert `biomes` and `polities` emit smooth dissolved polygons (far fewer features than raw cell count, with smooth curved interior boundary chains shared identically without cracks) and `borders` emits smooth multi-vertex curved `LineString`s (`coordinates.length > 2` on interior chains).

- [ ] **Step 2: Run Vitest on `tiles` to verify failure**
  - Run: `pnpm --filter @fantasy-maps/tiles exec vitest run`

- [ ] **Step 3: Implement `terrain-tile.ts`, `world-geojson.ts`, and `tile-pipeline.ts`**
  - Add `"d3-delaunay": "^6.0.4"` and `"@types/d3-delaunay": "^6.0.4"` to `packages/tiles/package.json` and link via `pnpm install --offline`.
  - Upgrade `packages/tiles/src/terrain-tile.ts` to `TERRAIN_TILE_INNER = 256` (`TERRAIN_TILE_SIZE = 258`) and replace `1/u^2` IDW with cached `Delaunay` triangle search (`delaunay.find(lon, lat, lastCellHint)`) + damped least-squares cell gradients + Hermite barycentric weights `s_i = w_i^2(3 - 2w_i) / sum`, clamping coastal land midpoints `>= 0` and decaying C1-smoothly outside `meta.bounds`.
  - Upgrade `packages/tiles/src/world-geojson.ts`:
    - Add `map-ocean` polygon (`meta.bounds` rectangle) and `map-frame` `LineString` (`meta.bounds` neatline).
    - Split `landmassPolygons` along `meta.bounds` when building `coastlines` so segments on `meta.bounds` are excluded, and append `lakePolygons` rings to `coastlines`.
    - Implement shared topological edge-chain extraction & smoothing (midpoint organic offset + centripetal Catmull-Rom / 3-pass Chaikin, keeping triple-junctions and boundary vertices locked, reversing twin chains bit-identically) for `biomes` (`cellBiomes`) and `polities` + `borders` (`cellPolityIds`).
  - Update `packages/tiles/src/tile-pipeline.ts` (`POLYGON_SOURCES` += `'map-ocean'`, `LINE_SOURCES` += `'map-frame'`, `tolerance: 0.25`, `indexMaxZoom: 7`, `indexMaxPoints: 200_000`).

- [ ] **Step 4: Run Vitest on `tiles` and verify 100% pass**
  - Run: `pnpm --filter @fantasy-maps/tiles exec vitest run`

- [ ] **Step 5: Commit Task 2**
  - Commit `packages/tiles` and `pnpm-lock.yaml` changes.

---

### Task 3: Renderer — Non-FMG Style Presets, Distinct Studio Backdrop + Map Frame, High-Res Multi-Directional Hillshade Above Biomes & Polities, Smooth Coastal Shelf

**Files:**
- Create: `packages/renderer/src/themes/hypsometric-relief.ts`
- Create: `packages/renderer/src/themes/biomes-climate.ts`
- Delete: `packages/renderer/src/themes/fmg-heightmap.ts`
- Delete: `packages/renderer/src/themes/fmg-biomes.ts`
- Modify: `packages/renderer/src/themes/clean-atlas.ts`
- Modify: `packages/renderer/src/themes/fantasy-parchment.ts`
- Modify: `packages/renderer/src/default-shaders.ts`
- Modify: `packages/renderer/src/index.ts`
- Modify: `packages/renderer/test/map-renderer.test.ts`

**Interfaces:**
- Produces in `@fantasy-maps/renderer`:
  - `CLEAN_ATLAS_STYLE` (`id: 'clean-atlas'`, `name: 'Political Atlas'`)
  - `FANTASY_PARCHMENT_STYLE` (`id: 'fantasy-parchment'`, `name: 'Ancient Parchment'`)
  - `HYPSOMETRIC_RELIEF_STYLE` (`id: 'hypsometric-relief'`, `name: 'Hypsometric Relief'`)
  - `BIOMES_CLIMATE_STYLE` (`id: 'biomes-climate'`, `name: 'Biomes & Climate'`)
  - `BUILT_IN_STYLES = [CLEAN_ATLAS_STYLE, FANTASY_PARCHMENT_STYLE, HYPSOMETRIC_RELIEF_STYLE, BIOMES_CLIMATE_STYLE] as const`

- [ ] **Step 1: Write failing tests in `packages/renderer/test/map-renderer.test.ts`**
  - Assert `BUILT_IN_STYLES` exports `[CLEAN_ATLAS_STYLE, FANTASY_PARCHMENT_STYLE, HYPSOMETRIC_RELIEF_STYLE, BIOMES_CLIMATE_STYLE]` and **zero** built-in styles contain `'FMG'` or `'fmg'` in `id` or `name`.
  - Assert every built-in style includes `map-ocean` (first layer), `map-frame` neatline, and places `terrain` (`stencilMode: 'test-mask'`) **after** `biomes` and `polities` so relief shading renders crisply on top of both biomes and political realms.
  - Assert `MapRenderer` uploads `258×258` float32 terrain textures cleanly and compiles all 4 styles with zero shader diagnostics.

- [ ] **Step 2: Run Vitest on `renderer` to verify failure**
  - Run: `pnpm --filter @fantasy-maps/renderer exec vitest run`

- [ ] **Step 3: Implement themes, high-res multi-directional relief shaders, bounded `map-ocean`/`map-frame`, and smooth 24-tap coastal shelf**
  - Replace `fmg-heightmap.ts` and `fmg-biomes.ts` with `hypsometric-relief.ts` and `biomes-climate.ts`, and update `clean-atlas.ts`, `fantasy-parchment.ts`, `default-shaders.ts`, and `index.ts`.
  - Set `backgroundColor` outside `meta.bounds` to neutral cartographic studio charcoal (`[0.082, 0.098, 0.125, 1.0]`) for Atlas/Hypsometric/Biomes and warm espresso umber (`[0.133, 0.110, 0.086, 1.0]`) for Ancient Parchment.
  - Render `map-ocean` (`source: 'map-ocean'`, `u_clearLandAux: 1.0`) inside `meta.bounds` and `map-frame` (`source: 'map-frame'`, crisp border neatline) around `meta.bounds`.
  - Upgrade relief shaders to compute multi-directional hillshade (primary NW azimuth + secondary cross-light) plus continuous 4-octave world-space eroded ridge normals across **all zoom levels (`z2..z18`)**, placed **above** `biomes` and `polities` (with `hypsometric-tint` beneath `biomes`/`polities` on `Hypsometric Relief`), outputting `outAux = vec4(0.0)` so `mrtAuxTex` masks remain intact.
  - Upgrade coastal shelf post-process shaders to check `if (aux.a > 0.5 && aux.g < 0.5)` and evaluate a smooth **24-tap interleaved multi-radius weighted kernel** (`sampleAux.g * sampleAux.a`), completely eliminating boxy dodecagonal pixel steps and out-of-bounds bleeding.

- [ ] **Step 4: Run Vitest on `renderer` and verify 100% pass**
  - Run: `pnpm --filter @fantasy-maps/renderer exec vitest run`

- [ ] **Step 5: Commit Task 3**
  - Commit `packages/renderer` changes.

---

### Task 4: App — Remove GLSL Studio UI & `Jump & Inspect Capital`, Expose All 14 Landmass Templates & 25k Default Cells, Update Unit & E2E Tests

**Files:**
- Delete: `packages/app/src/lib/components/ShaderStudioPanel.svelte`
- Modify: `packages/app/src/App.svelte`
- Modify: `packages/app/src/lib/components/StyleAndLayersPanel.svelte`
- Modify: `packages/app/src/lib/components/GeneratorPanel.svelte`
- Modify: `packages/app/src/lib/worldStore.svelte.ts`
- Modify: `packages/app/src/lib/studioHelpers.ts`
- Modify: `packages/app/test/studio-helpers.test.ts`
- Modify: `packages/app/e2e/app.spec.ts`

**Interfaces:**
- Consumes from Tasks 1–3: 14 canonical `LandmassTemplate` values, `25,000` default cells, `[CLEAN_ATLAS_STYLE, FANTASY_PARCHMENT_STYLE, HYPSOMETRIC_RELIEF_STYLE, BIOMES_CLIMATE_STYLE]`.

- [ ] **Step 1: Update unit tests (`studio-helpers.test.ts`) and Playwright E2E spec (`app.spec.ts`)**
  - In `studio-helpers.test.ts`: test non-FMG style names/IDs (`clean-atlas`, `fantasy-parchment`, `hypsometric-relief`, `biomes-climate`), overlay toggles, scale bar invariance, and seed rolling; remove obsolete UI shader-preset tests.
  - In `app.spec.ts`:
    - Assert `[data-testid="toggle-shader-editor"]`, `[data-testid="custom-glsl-input"]`, and `[data-testid="inspect-first-capital"]` have count `0` (completely removed from UI).
    - Assert default cell slider value is `'25000'` and template select defaults to `'continents'` with all 14 canonical FMG landmass options present.
    - Assert `style-select` options have zero `"FMG"` substrings (`Political Atlas`, `Ancient Parchment`, `Hypsometric Relief`, `Biomes & Climate`) and cycle cleanly through all 4 styles.
    - Test `New Map`, `Load Seed`, switching landmass template (e.g. `'mediterranean'` and `'atoll'`), scale bar mouse-move invariance, and clicking a settlement directly on `map-canvas` (exposing a lightweight test-friendly `lonLatToScreen` or computing screen coordinates from `summary` bounds/settlement to click the capital on the canvas and verify `[data-testid="feature-inspector"]` opens with `Administrative Tier`, `Institutions`, and `Wards`).

- [ ] **Step 2: Run unit test to verify failure before app edits**
  - Run: `pnpm --filter @fantasy-maps/app exec vitest run`

- [ ] **Step 3: Implement `@fantasy-maps/app` cleanups and updates**
  - Delete `packages/app/src/lib/components/ShaderStudioPanel.svelte`.
  - Remove `ShaderStudioPanel` from `packages/app/src/App.svelte` and remove the `GLSL Shader Studio` button from `StyleAndLayersPanel.svelte`.
  - Remove `Jump & Inspect Capital` button from `GeneratorPanel.svelte`, update template `<select>` with all 14 FMG landmass templates (`continents`, `old-world`, `pangea`, `archipelago`, `shattered`, `fractious`, `mediterranean`, `peninsula`, `isthmus`, `high-island`, `low-island`, `volcano`, `atoll`, `taklamakan`), and update Mesh Detail `<input type="range">` to `min="10000" max="60000" step="5000"`.
  - Update `worldStore.svelte.ts` (`template = $state<LandmassTemplate>('continents')`, `targetCellCount = $state(25000)`, `centerLon = $state(0.0)`, `centerLat = $state(41.0)`, remove `showShaderStudio`, `inspectFirstCapital`, and UI shader-editor methods) and `studioHelpers.ts` (remove UI shader-studio presets/helpers, update `hypsometric-relief` check).

- [ ] **Step 4: Run full monorepo unit tests, build, and Playwright E2E suite**
  - Run: `pnpm test`
  - Run: `pnpm build`
  - Run: `pnpm test:e2e`

- [ ] **Step 5: Commit Task 4**
  - Commit `packages/app` changes.
