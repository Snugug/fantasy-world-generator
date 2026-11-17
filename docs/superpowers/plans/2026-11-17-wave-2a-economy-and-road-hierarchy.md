# Wave 2A — Trade Economy and Traffic-Driven Road Hierarchy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the rank-driven land-road passes with a trail web that is upgraded to cart roads and paved roads where assigned traffic repays the cost, backed by a 16-good production/demand economy, and gate rail, airships and teleportation on `params.transportTech`.

**Architecture:** A pure economy module (`economy-trade.ts`) works on a small contracted transport graph and knows nothing about the mesh. A land-network module (`land-network.ts`) owns everything that touches mesh cells: per-tier terrain costs, the trail web, upgrade line searches and route emission. `routes.ts` keeps sea, river, rail, airship and teleportation generation and orchestrates the stages. Helpers both need move to `road-graph.ts`.

**Tech Stack:** TypeScript 5.7, vitest 2, pnpm workspace. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-11-17-wave-2a-economy-and-road-hierarchy-design.md` — read it before any task. Section numbers below (§) refer to it.

## Global Constraints

- Deterministic: same seed and params give an identical `WorldState`. No `Math.random`, no iteration over unordered collections where order affects output; break every tie by id.
- Pure TypeScript, no new dependencies.
- Three economy passes, fixed (§6.1). Upgrades are never undone within a run.
- No rule may name a settlement tier to decide a road surface (§3 anti-goals). Tier may appear only in traffic generation (§6.3) and base population (§6.2).
- No per-call elevation caps, coast penalties or arterial variants. One cost function per tier (§6.5).
- `Route` in `@fantasy-maps/core` is not changed. `packages/core` is not edited.
- New modules `economy-trade.ts`, `land-network.ts`, `road-graph.ts` are **not** re-exported wholesale from `packages/generator/src/index.ts`; export only what a task's Interfaces block marks "public".
- Files outside Track 2A ownership that may be edited, and only as stated: `packages/generator/test/world-generation.test.ts`, `packages/generator/test/fixtures/golden-world-hashes.json`, `packages/app/src/lib/persistence/slices/world-recipe.ts`, `TODO.md`.
- Work on branch `feat/wave-2a-economy-roads`, not `main`.
- Run tests with `pnpm vitest run <path>`; full suite `pnpm test`; type check `pnpm build`.
- Routes stage adds at most 1.5 s to default-world generation (target; see Task 10 for the retreat order).

## Review Focus

1. **A world where nothing is traded** (no surplus meets a deficit, or max route traffic is 0): the log-scale traffic mapping must give 0, not `NaN` or `-Infinity`. Test in Task 7.
2. **Tiny worlds** — 1 or 2 settlements, or a landmass with a single settlement: no trail, no crash, throughput 0. Test in Task 5 and Task 7.
3. **All three `transportTech` toggles off:** generation succeeds with land, sea and river routes only. Test in Task 8.
4. **Pinned routes and pinned settlements:** a pinned trail or paved route keeps its exact cells and surface; a pinned settlement keeps its population. Test in Task 7 and Task 9.
5. **A settlement the network cannot reach** (lone island without a sea lane): delivered cost is `Infinity`; it must be skipped in goods pairing and must not poison sums. Test in Task 3.

## File Structure

| File | Responsibility |
|---|---|
| `packages/generator/src/road-graph.ts` (new) | Mesh helpers shared by land and other networks, moved unchanged out of `routes.ts`: dry-land tests, `getRouteSpatialCache`, `PlanarRoadGraphState`, Urquhart/Delaunay edges, chain smoothing, `roadEdgeKey`. Adds a generic mesh search. |
| `packages/generator/src/economy-trade.ts` (new) | Constants, base population, production/demand, demand pairs, traffic assignment, throughput, upgrade arithmetic. No mesh access except hinterland scoring. |
| `packages/generator/src/land-network.ts` (new) | Tier terrain costs, trail web, upgrade line search, the three-pass loop, land `Route` emission. |
| `packages/generator/src/routes.ts` | Orchestration; sea, river, rail, airship, teleportation; selective rebuild entry points. Old land section deleted. |
| `packages/generator/src/rail.ts` | Road-component rule; spurs by bulk exporters. |
| `packages/generator/src/settlement-ontology.ts` | Reads population and throughput from the economy. |
| `packages/generator/test/economy-trade.test.ts` (new) | Pure economy and decision tests on hand-built graphs. |
| `packages/generator/test/land-network.test.ts` (new) | Trail web, tier limits, whole-world road invariants. |
| `packages/generator/test/rail-engineering.test.ts` | Old road assertions removed; §6.9 rules asserted. |

---

### Task 1: Extract shared mesh helpers into `road-graph.ts`

No behaviour change. The golden hash test is the proof.

**Files:**
- Create: `packages/generator/src/road-graph.ts`
- Modify: `packages/generator/src/routes.ts` (remove moved code, import it back)

**Interfaces:**
- Produces (all exported from `road-graph.ts`, names unchanged from `routes.ts`): `isDryLandCell`, `isOceanCell`, `segmentStaysDryLand`, `buildSafeLandCoordinates`, `RouteSearchScratch`, `createRouteSearchScratch`, `RouteSpatialCache`, `getRouteSpatialCache`, `roadEdgeKey`, `computeDelaunayAndUrquhartEdges`, `PlanarRoadGraphState`, `smoothSingleRoadChainCoords`, `computeDryStepWaypoints`, `hasDryCellCrossing`.
- Produces (new):

```ts
export interface MeshPathResult { path: number[]; cost: number; rawMeters: number }
/** A* over dry cells. `edgeCost` returns Infinity to forbid a step. Never crosses an
 *  existing road segment except at a shared cell (uses roadGraph.wouldCrossExisting). */
