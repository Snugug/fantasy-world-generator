// `borderingCapitalPairs`, `linkTraffic`, `CartStepResult`, `benefitPerCost`, `UpgradeLine`, `greedyUpgrades` and what goes with them.
import {
  type AssignmentResult,
  decideCartUpgrades,
  decidePavedUpgrades,
  type TrafficByClass,
  type UpgradeCandidate,
  type UpgradeDecision,
} from '../economy-trade.js';
import type { LandLink, LandNetwork } from '../land-network.js';
import { getRouteSpatialCache, halfEdgeIndex, roadEdgeKey } from '../road-graph.js';
import type { TransportBuild } from './build-transport.js';
import { applyUpgradeLine, findUpgradeLine } from './find-upgrade-line.js';
import { linkIsAtLeast } from './through-towns-on-the-way.js';
import type { WorldState } from '@fantasy-maps/core';

/** Capitals of polities that share a border (adjacent cells with different non-zero polityIds), low id first. */
export function borderingCapitalPairs(state: WorldState): Array<[number, number]> {
  const { mesh, cells } = state;
  const borders = new Set<string>();
  for (let u = 0; u < mesh.cellCount; u++) {
    const pu = cells.polityId[u]!;
    if (pu === 0) continue;
    for (let i = mesh.cellNeighborOffsets[u]!; i < mesh.cellNeighborOffsets[u + 1]!; i++) {
      const pv = cells.polityId[mesh.cellNeighborIds[i]!]!;
      if (pv !== 0 && pv > pu) borders.add(`${pu}:${pv}`);
    }
  }
  const capital = new Map<number, number>();
  for (const s of [...state.settlements].sort((a, b) => a.id - b.id)) {
    if (s.administrativeTier === 'capital' && !capital.has(s.polityId)) capital.set(s.polityId, s.id);
  }
  const pairs = new Map<string, [number, number]>();
  for (const key of borders) {
    const [pa, pb] = key.split(':').map(Number) as [number, number];
    const ca = capital.get(pa);
    const cb = capital.get(pb);
    if (ca === undefined || cb === undefined || ca === cb) continue;
    const pair: [number, number] = ca < cb ? [ca, cb] : [cb, ca];
    pairs.set(`${pair[0]}:${pair[1]}`, pair);
  }
  return [...pairs.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

/** Length-weighted mean of the assigned traffic, by class, over the link's mesh edges. */
export function linkTraffic(
  state: WorldState,
  link: LandLink,
  transport: TransportBuild,
  assignment: AssignmentResult,
): TrafficByClass {
  const dist = getRouteSpatialCache(state).halfEdgeDistMeters;
  const out: TrafficByClass = { market: 0, goods: 0, state: 0 };
  let total = 0;
  for (let k = 0; k < link.cells.length - 1; k++) {
    const u = link.cells[k]!;
    const v = link.cells[k + 1]!;
    const km = dist[halfEdgeIndex(state, u, v)]! / 1000;
    total += km;
    const id = transport.edgeOfMeshEdge.get(roadEdgeKey(u, v));
    if (id === undefined) continue;
    const t = assignment.edgeTraffic[id]!;
    out.market += km * t.market;
    out.goods += km * t.goods;
    out.state += km * t.state;
  }
  if (total > 0) {
    out.market /= total;
    out.goods /= total;
    out.state /= total;
  }
  return out;
}

export interface CartStepResult {
  /** Decisions in the order they were made (best benefit per cost first). */
  decisions: UpgradeDecision[];
  searches: number;
}

/** Benefit per unit of build cost of a candidate (Infinity for a free line that saves anything). */
function benefitPerCost(c: UpgradeCandidate): number {
  let cost = 0;
  for (const v of c.buildCostByPolity.values()) cost += v;
  const benefit = c.statusQuoCost - c.newTravelCost;
  return cost > 0 ? benefit / cost : benefit > 0 ? Number.POSITIVE_INFINITY : 0;
}

export type UpgradeLine = NonNullable<ReturnType<typeof findUpgradeLine>>;

/**
 * Lazy greedy order (fix round 1, rule 3): repeatedly take the eligible candidate with the highest
 * benefit per cost (ties by link id). If the network has changed since it was searched, search it
 * again first, and decide it only if it still ranks first; otherwise put it back with its new ratio.
 * `decide` returns true when it built the line. Each link is decided at most once per call.
 */
function greedyUpgrades(
  state: WorldState,
  net: LandNetwork,
  first: ReadonlyArray<{ link: LandLink; w: number; line: UpgradeLine }>,
  tier: 'unpaved-road' | 'paved-road',
  riverThreshold: number,
  eligible: (link: LandLink) => boolean,
  decide: (link: LandLink, line: UpgradeLine) => boolean,
): number {
  let version = 0;
  let searches = 0;
  const pool = first.map((c) => ({ ...c, ratio: benefitPerCost(c.line.candidate), version: 0 }));
  const better = (x: (typeof pool)[number], y: (typeof pool)[number]): boolean =>
    x.ratio > y.ratio || (x.ratio === y.ratio && x.link.id < y.link.id);
  for (;;) {
    let bestIdx = -1;
    for (let k = 0; k < pool.length; k++) {
      if (!eligible(pool[k]!.link)) continue;
      if (bestIdx < 0 || better(pool[k]!, pool[bestIdx]!)) bestIdx = k;
    }
    if (bestIdx < 0) break;
    const c = pool[bestIdx]!;
    if (c.version !== version) {
      searches++;
      const line = findUpgradeLine(state, net, c.link, tier, c.w, riverThreshold);
      if (!line) {
        pool.splice(bestIdx, 1);
        continue;
      }
      c.line = line;
      c.ratio = benefitPerCost(line.candidate);
      c.version = version;
      // Still first among the eligible? Otherwise look again.
      if (pool.some((o) => o !== c && eligible(o.link) && better(o, c))) continue;
    }
    pool.splice(bestIdx, 1);
    if (decide(c.link, c.line)) version++;
  }
  return searches;
}

/**
 * One pass's cart-road step (§6.6). Every link with weight that is not yet cart road or better
 * throughout gets a first-look line; candidates are then decided in lazy greedy order of benefit per
 * cost (`greedyUpgrades`), each one yes/no for the whole link, and a line that pays is applied at
 * once, so later candidates see it.
 */
export function runCartStep(
  state: WorldState,
  net: LandNetwork,
  weightByLink: ReadonlyMap<number, number>,
  riverThreshold: number,
): CartStepResult {
  const links = [...net.links].sort((a, b) => a.id - b.id);
  let searches = 0;
  const first: Array<{ link: LandLink; w: number; line: UpgradeLine }> = [];
  for (const link of links) {
    const w = weightByLink.get(link.id) ?? 0;
    if (!(w > 0) || linkIsAtLeast(net, link, 'unpaved-road')) continue;
    searches++;
    const line = findUpgradeLine(state, net, link, 'unpaved-road', w, riverThreshold);
    if (line) first.push({ link, w, line });
  }
  const decisions: UpgradeDecision[] = [];
  searches += greedyUpgrades(state, net, first, 'unpaved-road', riverThreshold, () => true, (link, line) => {
    const d = decideCartUpgrades([line.candidate])[0]!;
    decisions.push(d);
    if (d.built) applyUpgradeLine(net, link, line, 'unpaved-road');
    return d.built;
  });
  return { decisions, searches };
}

export interface PavedStepResult {
  /** Decisions in the order they were made. */
  decisions: UpgradeDecision[];
  /** First-look candidates, in link id order. */
  firstLook: UpgradeCandidate[];
  searches: number;
}

/** True for a settlement a state builds its paved roads out from: a capital or provincial seat. */
function isSeat(s: { administrativeTier: string }): boolean {
  return s.administrativeTier === 'capital' || s.administrativeTier === 'provincial';
}

/** True when some network edge at `cell` is paved. */
function onPavedRoad(net: LandNetwork, cell: number): boolean {
  for (const nb of net.roadGraph.nodeNeighbors.get(cell) ?? []) {
    if (net.surfaceOfEdge.get(roadEdgeKey(cell, nb)) === 'paved-road') return true;
  }
  return false;
}

/**
 * One pass's paved step (§6.6, rulings 2–3, rework D, fix round 1). Each polity may spend `budgets`
 * (this pass's `pavingBudgets`) minus what `committed` says it has already spent on paving earlier in
 * the run, never below 0. Every weighted link not yet paved throughout gets a first-look line. The
 * candidates are decided in lazy greedy order of benefit per cost (`greedyUpgrades`), but a link may
 * be paved only while one of its end settlements is a capital or provincial seat or already on a
 * paved road (paving grows outward from the state's seats), so later links see the trunks paved
 * first. Built lines are applied to `net` and what each polity paid is added to `committed`.
 */
export function runPavedStep(
  state: WorldState,
  net: LandNetwork,
  weightByLink: ReadonlyMap<number, number>,
  budgets: ReadonlyMap<number, number>,
  committed: Map<number, number>,
  riverThreshold: number,
): PavedStepResult {
  const available = new Map<number, number>();
  for (const [id, v] of budgets) available.set(id, Math.max(0, v - (committed.get(id) ?? 0)));
  const links = [...net.links].sort((a, b) => a.id - b.id);
  const settlementById = new Map(state.settlements.map((s) => [s.id, s]));
  let searches = 0;

  const first: Array<{ link: LandLink; w: number; line: UpgradeLine }> = [];
  for (const link of links) {
    const w = weightByLink.get(link.id) ?? 0;
    if (!(w > 0) || linkIsAtLeast(net, link, 'paved-road')) continue;
    searches++;
    const line = findUpgradeLine(state, net, link, 'paved-road', w, riverThreshold);
    if (line) first.push({ link, w, line });
  }
  const firstLook = first.map((c) => c.line.candidate);

  const eligible = (link: LandLink): boolean => {
    for (const id of [link.fromSettlementId, link.toSettlementId]) {
      const s = settlementById.get(id);
      if (s && (isSeat(s) || onPavedRoad(net, s.cellId))) return true;
    }
    return false;
  };

  const decisions: UpgradeDecision[] = [];
  searches += greedyUpgrades(state, net, first, 'paved-road', riverThreshold, eligible, (link, line) => {
    const d = decidePavedUpgrades([line.candidate], available)[0]!;
    decisions.push(d);
    if (!d.built) return false;
    applyUpgradeLine(net, link, line, 'paved-road');
    for (const [polity, cost] of d.paidByPolity ?? d.buildCostByPolity) {
      committed.set(polity, (committed.get(polity) ?? 0) + cost);
    }
    return true;
  });
  return { decisions, firstLook, searches };
}

/** The path with every loop cut out: from the first visit of a cell straight on from its last visit. */
export function withoutLoops(path: readonly number[]): number[] {
  const out: number[] = [];
  const at = new Map<number, number>();
  for (const c of path) {
    const seen = at.get(c);
    if (seen !== undefined) {
      for (const dropped of out.splice(seen + 1)) at.delete(dropped);
      continue;
    }
    at.set(c, out.length);
    out.push(c);
  }
  return out;
}
