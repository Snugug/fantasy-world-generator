import type { TrafficByClass } from '../economy-trade.js';
import type { LayRules } from '../rail-lay.js';
import type { PlanarRailGraphState } from './graph.js';
import type { RailPlanMemo } from './plan-memo.js';
import type { Route, Settlement, WorldState } from '@fantasy-maps/core';

/** The arguments of `emitStationToStationRoutes`, as its parts take them. */
export interface EmitRailArgs {
  state: WorldState;
  railGraph: PlanarRailGraphState;
  settlementByCell: ReadonlyMap<number, Settlement>;
  nodeNx: Float64Array;
  nodeNy: Float64Array;
  pinnedEdges: ReadonlySet<number>;
  existingPinnedRailRoutes: ReadonlyArray<Route>;
  startRouteId: number;
  chainTraffic: ReadonlyMap<string, TrafficByClass>;
  busiestTonnes: number;
  layRules: LayRules;
  /** Stations a line crosses across their axis: the way its track to each neighbouring station leaves (they keep their own line). */
  crossingTangent: ReadonlyMap<number, ReadonlyArray<{ far: number; dir: [number, number] }>>;
  /** At a junction station, which of the other tracks (by first cell) a track's trains continue on, or null. */
  continuingFirst: (station: number, first: number, others: ReadonlyArray<number>) => number | null;
  /** The lines' stretches between consecutive stations, as cells (for stretches through junctions in open country). */
  stationStretches: ReadonlyArray<ReadonlyArray<number>>;
  memo: RailPlanMemo;
}
