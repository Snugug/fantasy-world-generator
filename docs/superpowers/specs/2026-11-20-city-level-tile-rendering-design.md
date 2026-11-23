# Sub-project 2 — Seamless Street-Level City Tile Rendering (27 Architectural Styles, z10..z20)

- **Date:** 2026-11-20
- **Status:** Draft for Review
- **Branch / Worktree:** `feat/city-level-tiles` / `.worktrees/city-level-tiles` (branched from `feat/wave-2a-economy-roads` @ `45593c0`)
- **Packages Touched:** `@fantasy-maps/core`, `@fantasy-maps/generator`, `@fantasy-maps/tiles`, `@fantasy-maps/renderer`, `@fantasy-maps/app`
- **Authoritative References:**
  - [2026-11-13-webgl-viewport-and-macro-generator-design.md](./2026-11-13-webgl-viewport-and-macro-generator-design.md) (§1, §4.1, §10.3)
  - `packages/generator/src/architectural-styles.ts` (all 27 academic + fantasy urban grammars)
  - `architectural-styles-preview.html` (z16 OSM-style visual reference across 27 styles & 4 scale bands)

## Goal & Scope

Replace the coarse brown settlement polygon blob with real, seamless, tile-anchored street-level city geometry synthesized deterministically in `@fantasy-maps/generator`, compiled directly into WebGL2 vector tiles from `z10` through `z20`, shaded with culture-specific architectural palettes harmonized across all four map themes, and hit-testable at ward, landmark, and building granularity.

### Non-Goals & Untouched Areas

- **In-progress rail pathing:** `packages/generator/src/rail.ts` and `packages/generator/test/rail-engineering.test.ts` are untouched.
- **Macro generation invariance:** `generateWorld()` output and its golden SHA-256 world hash remain bit-identical. `Settlement.realizedGeometry` initializes to `null` and is synthesized lazily on demand when high-zoom tiles (`z >= 10`) or high-zoom queries (`z >= 11`) visit a settlement.
- **Deferred sub-projects:** Interactive hand-editing of streets, wards, and buildings (Sub-project 3) and the zero-generator standalone embed bundle (Sub-project 5) are out of scope, though their copy-on-edit and resolver seams are preserved cleanly.

---

## 1. Data Model, Coordinate Seam & Package Boundaries (`@fantasy-maps/core`)

### 1.1 `RealizedSettlementGeometry` Seam

In `packages/core/src/ontology.ts`, `Settlement.realizedGeometry: null` becomes `Settlement.realizedGeometry: RealizedSettlementGeometry | null`. Macro world generation continues to set `realizedGeometry: null`; once interactive editing or embed baking populates `realizedGeometry`, tile compilation and spatial queries consume the materialized structure directly without invoking the procedural synthesizer.

### 1.2 Quantized Local Tangent-Plane Coordinates

All realized city geometry is stored in a **local tangent-plane meter coordinate frame** centered at `(settlement.lon, settlement.lat)` (`+x` East meters, `+y` North meters), quantized as signed `Int16Array` pairs (`[x0, y0, x1, y1, ...]`) at **`CITY_METER_SCALE = 4`** (`0.25 m` per integer unit, span `±8,191.75 m` in each axis):

- Even a 28,000+ metropolis (`radius ~ 1.3 km`, or `~3.8 km` with `footprintScaleMultiplier = 3.2`) fits comfortably inside `±8,191.75 m` with `0.25 m` geometric crispness at `z20`.
- Dedicated helpers in `packages/core/src/city-geometry.ts` (re-exported from `packages/core/src/index.ts`):
  - `CITY_METER_SCALE = 4`
  - `quantizeCityMeters(meters: number): number` — rounds and clamps to `[-32767, 32767]`.
  - `dequantizeCityMeters(q: number): number` — `q / CITY_METER_SCALE`.
  - `localMetersToLonLat(originLon, originLat, dxMeters, dyMeters, planetRadiusMeters): [number, number]`
  - `lonLatToLocalMeters(originLon, originLat, lon, lat, planetRadiusMeters): [number, number]`
  - `encodeMeterRing(pts: ReadonlyArray<readonly [number, number]>): Int16Array`
  - `decodeMeterRing(arr: Int16Array): Array<[number, number]>`

### 1.3 Authoritative Interfaces (`packages/core/src/city-geometry.ts`)

