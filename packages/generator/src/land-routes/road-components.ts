// `economyByState`, `getRoadEconomy`, `recordRoadEconomy`, `scaleTraffic`, `laneKey`, `busiestLaneTonnes` and what goes with them.
import { detLog1p } from '../det-math.js';
import type { LandNetwork, RoadSurface } from '../land-network.js';
import type { RoadEconomyResult } from '../road-economy.js';
import { roadEdgeKey, segmentStaysDryLand, smoothSingleRoadChainCoords } from '../road-graph.js';
import type { Point2D } from '../spline.js';
import type { Route, Settlement, WorldState } from '@fantasy-maps/core';

/** Placeholder land traffic the ontology overwrites (design §6.8). */
export const LAND_PILGRIMAGE_PLACEHOLDER = 0.25;

export const LAND_MILITARY_PLACEHOLDER = 0.18;

// ---------------------------------------------------------------------------
// Road economy store
// ---------------------------------------------------------------------------

const economyByState = new WeakMap<WorldState, RoadEconomyResult>();

/** The road economy of the last `generateRoutes` on this state object (tests and diagnostics only). */
export function getRoadEconomy(state: WorldState): RoadEconomyResult | undefined {
  return economyByState.get(state);
}

/** Restores `result` for `getRoadEconomy(state)` on a world read back from the test world cache. */
export function restoreRoadEconomy(state: WorldState, result: RoadEconomyResult): void {
  economyByState.set(state, result);
}

/**
 * Stores the result for `getRoadEconomy` and writes population, prosperity, production, demand,
 * surplusDeficit and tradeThroughput onto every unpinned settlement.
 */
export function recordRoadEconomy(state: WorldState, result: RoadEconomyResult): void {
  economyByState.set(state, result);
  for (const s of state.settlements) {
    if (s.pinned) continue;
    const goods = result.goods.get(s.id);
    s.population = Math.round(result.population.get(s.id) ?? s.population);
    s.economy.prosperity = result.prosperity.get(s.id) ?? s.economy.prosperity;
    s.economy.production = { ...(goods?.production ?? {}) };
    s.economy.demand = { ...(goods?.demand ?? {}) };
    s.economy.surplusDeficit = { ...(goods?.surplusDeficit ?? {}) };
    s.economy.tradeThroughput = result.throughput.get(s.id) ?? 0;
  }
}

// ---------------------------------------------------------------------------
// Traffic scale
// ---------------------------------------------------------------------------

/** log1p(tonnes) / log1p(maxTonnes), clamped to 0..1; 0 when maxTonnes is 0. */
export function scaleTraffic(tonnes: number, maxTonnes: number): number {
  if (!(maxTonnes > 0)) return 0;
  const v = detLog1p(Math.max(0, tonnes)) / detLog1p(maxTonnes);
  return Math.min(1, Math.max(0, v));
}

const laneKey = (mode: 'sea' | 'river', a: number, b: number): string =>
  `${mode}:${Math.min(a, b)}-${Math.max(a, b)}`;

/** Total tonnage (market + goods + state) of the busiest water lane. */
export function busiestLaneTonnes(result: RoadEconomyResult): number {
  let max = 0;
  for (const t of result.laneTraffic.values()) max = Math.max(max, t.market + t.goods + t.state);
  return max;
}

/**
 * Sets `traffic.trade` (market + goods) and `traffic.administrative` (state) on unpinned sea and
 * river routes from their lane's tonnage, log-scaled against `busiestTonnes`: the total tonnage of
 * the world's busiest route of either kind, as `emitLandRoutes` returns it.
 */
export function applyWaterLaneTraffic(routes: readonly Route[], result: RoadEconomyResult, busiestTonnes: number): void {
  for (const r of routes) {
    if (r.pinned || (r.medium !== 'sea' && r.medium !== 'river')) continue;
    const t = result.laneTraffic.get(laneKey(r.medium, r.fromSettlementId, r.toSettlementId));
    r.traffic.trade = scaleTraffic(t ? t.market + t.goods : 0, busiestTonnes);
    r.traffic.administrative = scaleTraffic(t ? t.state : 0, busiestTonnes);
  }
}

// ---------------------------------------------------------------------------
// Road components
// ---------------------------------------------------------------------------

/**
 * Settlement id → component id over land routes of unpaved-road or better. Consecutive cells of
 * every such route are joined; a settlement is present iff its cell lies on one, and the component
 * id is the smallest settlement id in its set. Reads only routes and settlements.
 */
