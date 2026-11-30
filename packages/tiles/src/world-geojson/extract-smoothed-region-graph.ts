// `extractSmoothedRegionGraph`.
import type { SmoothedChain } from './build-voronoi-topology.js';
import type { ExtractSmoothedRegionGraphArgs } from './extract-smoothed-region-graph-args.js';
import type { Point2D, VoronoiTopology } from './group-rings-into-polygons.js';
import { extractSmoothedRegionGraphPolygonsByRegion } from './polygons-by-region.js';
import { extractSmoothedRegionGraphRecordChain } from './record-chain.js';
import type { WorldState } from '@fantasy-maps/core';

export function extractSmoothedRegionGraph(
  state: WorldState,
  topo: VoronoiTopology,
  regionOfCell: (cellId: number) => number,
  layerSeed: number,
): {
  polygonsByRegion: Map<number, Array<Array<Array<Point2D>>>>;
  chains: SmoothedChain[];
} {
  const args: ExtractSmoothedRegionGraphArgs = { state, topo, regionOfCell, layerSeed };
  const recordChainPart = extractSmoothedRegionGraphRecordChain(args);
  const polygonsByRegionPart = extractSmoothedRegionGraphPolygonsByRegion(recordChainPart);
  const { polygonsByRegion } = polygonsByRegionPart;
  const { chains } = recordChainPart;
  return { polygonsByRegion, chains };
}