export function findMeshPath(
  state: WorldState,
  startCell: number,
  goalCell: number,
  roadGraph: PlanarRoadGraphState,
  edgeCost: (u: number, v: number, halfEdgeIndex: number) => number,
  opts: { minCostPerMeter: number; maxRawMeters?: number; scratch?: RouteSearchScratch },
): MeshPathResult | null;
```

`minCostPerMeter` is the admissible heuristic scale (the lowest value `edgeCost` can return per metre).

- [ ] **Step 1:** Run `pnpm vitest run packages/generator/test/golden-determinism.test.ts`. Expected: PASS. This is the baseline.
- [ ] **Step 2:** Move the listed symbols to `road-graph.ts`, export them, import them in `routes.ts`. Anything they depend on privately moves with them.
- [ ] **Step 3:** Add `findMeshPath`. Model the search loop, dry-crossing check and planarity check on the existing `findLandPath`; replace its built-in cost with the `edgeCost` callback.
- [ ] **Step 4:** Add to `packages/generator/test/land-network.test.ts`:

```ts
it('findMeshPath returns the cheapest dry path and honours forbidden edges', () => {
  const state = generateWorld({ worldSeed: 2026, template: 'continents', settlementCount: 30 });
  const [a, b] = pickTwoSettlementsOnSameLandmass(state); // helper in the test file
  const graph = new PlanarRoadGraphState(state, nodeNx(state), nodeNy(state));
  const flat = findMeshPath(state, a.cellId, b.cellId, graph, (u, v, i) => halfEdgeMeters(state, i), { minCostPerMeter: 1 });
  expect(flat).not.toBeNull();
  expect(flat!.path[0]).toBe(a.cellId);
  expect(flat!.path.at(-1)).toBe(b.cellId);
  for (const c of flat!.path) expect(isDryLandCell(state, c)).toBe(true);
  const blocked = findMeshPath(state, a.cellId, b.cellId, graph, () => Infinity, { minCostPerMeter: 1 });
  expect(blocked).toBeNull();
});
```

- [ ] **Step 5:** Run `pnpm build && pnpm test`. Expected: all pass, golden hashes unchanged.
- [ ] **Step 6:** Commit: `refactor(generator): extract shared road-graph helpers from routes.ts`

---

### Task 2: Base population, production and demand

**Files:**
- Create: `packages/generator/src/economy-trade.ts`
- Create: `packages/generator/test/economy-trade.test.ts`

**Interfaces:**
- Consumes: `TRADE_GOODS`, `TRADE_GOOD_SPECS`, `TradeGood` from `@fantasy-maps/core`; `computeSettlementCommodityProfiles` from `rail.ts` (reuse its two-ring hinterland walk; extract the walk if needed).
- Produces:

```ts
export type GoodTonnes = Partial<Record<TradeGood, number>>;
export interface SettlementGoods { production: GoodTonnes; demand: GoodTonnes; surplusDeficit: GoodTonnes }

/** Tier ranges, inclusive: capital 22_000–85_000, provincial 8_000–24_000,
 *  municipal 2_200–9_000, none 250–2_100. Position in range =
 *  0.7·hinterlandFoodScore(0..1) + 0.3·createPrng(s.citySeed).next(). Pinned settlements keep s.population. */
export function computeBasePopulations(state: WorldState): Map<number, number>;

/** Tonnes per year. `inputsAvailable` is local raw production plus last pass's arrivals;
 *  pass an empty map on the first pass. */
export function computeProductionAndDemand(
  state: WorldState,
  population: ReadonlyMap<number, number>,
  prosperity: ReadonlyMap<number, number>,
  inputsAvailable: ReadonlyMap<number, GoodTonnes>,
): Map<number, SettlementGoods>;
```

Starting coefficients (Task 10 calibrates; keep them as named exported constants):
- `DEMAND_TONNES_PER_CAPITA`: grain 0.25, fish 0.02, livestock 0.03, salt 0.005, timber 0.15, stone 0.05, ore 0.01, wool 0.004, spices 0.0002, textiles 0.003, metalware 0.004, pottery 0.006, leatherwork 0.002, spirits 0.01, glassware 0.0005, paper 0.0002. Non-staples (everything but grain, fish, salt, timber) scale by `0.5 + prosperity`.
- Raw yields come from hinterland cells. Use the existing grain/timber/mining/livestock/maritime scores for grain, timber, ore, livestock, fish. Derive: `stone` from mining score × 1.5 on cells above 300 m; `salt` on coastal cells in desert, mediterranean-scrub or savanna, plus Lop-Nur-style terminal lakes; `wool` = 0.3 × livestock on temperate-grassland, tundra, alpine; `spices` only in tropical-rainforest and tropical-seasonal-forest.
- Raw output = hinterland score × `min(population, HINTERLAND_LABOUR_CAP = 6_000)` × per-good yield constant.
- Manufactured capacity = `population × WORKSHOP_SHARE` (none 0, municipal 0.04, provincial 0.07, capital 0.09) × 0.5 t per worker; output of a good = min(capacity share, available input tonnes ÷ `INPUT_TONNES_PER_OUTPUT = 1.5` per listed input). Goods with no inputs (`pottery`) are limited by capacity only. Inputs consumed are added to demand.

- [ ] **Step 1: Write failing tests**

```ts
describe('production and demand', () => {
  const state = generateWorld({ worldSeed: 2026, template: 'continents' });
  const pop = computeBasePopulations(state);
  const goods = computeProductionAndDemand(state, pop, new Map(), new Map());

  it('base population stays inside the tier range', () => {
    const range = { capital: [22_000, 85_000], provincial: [8_000, 24_000], municipal: [2_200, 9_000], none: [250, 2_100] };
    for (const s of state.settlements) {
      const [lo, hi] = range[s.administrativeTier];
      expect(pop.get(s.id)).toBeGreaterThanOrEqual(lo);
      expect(pop.get(s.id)).toBeLessThanOrEqual(hi);
    }
  });
  it('surplusDeficit equals production minus demand for every good', () => {
    for (const g of goods.values())
      for (const good of TRADE_GOODS)
        expect(g.surplusDeficit[good] ?? 0).toBeCloseTo((g.production[good] ?? 0) - (g.demand[good] ?? 0), 6);
  });
  it('every one of the 16 goods is produced somewhere and demanded somewhere', () => {
    for (const good of TRADE_GOODS) {
      expect([...goods.values()].some((g) => (g.production[good] ?? 0) > 0), good).toBe(true);
      expect([...goods.values()].some((g) => (g.demand[good] ?? 0) > 0), good).toBe(true);
    }
  });
  it('manufactured output never exceeds what its inputs allow', () => {
    const noInputs = computeProductionAndDemand(state, pop, new Map(), new Map([...pop.keys()].map((id) => [id, {}])));
    for (const g of noInputs.values()) expect(g.production.metalware ?? 0).toBe(0);
  });
  it('is deterministic', () => {
    expect([...computeBasePopulations(state)]).toEqual([...pop]);
  });
});
```

Note for the third test: on pass one `inputsAvailable` empty means "local raw production only", so textiles etc. appear where wool is local. The fourth test passes an explicit empty `GoodTonnes` per settlement, meaning "no inputs at all".

- [ ] **Step 2:** Run `pnpm vitest run packages/generator/test/economy-trade.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement both functions.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(generator): base population and 16-good production/demand`

---

### Task 3: Transport graph, demand pairs and traffic assignment

**Files:**
- Modify: `packages/generator/src/economy-trade.ts`
- Test: `packages/generator/test/economy-trade.test.ts`

**Interfaces:**
- Produces:

```ts
export type TransportMode = 'trail' | 'unpaved-road' | 'paved-road' | 'river' | 'sea';
export const MODE_COST_PER_TONNE_KM: Readonly<Record<TransportMode, number>> =
  { trail: 1, 'unpaved-road': 0.5, 'paved-road': 0.33, river: 0.15, sea: 0.08 };
