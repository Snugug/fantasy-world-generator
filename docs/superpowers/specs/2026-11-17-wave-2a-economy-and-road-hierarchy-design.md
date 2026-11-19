# Wave 2A — Trade Economy and Traffic-Driven Road Hierarchy

**Date:** 2026-11-17
**Track:** Wave 2, Track 2A (`TODO.md`), spec §10.6 and §10.7 of
`2026-11-13-webgl-viewport-and-macro-generator-design.md`
**Status:** approved by the owner 2026-11-17

Items marked **(my call)** were decided by the author, not by the project owner. Everything else was either
requested or confirmed in conversation.

## 1. Intent

Track 2A adds a demand-and-goods-flow economy across 16 trade goods, feeds trade throughput back into
settlements, and makes rail, airships and teleportation world-level toggles.

The owner added a second goal: the land-road baseline has to be replaced, because the roads have no logic
behind them. Its history is a coastal ring with no interior roads, then paved roads over mountain peaks, and
now a network that reads as random. Each tier (`trail`, `unpaved-road`, `paved-road`) must exist for a
stated, realistic economic reason, with terrain and cost deciding where a better road stops.

The two goals are one piece of work. The economy produces the traffic; the traffic decides the roads.

## 2. Why the current baseline fails

Findings from reading `packages/generator/src/routes.ts` (land section, roughly lines 2330–3560):

- **Paving follows rank.** Only "arterial" corridors can be paved, and arterials come from a hand-picked hub
  list per polity: capital, inland provincial seats, the top port, up to two commodity towns.
- **Roads are built blind.** Every settlement has `population: 500` when routes run. The real population is
  computed afterwards, from road traffic.
- **Traffic is assigned from the surface,** as constants (paved = 0.85 trade, unpaved = 0.45, trail = 0.25),
  so it carries no information.
- **Past complaints became patches.** Coast-to-coast links are penalised 1.65× to break the ring. Peak
  avoidance is spread over six places with different elevation caps. A late pass then force-paves a route to
  every capital with no terrain check, and another demotes paved routes that are not attached to a capital.

Azgaar's Fantasy Map Generator (`src/model/economy/routes-generator.ts`, read 2026-11-17) is simpler and
worth borrowing from, but it does not solve this:

- Main roads are an Urquhart graph (Delaunay minus the longest edge of each triangle) over capitals only, per
  landmass. Trails are the same graph over all burgs.
- One path cost: distance² × height (1–3×, rising with elevation) × a small habitability term × 0.5 on cells
  that already carry a route × 3 on cells without a burg.
- Tier is decided by "is it a capital". Its newer economy only reads the finished network to price carriage
  (water at 0.2× land, a transfer cost at ports).

We take the Urquhart base layer, the single reuse discount and the water-price idea. We do not take
rank-decides-tier.

## 3. Goals, non-goals, anti-goals

**Goals**

- Every land route's surface is the outcome of a cost/benefit decision that can be stated in numbers.
- `Route.traffic.trade` and `Route.traffic.administrative` come from assigned traffic.
- `Settlement.economy.production`, `demand`, `surplusDeficit` and `tradeThroughput` are populated for all
  16 `TRADE_GOODS`.
- Throughput drives population, prosperity, sectors, commercial institutions and wards.
- `params.transportTech` decides whether rail, airship and teleportation networks and their institutions
  exist.
- Output stays deterministic for a given seed and parameters.

**Non-goals**

- Redesigning how sea lanes and river lanes are laid out. They keep their current generation; only their
  traffic values change.
- Carrying goods by rail, airship or teleportation in the traffic model.
- Prices, money, taxes, or a simulation over time. This is one steady-state year.
- Any UI. Track 2C owns the inspector and toggles.

**Anti-goals** (failure even if the code works)

- Paved roads over summits or along high ridges.
- A paved ring following the coast while the interior has none.
- A road tier that exists because of a settlement's rank alone.
- Rules added to hide a symptom. If a result looks wrong, the traffic or cost model gets fixed.

## 4. The economic model behind the tiers

Three kinds of traffic exist, all measured in tonnes per year:

| Class | Who travels | Between |
|---|---|---|
| Market | Villagers and small producers with what they can carry or drive | Each untiered settlement and its cheapest-to-reach market town; each market town and its cheapest-to-reach seat or capital |
| Goods | Merchants and carters | Settlements with a surplus of a good and settlements with a deficit of it |
| State | Tax in kind, couriers, officials, garrison supply | Each tiered settlement and its polity's capital; capitals of polities that share a border |

Each mode has a cost to move one tonne one kilometre. Reference ratios, to be calibrated by the builder:

| Mode | Relative cost per tonne-km | Reason |
|---|---|---|
| Trail (foot, pack animal) | 1.0 | A pack animal carries about an eighth of a tonne |
| Unpaved cart road | 0.5 | A draught animal pulls several times what it can carry, but mud closes the road part of the year |
| Paved road | 0.33 | All-weather, heavier loads, faster |
| River lane | 0.15 | |
| Sea lane | 0.08 | |

Changing between land and water costs a fixed transfer charge at a port or river landing.

From that, each tier has a reason:

- **Trail.** Free. A trail forms wherever neighbours walk to each other and to market. Every settlement has
  one. This is the lowest order of a central-place system: the day's walk to market.
- **Unpaved cart road.** Built locally, by the people who use it, when the yearly tonnage saved by using
  carts instead of pack animals repays grading, drainage and fords or bridges. In practice this links market
  towns to each other and to their regional centre, and links mines, quarries and forests to the nearest
  port, river landing or city, because bulk goods cannot move far without wheels.
- **Paved road.** Built by a state, out of its budget, when trade plus state traffic repays a much larger
  construction cost. In practice this links a capital to its richest seats and ports, and neighbouring
  capitals where trade between them is heavy. States value their own traffic above its tonnage, because a
  paved road moves armies and couriers in all seasons; state traffic therefore counts at a premium in the
  paved decision. Poor states can afford little or none.

These "in practice" outcomes are expected results, not rules. Nothing in the algorithm names a tier of city.

Two consequences the owner has accepted:

- A poor or mountain-locked polity may have no paved road.
- A road may change surface partway: paved in the lowlands, a cart road or a trail over a pass.

Water explains the old coastal ring. Bulk goods between two ports go by sea at a fraction of the cost, so the
coast road between them carries little and stays minor. No coast penalty is needed.

## 5. Approaches considered

- **A. Traffic-assigned network (chosen by the owner).** Lay a trail web, estimate traffic, send it down the
  cheapest paths over land and water, upgrade where traffic repays the cost, repeat. Replaces most of the
  land section of `routes.ts`. Every tier has a number behind it.
