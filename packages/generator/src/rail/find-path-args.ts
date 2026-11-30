import type { PlanarRailGraphState } from './graph.js';
import type { RailSearchOptions } from './search-types.js';
import type { HalfEdgeMetrics } from './step-ground.js';
import type { WorldState } from '@fantasy-maps/core';

/** The arguments of `findEngineeredRailPath`, as its parts take them. */
export interface FindPathArgs {
  state: WorldState;
  heMetrics: HalfEdgeMetrics;
  startCell: number;
  goalCell: number;
  railState: PlanarRailGraphState;
  settlementCells: Set<number>;
  opts: RailSearchOptions;
  relaxedTurnPass: boolean;
}