export const PORT_TRANSFER_COST = 40;            // per tonne, same unit as trail-km
export const REACH_COST: Readonly<Record<'bulk' | 'medium' | 'high', number>> =
  { bulk: 150, medium: 500, high: 2500 };        // max delivered cost per tonne
export const MARKET_TONNES_PER_CAPITA = 0.05;
export const STATE_TONNES_PER_CAPITA = 0.02;
export const STATE_TIER_MULT = { capital: 0, provincial: 3, municipal: 1.5, none: 1 } as const;
export const BORDER_CAPITAL_TONNES_PER_CAPITA = 0.005;

export interface TransportEdge { id: number; a: number; b: number; lengthKm: number; mode: TransportMode }
/** Nodes are dense indices. Settlements and road junctions are nodes. */
export interface TransportGraph { nodeCount: number; edges: TransportEdge[]; nodeOfSettlement: Map<number, number> }
export interface TrafficByClass { market: number; goods: number; state: number }
export interface EconSettlement {
  id: number; polityId: number; tier: AdministrativeTier; population: number; goods: SettlementGoods;
}
export interface DemandPair { fromId: number; toId: number; tonnes: number; cls: keyof TrafficByClass; good?: TradeGood }

/** cost[i][j] = cheapest per-tonne cost between settlements (Infinity if unreachable), indexed by
 *  position in `settlementIds`. Dijkstra over (node, onWater) states; changing between a land mode
 *  and a water mode adds PORT_TRANSFER_COST. */
export function settlementCostMatrix(graph: TransportGraph, settlementIds: readonly number[]): Float64Array[];

export function buildDemand(
  settlements: readonly EconSettlement[],
  cost: (fromId: number, toId: number) => number,
  borderingCapitalPairs: ReadonlyArray<readonly [number, number]>,
): DemandPair[];

export interface AssignmentResult {
  edgeTraffic: TrafficByClass[];                  // indexed by TransportEdge.id
  throughput: Map<number, number>;                // settlement id -> tonnes/yr
  arrivals: Map<number, GoodTonnes>;              // settlement id -> goods received
}
export function assignTraffic(graph: TransportGraph, pairs: readonly DemandPair[]): AssignmentResult;
```

Rules the signatures do not fix:
- **Market:** each `none` settlement pairs with the finite-cost-nearest settlement of tier ≠ `none`; each `municipal` with the nearest `provincial` or `capital`. Tonnes = `MARKET_TONNES_PER_CAPITA × min(popA, popB)`.
- **State:** each non-capital settlement pairs with its polity's capital, tonnes = `STATE_TONNES_PER_CAPITA × STATE_TIER_MULT[tier] × population`. Each bordering capital pair: `BORDER_CAPITAL_TONNES_PER_CAPITA × min(pop)`.
- **Goods:** per good, list all (surplus settlement, deficit settlement) pairs with finite cost ≤ `REACH_COST[valueToWeight]`, sort by cost then `fromId` then `toId`, and ship `min(remaining surplus, remaining deficit)` greedily.
- **Assignment** is all-or-nothing on the cheapest path. **Throughput** of a settlement = tonnes originating + terminating + 2 × tonnes changing between land and water there + 0.25 × other tonnes passing through.

- [ ] **Step 1: Write failing tests** on hand-built graphs. Provide a small helper `g(nodes, edges)` in the test file.

```ts
it('bulk goods between two ports go by sea, not the coast trail', () => {
  // A and B are 200 km apart by trail and by sea.
  const graph = g(2, [{ a: 0, b: 1, lengthKm: 200, mode: 'trail' }, { a: 0, b: 1, lengthKm: 200, mode: 'sea' }]);
  const pairs: DemandPair[] = [{ fromId: 1, toId: 2, tonnes: 1000, cls: 'goods', good: 'grain' }];
  const r = assignTraffic(graph, pairs);
  expect(r.edgeTraffic[0].goods).toBe(0);      // trail
  expect(r.edgeTraffic[1].goods).toBe(1000);   // sea: 200*0.08 + 2*40 = 96 < 200
});
it('charges a transfer when changing between land and water', () => {
  const graph = g(3, [{ a: 0, b: 1, lengthKm: 10, mode: 'trail' }, { a: 1, b: 2, lengthKm: 100, mode: 'sea' }]);
  const m = settlementCostMatrix(graph, [1, 2, 3]);
  expect(m[0][2]).toBeCloseTo(10 * 1 + 40 + 100 * 0.08, 6);
});
it('ships a good cheapest-first and never beyond its reach', () => {
  const s = [econ(1, { grain: +500 }), econ(2, { grain: -300 }), econ(3, { grain: -300 })];
  const cost = (a: number, b: number) => (a === 1 && b === 2 ? 50 : a === 1 && b === 3 ? 400 : Infinity);
  const goods = buildDemand(s, cost, []).filter((p) => p.cls === 'goods');
  expect(goods).toEqual([{ fromId: 1, toId: 2, tonnes: 300, cls: 'goods', good: 'grain' }]); // 400 > bulk reach 150
});
it('world shipments of a good never exceed world surplus', () => { /* real world, sum pairs per good <= sum of positive surplusDeficit */ });
it('skips unreachable settlements without NaN', () => {
  const graph = g(2, []);
  const m = settlementCostMatrix(graph, [1, 2]);
  expect(m[0][1]).toBe(Infinity);
  const r = assignTraffic(graph, []);
  expect(r.throughput.get(1) ?? 0).toBe(0);
});
it('a mode change at a settlement counts double in its throughput', () => { /* 3-node trail+sea chain, 100 t: middle settlement throughput = 200 */ });
```

- [ ] **Step 2:** Run `pnpm vitest run packages/generator/test/economy-trade.test.ts`. Expected: new tests FAIL.
- [ ] **Step 3:** Implement the four functions. Use `MinHeap` from `min-heap.ts`.
- [ ] **Step 4:** Run again. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(generator): demand pairs and multimodal traffic assignment`

