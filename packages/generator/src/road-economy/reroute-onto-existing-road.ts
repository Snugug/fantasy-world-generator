// `rerouteOntoExistingRoad`, `tidyRoads`, `PostRoadPair`, `joinedByRoad`, `buildPostRoads`, `clamp`.
import type { LandLink, LandNetwork, RoadSurface } from '../land-network.js';
import { MinHeap } from '../min-heap.js';
import { computeDryLandComponents, getRouteSpatialCache, halfEdgeIndex, roadEdgeKey } from '../road-graph.js';
import { linkCurrentCost, REDUNDANT_DETOUR_RATIO, SURFACE_RANK, surfaceOf, type WaterLane } from './build-transport.js';
import { bendLinesThroughTowns, consolidateRedundantRoads, medianDryEdgeKm, SMALL_LOOP_EDGES } from './consolidate-redundant-roads.js';
import { applyUpgradeLine, buildEdgeUsers, findUpgradeLine, moveLink, settleSurfaces } from './find-upgrade-line.js';
import { borderingCapitalPairs, withoutLoops } from './run-paved-step.js';
import { endsJoinedByRoad, linkIsAtLeast } from './through-towns-on-the-way.js';
import type { WorldState } from '@fantasy-maps/core';

/**
 * Fix round 2: a link gives up a run of road only it uses when the run's ends are joined by other
 * road of the link's own (lowest) surface or better, and the link with the run replaced by that road
 * is no longer than REDUNDANT_DETOUR_RATIO times its line (rule 1, decided again now that the other
 * road exists). So that a long link is never sent far round to save a short run, the other road must
 * also be within REDUNDANT_DETOUR_RATIO of the run, or close a small loop with it (shorter than
 * SMALL_LOOP_EDGES median edges round). A run is tried whole and, failing that, each stretch of it
 * between its ends and the junctions on it. A town on the run must keep road of that surface by
 * another link. Returns the number of runs given up.
 */
