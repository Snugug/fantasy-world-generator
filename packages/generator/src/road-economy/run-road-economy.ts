// `incomePerHead`, `prosperityFromIncome`, `runRoadEconomy`.
import {
  assignTraffic,
  buildDemand,
  computeBasePopulations,
  computeHinterlandScores,
  computeProductionAndDemand,
  type DemandPair,
  type EconSettlement,
  type GoodTonnes,
  pavingBudgets,
  settlementCostMatrices,
  type SettlementGoods,
  type TrafficByClass,
  TransportPaths,
  type UpgradeDecision,
  weightedTraffic,
} from '../economy-trade.js';
import type { LandNetwork } from '../land-network.js';
import {
  buildTransport,
  ECONOMY_PASSES,
  FIRST_PAVING_PASS,
  GOOD_VALUE,
  PROSPERITY_BASE,
  PROSPERITY_HALF_INCOME_PER_HEAD,
  PROSPERITY_MAX,
  PROSPERITY_MIN,
  PROSPERITY_RANGE,
  RAW_GOODS,
  TRADE_GROWTH_CAP,
  TRADE_GROWTH_THROUGHPUT_PER_BASE,
  TRADE_MARGIN,
  type TransportBuild,
  type WaterLane,
} from './build-transport.js';
import type { RoadEconomyResult } from './find-upgrade-line.js';
import { buildPostRoads, clamp, tidyRoads } from './reroute-onto-existing-road.js';
import { borderingCapitalPairs, linkTraffic, runCartStep, runPavedStep } from './run-paved-step.js';
import { TRADE_GOOD_SPECS, TRADE_GOODS, type WorldState } from '@fantasy-maps/core';

/** Income per head (see PROSPERITY_*), from a settlement's own fields; 0 people earn 0 per head. */
export function incomePerHead(production: GoodTonnes, throughput: number, population: number): number {
  if (!(population > 0)) return 0;
  let value = TRADE_MARGIN * throughput;
  for (const g of TRADE_GOODS) value += (production[g] ?? 0) * GOOD_VALUE[TRADE_GOOD_SPECS[g].valueToWeight];
  return value / population;
}

/**
 * The single prosperity function: used by the road economy's growth loop and by the settlement
 * ontology (settlement-commerce.ts), which recomputes it from settlement fields, so it is idempotent.
 */
export function prosperityFromIncome(production: GoodTonnes, throughput: number, population: number): number {
  const iph = incomePerHead(production, throughput, population);
  const lift = (PROSPERITY_RANGE * iph) / (iph + PROSPERITY_HALF_INCOME_PER_HEAD);
  return clamp(PROSPERITY_MIN, PROSPERITY_MAX, PROSPERITY_BASE + lift);
}