```ts
export type CityGroundKind =
  | 'urban-pad'
  | 'block'
  | 'plaza'
  | 'park'
  | 'garden'
  | 'field'
  | 'terrace'
  | 'canopy-zone'
  | 'platform';

export type CityWaterKind =
  | 'canal'
  | 'moat'
  | 'baray'
  | 'pond'
  | 'tidal-pool'
  | 'quay'
  | 'aqueduct'
  | 'stepwell';

export type CityStreetTier =
  | 'arterial'
  | 'secondary'
  | 'alley'
  | 'bridge'
  | 'canopy-walk'
  | 'subterranean'
  | 'causeway'
  | 'rail-spur';

export type CityBuildingKind =
  | 'residential'
  | 'commercial'
  | 'workshop'
  | 'warehouse'
  | 'dock'
  | 'tent'
  | 'burrow'
  | 'canopy-deck'
  | 'hive-cell'
  | 'flora-pod'
  | 'clockwork-module'
  | 'shrine';

export type CityLandmarkPartRole =
  | 'plinth'
  | 'main'
  | 'wing'
  | 'courtyard'
  | 'tower'
  | 'dome'
  | 'precinct'
  | 'water'
  | 'track'
  | 'subterranean';

export type CityFortNodeKind = 'tower' | 'bastion' | 'gatehouse';

export interface CityWardPolygon {
  wardId: string;
  name: string;
  landUse: WardLandUse;
  wealth: WealthStratum;
  density: UrbanDensity;
  enclosureRank: number;
  ring: Int16Array;
  centroid: [number, number]; // meters
}

export interface CityGroundArea {
  id: number;
  kind: CityGroundKind;
  wardId: string;
  ring: Int16Array;
  holes?: Int16Array[];
  tone: number; // 0..3 variation index within style ground palette
  minZoom: number;
}

export interface CityWaterArea {
  id: number;
  kind: CityWaterKind;
  ring: Int16Array;
  holes?: Int16Array[];
  minZoom: number;
}

export interface CityWaterLine {
  id: number;
  kind: CityWaterKind;
  coords: Int16Array;
  widthMeters: number;
  minZoom: number;
}

export interface CityStreetSegment {
  id: number;
  tier: CityStreetTier;
  coords: Int16Array;
  widthMeters: number;
  minZoom: number;
}

export interface CityWallSegment {
  id: number;
  coords: Int16Array;
  material: WallMaterial;
  thicknessMeters: number;
  enclosureRank: number;
  minZoom: number;
}

export interface CityFortNode {
  id: number;
  kind: CityFortNodeKind;
  material: WallMaterial;
  ring: Int16Array;
  minZoom: number;
}

export interface CityBuildingFootprint {
  id: number;
  wardId: string;
  kind: CityBuildingKind;
  ring: Int16Array;
  holes?: Int16Array[];
  roofTone: number; // 0..3 variation index
  heightClass: 1 | 2 | 3;
  minZoom: number;
}

export interface CityLandmarkPart {
  ring: Int16Array;
  holes?: Int16Array[];
  role: CityLandmarkPartRole;
  roofTone: number;
  heightClass: 1 | 2 | 3 | 4;
}

export interface CityLandmarkFeature {
  id: number;
  institutionId: string;
  wardId: string;
  kind: InstitutionKind;
  localizedLabel: string;
  scale: InstitutionScale;
  parts: CityLandmarkPart[];
  centroid: [number, number]; // meters
  boundsMeters: [number, number, number, number];
  minZoom: number;
}

export interface CityMicroLabel {
  id: number;
  text: string;
  xMeters: number;
  yMeters: number;
  kind: 'ward' | 'landmark';
  minZoom: number;
  priority: number;
}

export interface RealizedSettlementGeometry {
  version: 1;
  style: ArchitecturalStyle;
  styleIndex: number; // 0..26 index into ARCHITECTURAL_STYLES
  scaleBand: SettlementScaleBand;
  boundsMeters: [number, number, number, number];
  wards: CityWardPolygon[];
  groundAreas: CityGroundArea[];
  waterAreas: CityWaterArea[];
  waterLines: CityWaterLine[];
  streets: CityStreetSegment[];
  walls: CityWallSegment[];
  fortNodes: CityFortNode[];
  buildings: CityBuildingFootprint[];
  landmarks: CityLandmarkFeature[];
  labels: CityMicroLabel[];
}
```

### 1.4 Glyph Coverage & Package Dependency Seam

- `ARCHITECTURAL_LABEL_EXTRA_CHARS = 'āēīōūĀĒĪŌŪöüäÖÜÄéʻ’–—'` is exported from `@fantasy-maps/core` so `TilePipeline` includes all macrons, umlauts, and okina/apostrophes emitted by `resolveInstitutionLabel` and ward names in its SDF `glyphAtlas`.
- `@fantasy-maps/core` exports `type SettlementGeometryResolver = (state: WorldState, settlement: Settlement) => RealizedSettlementGeometry | null`.
- `@fantasy-maps/tiles` maintains **zero runtime dependency** on `@fantasy-maps/generator`:
  - `TilePipeline` and `SpatialQueryEngine` accept an optional `resolveSettlementGeometry?: SettlementGeometryResolver`.
  - Resolution order for any settlement `s`: if `s.realizedGeometry !== null`, use `s.realizedGeometry`; otherwise call `resolveSettlementGeometry?.(state, s) ?? null`.
  - `packages/app/src/worker/world.worker.ts` wires `synthesizeSettlementGeometry` from `@fantasy-maps/generator` into both `TilePipeline` and `SpatialQueryEngine` through a shared 24-city LRU cache.

---

## 2. Procedural City Synthesizer & All 27 Architectural Grammars (`@fantasy-maps/generator`)

### 2.1 Module Architecture (`packages/generator/src/city/`)

