// `buildDemand`, `AssignmentResult`, `assignTraffic`, `UpgradeCandidate`, `UpgradeDecision`, `weightedTraffic` and what goes with them.
import type { GoodTonnes } from './compute-hinterland-scores.js';
import {
  BORDER_CAPITAL_TONNES_PER_CAPITA,
  type DemandPair,
  type EconSettlement,
  isWater,
  MARKET_TONNES_PER_CAPITA,
  MIN_SHIPMENT_TONNES,
  MODE_CHANGE_THROUGHPUT_WEIGHT,
  NEIGHBOUR_TONNES_PER_CAPITA,
  PASS_THROUGH_THROUGHPUT_SHARE,
  REACH_COST,
  STATE_TIER_MULT,
  STATE_TONNES_PER_CAPITA,
  type TrafficByClass,
  type TransportGraph,
} from './compute-production-and-demand.js';
import { marketDistanceFactor, routeFor, TransportPaths } from './settlement-cost-matrices.js';
import { TRADE_GOOD_SPECS, TRADE_GOODS } from '@fantasy-maps/core';

/**
 * Demand pairs for one pass. `cost` is the goods-class cost (cheapest over land and water), used for
 * goods; `marketCost` is how market-class traffic travels (see `settlementCostMatrices`), used to
 * choose each settlement's market town and to size market and neighbour tonnage. State pairs need no
 * cost: their partners are fixed.
 */
export function buildDemand(
  settlements: readonly EconSettlement[],
  cost: (fromId: number, toId: number) => number,
  borderingCapitalPairs: ReadonlyArray<readonly [number, number]>,
  neighbourPairs: ReadonlyArray<readonly [number, number]> = [],
  marketCost: (fromId: number, toId: number) => number = cost,
): DemandPair[] {
  const sorted = [...settlements].sort((a, b) => a.id - b.id);
  const pairs: DemandPair[] = [];
  const unorderedKey = (a: number, b: number): string => (a < b ? `${a}:${b}` : `${b}:${a}`);

  // Market: smallest tier pairs with the cheapest reachable settlement of the next tier up.
  const nearest = (from: EconSettlement, eligible: (s: EconSettlement) => boolean): EconSettlement | undefined => {
    let best: EconSettlement | undefined;
    let bestCost = Infinity;
    for (const o of sorted) {
      if (o.id === from.id || !eligible(o)) continue;
      const c = marketCost(from.id, o.id);
      if (Number.isFinite(c) && c < bestCost) {
        best = o;
        bestCost = c;
      }
    }
    return best;
  };
  // Keyed by the unordered pair, so a neighbour pair that is also a market pair merges into it.
  const marketPairs = new Map<string, DemandPair>();
  for (const s of sorted) {
    let partner: EconSettlement | undefined;
    if (s.tier === 'none') partner = nearest(s, (o) => o.tier !== 'none');
    else if (s.tier === 'municipal') partner = nearest(s, (o) => o.tier === 'provincial' || o.tier === 'capital');
    if (!partner) continue;
    const tonnes =
      MARKET_TONNES_PER_CAPITA *
      Math.min(s.population, partner.population) *
      marketDistanceFactor(marketCost(s.id, partner.id));
    if (tonnes > MIN_SHIPMENT_TONNES) {
      marketPairs.set(unorderedKey(s.id, partner.id), { fromId: s.id, toId: partner.id, tonnes, cls: 'market' });
    }
  }

  // Neighbours: one market pair per distinct reachable neighbour pair, low id first, in id order. A
  // pair that is already a market pair is the same traffic: it keeps the larger of the two tonnages.
  const neighbourKeys = new Map<string, [number, number]>();
  for (const [a, b] of neighbourPairs) {
    if (a === b) continue;
    const pair: [number, number] = a < b ? [a, b] : [b, a];
    neighbourKeys.set(unorderedKey(a, b), pair);
  }
  const bySettlementId = new Map(sorted.map((s) => [s.id, s]));
  const neighbourOnly: DemandPair[] = [];
  for (const [a, b] of [...neighbourKeys.values()].sort((x, y) => x[0] - y[0] || x[1] - y[1])) {
    const sa = bySettlementId.get(a);
    const sb = bySettlementId.get(b);
    const c = marketCost(a, b);
    if (!sa || !sb || !Number.isFinite(c)) continue;
    const tonnes = NEIGHBOUR_TONNES_PER_CAPITA * Math.min(sa.population, sb.population) * marketDistanceFactor(c);
    const existing = marketPairs.get(unorderedKey(a, b));
    if (existing) existing.tonnes = Math.max(existing.tonnes, tonnes);
    else if (tonnes > MIN_SHIPMENT_TONNES) neighbourOnly.push({ fromId: a, toId: b, tonnes, cls: 'market' });
  }
  pairs.push(...marketPairs.values(), ...neighbourOnly);

  // State: every non-capital settlement owes its polity capital; bordering capitals trade a little.
  const capitalOfPolity = new Map<number, EconSettlement>();
  for (const s of sorted) if (s.tier === 'capital' && !capitalOfPolity.has(s.polityId)) capitalOfPolity.set(s.polityId, s);
  for (const s of sorted) {
    if (s.tier === 'capital') continue;
    const capital = capitalOfPolity.get(s.polityId);
    if (!capital) continue;
    const tonnes = STATE_TONNES_PER_CAPITA * STATE_TIER_MULT[s.tier] * s.population;
    if (tonnes > MIN_SHIPMENT_TONNES) pairs.push({ fromId: s.id, toId: capital.id, tonnes, cls: 'state' });
  }
  for (const [a, b] of borderingCapitalPairs) {
    const sa = bySettlementId.get(a);
    const sb = bySettlementId.get(b);
    if (!sa || !sb) continue;
    const tonnes = BORDER_CAPITAL_TONNES_PER_CAPITA * Math.sqrt(sa.population * sb.population);
    if (tonnes > MIN_SHIPMENT_TONNES) pairs.push({ fromId: a, toId: b, tonnes, cls: 'state' });
  }

  // Goods: cheapest delivered cost first, within the good's reach.
  for (const good of TRADE_GOODS) {
    const reach = REACH_COST[TRADE_GOOD_SPECS[good].valueToWeight];
    const remaining = new Map<number, number>();
    for (const s of sorted) {
      const v = s.goods.surplusDeficit[good] ?? 0;
      if (Math.abs(v) > MIN_SHIPMENT_TONNES) remaining.set(s.id, v);
    }
    const candidates: { from: number; to: number; cost: number }[] = [];
    for (const f of sorted) {
      if ((remaining.get(f.id) ?? 0) <= 0) continue;
      for (const t of sorted) {
        if ((remaining.get(t.id) ?? 0) >= 0) continue;
        const c = cost(f.id, t.id);
        if (Number.isFinite(c) && c <= reach) candidates.push({ from: f.id, to: t.id, cost: c });
      }
    }
    candidates.sort((x, y) => x.cost - y.cost || x.from - y.from || x.to - y.to);
    for (const c of candidates) {
      const tonnes = Math.min(remaining.get(c.from)!, -remaining.get(c.to)!);
      if (tonnes <= MIN_SHIPMENT_TONNES) continue;
      remaining.set(c.from, remaining.get(c.from)! - tonnes);
      remaining.set(c.to, remaining.get(c.to)! + tonnes);
      pairs.push({ fromId: c.from, toId: c.to, tonnes, cls: 'goods', good });
    }
  }
  return pairs;
}

