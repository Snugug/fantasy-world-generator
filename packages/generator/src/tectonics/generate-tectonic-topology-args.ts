import type { TectonicHeightmapTarget } from './extract-tectonic-boundaries.js';
import type { WorldMeta, WorldState } from '@fantasy-maps/core';

/** The arguments of `generateTectonicTopology`, as its parts take them. */
export interface GenerateTectonicTopologyArgs {
  state: WorldState;
  gen: TectonicHeightmapTarget;
  meta: WorldMeta;
}