export function rerouteOntoExistingRoad(state: WorldState, net: LandNetwork): number {
  const dist = getRouteSpatialCache(state).halfEdgeDistMeters;
  const settlementCells = new Set(state.settlements.map((s) => s.cellId));
  const km = (u: number, v: number): number => dist[halfEdgeIndex(state, u, v)]! / 1000;
  const smallLoopKm = SMALL_LOOP_EDGES * medianDryEdgeKm(state);
  let moved = 0;
  // The links that use each edge: built once, and kept up as a link is moved below (only then do they change).
  const users = buildEdgeUsers(net);
  const usersOf = users.usersOf;
  for (const link of [...net.links].sort((a, b) => a.id - b.id)) {
    for (let again = true; again; ) {
      again = false;
      const cells = link.cells;
      const keys = cells.slice(1).map((c, k) => roadEdgeKey(cells[k]!, c));
      if (keys.some((key) => net.pinnedEdges.has(key))) break;
      let tier: RoadSurface = 'paved-road';
      for (const key of keys) {
        const sf = net.surfaceOfEdge.get(key) ?? 'trail';
        if (SURFACE_RANK[sf] < SURFACE_RANK[tier]) tier = sf;
      }
      if (tier === 'trail') break;
      let lineKm = 0;
      for (let k = 0; k < cells.length - 1; k++) lineKm += km(cells[k]!, cells[k + 1]!);
      // Maximal runs of edges only this link uses.
      for (let k = 0; k < keys.length && !again; ) {
        if (usersOf.get(keys[k]!)!.size !== 1) {
          k++;
          continue;
        }
        let e = k;
        while (e + 1 < keys.length && usersOf.get(keys[e + 1]!)!.size === 1) e++;
        const runKeys = new Set(keys.slice(k, e + 1));
        const runStart = k;
        const runEnd = e + 1;
        k = e + 1;
        // Other road can leave the run only where road of the link's surface or better branches off
        // it, so the run is tried whole and then cut at those junctions, longest stretch first: two
        // roads into one town from the same cell part at a junction inside the run, not at its ends.
        const atJunction = (q: number): boolean => {
          for (const nb of net.roadGraph.nodeNeighbors.get(cells[q]!) ?? []) {
            const ek = roadEdgeKey(cells[q]!, nb);
            if (!runKeys.has(ek) && SURFACE_RANK[net.surfaceOfEdge.get(ek) ?? 'trail'] >= SURFACE_RANK[tier]) return true;
          }
          return false;
        };
        const cuts: number[] = [];
        for (let q = runStart; q <= runEnd; q++) if (q === runStart || q === runEnd || atJunction(q)) cuts.push(q);
        const stretches: Array<[number, number]> = [];
        for (let a = 0; a < cuts.length; a++) for (let b = a + 1; b < cuts.length; b++) stretches.push([cuts[a]!, cuts[b]!]);
        stretches.sort((x, y) => y[1] - y[0] - (x[1] - x[0]) || x[0] - y[0]);
        for (const [i, j] of stretches) {
          if (tryStretch(i, j - 1)) {
            again = true;
            break;
          }
        }
      }
      function tryStretch(start: number, e: number): boolean {
        const runKeys = new Set(keys.slice(start, e + 1));
        const from = cells[start]!;
        const to = cells[e + 1]!;
        let runKm = 0;
        for (let q = start; q <= e; q++) runKm += km(cells[q]!, cells[q + 1]!);
        // The link's own limit is judged below on the link as it would be, with the run replaced and
        // any cells it then visits twice cut out: other road that doubles back along the link (two
        // roads into one town from the same cell) can be long itself and still shorten the link.
        const altLimit = Math.max(REDUNDANT_DETOUR_RATIO * runKm, smallLoopKm - runKm, 0);
        const limit = altLimit * (1 + 1e-12);
        if (!(limit > 0) || from === to) return false;
        const best = new Map<number, number>([[from, 0]]);
        const prev = new Map<number, number>();
        const heap = new MinHeap();
        heap.push(from, 0);
        let reached = false;
        while (heap.size > 0) {
          const { id: c, key } = heap.pop()!;
          if (key > best.get(c)!) continue;
          if (c === to) {
            reached = true;
            break;
          }
          for (const nb of net.roadGraph.nodeNeighbors.get(c) ?? []) {
            const ek = roadEdgeKey(c, nb);
            if (runKeys.has(ek) || SURFACE_RANK[net.surfaceOfEdge.get(ek) ?? 'trail'] < SURFACE_RANK[tier]) continue;
            const d = key + km(c, nb);
            if (d > limit || d >= (best.get(nb) ?? Infinity)) continue;
            best.set(nb, d);
            prev.set(nb, c);
            heap.push(nb, d);
          }
        }
        if (!reached) return false;
        const alt = [to];
        while (alt[alt.length - 1] !== from) alt.push(prev.get(alt[alt.length - 1]!)!);
        alt.reverse();
        const next = withoutLoops([...cells.slice(0, start), ...alt, ...cells.slice(e + 2)]);
        let nextKm = 0;
        for (let q = 0; q < next.length - 1; q++) nextKm += km(next[q]!, next[q + 1]!);
        if (nextKm > REDUNDANT_DETOUR_RATIO * lineKm * (1 + 1e-12)) return false;
        // Towns the run went through keep road of the link's surface through another link.
        const kept = new Set(next);
        const stranded = cells.slice(start + 1, e + 1).some((town) => {
          if (!settlementCells.has(town) || kept.has(town)) return false;
          for (const nb of net.roadGraph.nodeNeighbors.get(town) ?? []) {
            const ek = roadEdgeKey(town, nb);
            if (runKeys.has(ek) || SURFACE_RANK[net.surfaceOfEdge.get(ek) ?? 'trail'] < SURFACE_RANK[tier]) continue;
            if ([...(usersOf.get(ek) ?? [])].some((id) => id !== link.id)) return false;
          }
          return true;
        });
        if (stranded || next[0] !== cells[0] || next[next.length - 1] !== cells[cells.length - 1]) return false;
        moveLink(users, link, next);
        settleSurfaces(net, keys, users);
        moved++;
        return true;
      }
    }
  }
  return moved;
}

/**
 * Bends lines through towns, gives up redundant stretches and moves links onto existing road, in turn,
 * until none of them changes anything (at most 8 rounds).
 */
export function tidyRoads(state: WorldState, net: LandNetwork, riverThreshold: number): void {
  for (let round = 0; round < 8; round++) {
    const bent = bendLinesThroughTowns(state, net, riverThreshold);
    const removed = consolidateRedundantRoads(state, net, riverThreshold);
    const rerouted = rerouteOntoExistingRoad(state, net);
    if (bent + removed + rerouted === 0) return;
  }
}

// ---------------------------------------------------------------------------
// Post roads between bordering capitals (rework E)
// ---------------------------------------------------------------------------

export interface PostRoadPair {
  /** Settlement ids of the two capitals, low id first. */
  capitals: [number, number];
  /**
   * 'road': already joined by cart road or better; 'water': both ports on one sea or river lane
   * network; 'built': links upgraded and now joined; 'blocked': some link on the path could not be
   * built as a cart road at all (absolute grade limit, ice) and was left as trail; 'no-land-path':
   * the trail web does not join them.
   */
  status: 'road' | 'water' | 'built' | 'blocked' | 'no-land-path';
  /** Links raised to cart road by this step. */
  builtLinkIds: number[];
  /** Links on the path that no cart road line could be found for. */
  blockedLinkIds: number[];
}

