// `nearestSettlementOverNetwork`, `orphanPieces`, `emitLandRoutes`.
import { haversineMeters } from '../det-geo.js';
import type { TrafficByClass } from '../economy-trade.js';
import type { LandNetwork, RoadSurface } from '../land-network.js';
import { MinHeap } from '../min-heap.js';
import type { RoadEconomyResult } from '../road-economy.js';
import { getRouteSpatialCache, halfEdgeIndex, roadEdgeKey, smoothSingleRoadChainCoords } from '../road-graph.js';
import {
  assembleRoadCoords,
  buildRoadChains,
  busiestLaneTonnes,
  LAND_MILITARY_PLACEHOLDER,
  LAND_PILGRIMAGE_PLACEHOLDER,
  type Piece,
  scaleTraffic,
} from './road-components.js';
import type { Route, Settlement, WorldState } from '@fantasy-maps/core';

/** Nearest settlement over the road graph from `start` (by edge length, ties by id), skipping `exclude`. */
function nearestSettlementOverNetwork(
  net: LandNetwork,
  settlementIdAtCell: ReadonlyMap<number, number>,
  start: number,
  exclude: number,
): number | undefined {
  const dist = new Map<number, number>([[start, 0]]);
  const heap = new MinHeap();
  heap.push(start, 0);
  let best: { id: number; d: number } | undefined;
  while (heap.size > 0) {
    const { id: cell, key } = heap.pop()!;
    if (key > dist.get(cell)!) continue;
    if (best && key > best.d) break;
    const sid = settlementIdAtCell.get(cell);
    if (sid !== undefined && sid !== exclude && (!best || key < best.d || sid < best.id)) {
      best = { id: sid, d: key };
      continue;
    }
    for (const { to, dist: w } of net.roadGraph.nodeNeighborDists.get(cell) ?? []) {
      const d = key + w;
      if (d < (dist.get(to) ?? Infinity)) {
        dist.set(to, d);
        heap.push(to, d);
      }
    }
  }
  return best?.id;
}

/**
 * Network edges that belong to no link and are not pinned (trail left behind when an upgrade line
 * rerouted a link), cut into chains at settlements, junctions and surface changes. Each chain is
 * attributed to the nearest settlement over the network from each end (the far end excluding the
 * near end's settlement); see the body for the unreachable cases.
 */
function orphanPieces(
  net: LandNetwork,
  owned: ReadonlySet<string>,
  settlementIdAtCell: ReadonlyMap<number, number>,
  surfaceOf: (key: string) => RoadSurface,
  nearestOtherSettlement: (id: number) => number | undefined,
): Piece[] {
  const orphanAdj = new Map<number, number[]>();
  for (const key of [...net.roadGraph.edges].sort()) {
    if (owned.has(key) || net.pinnedEdges.has(key)) continue;
    const [u, v] = key.split(':').map(Number) as [number, number];
    (orphanAdj.get(u) ?? orphanAdj.set(u, []).get(u)!).push(v);
    (orphanAdj.get(v) ?? orphanAdj.set(v, []).get(v)!).push(u);
  }
  if (orphanAdj.size === 0) return [];
  for (const list of orphanAdj.values()) list.sort((a, b) => a - b);

  const isBreak = (c: number): boolean => {
    const nbs = orphanAdj.get(c)!;
    if (nbs.length !== 2 || settlementIdAtCell.has(c)) return true;
    if ((net.roadGraph.nodeNeighbors.get(c)?.size ?? 0) !== 2) return true;
    return surfaceOf(roadEdgeKey(c, nbs[0]!)) !== surfaceOf(roadEdgeKey(c, nbs[1]!));
  };

  const visited = new Set<string>();
  const chains: number[][] = [];
  const walk = (start: number, first: number): void => {
    const cells = [start, first];
    visited.add(roadEdgeKey(start, first));
    let prev = start;
    let curr = first;
    while (!isBreak(curr)) {
      const next = orphanAdj.get(curr)!.find((n) => n !== prev && !visited.has(roadEdgeKey(curr, n)));
      if (next === undefined) break;
      visited.add(roadEdgeKey(curr, next));
      cells.push(next);
      prev = curr;
      curr = next;
    }
    chains.push(cells);
  };
  const cellsSorted = [...orphanAdj.keys()].sort((a, b) => a - b);
  for (const c of cellsSorted) {
    if (!isBreak(c)) continue;
    for (const nb of orphanAdj.get(c)!) if (!visited.has(roadEdgeKey(c, nb))) walk(c, nb);
  }
  // Closed loops with no break cell.
  for (const c of cellsSorted) {
    for (const nb of orphanAdj.get(c)!) if (!visited.has(roadEdgeKey(c, nb))) walk(c, nb);
  }

  const pieces: Piece[] = [];
  for (const cells of chains) {
    const from = nearestSettlementOverNetwork(net, settlementIdAtCell, cells[0]!, -1);
    // A chain whose network component holds no settlement is unreachable from every settlement and
    // is not emitted. (Abandoned trail always shares a component with the link that left it, so
    // this does not happen in practice.)
    if (from === undefined) continue;
    // The far end goes to the nearest other settlement over the network; if `from` is the only one
    // it can reach, to the nearest other settlement by distance. Never a route from a settlement to
    // itself: with no other settlement in the world the chain is not emitted.
    const to =
      nearestSettlementOverNetwork(net, settlementIdAtCell, cells[cells.length - 1]!, from) ??
      nearestOtherSettlement(from);
    if (to === undefined || to === from) continue;
    pieces.push({ cells, surface: surfaceOf(roadEdgeKey(cells[0]!, cells[1]!)), fromSettlementId: from, toSettlementId: to });
  }
  return pieces;
}