```
packages/generator/src/city/
├── site-context.ts       # Local meter frame, shoreline/lake clipping, incoming route bearings, rivers, 17x17 DEM slope grid
├── style-profiles.ts     # All 27 style profiles (pattern tuning, block sizes, courtyard rules, building archetypes, material presets)
├── street-networks.ts    # 17 StreetNetworkPattern generators anchored to incoming routes, waterfronts, and DEM contours
├── wards-and-blocks.ts   # Spatial ward partitioning via WardSpatialScoring + blocks, plazas, parks, gardens, terraces
├── walls-and-water.ts    # Fortifications per wallTopology & wallMaterial + canals, moats, barays, chinampas, aqueducts, bridges, quays
├── buildings.ts          # Building footprints per style (insulae, burgage ribbons, courtyard atria, kanchas, gers, smials, canopy decks, hive hexes, flora pods, gear modules)
├── landmarks.ts          # Multi-part architectural footprints for all 48 InstitutionKinds styled per tradition
├── synthesize-city.ts    # Deterministic orchestrator exported via @fantasy-maps/generator
└── index.ts              # Barrel exports
```

### 2.2 Determinism & Real-World Site Anchoring

- **Deterministic Scoped PRNG:** Every stage derives an independent stream from `deriveSeed(settlement.citySeed, 'micro-geometry:<stage>')` so changing one building/ward helper never perturbs macro world generation or unrelated cities.
- **Footprint Envelope (`site-context.ts`):** Converts `settlement.boundaryPolygon` into local tangent-plane meters and scales around the origin by `styleSpec.tileAnchor.footprintScaleMultiplier` (e.g., `0.7` for `hillside-burrow`, `1.5` for `maya`/`sylvan-canopy`, `3.2` for `cyclopean-primordial`).
- **True Shoreline & Lake Clipping:** Queries `state.waterbodies` (ocean & lake polygons within the settlement envelope) in local meters. Dry-land wards, blocks, walls, and standard buildings are clipped strictly outside water polygons; harbor quays, boathouses, floating markets, river bridges, and `naga-amphibious` lotus courts/tidal pens anchor across or along the true water edge.
- **Incoming Route & Rail Snapping:** Scans `state.routes` connected to `settlement.id` (`land`, `rail`, `river`, `sea`) to extract incoming approach bearings at the city boundary.
  - When `styleSpec.tileAnchor.snapAxesToIncomingRoutes` is `true`, primary arterials align to those bearings and city gates sit directly on the road crossings.
  - When a settlement holds a `rail-station`, its station complex aligns tangent to the incoming rail route bearing and includes a `rail-spur` approach track from the station to the city perimeter.
- **Rivers & Bridges:** Clips nearby `state.rivers` segments into the local meter box; streets crossing a river inside the settlement emit explicit `'bridge'` segments (and quays along riverbanks for river ports).
- **Local Relief & Contour Sampling:** Uses `@fantasy-maps/core`'s `computeGroundField(state)` + `smoothGroundElevation(...)` (cached via `WeakMap<WorldState, GroundField>`) to populate a `17×17` local elevation and slope grid across `boundsMeters`. This drives contour alignment (`follow-contours` for `puebloan`/`andean`/`hillside-burrow`, `into-cliff-face` for `subterranean-hold`, `summit-clusters` for `xianxia-celestial`), uphill placement for high `elevationBias` wards (`citadel`, `temple`, `palace`), and downhill placement for `waterBias` wards (`harbor`, `canals`).

### 2.3 Wards, Blocks & Ontology Reconciliation (`wards-and-blocks.ts`, `synthesize-city.ts`)

1. **Spatial Ward Partitioning:** Computes Voronoi/sector cells inside the dry-land envelope and assigns them to `settlement.wards` by matching each ward's `WardLandUse` against `styleSpec.wards` (`WardSpatialScoring`: `centerBias`, `plazaBias`, `wallEdgeBias`, `waterBias`, `elevationBias`, `routeApproachBias`, plus `enclosureRank`).
2. **Authoritative Institutions + Style Enrichment:** Every `Institution` in `settlement.institutions` produces a landmark in its `anchoredWardId`. Any site-eligible signature institution returned by `selectStyleSignatureInstitutions(style, context)` whose `kind` is not already present is synthesized as a supplemental landmark (avoiding duplicate kinds) and labeled with `resolveInstitutionLabel(kind, style, scale)`.
3. **Micro-Labels:** Emits `'ward'` labels at each ward's dry-land visual centroid (`minZoom: 14`) and `'landmark'` labels at each landmark's centroid using localized names (`minZoom: 15` for major/monumental landmarks, `minZoom: 16` for standard/minor landmarks).

### 2.4 Scale-Band Degradation & Fortification Rules

Per `resolveSettlementScaleBand(settlement.population, settlement.administrativeTier)` and `settlement.physicalForm.wallTopology`:

| Scale Band | Population / Tier Trigger | Target Building Count | Street Hierarchy | Fortification Rules |
| :--- | :--- | :--- | :--- | :--- |
| `village` | `< 2,500` (non-municipal) | `30 – 80` | `arterial` + sparse `secondary` | **Always unwalled** across all 27 styles |
| `town` | `2,500 – 9,999` or `municipal` | `120 – 350` | `arterial` + `secondary` + sparse `alley` | `unwalled` or `ring-wall` per `wallTopology` |
| `city` | `10,000 – 27,999` or `provincial` / `capital` | `400 – 900` | Full hierarchy (`arterial`, `secondary`, `alley`) | `unwalled`, `ring-wall`, or `ward-walls` per `wallTopology` |
| `metropolis` | `>= 28,000` (or `capital >= 18,000`) | `900 – 1,800` | Full hierarchy + outer sprawl arterials | `unwalled`, `ward-walls`, or `concentric-rings` per `wallTopology` |

