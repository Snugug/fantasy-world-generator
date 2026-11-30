import type { WorldState } from '@fantasy-maps/core';

/** The arguments of `generateRoutes`, as its parts take them. */
export interface GenerateRoutesArgs {
  state: WorldState;
  opts: { transport?: boolean };
}