export interface AssignmentResult {
  /** Indexed by TransportEdge.id. */
  edgeTraffic: TrafficByClass[];
  /** Settlement id -> tonnes per year. */
  throughput: Map<number, number>;
  /** Settlement id -> goods received. */
  arrivals: Map<number, GoodTonnes>;
}

/**
 * All-or-nothing assignment of every pair onto its path; no congestion. Goods and state pairs take
 * the cheapest path over land and water; market-class pairs take the cheapest land path, and go by
 * water only when no land path exists (`routeFor`). `paths` may carry searches already run on this
 * graph (by `settlementCostMatrices`).
 */
export function assignTraffic(
  graph: TransportGraph,
  pairs: readonly DemandPair[],
  paths: TransportPaths = new TransportPaths(graph),
): AssignmentResult {
  const edgeTraffic: TrafficByClass[] = graph.edges.map(() => ({ market: 0, goods: 0, state: 0 }));
  const throughput = new Map<number, number>();
  const arrivals = new Map<number, GoodTonnes>();
  const add = (id: number | undefined, v: number): void => {
    if (id !== undefined) throughput.set(id, (throughput.get(id) ?? 0) + v);
  };
  // Lowest settlement id wins when several share a node.
  const settlementAtNode = new Map<number, number>();
  for (const id of [...graph.nodeOfSettlement.keys()].sort((a, b) => a - b)) {
    const node = graph.nodeOfSettlement.get(id)!;
    if (!settlementAtNode.has(node)) settlementAtNode.set(node, id);
  }

  if (paths.graph !== graph) throw new Error('assignTraffic: paths were searched on another graph');

  for (const pair of pairs) {
    if (pair.fromId === pair.toId || !(pair.tonnes > 0)) continue;
    const from = graph.nodeOfSettlement.get(pair.fromId);
    const to = graph.nodeOfSettlement.get(pair.toId);
    if (from === undefined || to === undefined) continue;
    const { sp, end } = routeFor(paths, pair.cls, from, to);
    if (!Number.isFinite(end.cost)) continue;
    let state = end.state;

    // Walk back from the destination, collecting the edges and the node between each pair of them.
    const edgesBack: number[] = [];
    while (sp.prevState[state]! >= 0) {
      edgesBack.push(sp.prevEdge[state]!);
      state = sp.prevState[state]!;
    }
    edgesBack.reverse();
    for (const eid of edgesBack) edgeTraffic[eid]![pair.cls] += pair.tonnes;

    add(pair.fromId, pair.tonnes);
    add(pair.toId, pair.tonnes);
    let node = from;
    for (let i = 0; i < edgesBack.length - 1; i++) {
      const e = graph.edges[edgesBack[i]!]!;
      node = e.a === node ? e.b : e.a;
      const changes = isWater(e.mode) !== isWater(graph.edges[edgesBack[i + 1]!]!.mode);
      add(
        settlementAtNode.get(node),
        pair.tonnes * (changes ? MODE_CHANGE_THROUGHPUT_WEIGHT : PASS_THROUGH_THROUGHPUT_SHARE),
      );
    }
    if (pair.good !== undefined) {
      const got = arrivals.get(pair.toId) ?? {};
      got[pair.good] = (got[pair.good] ?? 0) + pair.tonnes;
      arrivals.set(pair.toId, got);
    }
  }
  return { edgeTraffic, throughput, arrivals };
}

