# Fantasy Religions, Multi-Faith Spread & Zero-Cold-Load Map Layer Design

**Date:** 2026-11-26  
**Branch / Worktree:** `feat/wave-2b-religions` (`.worktrees/wave-2b-religions`)  
**Supersedes / Extends:** [2026-11-13-webgl-viewport-and-macro-generator-design.md §10.5](file:///home/snugug/Development/fantasy-maps/docs/superpowers/specs/2026-11-13-webgl-viewport-and-macro-generator-design.md#L599-L609)

---

## 1. Goals & Non-Goals

### Goals
1. **Non-Earth-bound fantasy ontology:** Replace the 5 Earth-bound FMG forms (`polytheism`, `monotheism`, `dualism`, `pantheism`, `non-theism`) with **8 mechanically distinct, one-word paradigms** (`pantheon`, `sovereign`, `animism`, `veneration`, `patron`, `discipline`, `communion`, `mystery`) plus 3 lightweight behavioral levers (`exclusivity`, `outreach`, `originKind`/lineage).
2. **Decouple religion from building architecture:** Paradigms are structural/behavioral mechanics driven by geography, trade networks, polities, and cultures — never hard-coded to `ArchitecturalStyle`.
3. **Multi-faith settlement compositions:** Every settlement gets a normalized `religionShares` map summing strictly to `1.0` (never a single-religion monopoly by fiat), driven by pre-industrial routes (roads, rivers, sea lanes), trade traffic, polity sponsorship, cultural/biome affinity, emergent schisms, and syncretic branches.
4. **Two-stage holy geography:** Hearths (`centerSettlementId`) are seeded before spread; major sees/sanctuaries (`holySiteSettlementIds`) are elevated after spread. Both generate real **pilgrimage traffic** (`route.traffic.pilgrimage`), which also rides on Phase 2 transport (rail, airships, teleportation) without redrawing religious demographics.
5. **City ontology & inspector visibility:** Replace the hardcoded `'Poseidon'` stub in `settlement-ontology.ts` with proportional, faith-tagged religious institutions and sacred wards, and surface faiths, holy centers, tenets, and state religions in `FeatureInspector.svelte`.
6. **Zero cold-load rendering penalty:** Add a toggleable **Religions** map overlay (solid fills for monolithic regions + shader-computed diagonal hatching for multi-faith regions) that is **off by default** and compiled **lazily on first toggle** — adding **0 ms** to cold-load tile compilation and normal panning, and keeping `generateReligions` well under **30 ms**.

### Non-Goals
- Interactive religion brush/editor UI (deferred to Sub-project 3).
- Per-cell full multi-faith share arrays (settlement-level `religionShares` is authoritative; cell arrays store only primary + runner-up for fast rendering and open-ground hit-testing).
- Modern transit (rail/airships/teleportation) rewriting majority faiths.

---

## 2. Core Data Model (`@fantasy-maps/core`)

### 2.1 Paradigms & Behavioral Levers (`packages/core/src/ontology.ts`)

```ts
export const RELIGION_FORMS = [
  'pantheon',
  'sovereign',
  'animism',
  'veneration',
  'patron',
  'discipline',
  'communion',
  'mystery',
] as const;

export type ReligionForm = (typeof RELIGION_FORMS)[number];

export const RELIGION_EXCLUSIVITIES = ['exclusive', 'pluralist', 'syncretic'] as const;
export type ReligionExclusivity = (typeof RELIGION_EXCLUSIVITIES)[number];

export const RELIGION_OUTREACHES = ['missionary', 'communal', 'insular'] as const;
export type ReligionOutreach = (typeof RELIGION_OUTREACHES)[number];

export const RELIGION_ORIGIN_KINDS = ['original', 'schism', 'syncretic'] as const;
export type ReligionOriginKind = (typeof RELIGION_ORIGIN_KINDS)[number];

export type SacredFigureKind =
  | 'deity'
  | 'patron'
  | 'spirit'
  | 'ancestor'
  | 'master'
  | 'chorus'
  | 'covenant';

export interface Deity {
  id: string;
  name: string;
  kind: SacredFigureKind;
  epithet?: string;
  sphere: string;
  rank: 'supreme' | 'lesser';
}

export interface Religion {
  id: number;
  name: string;
  form: ReligionForm;
  exclusivity: ReligionExclusivity;
  outreach: ReligionOutreach;
  originKind: ReligionOriginKind;
  parentReligionId?: number;
  secondaryParentReligionId?: number;
  deities: Deity[];
  tenets: string[];
  centerSettlementId: number;
  holySiteSettlementIds: number[];
  originCultureId?: number;
  expansionism: number;
  colorHex: string;
  isCult: boolean;
  pinned: boolean;
}
```

### 2.2 Cell Arrays & Pinning (`packages/core/src/world-state.ts`)
- Add `export const PIN_RELIGION = 1 << 5;`
- Extend `WorldCells`:
  - `religionId: Uint16Array` — dominant religion ID for land cells (`0` for water/unassigned).
  - `secondaryReligionId: Uint16Array` — runner-up religion ID when share ≥ `0.20` (`0` otherwise).
  - `secondaryReligionShare: Uint8Array` — quantized `0..255` share of runner-up (`0` when `secondaryReligionId === 0`).
- Memory overhead at 32,000 cells: `160 KB` total.
- `validateSettlementInvariants` already checks that `settlement.religionShares` is non-empty and sums to `1.0` (±0.002).

### 2.3 Paradigm Mechanics Summary

| Paradigm | What Is Sacred | Figure Kinds | Spread Mechanic | City Institution Shape |
| :--- | :--- | :--- | :--- | :--- |
| `pantheon` | Functional web of deities | 1 supreme + 3–5 lesser `deity` | Steady route & trade reach; friendly coexistence with plural/syncretic faiths | Dedicated `temple` matching local economy/geography (harbor→Seas, mining→Forge, trade→Trade, etc.) + local shrines |
| `sovereign` | Singular deity or cosmic pair (Order/Chaos) | 1 or 2 supreme `deity` | Strong `stateReligionId` hierarchical pull + missionary corridor reach; spawns distant **schisms** | Hierarchical `temple`, monumental in holy centers & theocracies |
| `animism` | Spirits of land, water, weather, nature | 1 supreme + 2–3 local `spirit` | Cheap within hearth's **biome & river basin** (even across cultures); steep alien-biome penalty; durable homeland floor | Local `shrine` (upgrading to sacred-grove `temple` in cities/holy sites) |
| `veneration` | Ancestors, ascended heroes, sacred lineages | 1 supreme + 2–3 `ancestor` | Cheap within `originCultureId` & across sea/road trade links to same-culture diaspora; steep penalty among unrelated cultures; durable cultural floor | `necropolis` / ancestral `temple` in towns+, lineage `shrine` in villages |
| `patron` | Physically embodied immortal (dragon, titan, god-king, leviathan) anchored at `centerSettlementId` | 1 supreme `patron` | Steep physical distance gravity from `centerSettlementId`; dominant core, weak across oceans; rarely schisms | Monumental `temple` (sanctuary/court) at seat; generates **1.6× pilgrimage** |
| `discipline` | Non-theistic philosophy, monastic path, spiritual cultivation | 1–2 founding `master` | Hub-to-hub bonus at cities, scholarly hubs, and highland/remote retreats; stacks syncretically over local faiths | `monastery` (plus `temple` in holy centers) |
| `communion` | Shared consciousness, psychic chorus, or soul-web | 1 supreme `chorus` + 2 lesser `chorus` aspects | **Network-density / critical-mass spread:** weak alone, cohesive & schism-resistant inside connected settlement clusters; splits only across isolated sea crossings | Unified `temple` nexus / hall |
| `mystery` | Secretive transactional pacts, occult orders (`isCult: true`) | 1 cryptic `covenant` | **Urban-only:** 0 presence in villages (`pop < 2,500`), leaps along top-traffic routes into ports/capitals/high-inequality cities, capped at `5–25%` share unless state-adopted | Discreet `dispersed` `minor` `shrine` tucked into market/artisanal/outer wards |

---

## 3. Naming & Tenets (`packages/generator/src/naming.ts`)

- Update `generateDeitySet(base, form, rng, context?)` to emit paradigm-typed `Deity[]` grounded in `base` (Markov stems) and optional hearth context (`biome`, `hasHarbor`, `isHighland`, `hasRiver`).
- Add `generateReligionName(base, form, originKind, deities, hearthName, rng, usedNames)` producing distinct, non-repetitive, culturally grounded names:
  - `pantheon`: `"<Supreme> Pantheon"`, `"Rites of <Stem>"`, `"The <Stem> Divines"`
  - `sovereign`: `"Faith of <Supreme>"`, `"Order of <Supreme>"`, `"The <Stem> Orthodoxy"`, `"Twin Scales of <A> & <B>"` (for dual pairs)
  - `animism`: `"Spirits of <Hearth/Stem>"`, `"The <BiomeWord> Whisper"`, `"<Stem> Lore"`
  - `veneration`: `"Ancestors of <Stem>"`, `"Lineage of <Supreme>"`, `"The <Stem> Forebears"`
  - `patron`: `"Court of <Patron>"`, `"Oath of <Patron>"`, `"Dominion of <Patron>"`
  - `discipline`: `"Way of <Stem>"`, `"Path of the <Master>"`, `"<Stem> Discipline"`
  - `communion`: `"Chorus of <Stem>"`, `"The <Stem> Concordance"`, `"Weave of <Stem>"`
  - `mystery`: `"Covenant of <Covenant>"`, `"Veil of <Stem>"`, `"House of the <Stem>"`
  - `schism`: `"Reformed <ParentStem>"`, `"Free <Parent>"`, `"<Hearth> Rite"`
  - `syncretic`: `"United <ParentA>-<ParentB>"`, `"<Hearth> Concord"`, `"Harmonized <Stem>"`
- Generate 2–3 deterministic `tenets: string[]` per religion directly reflecting its `form`, `exclusivity`, `outreach`, and hearth ecology (e.g. *Pilgrimage Mandate*, *Syncretic Absorption*, *Strict Orthodoxy*, *Monastic Retreat*, *Ancestral Burial Rites*, *Oath-Bound Secrecy*, *Shared Chorus*, *Sacred Waters*).

---

## 4. Seeding, Spread Engine, Schisms & Pilgrimage (`packages/generator/src/religions.ts`)

All math inside the routes/religions stage uses deterministic helpers (`det-math.ts` / `det-geo.ts` or pure arithmetic) and scoped PRNG (`deriveSeed(state.meta.worldSeed, 'stage:religions')`) for cross-engine bit-exact determinism.

### 4.1 Hearth Seeding & State Religion Assignment
1. Preserve any `pinned` religions already on `state.religions` (validating their `centerSettlementId` exists).
2. Target founding non-mystery count: `clamp(round(polities.length * 0.8 + cultures.length * 0.35), 4, 14)` (bounded by settlement count); target `mystery` count: `settlements.length >= 12 ? clamp(Math.floor(settlements.length / 40) + 1, 1, 3) : 0`.
3. Select well-spaced hearth settlements via greedy max-min distance scoring (favoring a healthy mix of capitals, provincial seats, crossroads, and notable towns rather than exclusively capitals).
4. Choose each founding religion's paradigm from geography + regime weights (no `ArchitecturalStyle` coupling!), enforcing paradigm variety so no world with ≥ 6 faiths collapses to a single paradigm.
5. Set default `exclusivity` and `outreach` per paradigm with controlled historical variation (e.g., 15% chance of an `exclusive` `pantheon` or `pluralist` `sovereign`), and assign distinct palette colors (`RELIGION_PALETTE`, 16 perceptually distinct colors matching the renderer shader table).
6. Assign each unpinned polity's `stateReligionId`: strongest nearby non-mystery faith (10% chance `null` for `republic`/`oligarchy`; 15% chance `patron`/`mystery` for `theocracy`/`magocracy` when one exists inside the polity).

### 4.2 Settlement Route Graph (Phase 1 Routes Only)
- Build an adjacency list over `state.settlements` from **only Phase 1 routes** (`medium === 'land' || medium === 'river' || medium === 'sea'`).
- Base edge resistance per km:
  - `paved-road`: `1.0`
  - `river`: `1.1`
  - `unpaved-road`: `1.5`
  - `trail`: `2.5`
  - `sea`: `1.8` + fixed embarkation cost (`120` effective km equivalent)
- Fallback overland links: for any settlement with degree 0 on the Phase 1 route graph, connect it to its 2 nearest same-landmass settlements at high overland resistance (`4.5 / km`), plus a single nearest cross-water link at open-sea resistance (`18.0 / km`, matching FMG's ~10× sea-lane vs open-sea ratio) if it's on an isolated island.
- Trade traffic discount: `trafficFactor = 1 / (1 + 0.85 * route.traffic.trade)`.
- Border/culture friction by `outreach`:
  - `missionary`: polity border `×1.15`, culture border `×1.18`
  - `communal`: polity border `×1.45`, culture border `×1.65`
  - `insular`: polity border `×2.10`, culture border `×2.60`

### 4.3 Two-Pass Spread & Emergence
1. **Pass 1:** Run per-religion Dijkstra on the settlement graph (~50–250 nodes — sub-millisecond per religion!) with paradigm-specific edge multipliers & node affinities:
   - `pantheon`: standard route cost, mild trade hub boost.
   - `sovereign`: reduced route cost inside polities where `polity.stateReligionId === r.id`, strong hierarchical state bonus (`theocracy` `×2.2`, `monarchy` `×1.5`, `republic`/`oligarchy` `×1.15`).
   - `animism`: `×0.55` cost inside matching biome / river-basin cells, `×2.8` outside; homeland durability floor (`0.22`) in matching biome near hearth.
   - `veneration`: `×0.45` cost inside `r.originCultureId`, `×0.75` along sea/road links to diaspora towns of `r.originCultureId`, `×3.2` in foreign cultures; cultural durability floor (`0.24`) in `originCultureId`.
   - `patron`: steep radial distance decay (`exp(-distKm / patronRadiusKm)`), `×4.0` ocean penalty, massive hearth gravity (`×3.0` at seat).
   - `discipline`: `×0.65` jump discount into cities (`pop >= 6,000`), scholarly hubs, or highland sites (`elev >= 600 m`), stacks softly with rivals.
   - `communion`: two-step network-density reinforcement — initial Dijkstra spread followed by 2 local consensus relaxation passes where a settlement's `communion` pull scales with the fraction of its connected neighbors already carrying `communion` (critical-mass clustering!).
   - `mystery`: `0` influence in villages (`pop < 2,500`), leaps along top-traffic edges into ports/capitals/high-population/high-inequality hubs.
2. **Emergent Schisms & Syncretic Branches (between Pass 1 & Pass 2):**
   - **Schisms (0–2 per world):** For widespread `sovereign` or `pantheon` faiths (holding plurality in ≥ 8 settlements), find the highest-population settlement (`pop >= 6,000` or provincial/capital seat) that has ≥ 30% Pass 1 share of the parent, lies far from `centerSettlementId` (or in a different polity/culture), and is not itself a hearth. Spawn a `schism` religion (`originKind: 'schism'`, `parentReligionId: parent.id`, same paradigm, distinct color).
   - **Syncretic Branches (0–2 per world):** Find major trade hubs/ports where two distinct `pluralist`/`syncretic` faiths (not `mystery`) each hold ≥ 25% Pass 1 share. Spawn a `syncretic` religion (`originKind: 'syncretic'`, `parentReligionId`, `secondaryParentReligionId`, `exclusivity: 'syncretic'`).
3. **Pass 2 & Share Normalization:**
   - Re-run spread with all founding + emergent faiths.
   - Apply `exclusivity` sharpening per faith (`exclusive: ^1.45`, `pluralist: ^1.0`, `syncretic: ^0.78`), enforce `mystery` cap (`0.05..0.25` unless `stateReligionId === r.id`), drop shares `< 0.03` (keeping at least the top faith), and normalize strictly so `Σ share === 1.0` (assigning rounding residual to the top faith).

### 4.4 Post-Spread Holy Sites, Pilgrimage Traffic & Cell Projection
- **Elevated Holy Sites (`holySiteSettlementIds`):** For each non-`mystery` religion with plurality in ≥ 4 settlements, promote 1–3 secondary holy sites (excluding `centerSettlementId`): adopting `theocracy`/realm capitals, top highland/scholarly towns for `discipline`, or largest ports/metropolises for `pantheon`/`communion`.
- **Pilgrimage Traffic (`computePilgrimageTraffic(state)`):**
  - Exported separately so Phase 2 (`completeTransportNetworks` / `rebuildTransportNetworks`) can re-run it over all active routes (including rail, airships, teleportation) without touching `state.religions` or `settlement.religionShares`.
  - For each settlement and each religion where `share >= 0.15`, route pilgrimage demand (`sqrt(pop) * share * (form === 'patron' ? 1.6 : 1.0)`) along the shortest active-route path to the nearest holy destination (`centerSettlementId` weight `1.0`, `holySiteSettlementIds` weight `0.45`). Log-normalize total route pilgrimage volume into `route.traffic.pilgrimage` (`0..1`), preserving pinned routes.
- **Cell Projection (`projectReligionsToCells(state)`):**
  - Multi-source nearest-settlement BFS on dry land cells (respecting polity boundaries as mild preference and `PIN_RELIGION` as hard lock) assigns each unpinned land cell its nearest settlement's top religion (`cells.religionId`) and runner-up if `share >= 0.20` (`cells.secondaryReligionId`, `cells.secondaryReligionShare = Math.round(share * 255)`). Water cells get `0`. Runs in ~3–5 ms across 32k cells.
- **Selective Recompute (`recomputeReligions(state)`):** Preserves all `pinned` religions, `pinned` polities' `stateReligionId`, `pinned` settlements' `religionShares`, and `PIN_RELIGION` cells, re-running spread, pilgrimage, and cell projection cleanly.

---

## 5. Pipeline & City Ontology Integration

- **`packages/generator/src/settlement-ontology.ts`:**
  - `generateRoutesAndEconomies(state, opts)` calls `generateReligions(state)` immediately after `generateRoutes(state, opts)` (reading Phase 1 routes only!) and before `synthesizeSettlementOntologies(state)`.
  - Replace the hardcoded `'Poseidon'` stub in `synthesizeSettlementOntologies`:
    - Primary faith generates a paradigm-matched `temple` / `monastery` / `necropolis` / `shrine`, scaled to `monumental` at hearths, elevated holy sites, and theocracy capitals, tagged with faith/figure name.
    - For `pantheon`, pick the deity whose sphere best matches the town's traits (harbor → Seas, mining → Forge, trade hub → Trade, farming → Harvest, scholarly → Lore, else supreme).
    - Minority faiths (`share >= 0.15`, or `mystery >= 0.08` in cities `≥ 6k`) receive proportional `standard` temples/monasteries/necropoleis (anchored in commercial/artisanal wards) or `minor` shrines.
    - Holy cities (`centerSettlementId` or `holySiteSettlementIds`), `theocracy` capitals, and large cities (`pop > 12k`) get a `sacred` ward named after the primary faith, and real `economy.sectors.pilgrimage` weight.
  - Call `computePilgrimageTraffic(state)` at the end of `synthesizeSettlementOntologies` (and thus automatically during `rebuildTransportNetworks` / `completeTransportNetworks`).
- **`packages/app/src/lib/persistence/slices/world-recipe.ts`:** Bump `world.recipe` version `5 → 6` (generator output changed).

---

## 6. Zero-Cold-Load Map Layer, Shader Hatching & Inspector

### 6.1 Zero-Cold-Load Lazy Tile Overlay
- **`packages/tiles/src/world-geojson.ts`:**
  - Export `buildReligionGeoJsonSource(state: WorldState): GeoJSON.FeatureCollection` separately from `buildWorldGeoJsonSources(state)`.
  - `buildWorldGeoJsonSources` **does NOT** build `religions` (0 ms cold-load overhead!).
  - `buildReligionGeoJsonSource` dissolves cells keyed by `(religionId, secondaryReligionId, quantizedShareBucket)` using `buildVoronoiTopology` + `extractSmoothedRegionGraph`, emitting polygon features with:
    - `category`: primary religion palette index (`1..16`, `0` = none)
    - `scalarA`: secondary religion palette index (`1..16`, `0` = monolithic)
    - `scalarB`: secondary share (`0.0..0.5`)
- **`packages/tiles/src/tile-pipeline.ts`:**
  - `TilePipeline` accepts optional `religionsSource?: GeoJSON.FeatureCollection` (absent by default → **0 ms** in `getTile`).
  - Add `setReligionsSource(collection: GeoJSON.FeatureCollection): void` and `compileReligionsTile(coord: TileCoord): { buffer: PolygonGpuBuffers; transferables: ArrayBuffer[] }`.
  - When `religionsSource` is set, future `getTile(coord)` calls also include `polygons.religions` (~0.05 ms/tile); when unset, `polygons.religions` is omitted completely.
- **`packages/renderer/src/default-shaders.ts` & Themes:**
  - In `POLYGON_DEFAULT_FRAGMENT_GLSL`, add uniform `u_useReligionPalette` and a 16-color `religionColor(float idx)` palette matching `RELIGION_PALETTE`.
  - When `u_useReligionPalette > 0.5`:
    - Look up `primary = religionColor(v_meta.y)`.
    - If `v_meta.z > 0.5 && v_meta.w >= 0.20`, compute crisp screen-space diagonal hatch (`fract((gl_FragCoord.x + gl_FragCoord.y) / (10.0 * max(u_pixelRatio, 1.0))) < clamp(v_meta.w, 0.20, 0.50)`) to blend `religionColor(v_meta.z)`.
  - Add `{ id: 'religions', source: 'religions', primitive: 'polygon', stencilMode: 'test-mask', visible: false, opacity: 0.48, uniforms: { u_useReligionPalette: 1, u_useCategoryPalette: 0, u_useBiomePalette: 0, u_fillColor: [1, 1, 1, 1] } }` to all 4 themes (`clean-atlas`, `fantasy-parchment`, `hypsometric-relief`, `biomes-climate`).
- **`packages/renderer/src/map-renderer.ts`:**
  - Add `patchTilePolygon(coord: TileCoord, source: string, raw: RawIndexedBuffers): boolean` and `getCachedTileCoords(): TileCoord[]` so cached GPU tiles receive `religions` VBOs in place without rebuilding terrain, roads, cities, or labels (also updates `rawTileRetention` for WebGL context-loss recovery).
- **`packages/app/src/worker/protocol.ts`, `world.worker.ts`, `tile.worker.ts`, `worldStore.svelte.ts`:**
  - Add `WorkerRequest`: `{ type: 'enableReligionsOverlay'; epoch: number; coords: TileCoord[] }`
  - Add `WorkerResponse`: `{ type: 'tilePolygonPatch'; epoch: number; coord: TileCoord; source: 'religions'; buffer: PolygonGpuBuffers }`
  - Add `TileWorkerRequest`: `{ type: 'setReligionsSource'; worldGen: number; source: GeoJSON.FeatureCollection }`
  - When user toggles `religions` overlay ON for the first time on the current world (or reloads with `religions` already persisted ON in `view.style`), `worldStore` sends `enableReligionsOverlay` with `renderer.getCachedTileCoords()`. `world.worker` builds `buildReligionGeoJsonSource(state)` once (~15–25 ms), broadcasts it to tile workers, and streams `tilePolygonPatch` for cached tiles. Subsequent off/on toggles are 0 ms GPU visibility flips!
  - `tile-cache-db.ts`: include `cells.religionId[i]` in `computeWorldContentFingerprint`, and never persist `polygons.religions` into the base IndexedDB tile cache (or keep base tiles clean and patch fast on load if enabled). Keeping base tiles clean ensures 0 byte bloat in IndexedDB when off!

### 6.2 Spatial Hit-Testing, Layers Panel, Map Key & `FeatureInspector.svelte`
- **`packages/tiles/src/spatial-index.ts`:** Add `religion: Religion | null` and `secondaryReligion: { religion: Religion; share: number } | null` to `HitTestResult` (O(1) Map lookup).
- **`packages/app/src/worker/protocol.ts`:** Add `religions: Religion[]` to `WorldSummary`.
- **`packages/app/src/lib/studioHelpers.ts`:** Add `'religions'` (`label: 'Religions'`) to `CARTOGRAPHIC_OVERLAYS` right after `'polities'`.
- **`packages/app/src/lib/map-legend.ts` & `MapKeySample.svelte`:** Add a **Religions** section to the Map Key when the world has religions (explaining solid dominant fill vs. hatched multi-faith borderlands, plus listing the world's faiths with color swatches and paradigms).
- **`packages/app/src/lib/components/FeatureInspector.svelte`:**
  - **Settlement:** Add a compact **Faiths** block showing sorted `religionShares` (color dot, religion name, paradigm label, `%`), plus a **Holy Center / Patron's Seat** callout with supreme figure & tenets when the settlement is a hearth or holy site.
  - **Realm:** Show **State Religion** chip (or *Secular / Pluralist* when `null`) with paradigm & supreme figure.
  - **Open ground:** Show dominant faith (and runner-up `%` if mixed) in the ground context line.
  - Icons strictly use existing Material Symbols Outlined glyphs (`temple_buddhist` or `auto_awesome` / `flare` / `church` — verify against our subsetted icon font in `packages/app` before committing!).

---

## 7. Performance & Verification Budgets
- `generateReligions(state)` on 32,000-cell default world: **< 30 ms** (target ~8–15 ms).
- Cold-load tile pipeline overhead when Religions overlay is OFF: **0 ms** (verified by unit test confirming `polygons.religions === undefined` when `religionsSource` is not set).
- Full verification: `pnpm build`, unit tests across `@fantasy-maps/core`, `@fantasy-maps/generator`, `@fantasy-maps/tiles`, `@fantasy-maps/renderer`, `@fantasy-maps/app`, plus Playwright browser smoke check.
