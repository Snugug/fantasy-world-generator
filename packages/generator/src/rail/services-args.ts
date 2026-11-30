import type { Route, WorldState } from '@fantasy-maps/core';

/** The arguments of `deriveRailServices`, as its parts take them. */
export interface RailServicesArgs {
  state: WorldState;
  railRoutes: readonly Route[];
  /** Stations that are ports (the planner's water ports: a service may end at a port). */
  ports: ReadonlySet<number>;
}