- **B. Rank-shaped network, economic surface.** Keep nested graphs (capitals, then towns, then everything)
  and let traffic decide only the surface. Smaller change, but rank still decides which places are linked.
- **C. Keep the current passes, swap the classifier.** Cheapest. Keeps the hub lists, coast penalty and
  stacked peak rules that caused the complaint.

The owner amended A in one respect: terrain cannot be a single formula. It matters differently to each tier
(§6.5), and a better road may need a different line from the trail it replaces.

## 6. Design

### 6.1 Stage order

`generateRoutesAndEconomies` becomes:

1. Base population and raw production (§6.2).
2. Trail web (§6.4).
3. Sea lanes and river lanes, generated as today.
4. Three passes of: demand → traffic assignment → cart-road upgrades → paved upgrades → population and
   production update (§6.3, §6.6, §6.7).
5. Emit land `Route`s with surface and traffic (§6.8).
6. Rail, airships, teleportation, each gated by `params.transportTech` (§6.9).
7. Settlement ontology synthesis, reading throughput (§6.10).

The pass count is fixed at three **(my call)**. Upgrades are never undone within a run, which keeps the
result stable and deterministic.

### 6.2 Population and production

Population stops being a placeholder.

- **Base population** is computed before any road exists, from the food the settlement's two-ring
  hinterland can produce and from its administrative tier. Tier keeps population inside today's ranges
  (capital 22,000–85,000; provincial 8,000–24,000; municipal 2,200–9,000; untiered 250–2,100) so
  `SETTLEMENT_SCALE_BANDS` behave as before; hinterland quality and the settlement's own seeded PRNG place it
  within the range **(my call)**.
- **After each pass,** population is the base multiplied by a trade factor derived from throughput, capped
  as today at +90%.

Production and demand, per settlement, per good, in tonnes per year:

- **Raw goods** (`grain`, `fish`, `livestock`, `salt`, `timber`, `stone`, `ore`, `wool`, `spices`) come
  from the hinterland's cells — biome, elevation, river flux, coast — scaled by available labour. This
  extends `computeSettlementCommodityProfiles`, which already scores grain, timber, mining, livestock and
  maritime output.
- **Manufactured goods** (`textiles`, `metalware`, `pottery`, `leatherwork`, `spirits`, `glassware`,
  `paper`) are made in towns. Capacity rises with population and tier, and output is limited by the inputs
  available: local production plus what arrived in the previous pass. In the first pass only local inputs
  count.
- **Demand** is a per-person basket scaled by population and prosperity, plus the raw inputs the
  settlement's workshops consume.
- `surplusDeficit = production − demand`.

The per-good hinterland rules and coefficients are left to the builder (§8).

### 6.3 Demand between settlements

- **Market traffic:** tonnage proportional to the smaller settlement's population.
- **State traffic:** tonnage proportional to the subordinate settlement's population, with a multiplier by
  tier. Between bordering capitals, a small amount proportional to the smaller capital.
- **Goods traffic:** for each good, pair surpluses with deficits cheapest-delivered-cost first, shipping as
  much as both sides allow, until either runs out or the delivered cost passes the good's reach. Reach
  depends on `valueToWeight`: `bulk` goods travel a short costed distance, `medium` further, `high` much
  further. This is why spices and glassware cross continents and stone does not.

Delivered cost is measured over the current network of trails, roads, river lanes and sea lanes, with the
per-mode costs of §4 and the port transfer charge.

### 6.4 Trail web

Per landmass:

- Build the Urquhart graph over all settlements. Add a Delaunay edge where the Urquhart path between its two
  ends is more than twice the direct distance **(my call)**.
- Path each edge over the mesh with the trail cost (§6.5). Cells that already carry a trail are discounted,
  so trails merge. Paths must not cross an existing path except at a shared cell; the existing
  `PlanarRoadGraphState` enforces this.
- A settlement that is the only one on its landmass gets no trail.
- **Connectivity wins for trails (my call).** Every settlement on a multi-settlement landmass must end up
  on the trail web. Trails therefore have no hard exclusion on land: ice and summit cells carry a very high
  cost, so a trail uses them only when no other land path exists. If a settlement's Urquhart and Delaunay
  edges all fail the no-crossing rule, further nearest-neighbour edges are tried in distance order until it
  connects. Cart and paved roads keep their hard limits (§6.5).

Each pathed edge is a **link**: a connection between two neighbouring settlements. Links are the unit that
upgrades are decided for.

### 6.5 Terrain, per tier

Terrain enters twice: what it costs to travel, and what it costs to build. Each tier has one continuous cost
function; there are no per-call elevation caps and no separate arterial variant.

| Tier | Travel | Build |
|---|---|---|
| Trail | Cost grows with total climb and with altitude. Tolerates steep grades. Ice and summit cells are passable only at a very high cost (§6.4). Because climb is paid for, trails cross ranges at saddles. | Free |
| Cart road | Hard ruling grade (reference 8%). A steeper edge cannot be a cart road. | Rises with slope, wetland and forest; a lump cost per river crossing, growing with river flux |
| Paved road | Hard ruling grade (reference 6%). | As for cart roads, several times higher, and rising faster with slope |

Grade is measured on the existing half-edge effective elevation in `getRouteSpatialCache`, which approximates
the height a road actually has to reach between two cells.

### 6.6 Upgrading a link

For each tier in turn (cart road, then paved), and for each link whose traffic could plausibly repay the
cheapest possible build:

1. Take the link's traffic: the length-weighted mean of the assigned traffic along its current path
   **(my call)**.
2. Search the mesh between the link's two settlements for the line that minimises
   `yearly build-and-upkeep cost + traffic × travel cost`. For each edge the search may either build it at
   the target tier, if the ruling grade allows, or leave it at whatever surface it has now and pay that
   surface's travel cost with no build cost. Edges already at the target tier or better cost nothing to
   build. The line may leave the old trail.
3. Compare the result with the yearly travel cost of leaving the link as it is. If the new line is cheaper,
   build it. Edges left unimproved along it stay at their lower surface; this is how a road becomes a trail
   over a pass.
4. The old trail remains where the new line left it.

Additional rules for paved roads:

- State traffic is multiplied by a premium when computing the benefit.
- Each polity pays for the edges inside its territory out of a budget proportional to the sum of its
  settlements' population × prosperity. Candidates are funded in order of benefit-to-cost ratio until the
  budget runs out.
- Edges on land no polity holds are not paved.

Cart roads need no budget: users build them wherever they pay.

### 6.7 Traffic assignment

After demand is computed, each origin–destination tonnage is sent down its cheapest path over the combined
land and water network. Assignment is all-or-nothing per pair **(my call)**; there is no congestion.
Per-edge traffic is kept by class.

