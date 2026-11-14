# WebGL2 Tiled Viewport, Custom Style/Shader Spec & Macro World Generator — Design Specification

- **Date:** 2026-11-13
- **Status:** Draft for Review
- **Scope:** Sub-project 1 of 5

---

## 1. Context & Multi-Phase Roadmap

This specification covers **Sub-project 1** of a five-part fantasy cartography platform inspired by Azgaar's Fantasy Map Generator (MIT), redesigned from the ground up around a lightweight WebGL2 vector/terrain tile engine, seamless multi-scale zoom from continent (`z0`) to street level (`z20`), interactive hand-editing, compact client-side storage, and a zero-generator embeddable viewer:

1. **Sub-project 1 (This Spec): WebGL2 Tiled Viewport, Custom Style/Shader Spec & Macro World Generator** — Foundational monorepo architecture, authoritative columnar `WorldState`, macro procedural generation (topology, climate, hydrology, biomes, polities, routes, and settlements with rich economic/institutional/ward ontologies), on-demand Worker tile pipeline, WebGL2 renderer with public per-layer & post-process GLSL shader spec, and Svelte 5 inspector/generator shell.
2. **Sub-project 2: Seamless Street-Level Settlements** — Lazy deterministic synthesis (and copy-on-edit materialization) of bounded cities, towns, and villages inside the shared coordinate system, driven by each settlement's macro ontology, `wards[]`, `institutions[]`, `physicalForm`, and incoming macro routes.
3. **Sub-project 3: Interactive Hand-Editing Suite** — Terrain/climate brushes, polity border painting, vector route editing, settlement ontology/boundary editing, and street/building manipulation with `pinned` feature preservation during partial regeneration.
4. **Sub-project 4: Compact Binary Persistence & Browser Storage** — Columnar binary serialization (~300 KB editor saves; ~1.5 MB fully baked snapshots) and IndexedDB workspace persistence.
5. **Sub-project 5: Play-Optimized Embed Viewer & View Print Export** — Standalone, read-only ~40 KB gzipped WebGL2 embed bundle (shipping zero generator code) plus crisp `<svg>` and high-DPI PNG export of the current viewport.

---

## 2. Workspace & Package Architecture

The project is a 100% client-side TypeScript monorepo managed with `pnpm` workspaces and `Vite`. Strict package boundaries ensure the future Step 5 embed bundle never pulls in procedural generation or editor UI code:

```mermaid
flowchart TD
    App["@fantasy-maps/app\n(Svelte 5 Runes UI Shell + Worker Coordinator)"]
    Renderer["@fantasy-maps/renderer\n(WebGL2 Viewport, Tile Cache, Style & Shader Engine)"]
    Tiles["@fantasy-maps/tiles\n(geojson-vt, earcut, Line Extrusion, tiny-sdf, Terrain Fields)"]
    Gen["@fantasy-maps/generator\n(Deterministic Macro Simulation Stages)"]
    Core["@fantasy-maps/core\n(Spherical Geo Math, Scoped PRNG, Authoritative WorldState & Ontology)"]

    App --> Renderer
    App -. "Typed Worker RPC\n+ Transferable ArrayBuffers" .-> Tiles
    App -. "Typed Worker RPC" .-> Gen
    Renderer --> Core
    Tiles --> Core
    Gen --> Core
```

### Package Responsibilities

| Package | Thread Context | Responsibility | External Runtime Dependencies |
| :--- | :--- | :--- | :--- |
| `@fantasy-maps/core` | Main & Worker | Geographic `(lon, lat)` & spherical haversine math, scoped PRNG (`deriveSeed`), `MeshGraph` abstraction, authoritative `WorldState` typed-array schemas, and world/settlement ontology types. | None |
| `@fantasy-maps/generator` | Worker | Pure, DOM-free procedural generation stages (mesh, elevation, climate/hydrology, biomes, settlements/polities, routes/economy) reading and mutating `WorldState` while respecting `pinned` masks. | `d3-delaunay`, `simplex-noise` (or inline fast noise) |
| `@fantasy-maps/tiles` | Worker | Indexes `WorldState` features into multi-zoom vector tiles (`geojson-vt`), triangulates polygons (`earcut`), extrudes mitered/dashed polylines, builds SDF glyph quads (`@mapbox/tiny-sdf`, `potpack`), rasterizes skirted terrain-field tiles, and provides `<1ms` spatial hit-testing (`rbush` / `kdbush`). Outputs raw GPU-ready `Float32Array` / `Uint32Array` / `Uint16Array` buffers. | `geojson-vt`, `earcut`, `@mapbox/tiny-sdf`, `potpack`, `rbush`, `kdbush` |
| `@fantasy-maps/renderer` | Main Thread | Framework-agnostic WebGL2 slippy-map camera, quadtree tile cache, public `MapStyleSpec` & custom GLSL shader compiler (`layers[]` + `postProcess[]`), built-in dogfooded map themes, GLSL error fallback, and context-loss recovery. | None |
| `@fantasy-maps/app` | Main Thread + Worker Entry | Svelte 5 (`$state`, `$derived`) single-page editor/explorer shell: world seed/parameter controls, layer visibility/opacity controls, theme & custom-shader editor drawer, scale bar, and click/hover Feature Inspector. | `svelte` (v5) |

