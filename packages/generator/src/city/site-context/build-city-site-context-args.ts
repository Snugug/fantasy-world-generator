import type { Settlement, WorldState } from '@fantasy-maps/core';

/** The arguments of `buildCitySiteContext`, as its parts take them. */
export interface BuildCitySiteContextArgs {
  state: WorldState;
  settlement: Settlement;
}