---

### Task 4: Upgrade arithmetic and paving budgets

**Files:**
- Modify: `packages/generator/src/economy-trade.ts`
- Test: `packages/generator/test/economy-trade.test.ts`

**Interfaces:**
- Produces:

```ts
export const STATE_TRAFFIC_PREMIUM = 8;
export const PAVING_BUDGET_PER_CAPITA = 10;       // cost units per (person × prosperity)

export interface UpgradeCandidate {
  linkId: number;
  tier: 'unpaved-road' | 'paved-road';
  statusQuoCost: number;            // yearly: weighted traffic × current travel cost
  newTravelCost: number;            // yearly: weighted traffic × travel cost on the new line
  buildCostByPolity: Map<number, number>;   // yearly build+upkeep, keyed by polityId (0 = unclaimed)
}
export interface UpgradeDecision extends UpgradeCandidate { built: boolean; reason: 'pays' | 'does-not-pay' | 'no-budget' | 'unclaimed-land' }

/** Weighted tonnes used in benefit: paved counts state traffic × STATE_TRAFFIC_PREMIUM. */
export function weightedTraffic(t: TrafficByClass, tier: 'unpaved-road' | 'paved-road'): number;
/** Cart roads: built iff statusQuoCost - newTravelCost >= total build cost. */
export function decideCartUpgrades(cands: readonly UpgradeCandidate[]): UpgradeDecision[];
/** Paved: must pay as above; then funded in descending (benefit / cost), ties by linkId, each polity
 *  paying its own share; a candidate is built only if every polity on it can pay. Any cost on
 *  polity 0 -> 'unclaimed-land'. Budgets are decremented in place. */
export function decidePavedUpgrades(cands: readonly UpgradeCandidate[], budget: Map<number, number>): UpgradeDecision[];
export function pavingBudgets(settlements: readonly EconSettlement[], prosperity: ReadonlyMap<number, number>): Map<number, number>;
```

- [ ] **Step 1: Write failing tests**

```ts
it('upgrades exactly when the saving covers the build cost', () => {
  const c = (saving: number, build: number): UpgradeCandidate =>
    ({ linkId: 1, tier: 'unpaved-road', statusQuoCost: 1000, newTravelCost: 1000 - saving, buildCostByPolity: new Map([[1, build]]) });
  expect(decideCartUpgrades([c(400, 400)])[0].built).toBe(true);
  expect(decideCartUpgrades([c(399, 400)])[0]).toMatchObject({ built: false, reason: 'does-not-pay' });
});
it('a polity with no budget paves nothing', () => {
  const cand = { linkId: 1, tier: 'paved-road', statusQuoCost: 9000, newTravelCost: 1000, buildCostByPolity: new Map([[1, 500]]) } as const;
  expect(decidePavedUpgrades([cand], new Map([[1, 0]]))[0]).toMatchObject({ built: false, reason: 'no-budget' });
});
it('funds the best benefit-to-cost ratio first', () => { /* two candidates, budget for one: the higher ratio is built */ });
it('does not pave unclaimed land', () => { /* buildCostByPolity has key 0 -> reason 'unclaimed-land' */ });
it('state traffic counts at a premium for paving only', () => {
  const t = { market: 10, goods: 20, state: 5 };
  expect(weightedTraffic(t, 'unpaved-road')).toBe(35);
  expect(weightedTraffic(t, 'paved-road')).toBe(30 + 5 * 8);
});
```

- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(generator): road upgrade cost-benefit and paving budgets`

---

### Task 5: Tier terrain costs and the trail web

**Files:**
- Create: `packages/generator/src/land-network.ts`
- Test: `packages/generator/test/land-network.test.ts`

**Interfaces:**
- Consumes: Task 1 exports.
- Produces:

```ts
export type RoadSurface = 'trail' | 'unpaved-road' | 'paved-road';
export const RULING_GRADE = { 'unpaved-road': 0.08, 'paved-road': 0.06 } as const;
export const BUILD_COST_PER_KM = { 'unpaved-road': 400, 'paved-road': 4000 } as const;   // yearly build+upkeep, flat dry open ground