- **Always-Unwalled Traditions (all scales):** `maya`, `polynesian`, `hillside-burrow`, `sylvan-canopy`, `naga-amphibious`.
- **Nomadic Rule:** `nomadic` settlements render as seasonal circular `khüree` tent camps (`tent` footprints, zero permanent walls, open grazing/corral pads); only `capital` cities/metropolises synthesize an inner walled `baliq` administrative/market core (`ward-walls`) ringed by outer seasonal *ger* clusters.

### 2.5 All 27 Architectural Styles — Morphology & Material Palettes

Each style maps cleanly to its `styleIndex` (`0..26`, matching `ARCHITECTURAL_STYLES` in `@fantasy-maps/core`), `StreetNetworkPattern`, building/block morphology, wall/water/subterranean traits, and material palette (derived directly from `architectural-styles-preview.html`):

| Index | Style | Street Pattern | Block / Building Morphology | Walls / Water / Subsurface | Material Palette Character |
| :---: | :--- | :--- | :--- | :--- | :--- |
| `0` | `greco-roman` | `orthogonal-grid` | Orthogonal *cardo–decumanus* insulae + peristyle courtyard blocks | `ashlar-masonry` circuit; quays, aqueducts | Warm travertine ground, pale terracotta/marble roofs, umber stone walls |
| `1` | `medieval-european` | `radial-burgage` | Radial market spokes + narrow Conzenian burgage-plot strips | `ashlar-masonry` + round/bastion towers, moat | Warm beige ground, slate/clay-tile roofs, dark stone walls |
| `2` | `norse-scandinavian` | `shoreline-ribbon` | Waterfront *kaupang* timber plots + rectangular longhouses | `earthwork` semicircular rampart (Trelleborg); naust boat slips | Pale pebble/sand ground, timber/turf-brown & muted red roofs |
| `3` | `eastern-slavic` | `radial-burgage` | Bipartite river-promontory *detinets* + radial *posad* & *sloboda* | `palisade` / timber-topped rampart; river wharves | Muted loam ground, weathered timber & oxidized copper-green onion domes |
| `4` | `islamic-persianate` | `cul-de-sac-tree` | Hierarchical *sharia* -> *mahalla* -> dead-end *darb* courtyard houses | `mudbrick` curtain + iwans; qanat cisterns, *chahar-bagh* gardens | Sun-baked buff ground, ochre/sand courtyard roofs, lush oasis greens |
| `5` | `egyptian-mesopotamian` | `processional-axial` | Floodplain mudbrick mound compounds + axial pylon/ziggurat *temenos* | `mudbrick` battered enclosure; river quay, canal | Desert sand ground, warm mudbrick roofs, limestone pylon/ziggurat highlights |
| `6` | `south-asian` | `mandala-concentric` | *Vastu Purusha Mandala* orthogonal/concentric *prakara* + *Pada* wards | `ashlar-masonry` *gopuram* gates; *stepwell* waterworks | Warm sandstone ground, terracotta/ochre roofs, carved sandstone accents |
| `7` | `southeast-asian` | `mandala-concentric` | Moated cosmic temple-mountain + rectilinear *baray* + stilt *kampungs* | `earthwork` + broad moat & hydraulic *baray*; floating market | Lush olive/moss ground, warm teak/terracotta stilt roofs, sandstone sanctuaries |
| `8` | `east-asian` | `cardinal-ward-grid` | North–South vermilion axis + walled *li-fang* / *chō* courtyard wards | `earthwork` tamped rammed-earth walls + ward walls; canals | Pale plaster ground, grey-blue ceramic tile & vermilion palace roofs |
| `9` | `nomadic` | `seasonal-ring-camp` | Concentric circular *khüree* *ger*/yurt clusters (`tent`); *baliq* core in capitals | Unwalled (capital *baliq* `earthwork` only) | Steppe buff/sage grass ground, pale felt *ger* discs, warm leather trim |
| `10` | `west-african` | `radial-burgage` | Radial *aafin* palace + *oja* market + fractal earthen *banco* compounds | `earthwork` linear *birni*/*eredo* ramparts | Laterite earth ground, warm terracotta-adobe compounds, muted palm greens |
| `11` | `east-southern-african` | `cul-de-sac-tree` | Curvilinear dry-stone enclosures + coastal Swahili coral-rag *mitaa* | `dry-stone` mortarless granite enclosures; cistern, dhow quay | Warm granite/coral ground, thatch & coral-limestone roofs |
| `12` | `mississippian` | `cardinal-ward-grid` | Swept rectangular Grand Plaza + flat-topped earthen platform mounds | `palisade` bastioned timber palisade; woodhenge solar ring | Swept ochre plaza, warm thatch/bark houses, grassed platform mounds |
| `13` | `puebloan` | `terraced-contour` | Multi-story stepped sandstone/adobe *roomblocks* + sunken round *kivas* | `roomblock-perimeter`; check-dam cistern; **subsurface kivas** | Canyon sandstone ground, ochre/rose adobe terraces, turquoise-blue kiva rings |
| `14` | `central-mexican` | `processional-axial` | Astronomical axial avenues + orthogonal *calpulli* courtyards | `ashlar-masonry` *coatepantli*; **chinampa canals** (wetland/canal sites only) | Stucco-grey plaza ground, lime-plaster courtyard roofs, emerald chinampa beds |
| `15` | `maya` | `polycentric-causeway` | Unwalled forest-garden patio groups linked by raised white *sacbeob* | **Always unwalled**; karst *aguada* reservoirs | Forest-garden clearing greens, cream limestone roofs, white stucco *sacbeob* |
| `16` | `andean` | `terraced-contour` | Modular ashlar *kancha* courtyard compounds + trapezoidal *haukaypata* + *qullqa* | `ashlar-masonry` terrace walls; agricultural stone terraces | Highland moss/stone terraces, warm thatch/slate *kancha* roofs, ashlar plazas |
| `17` | `polynesian` | `shoreline-ribbon` | Ridge-to-reef *ahupuaʻa* valley taro plots + stone *marae* platforms | **Always unwalled**; lagoon canoe pens, *hōlua* sled slope | Tropical valley greens, woven thatch *hale* roofs, dark basalt *marae* stone |
| `18` | `subterranean-hold` | `subterranean-arterial` | Mountain/bluff Surface Bastion Gatehouse + light-well courts + dashed delves | `ashlar-masonry` bastion; **subsurface dashed galleries & vaults** | Slate basalt surface, chiseled granite bastions, amber/forge-lit subsurface corridors |
| `19` | `hillside-burrow` | `terraced-contour` | Contour-hugging rounded turf *smial* doors + Shire green + gardens | **Always unwalled**; **subsurface turf burrow chambers** | Lush clover/meadow greens, grass-topped rounded *smial* mounds, warm timber doors |
| `20` | `sylvan-canopy` | `arboreal-canopy-web` | Elevated living-tree platforms & hanging root bridges around Heart-Glade | **Always unwalled**; intact forest canopy below | Deep emerald canopy crown discs, honey-amber bough decks, warm vine bridges |
| `21` | `xianxia-celestial` | `crag-bridge-network` | Karst crag-top Daoist sect pavilions linked by narrow chasm bridges + *Bagua* | `ashlar-masonry` cliff gates; cloud-mist crag terraces | Pale mist-jade stone ground, celadon/porcelain & gold-trimmed pavilion roofs |
| `22` | `naga-amphibious` | `amphibious-canal-rings` | Shoreline- & water-straddling lotus courts + sunken tidal reef rings | **Always unwalled**; submerged tidal channels & kelp pens | Lagoon teal & pearlescent sand, coral-pink/jade-teal lotus court roofs |
| `23` | `cyclopean-primordial` | `processional-axial` | `3.2×` overscaled octagonal basalt/brass monolith avenues & obelisk rings | `ashlar-masonry` cyclopean walls; obsidian & brass accents | Charcoal basalt ground, tarnished bronze/gold monolith roofs, obsidian towers |
| `24` | `insectoid-hive` | `cellular-hive-voronoi` | Voronoi/hexagonal brood cells + chitin spires + waggle-dance plazas | `chitin-resin` concentric alveoli walls; **subsurface brood chambers** | Warm parchment-amber ground, amber/ochre/resin-brown hex brood cells |
| `25` | `living-flora` | `phyllotactic-vein-spiral` | Golden-angle phyllotactic seed/bloom pods + vascular leaf-vein avenues | `living-thorn` perimeter in cities/metropolises; sap basins | Fresh leaf-sage ground, chartreuse/blossom-gold pod roofs, ironwood thorn walls |
| `26` | `clockwork-automaton` | `geometric-gear-lattice` | Hyper-geometric concentric prime-gear rings + radial vectors + uniform wards | `brass-lattice` interlocking walls; **subsurface mainspring conduits** | Pale slate-brass ground, brushed brass/copper & steel-blue precision roofs |

---

## 3. Tile Pipeline (`z10..z20`), Brown-Blob Removal & WebGL2 Shaders (`@fantasy-maps/tiles`, `@fantasy-maps/renderer`)

### 3.1 Removing the Brown Blob & Raising Zoom Ceiling to `z20`

1. **Remove `settlements` polygon source:**
   - Remove `settlementFootprints` and `'settlements'` from `buildWorldGeoJsonSources` in `packages/tiles/src/world-geojson.ts`.
   - Remove `'settlements'` from `POLYGON_SOURCES` in `packages/tiles/src/tile-pipeline.ts`.
   - Remove the `{ id: 'settlements', source: 'settlements', ... }` layer from all four themes (`clean-atlas.ts`, `fantasy-parchment.ts`, `hypsometric-relief.ts`, `biomes-climate.ts`).
   - Update `CARTOGRAPHIC_OVERLAYS` in `packages/app/src/lib/studioHelpers.ts` so the `'city-labels'` overlay toggles `['city-labels', 'city-micro-labels']` (replacing `'settlements'`).
   - Update existing unit tests in `packages/tiles/test/terrain-and-geometry.test.ts`, `packages/tiles/test/symbols-and-hit-test.test.ts`, `packages/renderer/test/map-renderer.test.ts`, and `packages/app/test/studio-helpers.test.ts` to reflect removal of `'settlements'` and addition of city layers.
2. **Raise tile zoom ceiling from `z16` to `z20`:**
   - In `packages/tiles/src/tile-pipeline.ts`: change `geojsonvt` `maxZoom: 16` → **`maxZoom: 20`** (keep `indexMaxZoom: 7` so macro tile indexing time and memory are unchanged).
   - In `packages/renderer/src/map-renderer.ts`: change `this.camera.visibleTiles(16)` → **`this.camera.visibleTiles(20)`**.
3. **Seed SDF Atlas for Architectural Labels:**
   - Append `ARCHITECTURAL_LABEL_EXTRA_CHARS` plus `state.settlements.flatMap(s => s.wards.map(w => w.name))` to the `extraChars` passed to `buildSdfGlyphAtlas` in `TilePipeline`.

### 3.2 Direct Local-Meter Tile Compilation (`packages/tiles/src/city-tile.ts`)

`TilePipeline` builds an `RBush` bounding-box index of every settlement's outer geographic bounds (computed using `footprintScaleMultiplier` + safety margin) during construction.

- **Fast-path (`coord.z < 10`):** City GPU buffers (`city-ground`, `city-water`, `city-buildings`, `city-streets`, `city-walls`, `city-details`, `city-micro-labels`) return empty `Float32Array(0)` / `Uint32Array(0)` immediately with zero synthesis or clipping cost.
- **High-zoom tile assembly (`coord.z >= 10`):**
  1. Query the settlement `RBush` for settlements overlapping `tileXYToBounds(coord)` padded by 128 tile units (`~3.1%` of tile width).
  2. For each overlapping settlement, obtain `RealizedSettlementGeometry` (materialized `s.realizedGeometry` or via `resolveSettlementGeometry(state, s)`).
  3. Project quantized local meters directly to `[0..4096]` tile-local space around `lonLatToTileLocal(s.lon, s.lat, coord)` using the settlement's local tangent-plane scale `tileUnitsPerMeter = (4096 * 2^coord.z) / (2 * π * planetRadiusMeters * cos(latRad))` (with `+y` North meters mapped to `-y` Mercator tile units).
  4. Clip polygons with Sutherland-Hodgman and polylines with Liang-Barsky against `[-128, 4224]` tile buffer bounds so buildings, blocks, walls, and streets crossing tile edges render seamlessly with zero seams or duplicated caps.
  5. Filter features with `feature.minZoom <= coord.z + 1` (so parent tile fallback and `z+0.x` fractional fade-ins always have geometry ready).
  6. Emit directly into the existing polygon (`[posX, posY, featureId, category, scalarA, scalarB]`), line (`[posX, posY, extrudeX, extrudeY, distAlong, sideSign, featureId, category, scalarA, scalarB]`), and symbol (`layoutTileSymbols`) GPU buffer layouts:
     - **Polygons:**
       - `city-ground`: urban pad, blocks, plazas, parks, gardens, fields, terraces, canopy zones, platforms.
       - `city-water`: city canals, moats, barays, ponds, tidal pools, quays, stepwells.
       - `city-buildings`: drop-shadow offset passes (slightly shifted southeast along `u_sunDir` opposite vector) + building/landmark roof fills + fortification towers/bastions/gatehouses.
     - **Lines:**
       - `city-streets`: arterials, secondary streets, alleys, bridges, canopy walks, causeways, rail spurs, and dashed subterranean corridors, plus water-line edges (`cityWaterLines`).
       - `city-walls`: fortification rings, ward walls, earthworks, palisades, living thorn perimeters, brass lattices.
       - `city-details`: crisp building outlines, courtyard rim strokes, dock pilings, quay edges, and roof ridge lines.
     - **Symbols:**
       - `city-micro-labels`: ward names (`category = 20`, `minZoom = 14`) and landmark names (`category = 21`, `minZoom = 15..16`), collision-culled alongside `RBush` in `symbol-buffer.ts`.

### 3.3 Dedicated City GLSL Shaders & Progressive Zoom Transitions (`packages/renderer/src/city-shaders.ts`)

All city layers remain strict citizens of the public `MapStyleSpec` 4-primitive ABI (`polygon`, `line`, `symbol`) using custom `vertexShader` / `fragmentShader` entries in `packages/renderer/src/city-shaders.ts`:

1. **`CITY_POLYGON_VERTEX_GLSL` / `CITY_POLYGON_FRAGMENT_GLSL`:**
   - Vertex `a_meta` encodes:
     - `a_meta.x`: `featureId`
     - `a_meta.y`: `styleIndex` (`0..26`)
     - `a_meta.z`: `roleCode` (integer encoding ground kind / water kind / building shadow / roof / landmark role / fort node)
     - `a_meta.w`: `packedToneAndMinZoom = integerMinZoom * 10.0 + toneIndex` (`toneIndex` `0..3` for roof/block variation; shader decodes `minZoom = floor(v_meta.w / 10.0 + 0.01)` and `toneIndex = floor(mod(v_meta.w + 0.01, 10.0))`)
   - Fragment shader looks up a `27`-entry architectural palette LUT (ground pad, block, plaza/stone, parkland/flora, primary roof, secondary roof, monumental/dome accent, shadow tint) and applies `u_themeMode` (`0 = clean-atlas`, `1 = fantasy-parchment`, `2 = hypsometric-relief`, `3 = biomes-climate`) so `Political`/`Relief`/`Biomes` render crisp architectural colors while `Fantasy Parchment` blends warm ink/sepia/vellum paper harmonization.
   - Smooth LOD fade: `smoothstep(minZoom - 0.6, minZoom + 0.4, u_zoom)`.
2. **`CITY_LINE_VERTEX_GLSL` / `CITY_LINE_FRAGMENT_GLSL`:**
   - Vertex `a_meta` encodes:
     - `a_meta.x`: `featureId`
     - `a_meta.y`: `styleIndex` (`0..26`)
     - `a_meta.z`: `widthTileUnits` (physical width in tile units!)
     - `a_meta.w`: `lineKindCode` (street tier / bridge / subterranean dashed / wall material / building outline / roof ridge)
   - Physical-scale extrusion: `desiredWidthPx = max(minPx, widthTileUnits * pxPerTileUnit)` so streets, alleys, walls, and building outlines grow proportionally with building footprints all the way from `z11` to `z20`.
   - Fragment shader renders cased streets (dark kerb + warm/stone carriageway), timber/stone bridge decks, dashed lines for subterranean delves/kivas/mainspring conduits, material-styled walls (`ashlar`, `palisade`, `earthwork`, `mudbrick`, `dry-stone`, `roomblock`, `chitin-resin`, `living-thorn`, `brass-lattice`), and crisp anti-aliased building outlines & roof ridges.
3. **Macro-to-Micro Symbol & Layer Progression:**
   - `symbol-buffer.ts` tags macro burg marker dot/star quads with `category = 11..14` (`10 + originalCategory`), macro city text with `category = 1..4`, ward micro-labels with `category = 20`, and landmark micro-labels with `category = 21`.
   - `SYMBOL_VERTEX_GLSL` / `SYMBOL_DEFAULT_FRAGMENT_GLSL` replace the open-ended `step(4.5, category)` realm check with exact category buckets so burg icons and micro-labels never receive realm-title scaling or opacity:
     - **Realm titles (`4.5 <= cat < 5.5`):** unchanged (`z0..z20`).
     - **Burg icons (`10.5 <= cat < 14.5`):** visible `z0..z12.2`, smoothly fade out `z10.8..z12.2` as the actual city plan emerges.
     - **Macro city titles (`cat < 4.5`):** visible `z0/z4..z15.5`, smoothly fade out `z14.5..z15.5` once ward & landmark labels take over.
     - **Ward micro-labels (`19.5 <= cat < 20.5`):** fade in `z13.8..z14.8` with crisp fixed screen-pixel sizing.
     - **Landmark micro-labels (`20.5 <= cat < 21.5`):** fade in `z14.8..z15.8` with crisp fixed screen-pixel sizing.

### 3.4 Theme Layer Draw Order & Zoom Transition Schedule

In all four built-in themes (`clean-atlas`, `fantasy-parchment`, `hypsometric-relief`, `biomes-climate`), the `'settlements'` brown-blob layer is replaced in-place between `'map-frame'` and `'country-labels'` by the city stack (preserving `rails`/`rail-services`/`airships`/`teleportation` right after `routes` and `map-frame` right after `coastlines`):

```
... -> coastlines -> map-frame
    -> city-ground        (minZoom: 10, primitive: 'polygon', u_themeMode)
    -> city-water         (minZoom: 10, primitive: 'polygon', u_themeMode)
    -> city-streets       (minZoom: 10, primitive: 'line',    u_themeMode)
    -> city-walls         (minZoom: 10, primitive: 'line',    u_themeMode)
    -> city-buildings     (minZoom: 11, primitive: 'polygon', u_themeMode)
    -> city-details       (minZoom: 12, primitive: 'line',    u_themeMode)
    -> country-labels
    -> cells
    -> city-labels
    -> city-micro-labels  (minZoom: 13.5, primitive: 'symbol')
```

| Zoom Range | Visible Settlement Representation |
| :--- | :--- |
| `z0 – z9.9` | Burg dot/star icon + city name label only (**zero brown blob**). |
| `z10.0 – z12.2` | City ground pad, plazas, parks, canals/moats, fortification walls, main arterials, and monumental landmarks fade in (`z10..z11.5`); macro burg icon fades out (`z10.8..z12.2`). |
| `z12.2 – z14.5` | Individual building footprints, shadows, secondary streets/alleys, and crisp architectural outlines fade in (`z12.5..z13.8`); ward labels emerge (`z13.8..z14.8`). |
| `z14.5 – z20.0` | Full OSM-scale architectural detail through `z20`; macro city title fades out (`z14.5..z15.5`); landmark labels (`z14.8..z15.8`) and full street/roof/subterranean/canal detail remain sharp. |

---

## 4. Street-Level Hit-Testing, Inspector Integration, Worker Lifecycle & Verification

### 4.1 Street-Level Spatial Hit-Testing (`@fantasy-maps/tiles`)

`SpatialQueryEngine` (`packages/tiles/src/spatial-index.ts`) accepts an optional `resolveSettlementGeometry?: SettlementGeometryResolver` (sharing the worker cache with `TilePipeline`).

- Extend `HitTestResult` with:
  - `culture: Culture | null` (resolved from `settlement.cultureId` or `cells.cultureId[cellId]`)
  - `ward: { id: string; name: string; landUse: WardLandUse; wealth: WealthStratum; density: UrbanDensity } | null`
  - `landmark: { institutionId: string; kind: InstitutionKind; localizedLabel: string; scale: InstitutionScale } | null`
  - `building: { id: number; kind: CityBuildingKind; wardId: string; heightClass: 1 | 2 | 3 } | null`
- **Query behavior (`queryFeaturesAt(lon, lat, zoom)`):**
  - When `zoom < 11` or cursor is outside any settlement: `ward`, `landmark`, and `building` are `null` (`culture` still resolves from `state.cultures` when available).
  - When `zoom >= 11` and cursor hits a settlement's realized bounding box: convert `(lon, lat)` to local meters via `lonLatToLocalMeters`, check landmark `boundsMeters` then landmark part rings (`landmarks` take precedence over generic `buildings`), then check building bounding boxes/rings, then check ward polygon rings — keeping total query latency **`< 1 ms`**.

### 4.2 Inspector Integration (`@fantasy-maps/app`)

- Extend `WorldSummary` in `packages/app/src/worker/protocol.ts` and `packages/app/src/worker/world.worker.ts` with `cultures: Culture[]`.
- Update `FeatureInspector.svelte`:
  - Inside `settlement-card`, display the settlement's **Culture name & Architectural Style** (e.g. `Greco-Roman · Classical`).
  - Localize institution chip labels with `resolveInstitutionLabel(inst.kind, style, inst.scale)` so hovering a *Maidan*, *Bagua Terrace*, *Trelleborg Ring-Fort*, or *Huey Teocalli* in the inspector matches what is drawn and labeled on the map.
  - When `hit.ward || hit.landmark || hit.building` is populated at street zoom, render a compact street-focus line inside the existing scrollable `settlement-card` (preserving fixed inspector width and zero canvas/panel layout shift).

### 4.3 Worker Lifecycle, Invalidation & Defensive Guards

- **Shared LRU Cache:** `packages/app/src/worker/world.worker.ts` maintains a 24-settlement LRU cache mapping `settlement.id -> RealizedSettlementGeometry`, shared between `TilePipeline` and `SpatialQueryEngine`.
- **Cache Invalidation:**
  - Cleared on `generate`, `rescale`, `recomputeClimate`, and `rotate`.
  - `remapWorldGeometry` in `packages/generator/src/index.ts` resets unpinned `s.realizedGeometry = null` on rescale/rotate so geometry re-anchors cleanly to any remapped coastlines/bounds.
- **Defensive Guards:**
  - Unknown or missing `cultureId` falls back safely to `'medieval-european'`.
  - `quantizeCityMeters` clamps coordinates strictly to `[-32767, 32767]`.
  - Degenerate polygon rings (`< 3` vertices or near-zero signed area after clipping) are filtered out before `earcut` triangulation.
  - Custom city GLSL shaders compile through `compileGuardedProgram` with diagnostic reporting and automatic primitive fallback on error.

### 4.4 Performance Budgets & Verification Matrix

| Metric | Budget |
| :--- | :--- |
| Macro `generateWorld()` overhead | **`+0 ms`** (`realizedGeometry` stays `null`; golden hash unchanged) |
| Lazy city synthesis (`village` / `town`) | **`< 3 ms`** |
| Lazy city synthesis (`metropolis`) | **`< 15 ms`** |
| City tile compile (`z16`) | **`< 12 ms`** |
| Spatial hit-test (`z16` inside metropolis) | **`< 1 ms`** |

**Verification Suite (TDD across all 5 packages):**
1. **Core (`@fantasy-maps/core`):** `Int16` tangent-plane round-trip accuracy (`<= 0.25 m`), clamping, and `RealizedSettlementGeometry` invariants.
2. **Generator (`packages/generator/test/city-synthesis.test.ts`):** All **27 architectural styles × 4 scale bands** tested for determinism, non-degenerate closed polygons, dry-land shoreline clipping (allowing `naga-amphibious` & docks/bridges), wall rules (`village` & always-unwalled styles emit 0 walls; `nomadic` only walls capital `baliq`), incoming route gate alignment, subterranean layers, `footprintScaleMultiplier` bounds, localized landmark coverage, and synthesis time budgets.
3. **Tiles & Hit-Testing (`packages/tiles/test/city-tile.test.ts` + updated `symbols-and-hit-test.test.ts` / `terrain-and-geometry.test.ts`):** Verify absence of `'settlements'` brown blob, zero work below `z10`, seamless `z10..z20` tile clipping across split boundaries, `ARCHITECTURAL_LABEL_EXTRA_CHARS` glyph coverage, and `< 1 ms` ward/landmark/building hit-testing.
4. **Renderer (`packages/renderer/test/map-renderer.test.ts`):** Compile all layer & custom city shaders across all 4 built-in themes with zero `ShaderDiagnostic` errors, verify `visibleTiles(20)` support, and verify updated layer ordering without `'settlements'`.
5. **E2E & Visual Inspection (`packages/app/e2e/` + Playwright screenshots):** Verify macro view (`z6..z8`) has no brown blob, zooming to `z12` reveals emergent city plan without burg dot clutter, zooming to `z16..z18` renders buildings/streets/walls/waterworks/micro-labels with `0` console/page errors, `FeatureInspector` shows architectural style + hovered ward/landmark, and visually inspect screenshots across multiple styles and both `Political` and `Fantasy Parchment` themes.