// ---- Upgrade arithmetic and paving budgets ----

/** Paving weights state traffic this many times over, since the state moves what it must move. */
export const STATE_TRAFFIC_PREMIUM = 8;

/**
 * Paving budget in cost units per (person x prosperity). 9.5 with tectonic continents and
 * culture-aligned polities (was 11 after tectonic continents, 13 after the roads rework, 20 before):
 * cleaner coastal corridors and cohesive polity borders lower per-km paving costs, so 11 paved more
 * road than cart road on continents-2026 and mediterranean; 9.5 keeps trails > cart roads > paved roads.
 */
export const PAVING_BUDGET_PER_CAPITA = 9.3;

export interface UpgradeCandidate {
  linkId: number;
  tier: 'unpaved-road' | 'paved-road';
  /** Yearly: weighted traffic x current travel cost. */
  statusQuoCost: number;
  /** Yearly: weighted traffic x travel cost on the new line. */
  newTravelCost: number;
  /**
   * Yearly build and upkeep, keyed by polityId: each edge's cost goes to the polity holding the cell
   * it enters, or on unclaimed land to the end settlements' polities (`chargeBuildCost`); polity 0 only
   * when both ends are unclaimed.
   */
  buildCostByPolity: Map<number, number>;
  /** The mesh edges [u, v] the line builds at `tier`. */
  builtEdges?: ReadonlyArray<readonly [number, number]>;
  /** Polities of the link's end settlements (non-zero, ascending): they may cover a paving shortfall. */
  endPolityIds?: readonly number[];
}

export interface UpgradeDecision extends UpgradeCandidate {
  built: boolean;
  reason: 'pays' | 'does-not-pay' | 'no-budget' | 'unclaimed-land';
  /** Paved and built: what each polity actually paid (shares plus any shortfall it covered). */
  paidByPolity?: Map<number, number>;
}

/** Weighted tonnes used in benefit: paved counts state traffic x STATE_TRAFFIC_PREMIUM. */
export function weightedTraffic(t: TrafficByClass, tier: 'unpaved-road' | 'paved-road'): number {
  return t.market + t.goods + t.state * (tier === 'paved-road' ? STATE_TRAFFIC_PREMIUM : 1);
}

export function totalBuildCost(c: UpgradeCandidate): number {
  let sum = 0;
  for (const v of c.buildCostByPolity.values()) sum += v;
  return sum;
}

export function benefitOf(c: UpgradeCandidate): number {
  return c.statusQuoCost - c.newTravelCost;
}

/** Cart roads: built iff statusQuoCost - newTravelCost >= total build cost. */
export function decideCartUpgrades(cands: readonly UpgradeCandidate[]): UpgradeDecision[] {
  return cands.map((c) =>
    benefitOf(c) >= totalBuildCost(c)
      ? { ...c, built: true, reason: 'pays' as const }
      : { ...c, built: false, reason: 'does-not-pay' as const },
  );
}

/** Indices of `cands` in the order paving funds them: descending benefit / cost, ties by linkId, then index. */
export function pavedFundingOrder(cands: readonly UpgradeCandidate[]): number[] {
  const ratio = (c: UpgradeCandidate): number => {
    const cost = totalBuildCost(c);
    const benefit = benefitOf(c);
    return cost > 0 ? benefit / cost : benefit > 0 ? Number.POSITIVE_INFINITY : 0;
  };
  return cands
    .map((c, i) => ({ i, linkId: c.linkId, r: ratio(c) }))
    .sort((a, b) => (a.r === b.r ? a.linkId - b.linkId || a.i - b.i : b.r > a.r ? 1 : -1))
    .map(({ i }) => i);
}