/** rise/run on a half-edge using halfEdgeEffElev vs the two cells' visual elevation. */
export function halfEdgeGrade(state: WorldState, u: number, v: number, halfEdgeIndex: number): number;
/** Per-metre travel cost for a trail. Never Infinity on dry land. */
export function trailCostPerMeter(state: WorldState, u: number, v: number, halfEdgeIndex: number, riverThreshold: number): number;
/** Yearly cost to build this edge at `tier`, or Infinity if over the ruling grade or on ice. */
export function buildCost(state: WorldState, u: number, v: number, halfEdgeIndex: number, tier: 'unpaved-road' | 'paved-road', riverThreshold: number): number;

export interface LandLink { id: number; fromSettlementId: number; toSettlementId: number; cells: number[] }
export interface LandNetwork {
  roadGraph: PlanarRoadGraphState;
  links: LandLink[];
  surfaceOfEdge: Map<string, RoadSurface>;       // key = roadEdgeKey(u, v)
  pinnedEdges: Set<string>;
}
/** Seeds pinned land routes at their surface, then builds the trail web per landmass (§6.4). */
export function buildTrailWeb(state: WorldState, riverThreshold: number): LandNetwork;
```

Formulas (starting values; Task 10 calibrates):
- `trailCostPerMeter = (1 + 25·grade) × (1 + max(0, effElev − 300)/1500) × biome × summit × ford × reuse`, with biome ice 60, alpine 3, wetland 1.6, else 1; summit `peakClass` 4 → 20, 3 → 6, else 1 (the goal cell counts as 1); ford 1.8 when the destination cell's `runoffFlux > riverThreshold`; reuse 0.5 when the edge is already in `roadGraph.edges`.
- `buildCost = lengthKm × BUILD_COST_PER_KM[tier] × (1 + k·(grade/RULING_GRADE[tier])²) × terrain + crossing`, with k = 3 (cart) or 6 (paved); terrain wetland 2.5, any forest biome 1.4, else 1; crossing = `20 × BUILD_COST_PER_KM[tier]/400 × min(5, runoffFlux/riverThreshold)` when the destination is a river cell.
- Trail web: Urquhart edges over all settlements of a landmass; add a Delaunay edge when the Urquhart graph distance between its ends exceeds 2× the direct distance; path in ascending direct distance, ties by lower ids. If a settlement is still off the web, try its next-nearest settlements in distance order until one connects.

- [ ] **Step 1: Write failing tests**

```ts
const state = generateWorld({ worldSeed: 2026, template: 'continents' });
const net = buildTrailWeb(state, riverThresholdFor(state));

it('connects every settlement on a multi-settlement landmass', () => {
  for (const group of settlementsByLandmass(state))
    if (group.length > 1) expect(isConnectedOver(net, group)).toBe(true);
});
it('gives a lone-island settlement no link', () => { /* shattered seed with a 1-settlement landmass: no link touches it */ });
it('a trail touches an ice or summit cell only when there is no other way', () => {
  for (const link of net.links)
    if (link.cells.slice(1, -1).some((c) => isIceOrSummit(state, c)))
      expect(hasPathAvoidingIceAndSummits(state, link.cells[0], link.cells.at(-1)!)).toBe(false);
});
it('buildCost forbids edges over the ruling grade and on ice', () => { /* scan half-edges: grade > 0.08 -> Infinity for unpaved; ice -> Infinity */ });
it('handles a one-settlement world', () => {
  const tiny = generateWorld({ worldSeed: 5, template: 'low-island', polityCount: 1, settlementCount: 1 });
  expect(buildTrailWeb(tiny, riverThresholdFor(tiny)).links).toEqual([]);
});
it('is deterministic', () => { /* two builds give identical link cell arrays */ });
```

- [ ] **Step 2:** Run `pnpm vitest run packages/generator/test/land-network.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. `riverThreshold` uses the existing formula at the top of `generateRoutes`; export it from `road-graph.ts` as `riverThresholdFor(state)`.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(generator): per-tier terrain costs and Urquhart trail web`

---

### Task 6: Upgrade line search and the three-pass loop

**Files:**
- Modify: `packages/generator/src/land-network.ts`
- Test: `packages/generator/test/land-network.test.ts`

**Interfaces:**
- Consumes: Tasks 2–5.
- Produces:

```ts
export interface WaterLane { fromSettlementId: number; toSettlementId: number; lengthKm: number; mode: 'river' | 'sea' }
/** Contract the land network (chains between settlements/junctions, split wherever surface changes)
 *  plus water lanes into a TransportGraph. Also returns, per link, the edge ids along it. */
export function toTransportGraph(net: LandNetwork, state: WorldState, lanes: readonly WaterLane[]):
  { graph: TransportGraph; edgesOfLink: Map<number, number[]> };

/** §6.6 step 2. Minimises yearly build cost + weightedTonnes × travel cost. An edge may be built at
 *  `tier` (if buildCost is finite) or left at its current surface at that surface's travel cost.
 *  Returns the line and which of its edges are newly built. */
export function findUpgradeLine(
  state: WorldState, net: LandNetwork, link: LandLink, tier: 'unpaved-road' | 'paved-road',
  weightedTonnes: number, riverThreshold: number,
): { cells: number[]; builtEdges: Array<[number, number]>; candidate: UpgradeCandidate } | null;

