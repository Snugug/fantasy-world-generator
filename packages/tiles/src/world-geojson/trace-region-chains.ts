import { type BoundaryEdge, smoothCanonicalInteriorChain, type SmoothedChain } from './build-voronoi-topology.js';
import type { Point2D, VoronoiTopology } from './group-rings-into-polygons.js';
import type { WorldState } from '@fantasy-maps/core';

function smoothClosedLoopChain(
  state: WorldState,
  topo: VoronoiTopology,
  layerSeed: number,
  rawVids: number[],
  rawEdges: BoundaryEdge[],
): Array<Point2D> {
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
  return smoothed;
}

function buildSmoothedChain(
  state: WorldState,
  topo: VoronoiTopology,
  layerSeed: number,
  rawVids: number[],
  rawEdges: BoundaryEdge[],
  isClosedLoop: boolean,
): SmoothedChain {
  const { dispLon, dispLat } = topo;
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
    pts = smoothClosedLoopChain(state, topo, layerSeed, rawVids, rawEdges);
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

  return {
    startVid: rawVids[0]!,
    endVid: rawVids[rawVids.length - 1]!,
    regLeft,
    regRight,
    isSmoothable,
    isLandBorder,
    isClosedLoop,
    pts,
  };
}

export function traceOpenChains(
  state: WorldState,
  topo: VoronoiTopology,
  layerSeed: number,
  edges: ReadonlyArray<BoundaryEdge>,
  adj: ReadonlyMap<number, number[]>,
  junctionVertices: ReadonlySet<number>,
  visitedEdge: Uint8Array,
  chains: SmoothedChain[],
): void {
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

      chains.push(buildSmoothedChain(state, topo, layerSeed, chainVids, chainEdges, false));
    }
  }
}

export function traceClosedLoopChains(
  state: WorldState,
  topo: VoronoiTopology,
  layerSeed: number,
  edges: ReadonlyArray<BoundaryEdge>,
  adj: ReadonlyMap<number, number[]>,
  visitedEdge: Uint8Array,
  chains: SmoothedChain[],
): void {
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
      chains.push(buildSmoothedChain(state, topo, layerSeed, chainVids, chainEdges, true));
    }
  }
}
