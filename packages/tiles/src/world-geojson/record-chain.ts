import { type BoundaryEdge, type SmoothedChain } from './build-voronoi-topology.js';
import type { ExtractSmoothedRegionGraphArgs } from './extract-smoothed-region-graph-args.js';
import type { Point2D, VoronoiTopology } from './group-rings-into-polygons.js';
import { traceClosedLoopChains, traceOpenChains } from './trace-region-chains.js';
import type { WorldState } from '@fantasy-maps/core';

// Assemble directed half-chains per active region (reg > 0) into closed polygon rings
export interface DirectedHalfChain {
  startVid: number;
  endVid: number;
  pts: ReadonlyArray<Point2D>;
  dirOut: number;
  dirBack: number;
  used: boolean;
}

function collectRegionBoundaryEdges(
  topo: VoronoiTopology,
  cells: WorldState['cells'],
  regionOfCell: (c: number) => number,
): { edges: BoundaryEdge[]; adj: Map<number, number[]> } {
  const { edgeCount, edgeU, edgeV, edgeLeft, edgeRight } = topo;
  const edges: BoundaryEdge[] = [];
  const adj = new Map<number, number[]>();
  const addAdj = (vid: number, eIdx: number): void => {
    const list = adj.get(vid);
    if (list) list.push(eIdx);
    else adj.set(vid, [eIdx]);
  };
  for (let i = 0; i < edgeCount; i++) {
    const cLeft = edgeLeft[i]!;
    const cRight = edgeRight[i]!;
    const regL = cLeft >= 0 ? regionOfCell(cLeft) : 0;
    const regR = cRight >= 0 ? regionOfCell(cRight) : 0;
    if (regL === regR) continue;
    const uMin = edgeU[i]!;
    const uMax = edgeV[i]!;
    const dryL = cLeft >= 0 && cells.elevationMeters[cLeft]! >= 0 && cells.waterbodyId[cLeft] === -1;
    const dryR = cRight >= 0 && cells.elevationMeters[cRight]! >= 0 && cells.waterbodyId[cRight] === -1;
    // Only strictly dry land-to-land edges are terrestrial borders — never lake or ocean shorelines!
    const isSmoothable = dryL && dryR;
    const eIdx = edges.length;
    edges.push({
      uMin,
      uMax,
      cLeft,
      cRight,
      regL,
      regR,
      minReg: regL < regR ? regL : regR,
      maxReg: regL < regR ? regR : regL,
      isSmoothable,
      isLandBorder: isSmoothable,
    });
    addAdj(uMin, eIdx);
    addAdj(uMax, eIdx);
  }
  return { edges, adj };
}

function findJunctionVertices(
  edges: ReadonlyArray<BoundaryEdge>,
  adj: ReadonlyMap<number, number[]>,
  onMapBound: Uint8Array,
): Set<number> {
  const junctionVertices = new Set<number>();
  for (const [vid, inc] of adj.entries()) {
    if (inc.length !== 2) {
      junctionVertices.add(vid);
      continue;
    }
    const e0 = edges[inc[0]!]!;
    const e1 = edges[inc[1]!]!;
    if (
      e0.minReg !== e1.minReg ||
      e0.maxReg !== e1.maxReg ||
      e0.isSmoothable !== e1.isSmoothable ||
      e0.isLandBorder !== e1.isLandBorder ||
      (e0.isSmoothable && onMapBound[vid] === 1)
    ) {
      junctionVertices.add(vid);
    }
  }
  return junctionVertices;
}

function partitionChainsIntoRegionRings(chains: ReadonlyArray<SmoothedChain>): {
  addRegionRing: (reg: number, ring: Array<Point2D>) => void;
  halfChainsByRegion: Map<number, DirectedHalfChain[]>;
  ringsByRegion: Map<number, Array<Array<Point2D>>>;
} {
  const ringsByRegion = new Map<number, Array<Array<Point2D>>>();
  const halfChainsByRegion = new Map<number, DirectedHalfChain[]>();
  const addRegionRing = (reg: number, ring: Array<Point2D>): void => {
    const list = ringsByRegion.get(reg);
    if (list) list.push(ring);
    else ringsByRegion.set(reg, [ring]);
  };
  const addHalfChain = (reg: number, startVid: number, endVid: number, pts: ReadonlyArray<Point2D>): void => {
    if (pts.length < 2) return;
    const p0 = pts[0]!;
    const p1 = pts[1]!;
    const pPrev = pts[pts.length - 2]!;
    const pEnd = pts[pts.length - 1]!;
    const hc: DirectedHalfChain = {
      startVid,
      endVid,
      pts,
      dirOut: Math.atan2(p1[1] - p0[1], p1[0] - p0[0]),
      dirBack: Math.atan2(pPrev[1] - pEnd[1], pPrev[0] - pEnd[0]),
      used: false,
    };
    const list = halfChainsByRegion.get(reg);
    if (list) list.push(hc);
    else halfChainsByRegion.set(reg, [hc]);
  };
  for (const ch of chains) {
    if (ch.isClosedLoop) {
      if (ch.regLeft > 0) addRegionRing(ch.regLeft, ch.pts.map((p): Point2D => [p[0], p[1]]));
      if (ch.regRight > 0) addRegionRing(ch.regRight, ch.pts.slice().reverse().map((p): Point2D => [p[0], p[1]]));
    } else {
      if (ch.regLeft > 0) addHalfChain(ch.regLeft, ch.startVid, ch.endVid, ch.pts);
      if (ch.regRight > 0) addHalfChain(ch.regRight, ch.endVid, ch.startVid, ch.pts.slice().reverse());
    }
  }
  return { addRegionRing, halfChainsByRegion, ringsByRegion };
}

/**
 * Part of `extractSmoothedRegionGraph`: `cells`, `vStride`, `halfEdgeOwner`, `undirectedPairs`, `dispLon`, `dispLat` and what goes with them.
 */
export function extractSmoothedRegionGraphRecordChain(args: ExtractSmoothedRegionGraphArgs) {
  const { layerSeed, regionOfCell, state, topo } = args;
  const { edges, adj } = collectRegionBoundaryEdges(topo, state.cells, regionOfCell);
  const junctionVertices = findJunctionVertices(edges, adj, topo.onMapBound);
  const visitedEdge = new Uint8Array(edges.length);
  const chains: SmoothedChain[] = [];
  traceOpenChains(state, topo, layerSeed, edges, adj, junctionVertices, visitedEdge, chains);
  traceClosedLoopChains(state, topo, layerSeed, edges, adj, visitedEdge, chains);
  const { addRegionRing, halfChainsByRegion, ringsByRegion } = partitionChainsIntoRegionRings(chains);
  const TWO_PI = Math.PI * 2;
  return { TWO_PI, addRegionRing, chains, halfChainsByRegion, ringsByRegion };
}

export type ExtractSmoothedRegionGraphRecordChain = ReturnType<typeof extractSmoothedRegionGraphRecordChain>;
