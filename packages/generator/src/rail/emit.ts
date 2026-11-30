// One rail route per stretch of track between two stations, smoothed and drawn.
import type { TrafficByClass } from '../economy-trade.js';
import type { LayRules } from '../rail-lay.js';
import type { EmitRailArgs } from './emit-args.js';
import { emitChains } from './emit-chains.js';
import { emitRoutes } from './emit-routes.js';
import { emitTrunks } from './emit-trunks.js';
import type { PlanarRailGraphState } from './graph.js';
import { createRailPlanMemo, type RailPlanMemo } from './plan-memo.js';
import type { Route, Settlement, WorldState } from '@fantasy-maps/core';

/** One rail route per stretch of track between two consecutive stations, smoothed. */
/** Whether polyline `a` properly crosses polyline `b` anywhere but at a shared point (both lon/lat, flat). */
export function crossesTrack(a: Float32Array, b: Float32Array): boolean {
  const na = a.length / 2;
  const nb = b.length / 2;
  if (na < 2 || nb < 2) return false;
  // Lines whose boxes do not meet cannot cross (the same test each pair of their pieces is put to below).
  let aMinX = Infinity;
  let aMaxX = -Infinity;
  let aMinY = Infinity;
  let aMaxY = -Infinity;
  for (let i = 0; i < na; i++) {
    const x = a[2 * i]!;
    const y = a[2 * i + 1]!;
    if (x < aMinX) aMinX = x;
    if (x > aMaxX) aMaxX = x;
    if (y < aMinY) aMinY = y;
    if (y > aMaxY) aMaxY = y;
  }
  let bMinX = Infinity;
  let bMaxX = -Infinity;
  let bMinY = Infinity;
  let bMaxY = -Infinity;
  for (let j = 0; j < nb; j++) {
    const x = b[2 * j]!;
    const y = b[2 * j + 1]!;
    if (x < bMinX) bMinX = x;
    if (x > bMaxX) bMaxX = x;
    if (y < bMinY) bMinY = y;
    if (y > bMaxY) bMaxY = y;
  }
  if (aMaxX < bMinX || bMaxX < aMinX || aMaxY < bMinY || bMaxY < aMinY) return false;
  const cross = (ox: number, oy: number, px: number, py: number, qx: number, qy: number): number => (px - ox) * (qy - oy) - (py - oy) * (qx - ox);
  for (let i = 0; i + 1 < na; i++) {
    const ax0 = a[2 * i]!;
    const ay0 = a[2 * i + 1]!;
    const ax1 = a[2 * i + 2]!;
    const ay1 = a[2 * i + 3]!;
    // A piece clear of the other line's box crosses none of its pieces.
    if (Math.max(ax0, ax1) < bMinX || bMaxX < Math.min(ax0, ax1) || Math.max(ay0, ay1) < bMinY || bMaxY < Math.min(ay0, ay1)) continue;
    for (let j = 0; j + 1 < nb; j++) {
      const bx0 = b[2 * j]!;
      const by0 = b[2 * j + 1]!;
      const bx1 = b[2 * j + 2]!;
      const by1 = b[2 * j + 3]!;
      if (Math.max(ax0, ax1) < Math.min(bx0, bx1) || Math.max(bx0, bx1) < Math.min(ax0, ax1)) continue;
      if (Math.max(ay0, ay1) < Math.min(by0, by1) || Math.max(by0, by1) < Math.min(ay0, ay1)) continue;
      const d1 = cross(ax0, ay0, ax1, ay1, bx0, by0);
      const d2 = cross(ax0, ay0, ax1, ay1, bx1, by1);
      const d3 = cross(bx0, by0, bx1, by1, ax0, ay0);
      const d4 = cross(bx0, by0, bx1, by1, ax1, ay1);
      const eps = 1e-12;
      if (((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))) return true;
    }
  }
  return false;
}

export function emitStationToStationRoutes(
  state: WorldState,
  railGraph: PlanarRailGraphState,
  settlementByCell: ReadonlyMap<number, Settlement>,
  nodeNx: Float64Array,
  nodeNy: Float64Array,
  pinnedEdges: ReadonlySet<number>,
  existingPinnedRailRoutes: ReadonlyArray<Route>,
  startRouteId: number,
  chainTraffic: ReadonlyMap<string, TrafficByClass>,
  busiestTonnes: number,
  layRules: LayRules,
  /** Stations a line crosses across their axis: the way its track to each neighbouring station leaves (they keep their own line). */
  crossingTangent: ReadonlyMap<number, ReadonlyArray<{ far: number; dir: [number, number] }>> = new Map(),
  /** At a junction station, which of the other tracks (by first cell) a track's trains continue on, or null. */
  continuingFirst: (station: number, first: number, others: ReadonlyArray<number>) => number | null = () => null,
  /** The lines' stretches between consecutive stations, as cells (for stretches through junctions in open country). */
  stationStretches: ReadonlyArray<ReadonlyArray<number>> = [],
  memo: RailPlanMemo = createRailPlanMemo(),
): Route[] {
  const args: EmitRailArgs = {
    state, railGraph, settlementByCell, nodeNx, nodeNy, pinnedEdges, existingPinnedRailRoutes, startRouteId, chainTraffic, busiestTonnes,
    layRules, crossingTangent, continuingFirst, stationStretches, memo,
  };
  const chainsPart = emitChains(args);
  const trunksPart = emitTrunks(args, chainsPart);
  const routesPart = emitRoutes(args, chainsPart, trunksPart);
  const { out } = trunksPart;
  return out;
}
