import type { VoronoiTopology } from './group-rings-into-polygons.js';
import type { WorldState } from '@fantasy-maps/core';

/** The arguments of `extractSmoothedRegionGraph`, as its parts take them. */
export interface ExtractSmoothedRegionGraphArgs {
  state: WorldState;
  topo: VoronoiTopology;
  regionOfCell: (cellId: number) => number;
  layerSeed: number;
}