export interface RoadEconomyResult {
  net: LandNetwork;
  population: Map<number, number>;
  prosperity: Map<number, number>;
  goods: Map<number, SettlementGoods>;
  throughput: Map<number, number>;
  edgeTraffic: Map<string, TrafficByClass>;      // key = roadEdgeKey(u, v)
  laneTraffic: Map<string, TrafficByClass>;      // key = `${mode}:${lowId}-${highId}`
  decisions: UpgradeDecision[];
}
export const ECONOMY_PASSES = 3;
export function runRoadEconomy(state: WorldState, net: LandNetwork, lanes: readonly WaterLane[], riverThreshold: number): RoadEconomyResult;
```

Rules:
- A link's traffic is the length-weighted mean, by class, of the assigned traffic over its edges.
- Before searching, skip a link when `weightedTonnes × lengthKm × (cost of current mode − cost of target mode) < lengthKm × BUILD_COST_PER_KM[tier]`; it cannot pay even on flat ground.
- Search bound: `maxRawMeters = 2.5 × the link's current length`.
- Travel cost in the search for an edge above the trail tier's comfort is that edge's actual surface cost (`MODE_COST_PER_TONNE_KM`) × length; trail edges additionally multiply by `trailCostPerMeter` normalised so flat open ground = 1.
- When a line is built: add its path to `net.roadGraph`, set `surfaceOfEdge` for built edges (never lowering an existing surface, never touching `pinnedEdges`), and replace `link.cells` with the new line. Cells of the old trail that the new line left stay in the graph as trail.
- Each pass: goods → demand → assignment → cart decisions (apply) → re-assign → paved decisions (apply) → population `= base × (1 + min(0.9, throughput / (base × 2)))` → prosperity `= clamp(0.18, 0.98, 0.3 + 0.5 × throughputPerHead / (throughputPerHead + 3))` → `inputsAvailable` for the next pass = local raw production + arrivals. After the last pass, run assignment once more so traffic matches the final surfaces.

- [ ] **Step 1: Write failing tests**

```ts
it('a link across a steep pass comes out road–trail–road', () => {
  // Synthetic WorldState helper `ridgeWorld()` in the test file: a 3-row strip of cells, flat except a
  // 2-cell-wide ridge whose edges have grade 0.2, one settlement each side, no way round.
  const { state, net, link } = ridgeWorld();
  const line = findUpgradeLine(state, net, link, 'unpaved-road', 50_000, 1e9)!;
  const surf = surfacesAlong(line);              // 'unpaved-road' where built, 'trail' elsewhere
  expect(surf[0]).toBe('unpaved-road');
  expect(surf.at(-1)).toBe('unpaved-road');
  expect(surf).toContain('trail');
});
it('with a gentle way round, the cart road leaves the trail and takes the valley', () => { /* ridgeWorld({ gap: true }): line avoids every edge with grade > 0.08 and builtEdges covers the whole line */ });
it('every built decision has benefit at least cost', () => {
  const r = runFor(2026);
  for (const d of r.decisions.filter((d) => d.built))
    expect(d.statusQuoCost - d.newTravelCost).toBeGreaterThanOrEqual(sum(d.buildCostByPolity.values()) - 1e-6);
});
it('no cart or paved edge is on ice or over its ruling grade', () => { /* scan r.net.surfaceOfEdge, skipping pinnedEdges */ });
it('upgrades are never undone between passes', () => { /* run with ECONOMY_PASSES spy or expose per-pass snapshots via an optional onPass callback; surface rank per edge is non-decreasing */ });
```

Add an optional last parameter `onPass?: (pass: number, net: LandNetwork) => void` to `runRoadEconomy` for the last test.

- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(generator): traffic-driven road upgrades over three economy passes`

---

### Task 7: Emit land routes and replace the old land section

**Files:**
- Modify: `packages/generator/src/land-network.ts`, `packages/generator/src/routes.ts` (delete the land section, roughly lines 1936–3560 as of commit `c004104`, and `findLandPath` if nothing else uses it), `packages/generator/test/rail-engineering.test.ts`, `packages/generator/test/land-network.test.ts`

**Interfaces:**
- Produces:

```ts
/** One Route per maximal single-surface run between consecutive settlements on a link (§6.8).
 *  Geometry comes from the existing shared-chain smoothing. traffic.trade / .administrative are
 *  log-scaled 0..1 against the world's busiest land route: log1p(t) / log1p(max), or 0 when max is 0.
 *  pilgrimage 0.25, military 0.18 as placeholders the ontology overwrites. */