/**
 * One Route per maximal single-surface run between consecutive settlements on a link (§6.8). A mesh
 * edge shared by several links is emitted once, by the lowest link id; pinned edges are not
 * emitted. Network edges on no link (trail abandoned by an upgrade) are emitted too. Geometry comes
 * from the shared-chain smoothing. traffic.trade / .administrative are the route's length-weighted
 * market + goods and state tonnage, log-scaled against `busiestTonnes`: the largest total tonnage
 * (market + goods + state) of any emitted land route or any water lane, which is returned so the
 * water lanes use the same scale (`applyWaterLaneTraffic`). `lengthMeters` is left for the caller.
 */
export function emitLandRoutes(
  state: WorldState,
  result: RoadEconomyResult,
  nextRouteId: number,
): { routes: Route[]; busiestTonnes: number } {
  const { net } = result;
  const settlementByCell = new Map<number, Settlement>();
  const settlementIdAtCell = new Map<number, number>();
  for (const s of state.settlements) {
    if (!settlementByCell.has(s.cellId)) settlementByCell.set(s.cellId, s);
    const prev = settlementIdAtCell.get(s.cellId);
    if (prev === undefined || s.id < prev) settlementIdAtCell.set(s.cellId, s.id);
  }
  const surfaceOf = (key: string): RoadSurface => net.surfaceOfEdge.get(key) ?? 'trail';

  const links = [...net.links].sort((a, b) => a.id - b.id);
  const ownerOf = new Map<string, number>();
  for (const link of links) {
    for (let k = 0; k < link.cells.length - 1; k++) {
      const key = roadEdgeKey(link.cells[k]!, link.cells[k + 1]!);
      if (!net.pinnedEdges.has(key) && !ownerOf.has(key)) ownerOf.set(key, link.id);
    }
  }

  const pieces: Piece[] = [];
  for (const link of links) {
    const { cells } = link;
    const n = cells.length;
    const settlementAt = (k: number): number | undefined =>
      k === 0 ? link.fromSettlementId : k === n - 1 ? link.toSettlementId : settlementIdAtCell.get(cells[k]!);
    const prevSettlement: number[] = new Array(n);
    const nextSettlement: number[] = new Array(n);
    for (let k = 0; k < n; k++) prevSettlement[k] = settlementAt(k) ?? prevSettlement[k - 1]!;
    for (let k = n - 1; k >= 0; k--) nextSettlement[k] = settlementAt(k) ?? nextSettlement[k + 1]!;

    let start = -1;
    let surface: RoadSurface = 'trail';
    const flush = (end: number): void => {
      if (start < 0) return;
      pieces.push({
        cells: cells.slice(start, end + 1),
        surface,
        fromSettlementId: prevSettlement[start]!,
        toSettlementId: nextSettlement[end]!,
      });
      start = -1;
    };
    for (let k = 0; k < n - 1; k++) {
      if (k > 0 && settlementAt(k) !== undefined) flush(k);
      const key = roadEdgeKey(cells[k]!, cells[k + 1]!);
      if (ownerOf.get(key) !== link.id) {
        flush(k);
        continue;
      }
      const s = surfaceOf(key);
      if (start >= 0 && s !== surface) flush(k);
      if (start < 0) {
        start = k;
        surface = s;
      }
    }
    flush(n - 1);
  }
  const byId = new Map(state.settlements.map((s) => [s.id, s]));
  const nearestOtherSettlement = (id: number): number | undefined => {
    const a = byId.get(id);
    if (!a) return undefined;
    let best: { id: number; d: number } | undefined;
    for (const b of state.settlements) {
      if (b.id === id) continue;
      const d = haversineMeters(a.lon, a.lat, b.lon, b.lat, state.meta.planetRadiusMeters);
      if (!best || d < best.d || (d === best.d && b.id < best.id)) best = { id: b.id, d };
    }
    return best?.id;
  };
  pieces.push(...orphanPieces(net, new Set(ownerOf.keys()), settlementIdAtCell, surfaceOf, nearestOtherSettlement));

  // Geometry: chains break wherever the emitted route changes, so every piece is whole chains.
  const classOfEdge = (key: string): string =>
    `${net.pinnedEdges.has(key) ? 'p' : (ownerOf.get(key) ?? 'o')}:${surfaceOf(key)}`;
  const chainByEdge = buildRoadChains(state, net, settlementByCell, classOfEdge);

  // Traffic: length-weighted mean tonnage per class over each piece's edges.
  const halfEdgeMeters = getRouteSpatialCache(state).halfEdgeDistMeters;
  const tonnage: TrafficByClass[] = pieces.map(({ cells }) => {
    let meters = 0;
    const acc: TrafficByClass = { market: 0, goods: 0, state: 0 };
    for (let k = 0; k < cells.length - 1; k++) {
      const len = halfEdgeMeters[halfEdgeIndex(state, cells[k]!, cells[k + 1]!)]!;
      const t = result.edgeTraffic.get(roadEdgeKey(cells[k]!, cells[k + 1]!));
      meters += len;
      if (!t) continue;
      acc.market += t.market * len;
      acc.goods += t.goods * len;
      acc.state += t.state * len;
    }
    if (meters > 0) {
      acc.market /= meters;
      acc.goods /= meters;
      acc.state /= meters;
    }
    return acc;
  });
  let maxTonnes = busiestLaneTonnes(result);
  for (const t of tonnage) maxTonnes = Math.max(maxTonnes, t.market + t.goods + t.state);

  const routes = pieces.map((piece, i): Route => {
    const t = tonnage[i]!;
    const coords =
      assembleRoadCoords(state, chainByEdge, settlementByCell, piece.cells) ??
      Float32Array.from(smoothSingleRoadChainCoords(state, piece.cells, settlementByCell).flat());
    return {
      id: nextRouteId + i,
      medium: 'land',
      surface: piece.surface,
      cellPath: Uint32Array.from(piece.cells),
      coordinates: coords,
      fromSettlementId: piece.fromSettlementId,
      toSettlementId: piece.toSettlementId,
      traffic: {
        trade: scaleTraffic(t.market + t.goods, maxTonnes),
        administrative: scaleTraffic(t.state, maxTonnes),
        pilgrimage: LAND_PILGRIMAGE_PLACEHOLDER,
        military: LAND_MILITARY_PLACEHOLDER,
      },
      pinned: false,
    };
  });
  return { routes, busiestTonnes: maxTonnes };
}
