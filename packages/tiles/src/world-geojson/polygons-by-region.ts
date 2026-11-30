import { groupRingsIntoPolygons, type Point2D } from './group-rings-into-polygons.js';
import type { DirectedHalfChain, ExtractSmoothedRegionGraphRecordChain } from './record-chain.js';

/** Part of `extractSmoothedRegionGraph`: `polygonsByRegion`. */
export function extractSmoothedRegionGraphPolygonsByRegion(recordChainPart: ExtractSmoothedRegionGraphRecordChain) {
  const { TWO_PI, addRegionRing, halfChainsByRegion, ringsByRegion } = recordChainPart;
  for (const [reg, hcList] of halfChainsByRegion.entries()) {
    const outByVertex = new Map<number, DirectedHalfChain[]>();
    for (const hc of hcList) {
      const bucket = outByVertex.get(hc.startVid);
      if (bucket) bucket.push(hc);
      else outByVertex.set(hc.startVid, [hc]);
    }

    for (const startHc of hcList) {
      if (startHc.used) continue;
      startHc.used = true;

      const ringPts: Array<Point2D> = startHc.pts.map((p): Point2D => [p[0], p[1]]);
      let curHc = startHc;
      let guard = 0;

      while (curHc.endVid !== startHc.startVid && guard++ <= hcList.length + 2) {
        const candidates = outByVertex.get(curHc.endVid);
        if (!candidates) break;

        let bestCand: DirectedHalfChain | undefined;
        let bestTurn = Infinity;
        for (const cand of candidates) {
          if (cand.used) continue;
          let cwTurn = (curHc.dirBack - cand.dirOut) % TWO_PI;
          if (cwTurn <= 1e-9) cwTurn += TWO_PI;
          if (cwTurn < bestTurn) {
            bestTurn = cwTurn;
            bestCand = cand;
          }
        }

        if (!bestCand) break;
        bestCand.used = true;
        for (let k = 1; k < bestCand.pts.length; k++) {
          const p = bestCand.pts[k]!;
          ringPts.push([p[0], p[1]]);
        }
        curHc = bestCand;
      }

      if (curHc.endVid === startHc.startVid && ringPts.length >= 4) {
        ringPts[ringPts.length - 1] = [ringPts[0]![0], ringPts[0]![1]];
        addRegionRing(reg, ringPts);
      }
    }
  }
  const polygonsByRegion = new Map<number, Array<Array<Array<Point2D>>>>();
  for (const [reg, rings] of ringsByRegion.entries()) {
    const grouped = groupRingsIntoPolygons(rings);
    if (grouped.length > 0) {
      polygonsByRegion.set(reg, grouped);
    }
  }
  return { polygonsByRegion };
}

export type ExtractSmoothedRegionGraphPolygonsByRegion = ReturnType<typeof extractSmoothedRegionGraphPolygonsByRegion>;