export function emitLandRoutes(state: WorldState, result: RoadEconomyResult, nextRouteId: number): Route[];
/** Settlement id -> component id over edges of unpaved-road or better. Settlements on no such edge are absent. */
export function roadComponents(state: WorldState, net: LandNetwork): Map<number, number>;
/** Stored for later stages and selective rebuilds. */
export function getRoadEconomy(state: WorldState): RoadEconomyResult | undefined;   // WeakMap-backed
```

New `generateRoutes` order: keep pinned routes → `buildTrailWeb` → sea lanes → river lanes (both moved up unchanged; the "sea lane suppressed when over 6× the land distance" check now measures over the trail web) → `runRoadEconomy` → `emitLandRoutes` → set `traffic.trade` on sea and river routes from `laneTraffic` with the same log scale → rail → airship → teleportation. Where rail and skyports still need paved inputs in this task, pass `roadComponents` membership in place of `pavedRoadSettlementIds` and the set of paved edges as `pavedRoadEdges`; Task 8 does the real rule.

- [ ] **Step 1: Write failing whole-world tests** in `land-network.test.ts`, run on seeds `2026/continents`, `7/archipelago`, `215935/shattered`:

```ts
it('all settlements on a multi-settlement landmass are connected by land routes', ...);
it('land routes stay on dry land and have a non-null surface', ...);
it('several routes may share a settlement pair, and their cell paths chain end to end', ...);
it('route traffic is finite and within 0..1', () => {
  for (const r of w.routes) for (const v of Object.values(r.traffic)) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1); }
});
it('a world with no trade yields zero traffic, not NaN', () => { /* call the exported log-scale helper with max = 0 */ });
it('a pinned paved route and a pinned trail keep their exact cellPath and surface', ...);
it('a two-settlement world generates', () => { generateWorld({ worldSeed: 3, polityCount: 1, settlementCount: 2 }); });
it('surface and traffic are identical across two runs', ...);
```

- [ ] **Step 2:** In `rail-engineering.test.ts`, delete the assertions the spec §9 retires: paved endpoints ≥ capitals (line ~390), every degree-1 rail terminal paved (~419–423), every paved component contains a capital (~503), interior-paved quotas (~594, ~597), the unconditional summit test (~621), the 440 m cap (~634), the peak/ridge check (~657). Keep "at least one paved, one unpaved and one trail" (~462) and the 4.5× lowland detour check (~574) for now; Task 10 revisits them after calibration.
- [ ] **Step 3:** Run `pnpm vitest run packages/generator/test/land-network.test.ts`. Expected: new tests FAIL.
- [ ] **Step 4:** Implement `emitLandRoutes`, `roadComponents`, the reordered `generateRoutes`; delete the old land passes, `classifyRoadSurface`, capital promotion and orphan demotion.
- [ ] **Step 5:** Run `pnpm build && pnpm vitest run packages/generator`. Expected: everything passes except `golden-determinism` (output changed; re-recorded in Task 10) and any rail/airship minimum counts (relaxed in Task 8). Note which fail and why in the commit body.
- [ ] **Step 6:** Commit: `feat(generator)!: replace rank-driven land roads with traffic-driven hierarchy`

---

### Task 8: Rail and skyport rules, transport-tech gating, selective rebuild

**Files:**
- Modify: `packages/generator/src/routes.ts`, `packages/generator/src/rail.ts`, `packages/generator/src/settlement-ontology.ts` (institution gating only), `packages/generator/src/index.ts` (export the rebuild functions), `packages/generator/test/rail-engineering.test.ts`, `packages/generator/test/world-generation.test.ts`

**Interfaces:**
- Consumes: `roadComponents`, `getRoadEconomy` (Task 7).
- Produces (public, exported from `index.ts`):

```ts
export type TransportNetwork = 'rail' | 'airship' | 'teleportation';
/** Removes unpinned routes of `network` and of every network downstream of it
 *  (rail -> airship -> teleportation), regenerates those enabled in state.meta params' transportTech,
 *  and re-synthesises institutions for settlements whose stations/skyports/circles changed.
 *  Land, sea and river routes are untouched. Result equals a fresh generateWorld with the same toggles. */