/** True when cells a and b are joined over network edges of cart road or better. */
function joinedByRoad(net: LandNetwork, a: number, b: number): boolean {
  const seen = new Set<number>([a]);
  const queue = [a];
  for (let q = 0; q < queue.length; q++) {
    const c = queue[q]!;
    if (c === b) return true;
    for (const nb of net.roadGraph.nodeNeighbors.get(c) ?? []) {
      if (seen.has(nb) || surfaceOf(net, c, nb) === 'trail') continue;
      seen.add(nb);
      queue.push(nb);
    }
  }
  return false;
}

/**
 * Rework E, the post road: a builder rule, not an economic decision. For each pair of bordering
 * capitals on one landmass that are neither joined by a continuous cart-or-better road nor both ports
 * on one water-lane network, every link of the cheapest land path between them over the trail web
 * (by current per-tonne cost) that is not yet cart road throughout is raised to cart road as a whole
 * link, at any cost and outside any budget. A link no cart road line can be found for stays as it is
 * and the pair is recorded as 'blocked'. Paved joins still come only from traffic.
 */
export function buildPostRoads(
  state: WorldState,
  net: LandNetwork,
  lanes: readonly WaterLane[],
  weightByLink: ReadonlyMap<number, number>,
  riverThreshold: number,
): PostRoadPair[] {
  const byId = new Map(state.settlements.map((s) => [s.id, s]));
  const landComp = computeDryLandComponents(state);
  // Water-lane networks: union-find over settlement ids.
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    while (parent.get(x)! !== x) x = parent.get(x)!;
    return x;
  };
  for (const lane of lanes) {
    for (const id of [lane.fromSettlementId, lane.toSettlementId]) if (!parent.has(id)) parent.set(id, id);
    const ra = find(lane.fromSettlementId);
    const rb = find(lane.toSettlementId);
    if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
  }
  const links = [...net.links].sort((a, b) => a.id - b.id);
  const out: PostRoadPair[] = [];
  for (const [ida, idb] of borderingCapitalPairs(state)) {
    const a = byId.get(ida)!;
    const b = byId.get(idb)!;
    if (a.population <= 0 || b.population <= 0) continue;
    if (landComp[a.cellId]! < 0 || landComp[a.cellId] !== landComp[b.cellId]) continue;
    const entry: PostRoadPair = { capitals: [ida, idb], status: 'road', builtLinkIds: [], blockedLinkIds: [] };
    out.push(entry);
    if (joinedByRoad(net, a.cellId, b.cellId)) continue;
    if (parent.has(ida) && parent.has(idb) && find(ida) === find(idb)) {
      entry.status = 'water';
      continue;
    }
    // Cheapest path over trail-web links between the two capital cells.
    const adj = new Map<number, Array<{ to: number; link: LandLink; cost: number }>>();
    for (const link of links) {
      const u = link.cells[0]!;
      const v = link.cells[link.cells.length - 1]!;
      const cost = linkCurrentCost(state, net, link, riverThreshold).perTonne;
      (adj.get(u) ?? adj.set(u, []).get(u)!).push({ to: v, link, cost });
      (adj.get(v) ?? adj.set(v, []).get(v)!).push({ to: u, link, cost });
    }
    const dist = new Map<number, number>([[a.cellId, 0]]);
    const via = new Map<number, { from: number; link: LandLink }>();
    const heap = new MinHeap();
    heap.push(a.cellId, 0);
    while (heap.size > 0) {
      const { id: c, key } = heap.pop()!;
      if (key > dist.get(c)!) continue;
      if (c === b.cellId) break;
      for (const { to, link, cost } of adj.get(c) ?? []) {
        const d = key + cost;
        if (d < (dist.get(to) ?? Infinity)) {
          dist.set(to, d);
          via.set(to, { from: c, link });
          heap.push(to, d);
        }
      }
    }
    if (!dist.has(b.cellId)) {
      entry.status = 'no-land-path';
      continue;
    }
    const path: LandLink[] = [];
    for (let c = b.cellId; c !== a.cellId; c = via.get(c)!.from) path.push(via.get(c)!.link);
    path.reverse();
    for (const link of path) {
      if (linkIsAtLeast(net, link, 'unpaved-road') || endsJoinedByRoad(state, net, link, 'unpaved-road')) continue;
      const w = Math.max(1, weightByLink.get(link.id) ?? 0);
      const line = findUpgradeLine(state, net, link, 'unpaved-road', w, riverThreshold, true);
      if (!line) {
        entry.blockedLinkIds.push(link.id);
        continue;
      }
      applyUpgradeLine(net, link, line, 'unpaved-road');
      entry.builtLinkIds.push(link.id);
    }
    entry.status = entry.blockedLinkIds.length > 0 ? 'blocked' : 'built';
  }
  return out;
}

export const clamp = (lo: number, hi: number, x: number): number => Math.min(hi, Math.max(lo, x));
