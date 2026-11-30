import type { Route, Settlement, TransportTechParams, WorldState } from '@fantasy-maps/core';

/** The arguments of `generateEngineeredRailRoutes`, as its parts take them. */
export interface GenerateRailArgs {
  state: WorldState;
  orderedSettlements: ReadonlyArray<Settlement>;
  riverThreshold: number;
  startRouteId: number;
  existingPinnedRailRoutes: ReadonlyArray<Route>;
  waterPortIds: ReadonlySet<number>;
  baseRoutes: ReadonlyArray<Route>;
  tech: TransportTechParams;
  simulatePostRailBase?: (base: ReadonlyArray<Route>, rail: ReadonlyArray<Route>) => Route[];
}