Settlement throughput is the tonnage that starts, ends or changes mode at the settlement, plus a share of
what passes through. Mode changes weigh most, so ports, river landings and the foot of a pass grow.

### 6.8 Emitting routes

- One land `Route` per maximal run of a single surface between two consecutive settlements on a link. A
  link that is paved, then unpaved, then paved between the same two settlements yields three `Route`s with
  the same `fromSettlementId` and `toSettlementId`.
- **Contract change:** several land routes may now share a settlement pair. `Route` itself is unchanged.
  This must be noted in `TODO.md` for Tracks 2B and 2C.
- `traffic.trade` and `traffic.administrative` are the route's goods-plus-market and state tonnage, mapped
  to 0–1 on a log scale against the busiest route in the world **(my call)**, so existing consumers that
  expect that range keep working. Sea and river lanes get `traffic.trade` the same way.
  *As built (final fix pass):* the scale is `log1p(t) / log1p(max)`, where `max` is the total tonnage
  (market + goods + state) of the single busiest route of either kind, land route piece or sea/river lane.
  A land route's `trade` is its length-weighted market + goods tonnage and `administrative` its state
  tonnage; a sea or river lane's `trade` is its market + goods tonnage and `administrative` its state
  tonnage. Pinned routes are not rewritten.
- `traffic.pilgrimage` and `traffic.military` stay as the ontology sets them today.
- Pinned land routes are kept exactly, and are seeded into the network at their surface before the trail web
  is built.
- Geometry smoothing over shared chains is kept as it is.

### 6.9 Transport technology

- `params.transportTech.rail`, `.airship` and `.teleportation` decide whether each network is generated.
  When one is off, no route of that medium and no `rail-station`, `skyport` or `teleportation-circle`
  institution exists.
