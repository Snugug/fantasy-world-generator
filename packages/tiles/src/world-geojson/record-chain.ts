import { type BoundaryEdge, smoothCanonicalInteriorChain, type SmoothedChain } from './build-voronoi-topology.js';
import type { ExtractSmoothedRegionGraphArgs } from './extract-smoothed-region-graph-args.js';
import type { Point2D } from './group-rings-into-polygons.js';

// Assemble directed half-chains per active region (reg > 0) into closed polygon rings
export interface DirectedHalfChain {
  startVid: number;
  endVid: number;
  pts: ReadonlyArray<Point2D>;
  dirOut: number;
  dirBack: number;
  used: boolean;
}
/**
 * Part of `extractSmoothedRegionGraph`: `cells`, `vStride`, `halfEdgeOwner`, `undirectedPairs`, `dispLon`, `dispLat` and what goes with them.
 */
export function extractSmoothedRegionGraphRecordChain(args: ExtractSmoothedRegionGraphArgs) {
  const { layerSeed, regionOfCell, state, topo } = args;
  const { cells } = state;
  const { vStride, halfEdgeOwner, undirectedPairs, dispLon, dispLat, onMapBound } = topo;
  const edges: BoundaryEdge[] = [];
  const adj = new Map<number, number[]>();
  const addAdj = (vid: number, eIdx: number): void => {
    const list = adj.get(vid);
    if (list) list.push(eIdx);
    else adj.set(vid, [eIdx]);
  };
  for (let i = 0; i < undirectedPairs.length; i++) {
    const [uMin, uMax] = undirectedPairs[i]!;
    const cLeft = halfEdgeOwner.get(uMin * vStride + uMax) ?? -1;
    const cRight = halfEdgeOwner.get(uMax * vStride + uMin) ?? -1;
    const regL = cLeft >= 0 ? regionOfCell(cLeft) : 0;
    const regR = cRight >= 0 ? regionOfCell(cRight) : 0;
    if (regL === regR) continue;

    const dryL = cLeft >= 0 && cells.elevationMeters[cLeft]! >= 0 && cells.waterbodyId[cLeft] === -1;
    const dryR =
      cRight >= 0 && cells.elevationMeters[cRight]! >= 0 && cells.waterbodyId[cRight] === -1;
    const isSmoothable = dryL && dryR;
    const isLandBorder =
      cLeft >= 0 &&
      cRight >= 0 &&
      cells.elevationMeters[cLeft]! >= 0 &&
      cells.elevationMeters[cRight]! >= 0;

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
      isLandBorder,
    });
    addAdj(uMin, eIdx);
    addAdj(uMax, eIdx);
  }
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
  const visitedEdge = new Uint8Array(edges.length);
  const chains: SmoothedChain[] = [];
  const recordChain = (
    rawVids: number[],
    rawEdges: BoundaryEdge[],
    isClosedLoop: boolean,
  ): void => {
    const e0 = rawEdges[0]!;
    const v0 = rawVids[0]!;
    const v1 = rawVids[1]!;
    const forwardFirst = v0 === e0.uMin && v1 === e0.uMax;
    const regLeft = forwardFirst ? e0.regL : e0.regR;
    const regRight = forwardFirst ? e0.regR : e0.regL;
    const { isSmoothable, isLandBorder } = e0;

    let pts: Array<Point2D>;
    if (!isSmoothable) {
      pts = rawVids.map((v): Point2D => [dispLon[v]!, dispLat[v]!]);
    } else if (isClosedLoop) {
      // Canonicalize closed loop start & direction for 100% determinism
      const openLen = rawVids.length - 1;
      let minPos = 0;
      for (let i = 1; i < openLen; i++) {
        if (rawVids[i]! < rawVids[minPos]!) minPos = i;
      }
      const nextVid = rawVids[(minPos + 1) % openLen]!;
      const prevVid = rawVids[(minPos - 1 + openLen) % openLen]!;
      const needRev = nextVid > prevVid;

      const cVids: number[] = [];
      const cEdges: BoundaryEdge[] = [];
      if (!needRev) {
        for (let i = 0; i < openLen; i++) {
          cVids.push(rawVids[(minPos + i) % openLen]!);
          cEdges.push(rawEdges[(minPos + i) % openLen]!);
        }
      } else {
        for (let i = 0; i < openLen; i++) {
          const idx = (minPos - i + openLen) % openLen;
          cVids.push(rawVids[idx]!);
          cEdges.push(rawEdges[(idx - 1 + openLen) % openLen]!);
        }
      }
      cVids.push(cVids[0]!);

      const smoothed = smoothCanonicalInteriorChain(state, topo, cVids, cEdges, true, layerSeed);
      if (needRev) smoothed.reverse();
      pts = smoothed;
    } else {
      const endVid = rawVids[rawVids.length - 1]!;
      const needRev =
        v0 > endVid ||
        (v0 === endVid && rawVids.length >= 3 && rawVids[1]! > rawVids[rawVids.length - 2]!);

      const cVids = needRev ? rawVids.slice().reverse() : rawVids;
      const cEdges = needRev ? rawEdges.slice().reverse() : rawEdges;
      const smoothed = smoothCanonicalInteriorChain(state, topo, cVids, cEdges, false, layerSeed);
      if (needRev) smoothed.reverse();
      pts = smoothed;
    }

    chains.push({
      startVid: rawVids[0]!,
      endVid: rawVids[rawVids.length - 1]!,
      regLeft,
      regRight,
      isSmoothable,
      isLandBorder,
      isClosedLoop,
      pts,
    });
  };
  const sortedJunctions = Array.from(junctionVertices).sort((a, b) => a - b);
  for (const startV of sortedJunctions) {
    const inc = adj.get(startV);
    if (!inc) continue;
    for (const firstEdgeIdx of inc) {
      if (visitedEdge[firstEdgeIdx]) continue;
      visitedEdge[firstEdgeIdx] = 1;

      const eFirst = edges[firstEdgeIdx]!;
      let curV = eFirst.uMin === startV ? eFirst.uMax : eFirst.uMin;
      const chainVids = [startV, curV];
      const chainEdges = [eFirst];

      while (!junctionVertices.has(curV)) {
        const curInc = adj.get(curV)!;
        const nextEdgeIdx = visitedEdge[curInc[0]!] ? curInc[1] : curInc[0];
        if (nextEdgeIdx === undefined || visitedEdge[nextEdgeIdx]) break;
        visitedEdge[nextEdgeIdx] = 1;
        const eNext = edges[nextEdgeIdx]!;
        curV = eNext.uMin === curV ? eNext.uMax : eNext.uMin;
        chainVids.push(curV);
        chainEdges.push(eNext);
      }

      recordChain(chainVids, chainEdges, false);
    }
  }
  // Remaining unvisited edges form pure degree-2 closed loops
  for (let eIdx = 0; eIdx < edges.length; eIdx++) {
    if (visitedEdge[eIdx]) continue;
    visitedEdge[eIdx] = 1;

    const eFirst = edges[eIdx]!;
    const startV = eFirst.uMin;
    let curV = eFirst.uMax;
    const chainVids = [startV, curV];
    const chainEdges = [eFirst];

    while (curV !== startV) {
      const curInc = adj.get(curV);
      if (!curInc) break;
      let nextEdgeIdx: number | undefined;
      for (const cand of curInc) {
        if (!visitedEdge[cand]) {
          nextEdgeIdx = cand;
          break;
        }
      }
      if (nextEdgeIdx === undefined) break;
      visitedEdge[nextEdgeIdx] = 1;
      const eNext = edges[nextEdgeIdx]!;
      curV = eNext.uMin === curV ? eNext.uMax : eNext.uMin;
      chainVids.push(curV);
      chainEdges.push(eNext);
    }

    if (curV === startV && chainVids.length >= 4) {
      recordChain(chainVids, chainEdges, true);
    }
  }
  const ringsByRegion = new Map<number, Array<Array<Point2D>>>();
  const halfChainsByRegion = new Map<number, DirectedHalfChain[]>();
  const addRegionRing = (reg: number, ring: Array<Point2D>): void => {
    const list = ringsByRegion.get(reg);
    if (list) list.push(ring);
    else ringsByRegion.set(reg, [ring]);
  };
  const addHalfChain = (
    reg: number,
    startVid: number,
    endVid: number,
    pts: ReadonlyArray<Point2D>,
  ): void => {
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
      if (ch.regLeft > 0) {
        addRegionRing(
          ch.regLeft,
          ch.pts.map((p): Point2D => [p[0], p[1]]),
        );
      }
      if (ch.regRight > 0) {
        addRegionRing(
          ch.regRight,
          ch.pts
            .slice()
            .reverse()
            .map((p): Point2D => [p[0], p[1]]),
        );
      }
    } else {
      if (ch.regLeft > 0) {
        addHalfChain(ch.regLeft, ch.startVid, ch.endVid, ch.pts);
      }
      if (ch.regRight > 0) {
        addHalfChain(ch.regRight, ch.endVid, ch.startVid, ch.pts.slice().reverse());
      }
    }
  }
  const TWO_PI = Math.PI * 2;
  return { TWO_PI, addRegionRing, chains, halfChainsByRegion, ringsByRegion };
}

export type ExtractSmoothedRegionGraphRecordChain = ReturnType<typeof extractSmoothedRegionGraphRecordChain>;
