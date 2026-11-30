// `accumulatePilgrimagePass`, `computePilgrimageTraffic`.
import { detExp, detLog1p } from '../det-math.js';
import { MinHeap } from '../min-heap.js';
import { buildSettlementGraph, isSurfaceRoute, type SettlementGraph } from '../settlement-graph.js';
import type { WorldState } from '@fantasy-maps/core';

/**
 * Runs one reverse-Dijkstra pass from a religion's holy destinations and accumulates pilgrimage flow
 * onto graph edges. O(R * E log V), < 0.3 ms on typical worlds.
 */
function accumulatePilgrimagePass(
  state: WorldState,
  graph: SettlementGraph,
  routeFlows: Float64Array,
): void {
  const { settlements, religions } = state;
  const sCount = settlements.length;
  if (sCount === 0 || religions.length === 0) return;

  const dist = new Float64Array(sCount);
  const parentNode = new Int32Array(sCount);
  const parentRoute = new Int32Array(sCount);

  for (const r of religions) {
    if (r.form === 'mystery') continue;
    const hearthIdx = graph.idxById.get(r.centerSettlementId);
    if (hearthIdx === undefined) continue;

    const patronBoost = r.form === 'patron' ? 1.6 : 1.0;

    // Multi-source reverse Dijkstra from hearth (0 cost) + elevated holy sites (slight preference offset)
    dist.fill(Infinity);
    parentNode.fill(-1);
    parentRoute.fill(-1);
    const heap = new MinHeap();
    dist[hearthIdx] = 0;
    heap.push(hearthIdx, 0);

    for (const hsId of r.holySiteSettlementIds) {
      const hsIdx = graph.idxById.get(hsId);
      if (hsIdx === undefined || hsIdx === hearthIdx) continue;
      // Offset ensures nearby pilgrims go to local holy see while hearth remains primary draw
      const offset = 120;
      if (offset < dist[hsIdx]!) {
        dist[hsIdx] = offset;
        heap.push(hsIdx, offset);
      }
    }

    while (heap.size > 0) {
      const d = heap.peekKey();
      const u = heap.popId();
      if (d > dist[u]!) continue;
      const edges = graph.adj[u]!;
      for (let ei = 0; ei < edges.length; ei++) {
        const edge = edges[ei]!;
        const v = edge.toIdx;
        const nd = d + Math.max(1, edge.baseCost);
        if (nd < dist[v]!) {
          dist[v] = nd;
          parentNode[v] = u;
          parentRoute[v] = edge.routeIdx;
          heap.push(v, nd);
        }
      }
    }

    for (let i = 0; i < sCount; i++) {
      if (parentNode[i] === -1) continue;
      const s = settlements[i]!;
      const share = s.religionShares[r.id] ?? 0;
      if (share < 0.15) continue;
      const d = dist[i]!;
      if (!Number.isFinite(d)) continue;
      const demand = Math.sqrt(Math.max(100, s.population)) * share * patronBoost * detExp(-d / 950);
      if (demand <= 1e-4) continue;

      let cur = i;
      let steps = 0;
      while (parentNode[cur] !== -1 && steps < sCount) {
        const rIdx = parentRoute[cur]!;
        if (rIdx >= 0) {
          routeFlows[rIdx] = routeFlows[rIdx]! + demand;
        }
        cur = parentNode[cur]!;
        steps++;
      }
    }
  }
}

/**
 * Two-pass pilgrimage routing:
 * 1) Surface pass over Phase 1 routes (`land`/`river`/`sea`, using `surfaceBeforeRail ?? surface`),
 *    updating ONLY unpinned surface routes so surface traffic stays invariant to transportTech toggles.
 * 2) Transit pass (only when rail/airship/teleportation routes exist) over all active routes,
 *    updating ONLY unpinned transit routes.
 */
export function computePilgrimageTraffic(state: WorldState): void {
  const { routes } = state;
  if (routes.length === 0 || state.religions.length === 0) return;

  // Pass 1: Surface routes only
  const surfaceGraph = buildSettlementGraph(state, false);
  const surfaceFlows = new Float64Array(routes.length);
  accumulatePilgrimagePass(state, surfaceGraph, surfaceFlows);

  let maxSurface = 0;
  for (let i = 0; i < routes.length; i++) {
    if (isSurfaceRoute(routes[i]!) && surfaceFlows[i]! > maxSurface) {
      maxSurface = surfaceFlows[i]!;
    }
  }
  const surfaceDenom = maxSurface > 0 ? detLog1p(maxSurface) : 1;
  for (let i = 0; i < routes.length; i++) {
    const r = routes[i]!;
    if (r.pinned || !isSurfaceRoute(r)) continue;
    r.traffic.pilgrimage = maxSurface > 0 ? Number((detLog1p(surfaceFlows[i]!) / surfaceDenom).toFixed(4)) : 0;
  }

  // Pass 2: Transit routes (rail, airship, teleportation) if any exist
  let hasTransit = false;
  for (let i = 0; i < routes.length; i++) {
    if (!isSurfaceRoute(routes[i]!)) {
      hasTransit = true;
      break;
    }
  }
  if (!hasTransit) return;

  const allGraph = buildSettlementGraph(state, true);
  const allFlows = new Float64Array(routes.length);
  accumulatePilgrimagePass(state, allGraph, allFlows);

  let maxAll = 0;
  for (let i = 0; i < routes.length; i++) {
    if (allFlows[i]! > maxAll) maxAll = allFlows[i]!;
  }
  const allDenom = maxAll > 0 ? detLog1p(maxAll) : 1;
  for (let i = 0; i < routes.length; i++) {
    const r = routes[i]!;
    if (r.pinned || isSurfaceRoute(r)) continue;
    r.traffic.pilgrimage = maxAll > 0 ? Number((detLog1p(allFlows[i]!) / allDenom).toFixed(4)) : 0;
  }
}