export function rebuildTransportNetworks(state: WorldState, from: TransportNetwork): void;
```

- `generateEngineeredRailRoutes` replaces its `pavedRoadSettlementIds` parameter with `roadComponentOf: ReadonlyMap<number, number>`: a settlement may be a terminal, hub or spur end only if it is in the map, and every rail route's two ends must share a component. `pavedRoadEdges` keeps its meaning (the 0.72 cost bonus).
- Spurs: replace `isStrategicCommodityTown` with "net exporter of bulk goods": settlement whose summed positive `surplusDeficit` over `grain`, `timber`, `stone`, `ore` is in the top 15% of its landmass and above 0. Read goods from `getRoadEconomy(state)`.
- Skyports: eligible iff the settlement is a rail endpoint when `transportTech.rail` is on; iff it is in `roadComponentOf` when rail is off. Delete the "fewer than 4 → add capitals" fallback and the `maritimeConnectedSet` alternative.
- Each of rail, airship, teleportation is skipped when its toggle is off. Read the toggles from `state.meta.params.transportTech`.
- `synthesizeSettlementOntologies` grants `rail-station`, `skyport`, `teleportation-circle` only to endpoints of an existing route of that medium.

- [ ] **Step 1: Write failing tests** in `rail-engineering.test.ts`:

```ts
it('every rail route joins settlements in one road component', ...);
it('every skyport settlement is a rail endpoint when rail is on', ...);
it('with rail off and airships on, every skyport settlement is in a road component', ...);
it.each(['rail', 'airship', 'teleportation'] as const)('%s off yields no routes or institutions of that kind', (k) => {
  const w = generateWorld({ worldSeed: 2026, transportTech: { [k]: false } });
  expect(w.routes.some((r) => r.medium === k)).toBe(false);
  const inst = { rail: 'rail-station', airship: 'skyport', teleportation: 'teleportation-circle' }[k];
  expect(w.settlements.some((s) => s.institutions.some((i) => i.kind === inst))).toBe(false);
});
it('all three off still generates land, sea and river routes', ...);
it('rebuilding from rail matches a fresh generation and leaves roads untouched', () => {
  const on = generateWorld({ worldSeed: 2026 });
  const landBefore = hashRoutes(on.routes.filter((r) => r.medium === 'land' || r.medium === 'sea' || r.medium === 'river'));
  on.meta.params.transportTech.rail = false;
  rebuildTransportNetworks(on, 'rail');
  const fresh = generateWorld({ worldSeed: 2026, transportTech: { rail: false } });
  expect(hashWorldState(on)).toBe(hashWorldState(fresh));
  expect(hashRoutes(on.routes.filter((r) => r.medium === 'land' || r.medium === 'sea' || r.medium === 'river'))).toBe(landBefore);
});
it('rebuilding from airship leaves rail routes untouched', ...);
```

- [ ] **Step 2:** Relax the old minimums. In `rail-engineering.test.ts`: remove "≥ 6 rail routes with every polity on a landmass in one rail network", "≥ 3 capitals as multi-line hubs", "≥ 50% of strategic commodity towns on rail". In `world-generation.test.ts` (~lines 330–331): remove `railRoutes.length ≥ 3` and `airshipRoutes.length ≥ 3`; keep every per-route assertion in that test, which still holds for whatever routes exist.
- [ ] **Step 3:** Run. Expected: new tests FAIL.
- [ ] **Step 4:** Implement. Split the rail, airship and teleportation blocks of `generateRoutes` into three internal functions so `rebuildTransportNetworks` can call them.
- [ ] **Step 5:** Run `pnpm build && pnpm vitest run packages/generator`. Expected: all pass except `golden-determinism`.
- [ ] **Step 6:** Commit: `feat(generator): road-component rail rule, rail-gated skyports, transportTech gating and rebuild`

---

### Task 9: Economy feeds the settlement ontology

**Files:**
- Modify: `packages/generator/src/settlement-ontology.ts`
- Test: `packages/generator/test/economy-trade.test.ts`

**Interfaces:**
- Consumes: `getRoadEconomy(state)` (Task 7).

Changes in `synthesizeSettlementOntologies`:
- `s.population` = economy population (delete the `tierBase`/`tradeMultiplier` block near line 133). Pinned settlements are already skipped.
- `economy.production`, `demand`, `surplusDeficit`, `tradeThroughput` copied from the economy result.
- `prosperity` = economy prosperity, plus the existing capital bonus of 0.25, clamped to 0.18–0.98.
- `landTrade` / `seaTrade` (used for sectors and `overland-trade` / `maritime-trade`) derive from throughput split by the modes the settlement's tonnage used, scaled so a median market town lands near the old values; keep every downstream formula.
- Institutions, replacing tier-only or flag-only grants: `market` when throughput per head ≥ 0.5 t; `warehouse` when throughput ≥ 2,000 t; `customs-house` when the settlement handles a land↔water mode change or sits on a route crossing a polity border, and throughput ≥ 2,000 t; `caravanserai` when through traffic ≥ 1,500 t and no water route; `manufactory` when manufactured output ≥ 400 t; `guildhall` when the settlement is the world's top producer of any manufactured good or produces ≥ 3 manufactured goods above 100 t. Thresholds are starting values for Task 10.

- [ ] **Step 1: Write failing tests**

```ts
it('settlement economy fields are populated and consistent', () => {
  const w = generateWorld({ worldSeed: 2026 });
  for (const s of w.settlements) {
    expect(Number.isFinite(s.economy.tradeThroughput)).toBe(true);
    for (const g of TRADE_GOODS)
      expect(s.economy.surplusDeficit[g] ?? 0).toBeCloseTo((s.economy.production[g] ?? 0) - (s.economy.demand[g] ?? 0), 4);
  }
  expect(w.settlements.some((s) => s.economy.tradeThroughput > 0)).toBe(true);
});
it('a settlement with no routes has zero throughput', ...);
it('settlements that handle a land-water transfer are richer on average than those that do not', ...);
it('every manufactory sits in a settlement producing manufactured goods', ...);
it('a pinned settlement keeps its population', ...);
it('validateSettlementInvariants still passes for every settlement', ...);
```

- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `pnpm vitest run packages/generator`. Expected: all pass except `golden-determinism`.
- [ ] **Step 5:** Commit: `feat(generator): throughput-driven population, prosperity and commercial institutions`

---

### Task 10: Calibrate, measure, re-record, document

**Files:**
- Modify: constants in `economy-trade.ts` and `land-network.ts`; `packages/generator/test/land-network.test.ts`; `packages/generator/test/rail-engineering.test.ts`; `packages/generator/test/fixtures/golden-world-hashes.json`; `packages/app/src/lib/persistence/slices/world-recipe.ts`; `TODO.md`; parent spec §10.6 "Already implemented" note.

- [ ] **Step 1:** Write a throwaway script in the scratchpad (not the repo) that generates the six golden worlds and prints, per world: total km by surface; share of paved length on coastal cells; polities with and without paved road; rail route count and capitals joined; skyport count; routes-stage time.
- [ ] **Step 2:** Tune the named constants until the spec §8 targets hold: trails > cart > paved by length in ≥ 5 of 6 worlds; most lowland-capital polities have some paved road and at least one polity across the six has none; coastal-majority paved roads are a minority of paved length; most worlds have rail joining several capitals. Change constants only. If a target cannot be met by constants, stop and report which target and what the numbers were.
- [ ] **Step 3:** Render two worlds in the app (`pnpm dev`) and look at the roads at z3–z6. Confirm no paved road follows a ridge or summit, and that the paved network is not a coastal ring.
- [ ] **Step 4:** Add the calibration targets as tests in `land-network.test.ts`, asserting across the six golden cases with the "at least five of six" tolerance. Revisit the two assertions kept in Task 7: delete "at least one of each surface" if any golden world legitimately has no paved road; keep or re-threshold the 4.5× detour check according to measured values.
- [ ] **Step 5:** Measure the routes stage before (commit `c004104`) and after with `perf.stageTimings` or `console.time` around `generateRoutesAndEconomies` on the default world, three runs each. If the added time exceeds 1.5 s: first tighten `findUpgradeLine`'s bound to cells within the detour allowance of the straight line between the link's ends; re-measure; if still over, record the numbers for the owner. Do not reduce `ECONOMY_PASSES`.
- [ ] **Step 6:** Delete `packages/generator/test/fixtures/golden-world-hashes.json`, run `pnpm vitest run packages/generator/test/golden-determinism.test.ts` (expected: throws "golden recorded — re-run"), run it again (expected: PASS).
- [ ] **Step 7:** Bump `version: 2` to `version: 3` in `world-recipe.ts`. The file has no explicit migration code, so read `packages/app/src/lib/persistence/README.md` for what the registry does with a stored slice of an older version, and follow it; the recipe replays against the new generator, so no data transform is expected.
- [ ] **Step 8:** Update `TODO.md`: tick the four Track 2A items; add under Track 2A a note for Tracks 2B/2C/Wave 3 — "several land `Route`s may share a settlement pair (one per surface run); `traffic.trade`/`administrative` are log-scaled tonnage; rail requires a shared cart-or-better road component; skyports require rail; `rebuildTransportNetworks(state, from)` cascades downstream"; fix the Part 1 lines describing the paved trunk MST and the paved-road rail gating, which are no longer true. Update the parent spec's §10.6 to point at this design.
- [ ] **Step 9:** Run `pnpm build && pnpm test`. Expected: all pass. Run `pnpm test:e2e`. Expected: pass.
- [ ] **Step 10:** Commit: `feat(generator): calibrate road economy, re-record golden hashes, bump world.recipe to v3`