---

## 3. Coordinate System & Multi-Zoom Tile Geometry

### 3.1 Spherical `(lon, lat)` Canonical Space (Region Now, Full Globe Ready)
- All canonical positions in `WorldState` (Voronoi cell centers, polygon vertices, river/route polylines, settlement anchors, and settlement boundary polygons) are stored as **geographic `(lon, lat)` in degrees** on a sphere of configurable planetary radius (defaulting to Earth's mean radius $R = 6,371,008.8\text{ m}$).
- **Bounded Region Mode (Sub-project 1 Default):** A generated map occupies a configurable `(minLon, minLat, maxLon, maxLat)` bounding box computed from physical `mapWidthKm` (`400 km` regional islands up to `12,000 km` hemispheric spans), `climateBand` (`'equatorial' | 'tropical' | 'subtropical' | 'temperate' | 'subarctic' | 'polar'`), `temperatureOffsetC`, and sheet `formatId` (`'16:9' | '4:3' | 'a4' | 'letter'`) + `orientation` (`'landscape' | 'portrait'`).
  - Latitude and `temperatureOffsetC` directly drive solar insolation, treeline/snowline elevation, and prevailing wind belts in `@fantasy-maps/generator`.
  - Spherical meter conversion gives every settlement boundary (`boundaryPolygon`) realistic physical dimensions in meters so zooming from `z4` (continent) down to `z18–z20` (city streets in Sub-project 2) preserves true physical scale.
- **Future Full-Planet Wraparound Compatibility:** Because coordinates are already `(lon, lat)` and mesh adjacency is encapsulated behind `MeshGraph` in `@fantasy-maps/core`, expanding to `[-180°..+180°]` wraparound planets later only adds a spherical Delaunay builder (`d3-geo-voronoi`) and antimeridian tile wrapping, plus swapping the tile-to-clip matrix in `@fantasy-maps/renderer` for a 3D globe camera—zero `WorldState` migration.

### 3.2 Tile-Local Coordinates (`z/x/y`, Extent `0..4096`)
- Standard Web Mercator slippy-map quadtree tile addressing (`z = 0..20`, `x = 0..2^z - 1`, `y = 0..2^z - 1`).
- Within every `(z, x, y)` tile, geometry vertices use local tile coordinates in `[0..4096]` (`Float32` to preserve sub-unit precision for smooth extruded lines and high-zoom curves).
- `@fantasy-maps/renderer` computes each visible tile's `u_tileMatrix` (`mat4`) on the CPU in `Float64` double precision relative to the camera center before uploading `Float32` uniforms to WebGL2. This eliminates `float32` vertex jitter across the entire $10^6\times$ zoom span (`z0` to `z20`).

---

## 4. Authoritative World State, Persistence Seam & Ontology (`@fantasy-maps/core`)

### 4.1 Authoritative State + Retained Seeds/Pins (Not Pure `Seed + Patches`)
Rather than storing fragile diff patches against ephemeral procedural output (which suffers from generator version drift, structural ID patch rot, and forces embed viewers to bundle and execute the procedural generator), `WorldState` uses **Authoritative Columnar State + Retained Generative Metadata**:

1. **Macro World State is Authoritative:** Once generated (or loaded), typed arrays on `MeshGraph` and entity tables (`Polity`, `River`, `Route`, `Settlement`) are the ground truth.
2. **Scoped Deterministic Seeds Retained:** `WorldState` stores `{ worldSeed, generatorVersion, params }`, and each `Settlement` stores `citySeed = deriveSeed(worldSeed, 'settlement:' + id)`.
   - `deriveSeed(parentSeed: number, scopeKey: string): number` hashes `(parentSeed, scopeKey)` into an independent `sfc32` PRNG state so changes in one stage or one settlement never perturb random streams in any other stage or settlement.
3. **`pinned` Masks for Selective Regeneration:**
   - Cell-level `pinnedMask: Uint8Array` bitflags (`PIN_ELEVATION = 1`, `PIN_CLIMATE = 2`, `PIN_BIOME = 4`, `PIN_POLITY = 8`) and `pinned: boolean` on `River`, `Route`, `Settlement`, `Ward`, and `Institution` records.
   - Re-running any stage in `@fantasy-maps/generator` preserves `pinned` cells/entities and recomputes unpinned downstream data around them. In Sub-project 1 all `pinned` flags initialize to `0` / `false`, establishing the exact contract Sub-projects 2–4 build upon.
4. **Micro City Copy-on-Edit Seam:**
   - Each `Settlement` carries `realizedGeometry: null` in Sub-project 1 (reserved for Sub-project 2's lazy street/building synthesis from `citySeed + ontology`, promoting to materialized `Int16` local geometry upon hand-edit or embed baking).

### 4.2 `WorldState` Schema Overview

```ts
export interface WorldMeta {
  worldSeed: number;
  generatorVersion: string; // e.g., "0.1.0"
  planetRadiusMeters: number; // default 6_371_008.8
  bounds: { minLon: number; minLat: number; maxLon: number; maxLat: number };
  params: WorldGenerationParams;
}

export interface MeshGraph {
  cellCount: number;
  vertexCount: number;
  // Cell centers in degrees
  cellLon: Float32Array;
  cellLat: Float32Array;
  // Voronoi polygon vertices in degrees & CSR index offsets
  vertexLon: Float32Array;
  vertexLat: Float32Array;
  cellVertexOffsets: Uint32Array;
  cellVertexIds: Uint32Array;
  // Cell neighbor adjacency in CSR format
  cellNeighborOffsets: Uint32Array;
  cellNeighborIds: Uint32Array;
  cellBoundaryFlags: Uint8Array; // 1 if cell touches map boundary
}

export interface WorldCells {
  elevationMeters: Float32Array;   // < 0 ocean, >= 0 land (sea level = 0m)
  waterbodyId: Int32Array;         // -1 land, >= 0 ocean or lake ID
  tempMeanC: Float32Array;         // Annual mean temperature (°C)
  tempSeasonalityC: Float32Array;  // Seasonal amplitude (°C)
  precipMm: Float32Array;          // Annual precipitation (mm/yr)
  runoffFlux: Float32Array;        // Hydrological discharge flux
  biomeId: Uint8Array;             // Natural ecological Biome enum
  polityId: Uint16Array;           // 0 = unclaimed/water, 1..N = Polity ID
  provinceId: Uint16Array;         // Optional sub-polity administrative unit
  pinnedMask: Uint8Array;          // Bitmask: elevation | climate | biome | polity
}
```

### 4.3 Orthogonal World & Settlement Ontology

Every taxonomy dimension represents **one independent concept**—never conflating jurisdiction, regime, physical walls, land use, social wealth, or building scale.

#### A. Polities & Administrative Rank
```ts
export type PolitySovereignty = 'sovereign' | 'vassal';

export type PolityRegime =
  | 'monarchy'
  | 'republic'
  | 'oligarchy'
  | 'theocracy'
  | 'magocracy'
  | 'stratocracy'
  | 'confederation';

export interface Polity {
  id: number;
  name: string;
  colorHex: string;
  sovereignty: PolitySovereignty;
  suzerainPolityId: number | null; // non-null when sovereignty === 'vassal'
  regime: PolityRegime;
  capitalSettlementId: number;
  pinned: boolean;
}

export type AdministrativeTier =
  | 'none'        // Unincorporated hamlet or outpost
  | 'municipal'   // Local borough / town governance
  | 'provincial'  // Regional county / duchy / province seat
  | 'capital';    // Supreme seat of its Polity (Free Cities & Holy Sees are capitals of city-scale or theocratic polities)
```

#### B. Settlement Institutions (`0..N` per Settlement)
Building size is expressed strictly through `scale` (no `grand-*` prefixes in `kind`), and defensive enclosure of an institutional complex (such as a military citadel, a fortified royal castle, or a Candlekeep-style fortress-library) is expressed via `fortified: boolean`.

```ts
export type InstitutionDomain = 'civic' | 'military' | 'religious' | 'education' | 'commercial';

export type CivicInstitutionKind =
  | 'palace'
  | 'parliament'
  | 'town-hall'
  | 'chancellery'
  | 'courthouse'
  | 'treasury'
  | 'mint'
  | 'embassy'
  | 'prison'
  | 'granary'
  | 'park'
  | 'garden';

export type MilitaryInstitutionKind =
  | 'guardhouse'
  | 'barracks'
  | 'armory'
  | 'naval-yard';

export type ReligiousInstitutionKind =
  | 'shrine'
  | 'temple'
  | 'monastery'
  | 'necropolis';

export type EducationInstitutionKind =
  | 'school'
  | 'scriptorium'
  | 'library'
  | 'archive'
  | 'academy'
  | 'university'
  | 'observatory'
  | 'arcane-spire';

export type CommercialInstitutionKind =
  | 'market'
  | 'guildhall'
  | 'bank'
  | 'customs-house'
  | 'warehouse'
  | 'caravanserai'
  | 'harbor'
  | 'tavern'
  | 'inn'
  | 'rail-station'
  | 'skyport';

export type InstitutionKind =
  | CivicInstitutionKind
  | MilitaryInstitutionKind
  | ReligiousInstitutionKind
  | EducationInstitutionKind
  | CommercialInstitutionKind;

export type InstitutionScale = 'minor' | 'standard' | 'major' | 'monumental';

export type InstitutionDistribution =
  | 'landmark'      // Single standalone building on one lot (e.g., Mint, Courthouse, Observatory)
  | 'compound'      // Multi-building courtyard/campus parcel (e.g., Monastery, Barracks, Palace)
  | 'clustered'     // Multiple separate lots grouped in one district (e.g., Embassy Row, Pantheon Precinct, Collegiate Quarter)
  | 'dispersed'     // Replicated across neighborhoods (e.g., polytheistic street Shrines, local Schools, neighborhood Markets)
  | 'portal'        // Anchored at transit thresholds: gates, bridges, waterfront landings (e.g., Customs Houses, Caravanserais)
  | 'hierarchical'; // Central headquarters + smaller ward/gate satellites (e.g., central Barracks + ward Guardhouses)

export interface Institution {
  id: string;
  domain: InstitutionDomain;
  kind: InstitutionKind;
  scale: InstitutionScale;
  distribution: InstitutionDistribution;
  fortified: boolean; // e.g., barracks+compound+fortified = military fortress; palace+compound+fortified = royal castle
  tag?: string;       // Deity dedication (e.g., "Poseidon"), guild craft, or scholarly discipline
  anchoredWardId?: string;
  pinned: boolean;
}
```

#### C. Urban Wards, Physical Form & Settlement Economy
```ts
export type WardLandUse =
  | 'residential'
  | 'commercial'
  | 'artisanal'   // Clean/light workshops (weavers, potters, jewelers, scribes)
  | 'industrial'  // Heavy/noxious trades downwind/downstream (smelters, tanneries, kilns)
  | 'maritime'
  | 'civic'
  | 'sacred'
  | 'academic'
  | 'military'
  | 'parkland'
  | 'agrarian';

export type WealthStratum = 'destitute' | 'poor' | 'modest' | 'affluent' | 'elite';
export type UrbanDensity = 'sparse' | 'moderate' | 'dense';

export interface Ward {
  id: string;
  name: string;
  landUse: WardLandUse;
  wealth: WealthStratum;
  density: UrbanDensity;
  enclosureRank: number; // 0 = extramural (outside walls), 1..K = outer-to-inner walled tiers
  institutionIds: string[];
  pinned: boolean;
}

export type WallTopology =
  | 'unwalled'
  | 'ring-wall'
  | 'ward-walls'       // Outer wall + internal curtain walls/gates dividing wards (e.g., Baldur's Gate, Waterdeep)
  | 'concentric-rings'; // Nested socio-spatial ring walls (e.g., Ba Sing Se, Minas Tirith)

export type SettlementTerrainFeature =
  | 'bluffs'
  | 'river-crossing'
  | 'canals'
  | 'island'
  | 'harbor';

export type ManmadeWaterFeature =
  | 'canal'
  | 'artificial-lake'
  | 'reservoir'
  | 'aqueduct'
  | 'moat';

export type EconomicSector =
  // Extractive
  | 'crop-farming'
  | 'livestock'
  | 'fishing'
  | 'forestry'
  | 'mining'
  | 'quarrying'
  // Production
  | 'craftwork'
  | 'metallurgy'
  | 'textiles'
  | 'shipbuilding'
  | 'masonry'
  // Services & Institutional
  | 'overland-trade'
  | 'maritime-trade'
  | 'administration'
  | 'finance'
  | 'pilgrimage'
  | 'scholarship'
  | 'garrison';

export interface Settlement {
  id: number;
  name: string;
  cellId: number;
  lon: number;
  lat: number;
  polityId: number; // 0 if independent/unclaimed
  citySeed: number;
  population: number;
  administrativeTier: AdministrativeTier;
  boundaryPolygon: Array<[number, number]>; // Closed [lon, lat] ring sized to realistic meter area
  physicalForm: {
    wallTopology: WallTopology;
    terrainFeatures: SettlementTerrainFeature[];
    waterFeatures: ManmadeWaterFeature[];
  };
  economy: {
    prosperity: number; // 0..1
    inequality: number; // 0..1
    wealthShares: Record<WealthStratum, number>; // Sums to 1.0
    sectors: Partial<Record<EconomicSector, number>>; // Normalized sector weights
  };
  institutions: Institution[];
  wards: Ward[];
  realizedGeometry: null; // Reserved for Sub-project 2 Copy-on-Edit street/building geometry
  pinned: boolean;
}
```

#### D. Natural Ecology (`Biome`) & Transportation (`Route` / `River`)
- **`Biome`** represents strictly natural ecological land cover (never human farmland):
  `'ocean' | 'lake' | 'ice' | 'tundra' | 'boreal-forest' | 'temperate-rainforest' | 'temperate-deciduous-forest' | 'temperate-grassland' | 'mediterranean-scrub' | 'desert' | 'savanna' | 'tropical-seasonal-forest' | 'tropical-rainforest' | 'wetland' | 'alpine'`.
- **`Route`** separates medium, surface engineering, and traffic purpose (with `rail`, `airship`, and `teleportation` networks toggleable off by default in map styles):
  ```ts
  export type RouteMedium = 'land' | 'river' | 'sea' | 'rail' | 'airship' | 'teleportation';
  export type LandRouteSurface = 'trail' | 'unpaved-road' | 'paved-road';

  export interface Route {
    id: number;
    medium: RouteMedium;
    surface: LandRouteSurface | null; // non-null when medium === 'land'
    cellPath: Uint32Array;
    coordinates: Float32Array; // Interleaved [lon0, lat0, lon1, lat1, ...]
    fromSettlementId: number;
    toSettlementId: number;
    traffic: {
      trade: number;
      administrative: number;
      pilgrimage: number;
      military: number;
    };
    pinned: boolean;
  }

  export interface River {
    id: number;
    name: string;
    coordinates: Float32Array; // Interleaved [lon, lat] meandering path from source to mouth
    dischargeAtVertex: Float32Array; // m^3/s at each vertex for tapered shader rendering
    mouthWaterbodyId: number;
    pinned: boolean;
  }
  ```

---

## 5. Macro Procedural Generator Pipeline (`@fantasy-maps/generator`)

Adapted from Azgaar's MIT dual-mesh algorithms into deterministic, pure TypeScript stages:

1. **Stage 0 — Dual Mesh Construction (`buildMesh`):**
   - Generates jittered/Poisson sample points across `meta.bounds`, computes initial Delaunay/Voronoi via `d3-delaunay`, runs a coarse landmass pre-pass, and re-densifies cells along coastlines and river valleys (Azgaar's `Grid` → `Pack` refinement, defaulting to `32,000` cells internally; configurable programmatically via `targetCellCount`) to give crisp coastlines without wasting cells in deep ocean.
2. **Stage 1 — Topology (`generateTopology`):**
   - Applies 14 canonical FMG landmass templates (`continents`, `old-world`, `pangea`, `archipelago`, `shattered`, `fractious`, `mediterranean`, `peninsula`, `isthmus`, `high-island`, `low-island`, `volcano`, `atoll`, `taklamakan`) with organic domain-warped coastal margin falloff and multi-octave ridge/simplex noise (`-4,000m..+5,000m`, sea level `0m`). Skips cells with `PIN_ELEVATION`.
3. **Stage 2 — Climate & Hydrology (`generateClimateAndHydrology`):**
   - **Temperature:** Latitude insolation curve + configurable `temperatureOffsetC` + axial seasonality + elevation lapse rate ($-6.5^\circ\text{C}/\text{km}$).
   - **Precipitation:** Zonal wind belts by latitude + coastal moisture pickup + upwind cell advection + orographic precipitation on windward slopes / rain shadows on leeward slopes.
   - **Hydrology:** Barnes two-queue Priority-Flood depression filling ensures every land cell drains naturally without flat-basin straight lines or 360° loops, accumulating `runoffFlux` and extracting smoothed, meandering `River` polylines and Chaikin-rounded landmass/lake coastline rings.
4. **Stage 3 — Biomes (`generateBiomes`):**
   - Maps `(tempMeanC, precipMm, elevationMeters, runoffFlux/drainage)` via altitudinally-aware Whittaker lookup (enforcing climatic treeline/snowline belts for `boreal-forest`, `tundra`, `alpine`, and `ice`, plus `< 4`-cell connected-component speck absorption) into `biomeId`, skipping `PIN_BIOME` cells.
5. **Stage 4 — Settlements & Polities (`generateSettlementsAndPolities`):**
   - Scores cells by agricultural carrying capacity, river confluences, natural harbors (`coastal + sheltered bay`), mineral/forest proximity, and natural passes.
   - Places initial capitals (`administrativeTier: 'capital'`) with minimum spacing, expands sovereign/vassal `Polity` territories via terrain/river/mountain-weighted Dijkstra cost (assigning `polityId` and `PolityRegime`), then places provincial seats (`'provincial'`), chartered towns (`'municipal'`), and rural villages (`'none'`).
6. **Stage 5 — Routes & Settlement Ontology Synthesis (`generateRoutesAndEconomies`):**
   - **Routes:** Connects capitals, provincial seats, ports, and towns using A* over `MeshGraph` weighted by slope, river-crossing bridge cost, and border friction, reusing existing road segments so natural trunk highways emerge. Adds navigable river and coastal/sea lanes.
   - **Economy, Institutions, Wards & Boundaries:** Combines local cell resources + route traffic + `administrativeTier` + `Polity.regime` to synthesize each settlement's:
     - `population`, `prosperity`, `inequality`, and `wealthShares`.
     - `economy.sectors` (including institutional drivers like `scholarship`, `pilgrimage`, `administration`, `garrison`, and `maritime-trade`).
     - `institutions[]` (e.g., capitals spawn regime-appropriate seats like `palace` or `parliament` + `chancellery`/`treasury`/`mint`/`barracks`; polytheistic/theocratic centers spawn `temple` + `dispersed` `shrine`s; scholarly centers spawn `university`/`library`/`arcane-spire`; gateways/ports spawn `portal` `customs-house`/`caravanserai`/`harbor`).
     - `physicalForm` (`wallTopology` + `terrainFeatures` detected from local elevation bluffs, river crossings, islands, and bays).
     - `wards[]` partitioned across `enclosureRank` and `WealthStratum` (producing realistic inner-to-extramural wealth gradients), plus a physical `boundaryPolygon` scaled to population density and terrain constraints.

---

## 6. Dynamic Tile Pipeline (`@fantasy-maps/tiles`)

No tiles are pre-rendered to disk. Inside the Worker:

1. **Vector Layer Indexing:** Derived GeoJSON feature collections (`landmass`, `lakes`, `biomes`, `polities`, `polity-borders`, `rivers`, `routes`, `settlement-footprints`, `settlement-points`) are indexed into `geojson-vt` (`extent: 4096`, `buffer: 128`).
2. **On-Demand `(z, x, y)` GPU Buffer Compilation:** When the viewport requests tile `(z, x, y)`, the Worker slices and compiles only the needed primitives and transfers their underlying `ArrayBuffer`s via `postMessage(..., transferList)` (zero Protobuf encode/decode overhead):
   - **`terrain-field` (`66 × 66` `Float16` / `Float32` RGBA texels per tile):** `64 × 64` interior grid + `1px` border skirt sampled from neighboring coordinates (`R = elevationMeters`, `G = precipMm`, `B = tempMeanC`, `A = landMask`). The `1px` skirt guarantees continuous finite-difference surface normals across tile edges for hillshading and contour lines.
   - **`polygon`:** `earcut` triangulation emitting interleaved `Float32Array` `[posX, posY, featureId, categoryIndex, scalarA, scalarB]` + `Uint32Array` indices.
   - **`line`:** Miter/bevel polyline extrusion (ported from BSD-3 MapLibre `LineBucket` math) emitting `[posX, posY, extrudeX, extrudeY, distAlong, sideSign, featureId, categoryIndex, scalarA, scalarB]` so custom shaders can drive tapered river widths (`scalarA = discharge`), road surface dashes, border stippling, or hand-drawn ink wobble.
   - **`symbol`:** Glyph SDF atlas generated via `@mapbox/tiny-sdf` + `potpack`, with point icons, settlement labels, state curved/area labels, and curved river/road glyphs culled via screen-space/tile-space `rbush` bounding boxes.
3. **Spatial Hit-Testing:** `rbush` + `kdbush` index in the Worker answers `queryFeaturesAt(lon, lat, zoom)` in `<1ms`, returning full `WorldState` details for hovered/clicked features.

---

## 7. WebGL2 Renderer & Public Style/Shader Spec (`@fantasy-maps/renderer`)

### 7.1 Public `MapStyleSpec`
Both built-in themes and user-authored styles conform to the exact same `MapStyleSpec` contract—the renderer contains zero hardcoded per-layer branches:

```ts
export type PrimitiveKind = 'terrain-field' | 'polygon' | 'line' | 'symbol';

export interface MapStyleSpec {
  id: string;
  name: string;
  backgroundColor: [number, number, number, number];
  globals?: Record<string, number | number[]>; // Shared uniforms (e.g., u_sunAzimuth, u_sunAltitude)
  layers: StyleLayerSpec[];
  postProcess?: PostProcessPassSpec[];
}

export interface StyleLayerSpec {
  id: string;
  source: string;          // e.g., 'terrain', 'biomes', 'polities', 'rivers', 'routes', 'settlements', 'labels'
  primitive: PrimitiveKind;
  minZoom?: number;
  maxZoom?: number;
  visible?: boolean;
  opacity?: number;
  uniforms?: Record<string, number | number[]>;
  // Optional custom GLSL 300 es overrides; falls back to standard primitive shader if omitted
  vertexShader?: string;
  fragmentShader?: string;
}

export interface PostProcessPassSpec {
  id: string;
  enabled?: boolean;
  uniforms?: Record<string, number | number[]>;
  // GLSL 300 es full-screen pass receiving u_sceneColorTex (COLOR_ATTACHMENT0),
  // u_sceneAuxTex (COLOR_ATTACHMENT1: normalized elevation, landMask, slope, layerMask),
  // v_uv (0..1), and standard SceneUniforms
  fragmentShader: string;
}
```

### 7.2 Documented Public Shader ABI (GLSL `300 es`)
Every shader automatically receives a standard uniform header:
- `uniform mat4 u_tileMatrix;` (maps tile `0..4096` space to clip space)
- `uniform vec3 u_tileCoord;` (`z, x, y`)
- `uniform float u_zoom;`
- `uniform vec2 u_viewportSize;`
- `uniform float u_pixelRatio;`
- `uniform float u_time;`
- `uniform float u_layerOpacity;`

And deterministic `layout(location = ...)` vertex attributes per `PrimitiveKind`:
- **`terrain-field`:** Unit quad + `sampler2D u_terrainTex` (`elevation, precip, temp, landMask`).
- **`polygon`:** `location 0: vec2 a_pos`, `location 1: vec4 a_meta` (`featureId, category, scalarA, scalarB`).
- **`line`:** `location 0: vec2 a_pos`, `location 1: vec2 a_extrude`, `location 2: vec2 a_uv` (`distAlong, side -1..+1`), `location 3: vec4 a_meta`.
- **`symbol`:** `location 0: vec2 a_anchor`, `location 1: vec2 a_offset`, `location 2: vec2 a_uv`, `location 3: vec4 a_sdfParams`.

### 7.3 Zero-Rebuild Style Switching & Built-In Dogfooded Themes
- Because GPU tile VBOs depend only on `source` + `primitive`, toggling layer visibility, adjusting uniforms, or hot-swapping entire `MapStyleSpec` shaders requires **0ms of Worker work**—cached tile VBOs draw immediately with the newly bound `WebGLProgram`.
- Sub-project 1 ships two built-in `MapStyleSpec` presets authored strictly against this public spec:
  1. **`fantasy-parchment`:** Soft hypsometric relief + multi-directional hillshade, concentric coastal wave hatching in the `terrain-field` shader, muted political border tinting, tapered inked rivers, dashed trails/roads, serif SDF labels, and a `postProcess` pass adding subtle procedural parchment grain and vignette.
  2. **`clean-atlas`:** Crisp modern physical/political cartography (biome/hypsometric fills, clean anti-aliased coastlines, distinct state polygons, highway/road casing, high-legibility sans-serif SDF labels, zero post-process passes).

### 7.4 Tile Cache & Smooth Zooming
- LRU GPU tile cache (default budget: 256 tiles) keyed by `z/x/y`.
- While async Worker tiles for a new zoom level are in flight (`~2–6ms`), `@fantasy-maps/renderer` scales parent (or child) cached tiles via `u_tileMatrix` so panning/zooming never flashes blank tiles, and cancels superseded Worker tile requests on rapid zoom changes.

---

## 8. Svelte 5 Application Shell (`@fantasy-maps/app`)

Scoped strictly to Sub-project 1 exploration, generation, styling, and inspection:

- **Reactive Worker Store (`worldStore.svelte.ts`):** Uses Svelte 5 Runes (`$state`, `$derived`) to track generation progress, active `WorldMeta`, layer visibility/opacity state, active `MapStyleSpec`, shader compile diagnostics, camera `(lon, lat, zoom)`, and selected feature details.
- **UI Panels:**
  1. **Generator Panel:** Seed input + randomizer, planetary window preset/sliders (island / region / continent, latitude band), cell count (`10k–50k`), landmass template, and *Generate World* action.
  2. **Layers & Style Studio:** Instant layer visibility/opacity toggles, preset switcher (`Fantasy Parchment` / `Clean Atlas`), and an inline **Custom Shader Inspector/Editor** allowing live editing of any layer's or post-process pass's GLSL + uniforms to prove out the public shader spec immediately.
  3. **Feature Inspector Drawer:** Clicking or hovering displays rich entity cards—especially **Settlement Inspector** showing population, `administrativeTier`, `Polity` & `regime`, `physicalForm` (`wallTopology`, `terrainFeatures`), `economy` sector breakdown + wealth distribution bar, `institutions[]` (domain, kind, scale, distribution, fortified badge, tags), and `wards[]` (`landUse`, `wealth`, `density`, `enclosureRank`).
  4. **Viewport HUD:** Dynamic spherical metric/imperial scale bar, zoom indicator, and cursor `(lon, lat)` + elevation readout.

---

## 9. Error Handling & Testing Strategy

### Error Handling
- **Custom Shader Isolation:** `@fantasy-maps/renderer` compiles user/style shaders inside a guarded wrapper. On GLSL compile or link failure, it extracts line-numbered error diagnostics, emits a `ShaderDiagnostic` event to the UI, and substitutes a safe fallback program for *only* that layer/pass so the viewport keeps rendering at 60fps.
- **WebGL2 Context Loss:** Listens to `webglcontextlost` / `webglcontextrestored`, recompiling active `MapStyleSpec` shaders, rebuilding the SDF glyph texture, and re-uploading visible tiles from the Worker.
- **Worker Resilience:** All Worker RPC calls use typed request IDs, cancellation tokens (`AbortController` semantics), and structured error responses so invalid parameters never deadlock UI state.

### Testing & Verification
1. **Core & Ontology Unit Tests (`Vitest`):**
   - `deriveSeed` determinism and stream independence across scopes.
   - Spherical distance, bounding-box, and `z/x/y` $\leftrightarrow$ `(lon, lat)` roundtrip accuracy across `z0..z20`.
2. **Macro Generator Determinism & Invariant Tests (`Vitest`):**
   - Byte-identical `WorldState` output across repeated runs for the same `worldSeed` + `params`.
   - Hydrological invariants: every river vertex decreases monotonically in filled elevation and terminates at an ocean or lake cell.
   - Political & Settlement invariants: every `Polity` has a valid `'capital'` settlement; every `Route` forms a valid path across `MeshGraph`; every `Settlement` produces valid `wealthShares` summing to `1.0`, valid `boundaryPolygon` orientation, and valid `Institution`/`Ward` cross-references; `pinned` masks prevent mutation on re-run.
3. **Tile Pipeline & Seam Tests (`Vitest`):**
   - `terrain-field` `1px` border skirts match adjacent tile interior texels identically (guaranteeing seam-free hillshade normals).
   - `earcut` polygon buffers and polyline extrusions contain zero `NaN`/`Infinity` values and valid index bounds.
4. **End-to-End Browser & WebGL Smoke Tests (`Playwright`):**
   - Generates a world in-browser, pans/zooms from continent (`z4`) to settlement boundary (`z15`), toggles layers and switches between `Fantasy Parchment` and `Clean Atlas` in a single frame, injects a broken custom GLSL snippet to verify graceful fallback + error reporting, and clicks a settlement to verify Inspector rendering.
