# Plate-Tectonic Continents, Wilson-Cycle Templates & Geological Overlays — Design Specification

- **Date:** 2026-11-26
- **Branch / Worktree:** `feat/tectonic-continents` (`.worktrees/tectonic-continents`)
- **Extends:** [2026-11-13-webgl-viewport-and-macro-generator-design.md §5](file:///home/snugug/Development/fantasy-maps/docs/superpowers/specs/2026-11-13-webgl-viewport-and-macro-generator-design.md#L383-L410)

---

## 1. Goals & Non-Goals

### Goals
1. **True multi-continent tectonic generation (`continents`):** Replace the current BFS hill-blob + weak-strait script in `topology.ts` (which routinely welds landmasses into a single Pangea, including default seed `2026`) with a **Super-Domain Kinematic Plate & Rifted-Continent Engine** that produces genuine, tectonically separated continents with Earth-like proportions at up to `12,000 km` map width.
2. **Real plate-tectonic landforms, not random blobs:** Model divergent rifting (physically separated continental slabs with conjugate coastlines like South America & Africa, centered mid-ocean ridges, symmetric abyssal plains, and passive shelves/slopes), ocean–continent subduction (offshore trenches, Andean coastal cordilleras, continental volcanic arcs), continent–continent collision (Himalayan ranges and plateaus), ocean–ocean subduction (curved volcanic island arcs & back-arc basins—including narrow volcanic-arc isthmuses capable of linking two continents like North/Central/South America), transform faults, and mantle hotspot trails.
3. **Natural, mixed globe-window borders for `continents`:** Simulate plates on an oversized super-domain so `continents` neither forces ocean on all 4 edges nor forces land onto edges; some seeds clip continents naturally off map margins (like cropping a `12,000 km` window of Earth) while other borders stay open ocean.
4. **Preserve scale, latitude, and rotation invariance:** Run tectonics strictly in canonical landscape sheet coordinates `[0, R] × [0, 1]` via `deriveSeed(worldSeed, 'stage:tectonics')` so `rescaleWorldState`, `recomputeWorldClimate`, and `rotateWorldState` remain 100% non-destructive and lossless.
5. **Unify all 5 continental-scale templates as Wilson-cycle regimes:** Drive `continents` (and alias `continent`), `pangea`, `old-world`, `shattered`, and `fractious` from the same tectonic engine using distinct plate/drift regimes, leaving the other 9 regional/island templates untouched.
6. **Geological features & zero-cold-load overlays:** Persist lean tectonic plate metadata, classified plate boundaries, named volcanoes, and per-cell seismic hazard on `WorldState`, and expose two independent, **off-by-default**, **lazily compiled** map overlays—**`Volcanoes`** and **`Seismic Zones`**—plus `FeatureInspector` and Map Legend integration with **0 ms** cold-load tile overhead.

### Non-Goals
- Rendering colored tectonic plate polygons or plate labels on the map (plates stay strictly engine metadata driving realistic landforms, volcanoes, and seismicity).
- Modifying the other 9 canonical regional/island templates (`mediterranean`, `peninsula`, `isthmus`, `archipelago`, `high-island`, `low-island`, `volcano`, `atoll`, `taklamakan`, plus legacy alias `inland-sea`).
- Interactive tectonic/volcano brush editing (deferred to Sub-project 3) or dynamic earthquake/eruption event simulation over time.
- Settlement destruction/hazard gameplay mechanics (geology is surfaced cartographically and in the inspector; settlements naturally avoid steep volcanic cones through existing elevation/slope habitability scoring).

---

## 2. Core Data Model (`@fantasy-maps/core`)

### 2.1 Tectonic Types (`packages/core/src/tectonics.ts`, re-exported from `index.ts`)

```ts
export type TectonicCrustKind = 'continental' | 'oceanic';

export type TectonicBoundaryKind =
  | 'convergent-collision'
  | 'convergent-subduction'
  | 'divergent-ridge'
  | 'divergent-rift'
  | 'transform';

export type VolcanoKind = 'stratovolcano' | 'shield' | 'caldera' | 'rift-fissure';
export type VolcanoActivity = 'active' | 'dormant';
export type VolcanoTectonicSetting = 'subduction-arc' | 'island-arc' | 'rift' | 'hotspot';

export type SeismicHazardLevel = 'minimal' | 'moderate' | 'high' | 'severe';

/** Lean plate metadata (no UI fill colors or map labels). */
export interface TectonicPlate {
  id: number; // 1..N
  name: string;
  crustKind: TectonicCrustKind;
  /** Canonical unit-scale drift vector in sheet coordinates. */
  velocityX: number;
  velocityY: number;
  /** Share of visible mesh cells belonging to this plate (0..1). */
  cellFraction: number;
}

export interface TectonicBoundary {
  id: number;
  plateAId: number;
  plateBId: number;
  kind: TectonicBoundaryKind;
  /** Normalized tectonic interaction intensity (0..1). */
  intensity: number;
  /** For subduction boundaries, the overriding plate ID; otherwise null. */
  overridingPlateId: number | null;
  /** Smoothed polyline in interleaved [lon0, lat0, lon1, lat1, ...]. */
  coordinates: Float32Array;
}

export interface Volcano {
  id: number;
  name: string;
  kind: VolcanoKind;
  activity: VolcanoActivity;
  tectonicSetting: VolcanoTectonicSetting;
  cellId: number;
  lon: number;
  lat: number;
  elevationMeters: number;
  plateId: number;
}

export function classifySeismicHazard(hazard0to255: number): SeismicHazardLevel {
  if (hazard0to255 >= 190) return 'severe';
  if (hazard0to255 >= 125) return 'high';
  if (hazard0to255 >= 65) return 'moderate';
  return 'minimal';
}
```

### 2.2 `WorldCells` & `WorldState` Extensions (`packages/core/src/world-state.ts`)
- Extend `WorldCells` with three compact per-cell arrays (**96 KB** total at 32,000 cells):
  - `plateId: Uint8Array` — `0` on non-tectonic templates; `1..N` (`TectonicPlate.id`) on tectonic templates.
  - `crustType: Uint8Array` — `0` = oceanic crust, `1` = continental shelf / rifted transitional margin, `2` = continental crust. (A single plate can carry both continental and oceanic crust, just as Earth's North American and South American plates include western Atlantic seafloor.)
  - `seismicHazard: Uint8Array` — `0..255` quantized seismic hazard intensity (`0` on non-tectonic templates).
- Extend `WorldState`:
  - `tectonicPlates: TectonicPlate[]`
  - `tectonicBoundaries: TectonicBoundary[]`
  - `volcanoes: Volcano[]`
  - Initialized to `[]` in `createEmptyWorldState` and `generateWorld`. Left empty (`[]` / zeroed arrays) on the 9 non-tectonic templates.

---

## 3. Super-Domain Kinematic Plate & Rifted-Continent Engine (`@fantasy-maps/generator`)

All tectonic simulation lives in a dedicated module `packages/generator/src/tectonics.ts`, invoked by `generateTopology(state)` whenever `meta.params.template` is one of the 5 Wilson-cycle templates (`continents`, `continent`, `pangea`, `old-world`, `shattered`, `fractious`).

### 3.1 Super-Domain & Composite Plate Partition
- Embed the visible canonical landscape sheet `[0, R] × [0, 1]` inside a **super-domain** `[-0.35 R, 1.35 R] × [-0.35, 1.35]` (`R = getFormatLandscapeRatio(formatId)`).
- Seed `N` tectonic plates across the super-domain using stratified jittered placement so plates distribute evenly across both the interior and outer rim without artificial clamping to `[0, R] × [0, 1]`.
- Represent each plate as **2–4 clustered sub-seeds** evaluated through a low-frequency FBM-warped distance metric (`d_warped(p, subseed)`), producing organic curved plate margins and realistic triple junctions rather than straight Voronoi edges.
- Assign each plate a rigid translation vector `(vx, vy)` plus mild angular drift `ω` around a nearby Euler pivot `(px, py)` so relative velocity `v(p) = (vx - ω(y - py), vy + ω(x - px))` varies smoothly along boundaries.

### 3.2 Proto-Continent Rifting & Crustal Slab Drift
To produce authentic separated continents rather than filled Voronoi blobs:
1. **Proto-continental crust assembly:** Construct 1–2 organic proto-continental blocks (using layered FBM-warped metaballs/shields with craton thickness in `[0..1]`) in pre-drift coordinates, positioned according to the template regime.
2. **Rifting & rigid advection:** For each cell `c` on plate `P`, sample the proto-continental crust field at the **retro-drifted coordinate** `p_retro = p - Δd_P · v_P(p)` (with small local strain warping near active margins):
   - Where two adjacent plates diverge (`v_n < 0`), their retro-drifted sample positions pull *apart* from the same pre-rift fracture line. The shared pre-rift crust separates cleanly into **two opposing passive margins with genuine conjugate coastal geometry** (South America / Africa fit), while the gap between them exposes fresh oceanic lithosphere.
   - Apply **divergent-only ocean clearance** along primary spreading boundaries (scaled by regime drift `Δd`) so spreading oceans reliably remain open ocean basins after coastal noise and smoothing—while **not** forcing separation across convergent or microplate boundaries.
   - Independent secondary FBM coastal erosion + passive-margin shelf sedimentation slightly softens and differentiates the opposing coasts so they fit suggestively without looking like identical stamped puzzle pieces.
3. **Subduction-arc isthmuses & active collisions:** Because clearance is enforced only on divergent spreading boundaries, two nearby continental slabs facing an intervening oceanic microplate/subduction boundary can naturally be linked by a **narrow curved volcanic-arc isthmus** (North / Central / South America style) or meet at an **active collision suture** (India–Eurasia style), while the broader map still exhibits true multi-plate continental separation and open ocean basins.

### 3.3 Boundary Interactions, Relief, Bathymetry & Hotspots
Identify boundary cells where a mesh edge crosses `plateId[a] !== plateId[b]`. For each crossing edge with outward unit normal `n̂` (from `A` to `B`), compute:
- Relative velocity `Δv = v_A - v_B`
- Normal convergence `v_n = Δv · n̂` (`> 0` convergent, `< 0` divergent)
- Tangential shear `v_t = |Δv × n̂|`

Classify each boundary segment by `(crustA, crustB, v_n, v_t)`:
1. **`convergent-collision`** (continental–continental, `v_n > threshold`):
   - Broad alpine cordillera along the suture (`+1,800 m` to `+4,200 m`) modulated by ridge noise with natural mountain passes, plus a wide elevated back-plateau (`+900 m` to `+1,800 m`).
   - Broad high-to-severe seismic zone (`150–235`), low volcanism.
2. **`convergent-subduction`** (oceanic–continental or oceanic–oceanic, `v_n > threshold`):
   - **Oceanic–Continental:** Deep offshore trench (`-4,400 m` to `-5,800 m`) on the subducting oceanic side; steep Andean-style coastal cordillera (`+1,600 m` to `+3,900 m`) + inland volcanic arc on the overriding continental plate; severe megathrust seismicity (`190–255`).
   - **Oceanic–Oceanic:** Deep curved trench on the subducting side; parallel **curved volcanic island arc** rising above sea level (`+350 m` to `+2,400 m`, spacing & width capable of forming Japan/Indonesia island chains or a narrow Central-America-style isthmus between nearby continental slabs) + shallow back-arc sea; high-to-severe seismicity (`170–245`) & high volcanism.
3. **`divergent-ridge`** (oceanic–oceanic, `v_n < -threshold`):
   - Centered mid-ocean ridge crest (`-1,900 m` to `-2,600 m`) with subtle axial rift notch, deepening thermally (`∝ √age`) with distance from the spreading axis into abyssal plains (`-3,500 m` to `-4,200 m`).
   - Moderate shallow seismicity (`65–115`), submarine/emergent Iceland-style rift volcanism where a ridge meets a hotspot or shallow crest.
4. **`divergent-rift`** (continental–continental, `v_n < -threshold`):
   - Steep-walled continental rift valley / nascent narrow sea (East African Rift / Red Sea style), flanked by uplifted rift shoulders (`+600 m` to `+1,400 m`).
   - Moderate-to-high seismicity (`100–165`), active rift-fissure & shield volcanism.
5. **`transform`** (`v_t > 1.35 · |v_n|` and `v_t > threshold`):
   - Sharp fault scarp / linear offset valley or submarine fracture zone; minimal volcanism; strong linear seismicity (`145–220`).

Additional crustal & surface layers:
- **Mantle Hotspots (1–3 per world):** Stationary plume points whose age-progressed volcanic trails extend opposite the overriding plate's velocity vector, forming oceanic island/seamount chains (Hawaii style) or continental caldera/flood-basalt swells (Yellowstone/Deccan style).
- **Craton Interior & Hypsometry:** Stable continental interiors hold fertile lowlands and rolling plains (`20–500 m`) with gentle ancient eroded highlands (`500–1,050 m`), maintaining >55% lowland, 4–24% mountains, and alpine peaks in `2,200–4,500 m`.
- **Geodesic Propagation:** Propagate boundary relief, trench depth, ridge thermal decay, and seismic hazard outward across `MeshGraph` using fast multi-source Dijkstra/BFS weighted by canonical metric distance (with FBM modulation so mountain belts and seismic zones curve and pinch organically).
- **Post-Processing:** Run `calibrateSeaContour` (using each regime's tunable target land range) and `cleanUpCoastline` (preserving 0-spike coastlines and `PIN_ELEVATION` cells).

### 3.4 Five Wilson-Cycle Template Regimes
Target land-share ranges are isolated in a single regime configuration table (`TECTONIC_REGIMES`) for rapid visual tuning:

| Template | Plates (Visible / Super-Domain) | Regime Mechanics | Borders | Tunable Target Land |
| :--- | :--- | :--- | :--- | :--- |
| **`continents`** (`continent`) | 7–10 total (3–5 continental-bearing + 3–5 oceanic) | Mature dispersal: 2–4+ distinct continental crust blocks separated by spreading oceans (with conjugate margins & mid-ocean ridges), active subduction cordilleras, optional volcanic-arc isthmuses or island arcs, and 1–2 hotspots. Guard ensures `continents` never collapses into a single Pangea blob (either ≥2 distinct major land components, OR ≥2 distinct continental plates linked only by a narrow tectonic isthmus/arc while facing wide oceans). | **Mixed / natural** (no edge mask; continents and oceans fall where super-domain plates place them) | `24% – 52%` |
| **`pangea`** | 6–8 (4–5 converged continental + 2–3 outer oceanic) | Supercontinent assembly: continental plates converge/suture into one dominant central landmass with interior collision ranges, an eastern Tethys embayment, incipient rift valleys, and a surrounding Panthalassa ocean. | **Sea-ringed** | `40% – 64%` |
| **`old-world`** | 7–9 (asymmetric eastern/northern continental cluster + western oceanic plates) | Hemispheric mass: large multi-plate Eurasian/African collision block extending off borders, enclosed remnant Tethys/Mediterranean sea, broad western spreading ocean & passive margin. | **Open** (reaches edges) | `38% – 68%` |
| **`shattered`** | 10–14 (6–9 small continental fragments + oceanic) | Advanced breakup: strong divergent rifting splits proto-crust into many separated microcontinents, back-arc basins, and curved island arcs. | **Sea-ringed** | `18% – 44%` |
| **`fractious`** | 10–14 (dense mixed continental & oceanic mosaic) | Active multi-plate mosaic: rapid convergence and rifting across open borders, narrow tectonic seas/straits, high orogeny, dense volcanism and seismicity. | **Open** (reaches edges) | `28% – 58%` |

### 3.5 Volcano Placement, Naming & Boundary Extraction
- **Boundary Polylines (`state.tectonicBoundaries`):** Trace shared Voronoi edges between distinct `plateId` pairs into connected chains, split at triple junctions or boundary-kind transitions, apply gentle Chaikin smoothing, and store `[lon, lat, ...]` in `Float32Array`.
- **Volcanoes (`state.volcanoes`):** Place **8–28** well-spaced volcanoes per tectonic world (proportional to active arc/rift/hotspot length, minimum canonical spacing so markers never pile up):
  - **Subduction & Island Arcs:** Primarily `stratovolcano` (plus occasional `caldera` on thick continental arcs), ~65% `active` / ~35% `dormant`, sited on elevated arc cells (`elevationMeters >= 150 m`).
  - **Continental Rifts / Emergent Ridges:** `rift-fissure` or `shield` volcanoes along active rift shoulders/islands.
  - **Hotspots:** `shield` (oceanic) or `caldera` (continental) at the active plume head, with 1–2 older `dormant` shields along the trailing chain.
  - **Naming:** Deterministic geographic mountain/volcano names (`Mount <Stem>`, `<Stem> Peak`, `<Stem> Caldera`, `Vaelor Crag`, etc.) using `deriveSeed(worldSeed, 'stage:tectonics-names')` and built-in Markov namebases (zero coupling to later settlement stage).
- **Non-Destructive Geometry Remapping (`packages/generator/src/index.ts`):**
  - Update `remapWorldGeometry` to remap `tectonicBoundaries[i].coordinates` and `volcanoes[i].(lon, lat)`.
  - On `rotateWorldState(state, turns)`, rotate each plate's `(velocityX, velocityY)` by `turns × 90°` CW to stay aligned with rotated sheet coordinates.

---

## 4. Zero-Cold-Load Overlays, Renderer, Inspector & Legend

Both geological overlays follow the exact **off-by-default, lazy-compiled** architecture established by `religions` (0 ms cold-load tile compilation overhead, 0 bytes added to base IndexedDB tile cache).

### 4.1 Two Independent Overlays (`packages/app/src/lib/studioHelpers.ts`)
Add two entries to `CARTOGRAPHIC_OVERLAYS`:
1. **`volcanoes`** (`label: 'Volcanoes'`, `layerIds: ['volcanoes']`) — cartographic markers + zoom-gated labels for active and dormant volcanoes.
2. **`seismic-zones`** (`label: 'Seismic Zones'`, `layerIds: ['seismic-zones', 'fault-lines']`) — translucent stepped earthquake-hazard bands (`moderate`, `high`, `severe`) + subtle fault-line emphasis along high-stress plate boundaries.

`getVisibleOverlays` hides `volcanoes` and `seismic-zones` when `hasTectonics` is `false` (matching how `trains`/`airships`/`teleportation` hide when disabled); if either toggle is already persisted ON in `view.style` when switching to a non-tectonic template, the worker treats it as a safe no-op.

### 4.2 Analytical SDF Volcano Markers (`packages/tiles/src/sdf-atlas.ts`)
- Add two analytical 28×28 SDF cartographic glyphs to `buildSdfGlyphAtlas`:
  - `VOLCANO_ACTIVE_CHAR = '\uE004'`: crisp solid mountain-cone triangle with indented summit crater and subtle halo.
  - `VOLCANO_DORMANT_CHAR = '\uE005'`: crisp outlined/hollow mountain-cone triangle with summit notch.
- Include all `state.volcanoes.map(v => v.name)` characters in the glyph atlas charset alongside settlements/polities/rivers so volcano labels render cleanly without missing glyphs.

### 4.3 Lazy GeoJSON & Tile Pipeline (`packages/tiles/`)
- **`packages/tiles/src/world-geojson.ts`:** Export three lazy builders (NOT called by `buildWorldGeoJsonSources` on cold load):
  - `buildVolcanoesGeoJsonSource(state)`: Point features with `{ name, kind, activity, tectonicSetting, elevationMeters, category: activity === 'active' ? 1 : 0, priority }`.
  - `buildSeismicZonesGeoJsonSource(state)`: Dissolved contiguous polygons for cells with `seismicHazard >= 65`, bucketed into `category = 1` (`moderate`: 65–124), `category = 2` (`high`: 125–189), `category = 3` (`severe`: 190–255) using the existing `buildVoronoiTopology` + `extractSmoothedRegionGraph` pipeline.
  - `buildFaultLinesGeoJsonSource(state)`: LineString features from `state.tectonicBoundaries` where `intensity >= 0.25` (filtered to active seismic boundaries), tagged with boundary kind category (`1 = subduction`, `2 = collision`, `3 = transform`, `4 = rift/ridge`).
- **`packages/tiles/src/tile-pipeline.ts`:**
  - Add optional lazy fields on `TilePipelineInitOptions`: `volcanoesSource`, `seismicZonesSource`, `faultLinesSource` (all omitted on cold load → 0 ms overhead).
  - Add `setVolcanoesSource(...)`, `setSeismicSources(zones, faults)`, `compileVolcanoesTile(coord)` (via `layoutTileSymbols` with volcano marker + zoom-gated name label), and `compileSeismicTile(coord)` (returning both `zones: PolygonGpuBuffers` and `faults: LineGpuBuffers`).
  - Include active lazy layers automatically inside `getTile(coord)` once enabled.

### 4.4 WebGL2 Shaders, Themes & Tile Patching (`packages/renderer/`)
- **`packages/renderer/src/default-shaders.ts`:**
  - Add uniform `u_useSeismicPalette` to `POLYGON_DEFAULT_FRAGMENT_GLSL` mapping `category 1 / 2 / 3` to a perceptually clear warm amber → burnt orange → deep crimson hazard ramp (distinct from biome greens/tans and readable over both ocean trenches and continental relief).
  - Add volcano symbol styling (using existing `SYMBOL_DEFAULT_VERTEX_GLSL` / `SYMBOL_DEFAULT_FRAGMENT_GLSL` with crisp magma-red/charcoal ink + parchment halo, plus a dedicated category-tinted active vs. dormant color treatment).
- **All 4 Built-in Themes (`clean-atlas`, `fantasy-parchment`, `hypsometric-relief`, `biomes-climate`):**
  - Add `seismic-zones` (`primitive: 'polygon'`, `stencilMode: 'none'` so offshore megathrusts/trenches show too, `visible: false`, `opacity: 0.42`, `u_useSeismicPalette: 1`).
  - Add `fault-lines` (`primitive: 'line'`, `visible: false`, subtle dashed dark-crimson/rust stroke).
  - Add `volcanoes` (`primitive: 'symbol'`, `visible: false`, `minZoom: 0`, crisp volcano icon + name label at `z >= 5`).
- **`packages/renderer/src/map-renderer.ts`:**
  - Add `patchTileLine(coord, source, raw)` and `patchTileSymbol(coord, source, raw)` mirroring `patchTilePolygon` (updating `rawTileRetention` for context-loss recovery) so toggling either overlay patches cached GPU tiles in place with zero terrain/road/city rebuild.

### 4.5 Worker Protocol, Store, Hit-Testing, Inspector & Legend (`packages/app/` & `packages/tiles/`)
- **Worker RPC (`protocol.ts`, `world.worker.ts`, `tile.worker.ts`, `worldStore.svelte.ts`):**
  - Mirror `enableReligionsOverlay` with:
    - `enableVolcanoesOverlay` → builds `buildVolcanoesGeoJsonSource(state)` once, sends to tile workers, streams `tileSymbolPatch` for cached tiles.
    - `enableSeismicOverlay` → builds `buildSeismicZonesGeoJsonSource(state)` + `buildFaultLinesGeoJsonSource(state)` once, sends to tile workers, streams `tilePolygonPatch` + `tileLinePatch` for cached tiles.
  - Add `hasTectonics: boolean` and `volcanoCount: number` (plus lightweight `volcanoes: Volcano[]` for inspector/legend) to `WorldSummary`.
  - Bump `world.recipe` schema version `6 → 7` in `packages/app/src/lib/persistence/slices/world-recipe.ts` since continental terrain generation changed.
  - Keep base IndexedDB cached tiles (`tile-cache-db.ts`) clean without lazy `volcanoes`, `seismic-zones`, or `fault-lines` buffers (0 byte bloat when overlays are off; patched cleanly on load if enabled).
- **Spatial Hit-Testing (`packages/tiles/src/spatial-index.ts`):**
  - Index `state.volcanoes` in an RBush tree so clicking/hovering near a volcano returns `volcano: Volcano | null` in `HitTestResult`.
  - Populate `seismicHazard: number` (`0..255`), `seismicHazardLevel: SeismicHazardLevel`, and `tectonicPlateName: string | null` on `HitTestResult` (O(1) cell array lookup).
- **`FeatureInspector.svelte`:**
  - When `hit.volcano` is present and the `Volcanoes` overlay is active (matching `isRouteOverlayActive`): show volcano subject header (`kind` + `activity` badge, e.g. *Active Stratovolcano*), elevation, tectonic setting (*Subduction arc*, *Island arc*, *Rift*, *Hotspot*), and local seismic hazard.
  - On **open ground** and **settlement** views (when `seismicHazard > 0` on tectonic worlds): show a compact **Seismic hazard** fact row (`Minimal` / `Moderate` / `High` / `Severe`).
- **`map-legend.ts` & `MapKeySample.svelte`:**
  - When **Volcanoes** overlay is active: show Active vs. Dormant volcano marker samples.
  - When **Seismic Zones** overlay is active: show the 3 hazard band swatches (`Moderate`, `High`, `Severe`) and fault-line sample.

---

## 5. Verification, Tests & Performance Budgets

### Performance Budgets
- Tectonic topology generation (`generateTectonicTopology`) on 32,000 cells: **≤ 60 ms** (and **≤ 5 ms** on 1,000-cell `TemplatePicker` previews).
- Cold-load tile compilation penalty with both overlays OFF: **0 ms** (asserted in unit tests that `polygons['seismic-zones']`, `lines['fault-lines']`, and `symbols['volcanoes']` are `undefined` when lazy sources are unset).
- First-time overlay toggle build + cached-tile patch: **≤ 40 ms**.

### Test Plan
1. **New tectonic unit suite (`packages/generator/test/tectonics.test.ts`):**
   - Multi-seed audit across `continents` (e.g. 12+ seeds including `2026`, `42`, `101`, `1..10`): verifies genuine multi-continent separation (no Pangea collapse), multiple plates (`>= 4` visible), presence of both divergent and convergent boundaries, mountain belts correlated with convergent boundaries, seismic hazard concentrated along active boundaries, volcanoes sited along arcs/rifts/hotspots with valid elevations and unique names.
   - All 5 Wilson-cycle regimes (`continents`, `pangea`, `old-world`, `shattered`, `fractious`) meet their regime structural invariants (e.g., `pangea` single dominant supercontinent + sea-ringed; `shattered` ≥4 separate landmasses + sea-ringed; `old-world` & `fractious` reach borders).
   - Strict determinism (`hashWorldState`) and invariance across `mapWidthKm` (`550 km` .. `12,000 km`), `climateBand`, and `rotationQuarterTurns` (including `remapWorldGeometry` remapping boundaries/volcanoes accurately).
   - Non-tectonic templates (`mediterranean`, `atoll`, `taklamakan`, etc.) remain byte-for-byte unaffected with empty `tectonicPlates` / `volcanoes` and zeroed `plateId` / `seismicHazard`.
2. **Updated topology tests (`packages/generator/test/mesh-and-topology.test.ts`):**
   - Update `continents` / `continent` edge expectations from strictly sea-ringed to natural/mixed borders (keeping `pangea`, `shattered`, `archipelago`, and island templates sea-ringed).
3. **Tile & renderer tests (`packages/tiles/test/tectonics-tile.test.ts`):**
   - Zero-cold-load assertion (lazy sources absent → buffers omitted).
   - Lazy enable & tile patch compilation for both `volcanoes` and `seismic-zones` + `fault-lines`.
   - `SpatialIndex` hit-testing returns volcanoes and seismic hazard accurately.
4. **Downstream suite & `owner-approved.ts` reconciliation:**
   - Run the full monorepo test suite (`pnpm test`) and clean up / re-verify stale Pangea-specific settlement entries in `packages/generator/test/helpers/owner-approved.ts` once `continents-2026` generates genuine tectonic continents.
5. **Visual inspection & land-share tuning:**
   - Render multi-seed previews (including seed `2026` and several others at `3,200 km` and `12,000 km`) for user visual inspection and land-percentage tuning before final sign-off.