export function roadComponents(
  state: WorldState,
  routes: readonly Route[] = state.routes,
): Map<number, number> {
  const parent = new Map<number, number>();
  const find = (c: number): number => {
    let r = c;
    while (parent.get(r)! !== r) r = parent.get(r)!;
    while (parent.get(c)! !== r) {
      const next = parent.get(c)!;
      parent.set(c, r);
      c = next;
    }
    return r;
  };
  for (const r of routes) {
    if (r.medium !== 'land' || (r.surface !== 'unpaved-road' && r.surface !== 'paved-road')) continue;
    for (const c of r.cellPath) if (!parent.has(c)) parent.set(c, c);
    for (let k = 0; k < r.cellPath.length - 1; k++) {
      const a = find(r.cellPath[k]!);
      const b = find(r.cellPath[k + 1]!);
      if (a !== b) parent.set(Math.max(a, b), Math.min(a, b));
    }
  }
  const out = new Map<number, number>();
  const labelOfRoot = new Map<number, number>();
  for (const s of [...state.settlements].sort((a, b) => a.id - b.id)) {
    if (!parent.has(s.cellId)) continue;
    const root = find(s.cellId);
    let label = labelOfRoot.get(root);
    if (label === undefined) {
      label = s.id;
      labelOfRoot.set(root, label);
    }
    out.set(s.id, label);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Shared-chain geometry
// ---------------------------------------------------------------------------

export interface RoadChain {
  u: number;
  v: number;
  cells: number[];
  pts: Point2D[];
}

/**
 * Decomposes the road graph into chains between topological nodes (degree ≠ 2, settlement cells,
 * and cells where `classOfEdge` changes) and smooths each chain once, so every route over a chain
 * shares its geometry exactly.
 */
export function buildRoadChains(
  state: WorldState,
  net: LandNetwork,
  settlementByCell: ReadonlyMap<number, Settlement>,
  classOfEdge: (key: string) => string,
): Map<string, RoadChain> {
  const { roadGraph } = net;
  const topoNodes = new Set<number>();
  for (const [cell, nbs] of roadGraph.nodeNeighbors.entries()) {
    if (nbs.size !== 2 || settlementByCell.has(cell)) {
      topoNodes.add(cell);
      continue;
    }
    const [a, b] = [...nbs] as [number, number];
    if (classOfEdge(roadEdgeKey(cell, a)) !== classOfEdge(roadEdgeKey(cell, b))) topoNodes.add(cell);
  }

  const chainByEdge = new Map<string, RoadChain>();
  const visited = new Set<string>();
  for (const startNode of [...topoNodes].sort((a, b) => a - b)) {
    const nbs = [...(roadGraph.nodeNeighbors.get(startNode) ?? [])].sort((a, b) => a - b);
    for (const firstStep of nbs) {
      const fk = roadEdgeKey(startNode, firstStep);
      if (visited.has(fk)) continue;
      visited.add(fk);
      const chainCells = [startNode, firstStep];
      let prev = startNode;
      let curr = firstStep;
      while (!topoNodes.has(curr)) {
        const cnbs = roadGraph.nodeNeighbors.get(curr);
        if (!cnbs) break;
        let next = -1;
        for (const cand of cnbs) {
          if (cand !== prev && !visited.has(roadEdgeKey(curr, cand))) {
            next = cand;
            break;
          }
        }
        if (next === -1) break;
        visited.add(roadEdgeKey(curr, next));
        chainCells.push(next);
        prev = curr;
        curr = next;
      }
      const chain: RoadChain = {
        u: startNode,
        v: chainCells[chainCells.length - 1]!,
        cells: chainCells,
        pts: smoothSingleRoadChainCoords(state, chainCells, settlementByCell),
      };
      for (let i = 0; i < chainCells.length - 1; i++) {
        chainByEdge.set(roadEdgeKey(chainCells[i]!, chainCells[i + 1]!), chain);
      }
    }
  }
  return chainByEdge;
}

/** Joins the smoothed chains along `subCells`, chamfering sharp joins on dry land; null if not chain-aligned. */
export function assembleRoadCoords(
  state: WorldState,
  chainByEdge: ReadonlyMap<string, RoadChain>,
  settlementByCell: ReadonlyMap<number, Settlement>,
  subCells: ReadonlyArray<number>,
): Float32Array | null {
  const acc: Point2D[] = [];
  let idx = 0;
  while (idx < subCells.length - 1) {
    const ch = chainByEdge.get(roadEdgeKey(subCells[idx]!, subCells[idx + 1]!));
    if (!ch) return null;
    const forward = ch.u === subCells[idx]!;
    const cCells = forward ? ch.cells : [...ch.cells].reverse();
    const cPts = forward ? ch.pts : [...ch.pts].reverse();
    const steps = cCells.length - 1;
    if (idx + steps >= subCells.length) return null;
    for (let k = 1; k <= steps; k++) {
      if (subCells[idx + k] !== cCells[k]) return null;
    }
    if (acc.length === 0) {
      acc.push(...cPts);
    } else {
      // Smoothly chamfer the single crossroads join vertex on dry land if sharp, keeping trunk bit-exact
      const pPrev = acc[acc.length - 2]!;
      const pJoin = acc[acc.length - 1]!;
      const pNext = cPts[1]!;
      const cJoin = subCells[idx]!;
      const q1: Point2D = [
        Math.fround(pPrev[0] * 0.35 + pJoin[0] * 0.65),
        Math.fround(pPrev[1] * 0.35 + pJoin[1] * 0.65),
      ];
      const q2: Point2D = [
        Math.fround(pJoin[0] * 0.65 + pNext[0] * 0.35),
        Math.fround(pJoin[1] * 0.65 + pNext[1] * 0.35),
      ];
      if (
        !settlementByCell.has(cJoin) &&
        segmentStaysDryLand(state, pPrev, q1, cJoin) &&
        segmentStaysDryLand(state, q1, q2, cJoin) &&
        segmentStaysDryLand(state, q2, pNext, cJoin)
      ) {
        acc[acc.length - 1] = q1;
        acc.push(q2, ...cPts.slice(1));
      } else {
        acc.push(...cPts.slice(1));
      }
    }
    idx += steps;
  }
  const flat = new Float32Array(acc.length * 2);
  for (let i = 0; i < acc.length; i++) {
    flat[i * 2] = acc[i]![0];
    flat[i * 2 + 1] = acc[i]![1];
  }
  return flat;
}

// ---------------------------------------------------------------------------
// Emitting land routes
// ---------------------------------------------------------------------------

export interface Piece {
  cells: number[];
  surface: RoadSurface;
  fromSettlementId: number;
  toSettlementId: number;
}