export function runRoadEconomy(
  state: WorldState,
  net: LandNetwork,
  lanes: readonly WaterLane[],
  riverThreshold: number,
  onPass?: (pass: number, net: LandNetwork) => void,
): RoadEconomyResult {
  const settlements = [...state.settlements].sort((a, b) => a.id - b.id);
  const settlementIds = settlements.map((s) => s.id);
  // Terrain-only: computed once per run.
  const hinterland = computeHinterlandScores(state);
  const base = computeBasePopulations(state, hinterland);
  const borderPairs = borderingCapitalPairs(state);
  const linksById = [...net.links].sort((a, b) => a.id - b.id);
  // Link end points never change (an upgrade moves a link's cells, not its settlements).
  const neighbourPairs = linksById.map((l) => [l.fromSettlementId, l.toSettlementId] as const);

  const population = new Map<number, number>();
  for (const s of settlements) population.set(s.id, s.pinned ? s.population : base.get(s.id)!);
  let prosperity = new Map<number, number>();
  let inputsAvailable = new Map<number, GoodTonnes>();
  let goods = new Map<number, SettlementGoods>();
  let pairs: DemandPair[] = [];
  const committedPaving = new Map<number, number>();
  const decisions: UpgradeDecision[] = [];
  const searchesPerPass: number[] = [];
  let lastCartWeight: ReadonlyMap<number, number> = new Map();

  const transportFor = (): TransportBuild => buildTransport(net, state, lanes, riverThreshold);

  for (let pass = 0; pass < ECONOMY_PASSES; pass++) {
    let searches = 0;
    goods = computeProductionAndDemand(state, population, prosperity, inputsAvailable, hinterland);
    const econ: EconSettlement[] = settlements.map((s) => ({
      id: s.id,
      polityId: s.polityId,
      tier: s.administrativeTier,
      population: population.get(s.id)!,
      goods: goods.get(s.id)!,
    }));

    // Demand and assignment over the network as it stands; the cost matrices and the assignment
    // share one set of searches.
    let transport = transportFor();
    const paths = new TransportPaths(transport.graph);
    const matrices = settlementCostMatrices(transport.graph, settlementIds, paths);
    const index = new Map(settlementIds.map((id, i) => [id, i]));
    pairs = buildDemand(
      econ,
      (a, b) => matrices.goods[index.get(a)!]![index.get(b)!]!,
      borderPairs,
      neighbourPairs,
      (a, b) => matrices.market[index.get(a)!]![index.get(b)!]!,
    );
    let assignment = assignTraffic(transport.graph, pairs, paths);

    // Cart roads: heaviest links first, each applied at once so later searches see it.
    const cartWeight = new Map<number, number>();
    lastCartWeight = cartWeight;
    for (const link of linksById) {
      cartWeight.set(link.id, weightedTraffic(linkTraffic(state, link, transport, assignment), 'unpaved-road'));
    }
    const cart = runCartStep(state, net, cartWeight, riverThreshold);
    searches += cart.searches;
    decisions.push(...cart.decisions);

    // Re-assign over the new cart roads, then paved roads within each polity's remaining budget.
    transport = transportFor();
    assignment = assignTraffic(transport.graph, pairs);
    if (pass >= FIRST_PAVING_PASS) {
      const pavedWeight = new Map<number, number>();
      for (const link of linksById) {
        pavedWeight.set(link.id, weightedTraffic(linkTraffic(state, link, transport, assignment), 'paved-road'));
      }
      const paved = runPavedStep(state, net, pavedWeight, pavingBudgets(econ, prosperity), committedPaving, riverThreshold);
      searches += paved.searches;
      decisions.push(...paved.decisions);
    }

    tidyRoads(state, net, riverThreshold);

    // Growth from the throughput of the post-cart assignment; next pass's workshop inputs.
    const nextPopulation = new Map<number, number>();
    const nextProsperity = new Map<number, number>();
    const nextInputs = new Map<number, GoodTonnes>();
    for (const s of settlements) {
      const thr = assignment.throughput.get(s.id) ?? 0;
      const b = base.get(s.id)!;
      const pop = s.pinned
        ? s.population
        : b * (1 + Math.min(TRADE_GROWTH_CAP, thr / (b * TRADE_GROWTH_THROUGHPUT_PER_BASE)));
      nextPopulation.set(s.id, pop);
      nextProsperity.set(s.id, prosperityFromIncome(goods.get(s.id)!.production, thr, pop));
      const inputs: GoodTonnes = {};
      const production = goods.get(s.id)!.production;
      for (const g of RAW_GOODS) {
        const t = production[g] ?? 0;
        if (t > 0) inputs[g] = t;
      }
      const arrived = assignment.arrivals.get(s.id) ?? {};
      for (const g of TRADE_GOODS) {
        const t = arrived[g] ?? 0;
        if (t > 0) inputs[g] = (inputs[g] ?? 0) + t;
      }
      nextInputs.set(s.id, inputs);
    }
    for (const [id, v] of nextPopulation) population.set(id, v);
    prosperity = nextProsperity;
    inputsAvailable = nextInputs;
    searchesPerPass.push(searches);
    onPass?.(pass, net);
  }

  // The post road between bordering capitals, then the final assignment over the final surfaces.
  const postRoads = buildPostRoads(state, net, lanes, lastCartWeight, riverThreshold);
  tidyRoads(state, net, riverThreshold);
  const transport = transportFor();
  const assignment = assignTraffic(transport.graph, pairs);
  const edgeTraffic = new Map<string, TrafficByClass>();
  for (const [key, id] of transport.edgeOfMeshEdge) edgeTraffic.set(key, { ...assignment.edgeTraffic[id]! });
  const laneTraffic = new Map<string, TrafficByClass>();
  lanes.forEach((lane, i) => {
    const id = transport.laneEdgeIds[i]!;
    if (id < 0) return;
    const lo = Math.min(lane.fromSettlementId, lane.toSettlementId);
    const hi = Math.max(lane.fromSettlementId, lane.toSettlementId);
    const key = `${lane.mode}:${lo}-${hi}`;
    const t = assignment.edgeTraffic[id]!;
    const acc = laneTraffic.get(key) ?? { market: 0, goods: 0, state: 0 };
    acc.market += t.market;
    acc.goods += t.goods;
    acc.state += t.state;
    laneTraffic.set(key, acc);
  });

  return {
    net,
    population,
    prosperity,
    goods,
    throughput: assignment.throughput,
    edgeTraffic,
    laneTraffic,
    decisions,
    postRoads,
    searchesPerPass,
  };
}