- **Rail** (owner's rule): two settlements may be joined by rail only if a road path of unpaved or better,
  with no trail segment, connects them. Implemented as connected components of the graph of unpaved and
  paved edges; rail terminals and spurs must stay within one component. This replaces the paved-served
  requirement.
- **Skyport** (owner's rule): only at a settlement that has a rail station.
  - With rail switched off and airships on, the skyport requirement falls back to the same road rule: the
    settlement must share a road component with at least one other settlement **(my call)**.
  - The current fallbacks that hand skyports to capitals or sea-connected settlements regardless are
    removed, so a world can have fewer than four skyports, or none **(my call, following the rule
    strictly)**.
- **Rail commodity spurs** go to the largest net exporters of bulk goods by tonnage, replacing
  `isStrategicCommodityTown`.
- **Selective rebuild:** one exported entry point per network removes that medium's unpinned routes,
  regenerates them from the existing land network, and re-runs institution synthesis for the settlements
  affected.
  - The networks form a chain: roads → rail → airships → teleportation (teleportation only where it fills
    seats from rail or skyport cities, as today). Rebuilding a network also rebuilds everything downstream
    of it, because the skyport rule reads rail stations. Everything upstream, including all roads, is left
    untouched **(my call, following from the owner's skyport rule)**.
  - A selective rebuild must give the same world as a fresh generation with the same toggles.

### 6.10 Economy and ontology

`settlement-ontology.ts` reads `economy.tradeThroughput` in place of summed route traffic:

- `prosperity`, `wealthShares` and `sectors` rise with throughput per head.
- `customs-house`, `warehouse`, `caravanserai`, `market`, `manufactory` and `guildhall` are granted by
  throughput, by mode changes handled, and by manufactured output, not by tier alone.
- Wards follow the institutions as they do now.

## 7. Constraints

- **File ownership** (from `TODO.md`): `economy-trade.ts` (new), `routes.ts`, `rail.ts`,
  `settlement-ontology.ts`, `rail-engineering.test.ts`. A new `economy-trade.test.ts` is added.
- **Outside ownership, permitted by the owner (2026-11-17):**
  - the golden hashes in `packages/generator/test/fixtures/golden-world-hashes.json` are re-recorded;
  - `world.recipe`'s version in `packages/app/src/lib/persistence/slices/world-recipe.ts` is bumped,
    because generator output changes;
  - `packages/generator/test/world-generation.test.ts` (Wave 3's file) is edited to relax the rail and
    airship minimums.
- **`TODO.md`** is updated when the work lands.
- **Speed:** world generation takes about 7 s on desktop. The routes stage should add at most 1.5 s on the
  default world **(my call)**. This is a target, not a hard limit. Plan for demand and assignment to run on
  a contracted graph of links, and for upgrade searches to be bounded. If the target is still missed, the
  order of retreat is: first restrict each upgrade search to cells within the link's detour allowance of the
  straight line between its ends; then report the measured time to the owner. The pass count stays at
  three.
- Pure TypeScript, deterministic, no new dependencies.

## 8. Left to the builder

- All coefficients: per-mode costs, port transfer charge, build and upkeep costs, grade limits, reach per
  `valueToWeight`, the state premium, the budget share, per-person demand baskets, hinterland yield rules
  for each raw good.
- How `routes.ts` is split up. The land section is being replaced; moving it into its own module is welcome.
- The structure of the decision record used by tests (below).

Calibrate against these targets on the six golden worlds:

- Total length: trails > cart roads > paved roads, in at least five of six.
- Most polities with a lowland capital have some paved road; some polities have none.
- Paved roads whose cells are mostly coastal are a minority of paved length.
- Most worlds have a rail network joining several capitals; a world with poor road links may have little
  or none.

## 9. Verification

The road assertions in `rail-engineering.test.ts` that encode the old model are removed: every capital has a
paved road, every paved component contains a capital, the fixed 440 m paved cap, the interior-paved quotas,
and every rail terminal is paved-served.

The owner also chose to relax the rail and airship minimums, which belong to the old model: at least 6
rail routes with every polity on a landmass in one rail network, at least 3 capitals as multi-line rail
hubs, at least 50% of strategic commodity towns on rail (`rail-engineering.test.ts`), and at least 3 rail
and 3 airship routes on a 50-settlement world (`world-generation.test.ts`). Rail and airship coverage is
now a calibration target (§8), and the tests assert the rules of §6.9 on whatever networks exist.

New and kept checks:

- **Decision functions, on small hand-built graphs:**
  - a link is upgraded exactly when traffic × saving exceeds build cost;
  - bulk goods between two ports go by sea and the coast link stays a trail;
  - a link across a steep pass comes out road–trail–road;
  - a polity with no budget paves nothing.
- **Whole-world invariants:**
  - all settlements on a multi-settlement landmass are connected by land;
  - no cart-road or paved edge crosses ice or exceeds its ruling grade;
  - a trail crosses an ice or summit cell only where removing those cells would disconnect its two ends
    (replaces the unconditional summit test);
  - land routes stay on dry land (kept);
  - every upgraded link's recorded benefit is at least its recorded cost;
  - surface, traffic and economy are identical across two runs.
- **Economy:** for every good, world shipments do not exceed world surplus; `surplusDeficit` equals
  `production − demand`; throughput is zero for a settlement with no routes.
- **Transport tech:** each toggle off yields no routes or institutions of that kind; every rail route joins
  settlements in one road component; every skyport settlement has a rail station when rail is on;
  rebuilding one network leaves the hash of every upstream route unchanged and matches a fresh generation
  with the same toggles.
- **Speed:** stage timing recorded before and after.

## 10. Amendments made during implementation (2026-11-17)

- **Grade is a mesh-scale ruggedness measure.** Cells are tens of km across, so `halfEdgeGrade` is far below real road grades. The ruling grades and the trail grade factor were set from its measured distribution, not 8% / 6%.
- **Trails avoid ice and summits exactly.** Two-phase pathing: a trail first searches with ice and summit cells forbidden, and only if no path exists does it search again at finite cost, so §6.4's "only when no other land path exists" holds exactly.
- **Neighbour traffic on every link.** Each trail-web link carries local market tonnage between its two end settlements, proportional to the smaller population, because §4 says trails form where neighbours walk to each other and the market pairs alone left most links empty.
- **Port transfer at both ends of a water journey.** Goods start and end on land, so loading at the origin and unloading at the destination are charged as well as mid-journey changes. Without this, short coastal hops always went by boat.
- **Break of load at surface changes, and the build-through variant.** A load is sized for the worst road it travels, so each change of land surface costs a repack (trail↔road) or re-load (cart↔paved), in traffic assignment and in upgrade evaluation. Each upgrade line is evaluated both as the per-edge optimum and as built end to end, and the cheaper is chosen. Otherwise paving came out as short stubs on the cheapest edges.
- **Paving from the second pass.** Paving is a long-lived state investment made on established traffic. Pass 0 paving, decided before any cart road or growth, was stranded when trade settled.
- **Prosperity from income per head.** Production is valued by value-to-weight class and a trade margin is added per tonne handled, instead of tonnage per head, which made bulk-shipping villages richer than towns.
- **Paving funding.** Candidates are funded in benefit/cost order, each re-searched against the roads funded before it, and polity budgets persist across passes (committed spending is never refunded).
- **`roadComponents` defines rail eligibility.** Rail eligibility is a union-find over cart-or-better land routes, derivable from `state` alone so rebuilds work after a rescale or clone.
- **Teleportation circles** are granted to teleport route endpoints (§10.7 of the parent spec), which the generator had never done.
- **The pre-search gate is an exact break-even test.** A link is skipped only when no edge its search may reach could be built more cheaply than left, crediting the surface changes a build could remove. The whole-link average filter hid upgrades that paid on a short hard stretch.
- **Final fix pass (whole-branch review), model changes:**
  - **Market traffic goes by land (A).** Market and neighbour pairs are assigned over land whenever a land path exists, and by water only when none does; goods and state traffic still choose by cost. The market cost matrix (used to choose market towns and size market tonnage) is the land cost where one exists. Reason: villagers do not charter ships to visit the next town, and routing them by sea left harbour capitals with no land traffic and no road.
  - **Market tonnage falls with delivered cost (B).** Market and neighbour tonnage are multiplied by `1 / (1 + (cost / MARKET_REFERENCE_COST)^MARKET_DECAY_EXPONENT)` (150, 2), and a market pair that is also a link neighbour pair is one pair at the larger tonnage. Reason: with tonnage proportional to population alone, length cancelled out of the cart decision, and the double count inflated village–town links.
  - **Bordering-capital traffic uses both capitals (C).** State tonnage between bordering capitals is `BORDER_CAPITAL_TONNES_PER_CAPITA × sqrt(popA × popB)`, calibrated to 0.08. Reason: the old 0.005 × the smaller population (about 300 t) could not repay a paved trunk. Joining capitals also needed the land route to win the traffic and paving to survive mixed terrain, so `PORT_TRANSFER_COST` went 60 → 150 (every capital is a harbour, and at 60 their state traffic went by sea) and `SURFACE_CHANGE_COST.cartPaved` 6 → 3 (a re-load charge weighted by the state premium at every pass that cannot be paved made long trunks never pay). There is no capital or continuity rule.
  - **Unclaimed land blocks only its own edges (D).** A paved upgrade line treats edges into land no polity holds as unbuildable and leaves them at their surface; the rest of the line is evaluated normally, as §6.6 says. Previously one such edge rejected the whole line.
  - **New trail may not leave an ice or summit cell either.** An upgrade line could reach such a cell over existing trail and leave it by new trail; leaving by new trail now costs Infinity (the line's start and goal excepted), so the §9 rule holds.
  - **One traffic scale for land and water**, and water `administrative` from lane state tonnage (see §6.8).
  - **Skyports with rail off** need a road component holding at least one other settlement, as §6.9 says; skyport ranking uses real population × 0.75 instead of per-tier constants.
- **Roads rework (owner review of seed 2026 continents).** The owner rejected the piecemeal network: paved stubs touching no town, roads switching surface every few cells, paved roads climbing steep massifs, paved runs bridging two unpaved pieces. Changes:
  - **Whole-link upgrades (A).** An upgrade to a tier raises every edge of the link's line to that tier, or does nothing. The line search may still reroute the link, but every edge on it is either already at the tier or better (travelled as it is) or built at the tier; there is no "leave it as it is" option. Benefit and cost are summed over the line and decided once per link, for cart and paved alike, with the old arithmetic (`decideCartUpgrades`, `decidePavedUpgrades`, `pavedFundingOrder`). The build-through variant and the exact pre-search gate (`noEdgeCanPay`, `upgrade-gate.ts`) are gone; the search instead drops any partial line whose cost already exceeds the link's current cost (`findMeshPath` `maxCost`), which is sound because surface changes only add cost. Consequence: along a link the surface changes only at a settlement or where another link's line joins.
  - **Steepness is a cost (B), replacing §6.5's hard ruling grades.** A road's effective length is its length × the switchback factor `sqrt(1 + (grade / SWITCHBACK_GRADE)^2)` plus `RISE_AND_FALL_KM_PER_METER` (0.08 km, i.e. 80 m of level road) per metre climbed and descended. Travel on a road edge costs effective length × mode cost (in the line search, in the status quo and in the transport graph), and build cost is effective length × build cost per km × the switchback factor again × terrain, plus the river lump. `SWITCHBACK_GRADE` is 0.012 (cart) / 0.005 (paved). An absolute limit `MAX_GRADE` 0.05 (cart) / 0.03 (paved), about p99.5 and p98 of mesh grades on seed 2026, makes an edge unbuildable; ice stays unbuildable. Calibrated on a synthetic link: one steep step raises the traffic needed to pave a link about 1.15x; a link steep for half its length needs about 3x, so at ordinary traffic it gets a cart road instead.
  - **Unclaimed land (C).** An edge into land no polity holds is buildable at any tier; its cost is charged to the polities of the link's two end settlements (split evenly; all to one when the other end is unclaimed or the same polity). This replaces the final-fix rule "unclaimed land blocks only its own edges".
  - **Paving grows outward from a state's seats (D): a builder rule.** A link may be paved only while one of its end settlements is a capital or provincial seat or already on a paved road. Funding follows `pavedFundingOrder`, rescanning from the top after every paved link so paving chains outward within one pass. Where a polity cannot cover its share of a link, the link's end polities may pay the shortfall from what they have left. Every paved component therefore holds at least two settlements and a seat.
  - **Post roads (E): a builder rule.** After the passes, each pair of bordering capitals on one landmass that is neither joined by a continuous cart-or-better road nor made of two ports on one lane network gets the links of its cheapest land path (by current travel cost) raised to cart road as whole links, outside any budget. A link no cart road can be built on stays trail and the pair is recorded as blocked (`RoadEconomyResult.postRoads`). There is no paved guarantee. D and E are the only rules that key on settlement tier; no rank, elevation cap or coast penalty decides a surface.
  - **Kept:** three passes, paving from pass 1, and the break-of-load cost at surface changes (it still decides routing in assignment and still prices a new line that uses existing roads of another surface).
  - **Recalibrated:** cart build 330 → 550 per km and paving budget 20 → 13 per head × prosperity (whole links cover far more length per decision; at the old values over 40% of archipelago-7 was paved and most island links were cart road); bordering-capital state tonnage 0.08 → 0.2; market threshold 0.12 → 0.1 throughput per head.
  - **Targets changed:** "some polities have no paved road" (§8) no longer holds: every polity paves outward from its capital. The final-fix target "most workable bordering-capital pairs joined by a paved trunk" is replaced by E's cart-level guarantee; about two in five workable pairs are joined by paved road.
- **Engine-independent maths in the routes stage.** Chrome and Node disagree in the last digits of `Math.sin`, `cos`, `exp`, `log`, `atan2` and the other transcendental functions (they agree on `+ - * /`, `sqrt`, `pow`, `hypot`), and the economy turned those digits into different roads: the app showed a different network from every Node check. Everything that runs in `routes-economies` and in `rebuildTransportNetworks` now uses `det-math.ts` (fdlibm-style sin, cos, atan, atan2, asin, acos, exp, log, log1p, built only from basic arithmetic, `sqrt` and exact bit access) and `det-geo.ts` (generator copies of core's `haversineMeters`, `offsetLonLatMeters`, `lonLatToMercatorNormalized`, `mercatorNormalizedToLonLat` on those functions). `engine-independence.test.ts` reruns the stage with every engine-dependent `Math` function nudged by one ulp and requires a bit-identical world. Seed 2026 keeps the network the road rework was calibrated on (the Node world: Tirilmar on no paved road); the app now shows that world. The stages before `routes-economies` still call the engine-dependent functions (topology, climate, mesh, cultures, and core's geo helpers from polities, cultures and hydrology), so terrain and settlements remain an engine risk; they were left alone because changing them changes terrain for every seed.
- **Fix round 1: no duplicate roads.** The owner found parallel paved roads around Dahlia (seed 2026): a paved road skirting the capital beside the ones entering it, braided coast and inland lines, near-parallel lines to the south coast. Root cause: each link was upgraded on its own line against its own status quo, with link weights from the start of the pass. Nothing asked whether the link's ends were already joined by road, the line search gave existing road no preference over a parallel new line, a line could pass a town by one cell, and a reroute left its old road standing. Changes:
  - **Rule 1.** A link is not upgraded to a tier while its two ends are joined by road of that tier or better no longer than `REDUNDANT_DETOUR_RATIO` (1.75) × its own line; its traffic rides that road. The status quo of a link is the cheapest per-tonne way between its ends over the network as it stands (break of load included), not only its own line. The ratio started at 1.25 and was raised by looking: at 1.25 and 1.5 thin triangles of paved road (two lines two or three cells apart, each to a different village) remained south of Dahlia.
  - **Rule 2.** In the line search only (decisions use true costs): existing road of the tier or better counts at `REUSE_TRAVEL_SHARE` (0.8) of its travel cost; existing lower road counts only what the higher tier adds to it; a step into a town on the way counts at `SETTLEMENT_PULL_SHARE` (0.8). A found line that passes next to a town is bent through it (legs of up to three steps, smallest window first, dry, buildable, crossing no road).
  - **Rule 3.** Cart and paved candidates are decided in lazy greedy order of benefit per cost: the best is re-searched if the network changed since it was looked at, and decided only if it still ranks first. Paved candidates still need rule D eligibility.
  - **Upkeep.** Build costs are yearly build + upkeep, so road no link needs is not kept: when a line moves, each edge it left falls to the best of the lowest surfaces of the links still using it (trail if none). This replaces "upgrades are never undone".
  - **Tidying after each pass and after the post roads (`tidyRoads`).** Road stretches are bent through towns they pass. A stretch whose ends are joined by other road of its surface or better within the same ratio is then given up: its links move onto the other road, which is paved where it was cart road and can be. Neither step is charged to a budget. When moving would make a paved line pass a town it went through, the other road is given up instead. The two steps alternate until nothing changes.
  - Nothing here keys on settlement tier; rule 2 treats every settlement alike.
- **Fix round 2: no small loops.** One cluster of small paved loops was left beside Dahlia. Bending a long link (Wilia–Grov) through the capital gave it its own way in and out, one or two cells beside the road every other link uses. Those runs belonged to that link alone. Consolidation judges each stretch on its own: a one-edge stretch has a three-edge way round, so it was kept. Nothing looked at the link as a whole again once later roads existed. Change: `rerouteOntoExistingRoad`, run inside `tidyRoads`. A run of road used by one link only is given up, and the link rides the other road, when all of the following hold:
  - other road of the link's lowest surface joins the run's ends;
  - the link stays within `REDUNDANT_DETOUR_RATIO` of its line;
  - the other road is within that ratio of the run, or closes a loop shorter than `SMALL_LOOP_EDGES` (7) median mesh edges with it. This keeps a long link from being sent far round to save a short run.

  A town on the run must keep road of that surface by another link. The whole-world check: no paved or cart-or-better route, together with the shortest other road of its class between its ends, forms a loop under 7 median edges round unless a settlement lies inside it.
- **Rail rework (owner review of seed 2026, rail on).** The owner rejected the rail network: a two-station line (Peng–Yunhanlun) beside a river lane and a road, one-way Y forks in open country, and a spaghetti of lines between Dahlia, Xylena and Dewlemagnol. Cause: the generator planned settlement pairs, routed each on its own with a discount for shared track, let lines split wherever cheapest, and emitted a route per pair (so routes overlapped and towns beside the track had no station); rail was also gated on road components. Changes (this supersedes "`roadComponents` defines rail eligibility" above):
  - **Rail reads no roads.** The road-component gate and the paved-road cost bonus are gone; `roadComponents` remains only for the rail-off skyport rule.
  - **Stations are existing settlements; tracks meet only at stations.** In the line search, new track may not enter an existing track cell that is not a settlement, and a line may ride existing track on or off only at a settlement. Outside settlements every track cell has two track neighbours. Routes are emitted one per stretch of track between two consecutive stations; a stretch between two stations already joined rides that track instead of laying a second one. The turnout, wye and shared-throat geometry is deleted; at a station the two most opposite tracks share a tangent when they are at least 120° apart, otherwise the station is a reversing station and each track keeps its own direction.
  - **Destinations, in order (`RAIL_NETWORK_RULES`).** (1) Bulk exporters (existing bulk-exporter rule) that are not ports themselves, to the nearest port or river port (an end of a sea or river lane) within 160 km; these may stand alone. Seeds: each polity's capital, or on a landmass without its capital, its largest port, for a polity holding at least 40,000 people there. (2) Each seed to every provincial seat of its polity and to large towns (municipal, ≥10,000) by gravity (population product over distance squared), up to six destinations; (3) to its two largest ports (municipal or larger) and to the largest town facing each bordering polity (within three cells of its land); (4) bordering polities' networks joined at their nearest stations, nearest capital pairs first; (5) remaining network pieces on a landmass joined nearest first (emergency passes allowed); (6) bulk lines within 320 km of the network tied into it at their nearest stations. Each non-bulk line starts at the network station that minimises its length plus a quarter of its detour from the capital (and is costed 1.6× when it would leave a terminus back beside its only track).
  - **Calls.** A line calls at a town near its direct path when twice the town's distance from the path is within its allowance (10% of the path length for a village, 15% municipal, 25% provincial, 35% capital; at most 45% and six calls per line), and always at a town within two cells of the path. A town in the cell next to the track is spliced onto it (the two path cells either side of it are its neighbours); if that is impossible the line is planned again keeping clear of the town.
  - **Station-ring exemption.** The parallel-corridor penalties do not apply within two cells of a station or of the search's ends, where lines converge.
  - **Measured (seed 2026 continents, same as the app's 3,200 km world):** 87 routes, 8,587 km, one network, 12 junctions, all at stations; all 8 capitals and 24 provincial seats are stations. Before: 70 routes, 12,352 km, four pieces, 19 junctions of which 16 in open country. Rail stage about 0.3 s (was about 0.7 s).

- **Rail fix round 2: lines run straight through stations (owner review, 2026-11-18).** The owner rejected the reworked network because lines turned sharply at stations (34 of 61 two-track stations on seed 2026 turned more than 45°), some lines ran up steep ground, and two areas read as spaghetti. `rail.ts` now works as follows; the limits are in `RAILWAY_ENGINEERING_RULES` and `RAIL_NETWORK_RULES`.
  - **A station is a point on a line, not a corner.** Every station with two or more tracks has one axis, and every track there leaves along it, from one end or the other. Tracks that continue each other therefore share a tangent at the station, and tracks leaving the same end run together for one handle length and then part. New track through a station turns at most 60° between the cells either side (`maxStationDeflectionDeg`; open country allows 96° because the smoothed track cuts the cell corner, which a station does not allow), with a steeper curve cost at stations (`stationCurveReferenceDeg`).
  - **A new line joins along existing track or carries on from a line's end.** `admitNewTrack` lets new track leave a station only as the continuation of a track already there (within the station limit, at the other end of the axis, at least 34° clear of every existing track). At a through station a branch is first tried as the continuation of a track that leads towards the line's origin (its capital), so a train from the capital runs onto the branch without reversing. When no station lets a line start within 60°, it may start within the open-country limit (`maxStationStartDeflectionDeg`, 96°). There is no terminus rule: no world needed one (zero termini on every world measured).
  - **Where a line attaches.** New track is searched outwards from the destination until it reaches a station it can run into under those rules; a station off the straight way from the origin costs a quarter of the detour. A join that would make a hook is set aside and the next best tried. A seed station is laid out before its first line along the bearing that best fits its polity's towns.
  - **Calls.** A line is searched as one alignment through all its calls (one search whose state is a half-edge plus the number of calls behind it), so the turn limits hold through every call. A call that cannot be made within the limits and the detour allowance is dropped. A town the line would pass in the next cell is made a call; failing that the line keeps clear of it; a town in a strait that can be neither called at straight nor avoided is the one place a line may bend through a station at the open-country limit.
  - **Whole-line rules** (`lineDefect`, checked on every line before it is laid): no hook near a station (within 5 cells of a station on new track, the straight distance between two cells is at least 0.62 of the track between them); no stretch between two consecutive stations longer than 1.4 times the straight distance; no new track within two cells of other track that is more than six cells away along the track, away from stations. A destination that only such a line could reach gets no rail and is listed by `railPlanReportFor(state)`.
  - **Order.** Bordering polities' networks are now joined before port and frontier lines are laid (they used to be joined last, when each polity's lines had walled its network off). Two ends of lines within 150 km whose journey by rail is more than twice the straight distance are joined where each can carry straight on. Joining stations that are not ends of lines the same way was tried and rejected: it puts a junction at each and tangles the network.
  - **Gradient.** `rulingGradient` is 3% and is a hard limit on new track outside the summit-tunnel envelope (cells above 1,650 m), curve-compensated. Grade costs steeply from 1.25% (`steepGradeOnset`), and every metre climbed or descended costs 75 m of level track (`climbCostMetersPerMeter`), so a line goes round high ground where the way round is not much longer. Tunnel rules are unchanged.
  - **Measured (seed 2026 continents, same as the app's 3,200 km world):** 83 routes, 9,229 km, 84 stations, one network; no two-track station turns more than 12° in the drawn geometry (was 35) and no junction track lacks an onward track (was 15); 19 ends of lines (was 15); steepest step 2.64% (was 2.64%, measured against the 3% limit). Tests: `rail-through-running.test.ts`, `rail-traceable.test.ts`.
  - **Not met.** Neighbouring stations (under 150 km apart) are still often far apart by rail (40 of 144 pairs on seed 2026 are more than twice the straight distance; 29 of 156 before): the network is a tree of lines with branches, and closing those gaps tangled it. Some provincial seats lose rail on other worlds because no line within the rules reaches them.
- **Rail round 3: how much rail, which lines, tunnels, roads to stations (owner review, 2026-11-18).** The owner saw more rail than paved road and lines chosen by rule rather than by what they would carry. `rail.ts` plans by economics now; the figures are in `rail-economics.ts` (`RAIL_ECONOMICS`) and `RAIL_NETWORK_RULES`. Supersedes the destination lists of the rail rework (seats, large towns, ports, frontier towns) and its "every provincial seat is a destination".
  - **Two settings** in `transportTech` (no UI yet): `railTunnels` (default true) and `railMaturity` (0 new rail … 1 mature, default 0.5). `generateWorld` takes a partial `transportTech`.
  - **Amount.** Main-line rail is capped per polity per landmass at `railShare(railMaturity)` × its paved road length (0 → 0.05, 0.5 → 0.5, 1 → 1.0, linear between). A line counts against the polities of the two stations it joins: within one polity against that polity; between two, against both in proportion to what each has left. (Counting track against the polity whose ground it crosses let one polity's trunk use up a neighbour's allowance and left most worlds with almost no rail.) A polity with no paved road gets no main line. Lines are laid whole or not at all.
  - **Which lines.** `buildRailEconomy` rebuilds the road economy's demand (`buildDemand`) over a transport graph made of the land, sea and river routes, so a rebuild reads what a fresh generation reads. A line's tonnes are the demand pairs between stations it newly joins, or joins by a shorter way, that rail would carry for less than the pair pays today: rail costs 0.11 per tonne-km (a third of paved road, above the sea's 0.08) plus 15 per tonne at each station. Its cost is its length times ground (level 1, foothill 2, mountain 3) plus tunnel. Score = tonnes ÷ cost; lines are laid best first while they score at least 5 and fit the cap. On each landmass one network grows from its best line. A line ends only at a capital, a provincial seat, a port town or a bulk exporter; other towns are calls. A provincial seat or capital within two cells of a line is a call; another town is a call only if it has traffic rail would carry; a line with calls is kept while it scores at least 85% of the same line without.
  - **Bulk lines** (exporter to the nearest port within 160 km) are outside the cap, and are laid only where rail takes the surplus to the port for less than the road does and the line scores at least the floor.
  - **Capitals.** While a capital on the network has fewer than two tracks, a line of its polity starts there if it can. A seed station's axis is laid out along the bearings of the places it trades with.
  - **Side by side.** A new stretch may not run from a station to a station within 30° of the bearing of one already joined to it (`sideBySideDeg`).
  - **Links.** Two stations under 150 km apart whose journey by rail is over twice the straight distance are candidates for a link of new track, scored and capped like any line.
  - **Tunnels.** A step whose own grade is over the ruling gradient (3%) can only be built as tunnel, and only with `railTunnels` on. The track holds 0.8 × the ruling gradient and runs under the part of the step the ground has risen past: run × (1 − tunnel grade ÷ slope), in real metres. Longest single tunnel 1, 5, 15 km at maturity 0, 0.5, 1; tunnels on steps either side of a summit are one tunnel. A kilometre of tunnel costs 4 km of level line × ground (1; 2 where yearly rain is over 1,400 mm; 3 under a river) plus upkeep at 3 × a surface line's. A polity whose dominant culture builds in the `subterranean-hold` style (the dwarven, goblinoid and drow namebases) pays half and may tunnel twice as far. Tunnels are written to `Route.tunnelSpans`, with a vertex at each portal. The grade exemption above 1,650 m is gone; `maxPassElevMeters` and `maxBaseTunnelElevMeters` remain as altitude cost tiers only.
  - **Traffic.** Rail routes carry `trade` (market + goods) and `administrative` (state) tonnage from the same assignment, log-scaled like land routes. The scale is the heaviest settlement's summed demand, since the road economy's own busiest-route figure is not kept in the state.
  - **Roads answer the railway.** After rail, every settlement within 15 km of a station along the land network with no cart road to it gets the trail routes between them made cart road (`upgradeStationFeeders`). An upgraded route keeps its id and moves to the end of `routes`, after the rail routes; `rebuildTransportNetworks(state, 'rail')` first turns every land route in that position back to trail and back to its place (`restoreStationFeeders`), so a rebuild equals a fresh generation and switching rail off gives the roads as built without it. Nothing is paved for a station, and no paving happens after rail.
  - **Measured (owner's world, seed 2026 continents 3,200 km).** Maturity 0: 138 km of rail (two bulk lines), no main line. Maturity 0.5: 1,252 km against 6,534 km paved (0.19); Wuwei–Monks, Wuwei–Dahlia, Monks–Wintella; 3 of 8 capitals. Maturity 1: 3,240 km (0.50); Izbov–Dahlia–Wuwei–Monks–Nerelagia and Xylena–Tianming; 6 of 8 capitals. No tunnel is built on this world at any setting. Rail stage about 0.35 s (0.3 s before the through-running round).
  - **Open.** A polity's allowance at mid maturity is about one line between two capitals, so most capitals have no rail at the default. With one network per landmass, a polity the network cannot reach within the caps gets none even where it could afford its own (Tirilmar and Goslar at every maturity). Bulk lines are outside the cap and are most of the rail on large worlds when rail is new.
- **Rail round 4: the amount is reached, networks grow from every capital, rail carries trade (owner review, 2026-11-18).** Replaces, in round 3: the per-polity cap, "one network per landmass", bulk lines outside the cap, the score floor for main lines, and the 0.11 rate with 15 per station.
  - **Amount.** Per landmass: `railShare(railMaturity)` × the paved road on it. Lines are laid best first until the landmass has its share; a line that would take it more than a tenth past (`capOvershoot`) is left out and a shorter one may still be taken. Bulk lines count. A polity with no paved road on the landmass seeds nothing and starts no bulk line; a trunk may cross it.
  - **Seeds and candidates.** Every capital whose polity has paved road on its landmass is a seed. Three kinds of line are ranked together by tonnes a year per kilometre of cost: a polity's line from its network to one of its line ends (seat, port town, bulk exporter); a join between the networks of two polities that share a border; a bulk exporter's own line to the nearest port. Room is kept for the first line of every capital still without rail (`firstLineReserve` × the straight distance to its nearest line end), so every seed gets rail before the share is spent.
  - **Capitals.** A join is not run straight past a third capital not yet joined to either (`viaCapitalDetour`), runs to the other network's capital while that has fewer than two tracks unless that is over `capitalJoinDetour` × the estimate, and is drawn to its own side's capital the same way (`capitalPull`). While a capital has fewer than two tracks its polity's lines start there. No line may give a third track to a town whose polity's capital, or a capital one stretch away, has fewer than two tracks (`mayTakeTrack`). A polity's line starts at a station from which capital-to-place by rail is at most `maxBranchDetour` × the straight distance.
  - **Largest first.** No place under 5,000 is a line's end while a seat of its polity on the landmass has no station. A capital or provincial seat within two cells of a new line is made a call; if it cannot be, the line is planned clear of it or not laid.
  - **What goes by rail.** Rail costs 0.04 per tonne-km (a tenth of wagon haulage: wagons cost 0.33 on paved road, 0.5 on cart road) and 8 per tonne at each station. Round 3's zero trade came from the station charge: 15 at each end was more than the whole road cost of a 70 km haul on paved road (about 25), and nearly all trade demand is between settlements under 100 km apart. A pair's traffic divides by cost: share by rail = 1 ÷ (1 + (rail cost ÷ present cost)⁴). A line's tonnes are the traffic it wins. Rail reads a road only as paved or not (cart roads and trails are costed alike), so which unpaved roads were upgraded does not move the railway.
  - **Search bounds.** A search for where a line could start keeps within 1.6 × the steps over land to the nearest station it could start from, settles at most 150,000 states, and is repeated at most 5 times per line.
  - **Roads answer the railway.** The catchment is 30 km of path, and a settlement in it is served when it has a cart road or better to the station within 30 km.
  - **Measured (owner's world).** Maturity 0: 326 km (0.05 of paved), three pieces at Monks, Goslar, Tianming. Default: 3,231 km (0.49), all eight capitals; Wuwei–Monks–Nerelagia and Tianming on one network, Dahlia–Izbov, and Goslar and Tirilmar each with one stretch. Maturity 1: 6,192 km (0.95); seven capitals on one network and Goslar's apart; one tunnel (Huashan–Bixian). Rail stage about 1.25 s at the default.
  - **Open.** See TODO.md, "Open (round 4)".
- **Rail round 5: the mature network is planned top-down and built in order (owner review, 2026-11-18).** Replaces the line selection of rounds 3 and 4 (seeds, candidate ranking per line, joins, `mayTakeTrack`, `firstLineReserve`, gap links); keeps the search, through-running geometry, grade, tunnels, costing, traffic and the share per landmass (`RAIL_PLAN_RULES` in `rail.ts`).
  - **Trunk graph.** On each landmass the major places are every capital whose polity has paved road there and the provincial seats and port towns of 20,000 or more of such polities (`majorPopulation`). One search over the land from all of them at once, by the line search's own step cost straight on, gives each cell to the nearest place by build cost; places whose cells meet are neighbours, at the cost of the cheapest way across. Trunks: the minimum spanning tree of that neighbour graph (a way to or from a capital counts as 0.75 of its cost, each end), then a second trunk for any capital that has one (its next places by build cost), then the other relative-neighbourhood edges, most valuable first (tonnes between the two ÷ cost), while the landmass stays within 0.85 of its mature share; places still apart are joined by the cheapest remaining edge.
  - **Corridors.** Each trunk is searched as one line of new track (`newOnly`) within a band round the cheapest way, calling at every settlement in a cell next to it, every seat within two cells and every seat or town of 5,000 or more within 20 km (planned at 24 km on the cell line, since the drawn line cuts corners). A place it passes becomes a call and the line is searched again through all its calls; a call it cannot make is dropped and kept clear of. A stretch the ground makes wind is cut by a call at a town at its bend. Smaller places within 80 km of an end are called at where the line can. A line may not close a ring under 250 km, lay a second track between two stations already joined, or leave two stations under 150 km apart more than twice that apart by rail. A major place is laid out as a station before its first trunk: its first track leaves along one of a pair of near-opposite neighbour directions chosen to serve its trunks' bearings, so the next can continue it. Where a trunk cannot run into a place (two lines leaving it the same way, a town at the water's edge) it joins that place's line at a station between them.
  - **Branches and links.** Then, ranked by tonnes a year per kilometre of cost until the landmass has its mature share (1.0 of paved): a line from the network to a provincial seat, port town or bulk exporter (places under 5,000 only once the polity's seats have stations), a bulk exporter's own line to a port of 50 km or less, and a link between two stations under 150 km apart that are more than twice that by rail.
  - **Build order.** Each planned line is cut at the stations where a line may end (a seat, or a port town or bulk exporter of 5,000 or more); each piece is an item. Lines are built whole from the end that joins what is built: first a line that gives a capital its first rail; then lines on the way between two bordering capitals over the network's minimum spanning tree (those that join two built pieces first); then other trunks; then the rest; each group by mature traffic per unit of cost. An item is taken only when it touches built track (or holds a capital, or is a short bulk line), leaves no station with two or more tracks all at one end, makes no place under 5,000 the end of a line while a seat of its polity has no station, and leaves near stations near by rail (up to four items of a line are taken together where one alone would not). A new piece is built to at least three stations as one unit, or not at all. `railMaturity` builds, on each landmass, the units in order while the next fits `railShare(railMaturity)` × paved (a tenth over at most) and its tunnels fit that maturity's cap (the plan is made with the tunnels of maturity 1). So a lower maturity's rail is a first part of a higher one's.
  - **Roads answer the railway.** From each station, every trail to a neighbouring settlement in the road graph (a land route with the station at one end) becomes a cart road. Nothing is paved for a station. The 30 km catchment is gone.
  - **Measured.** See `rail-round5-report.md`. Owner's world: no rail at maturity 0 (the first unit is longer than 5% of paved), 0.48 of paved at the default, 0.98 at maturity 1.
  - **Fix 2 (2026-11-18).** Owner rulings:
    - A capital where two lines both end is a head-on terminus: a separate line and a change of trains. It is allowed only at capitals, at most one capital in six per world, rounded up (`PlanarRailGraphState.headOn`). It is used where a second through trunk cannot be laid.
    - The spaghetti measure was rebuilt against labelled fixtures (`test/fixtures/rail-shapes`): four shapes the owner rejected and five clean ones. A shape is spaghetti if any of these holds:
      - local density: within 80 km of a station, more than 1.5 × (the spanning tree of the stations in the disc, measured along the lines, plus one radius for each track at the centre);
      - neighbour detour: two stations under 150 km apart are more than 2× that apart by rail;
      - far round: two stations under 220 km apart are more than 3× that apart by rail;
      - a ring shorter than 250 km.

    Planner changes:
    - After the trunks, and again after the branches, pieces holding capitals of bordering polities are joined.
    - A capital's first rail is built only as far as that capital, and to at least three stations, shortest first.
    - Planned lines meeting end to end at a station other than a capital are built as one line.

    Report: `rail-round5-fix2-report.md`.
  - **Open.** See TODO.md, "Open (round 5)".

