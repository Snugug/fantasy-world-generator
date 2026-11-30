import { insetConvexPoly, polygonStats } from '../cadastral-fields.js';
import type { PeriUrbanBeltClipVoronoiCell } from './clip-voronoi-cell.js';
import type { PeriUrbanBeltPopulateOrchardCanopies } from './populate-orchard-canopies.js';
import type { PeriUrbanBeltPushCanopy } from './push-canopy.js';
import type { PeriUrbanBeltSettlement } from './settlement.js';

/** Part of `buildPeriUrbanBelt`: `clusterAPolys`, `clusterBPolys`. */
export function periUrbanBeltClusterAPolys(
  settlementPart: PeriUrbanBeltSettlement, pushCanopyPart: PeriUrbanBeltPushCanopy,
  populateOrchardCanopiesPart: PeriUrbanBeltPopulateOrchardCanopies, clipVoronoiCellPart: PeriUrbanBeltClipVoronoiCell,
) {
  const { scaleBand } = settlementPart;
  const { angDiff, orchardOk, orchardSectorA, orchardSectorB } = pushCanopyPart;
  const { rawPolysAbut } = populateOrchardCanopiesPart;
  const { clippedCells, extractiveCellIdx, industrialCellRoles } = clipVoronoiCellPart;
  // 5B-2. Connected-component orchard/vineyard clustering:
  // Grow each orchard/vineyard from ONE seed cell strictly across abutting polygons on the SAME side
  // of every road, river, and rail so an orchard NEVER jumps across a highway or river!
  if (orchardOk && clippedCells.length > 0) {
    const growOrchardCluster = (label: 'A' | 'B', anchorAng: number, maxCells: number): void => {
      let bestSeed = -1;
      let bestScore = -Infinity;
      for (let i = 0; i < clippedCells.length; i++) {
        const c = clippedCells[i]!;
        if (
          i === extractiveCellIdx.now ||
          industrialCellRoles.has(i) ||
          c.squeezedBetweenRails ||
          c.orchardCluster !== null ||
          c.seed.ringFrac >= 0.60 ||
          c.stats.area < 3200
        ) {
          continue;
        }
        const ad = angDiff(c.ang, anchorAng);
        if (ad > 0.75) continue;
        const score = (0.75 - ad) * 3 + (1 - c.seed.ringFrac) * 0.8 + Math.min(1, c.stats.area / 14_000);
        if (score > bestScore) {
          bestScore = score;
          bestSeed = i;
        }
      }
      if (bestSeed < 0) return;

      const queue: number[] = [bestSeed];
      clippedCells[bestSeed]!.orchardCluster = label;
      let count = 1;
      while (queue.length > 0 && count < maxCells) {
        const curIdx = queue.shift()!;
        const cur = clippedCells[curIdx]!;
        // Find directly abutting neighbors not separated by any road, river, or rail
        const candidates: Array<{ idx: number; score: number }> = [];
        for (let j = 0; j < clippedCells.length; j++) {
          const nb = clippedCells[j]!;
          if (
            j === extractiveCellIdx.now ||
            industrialCellRoles.has(j) ||
            nb.squeezedBetweenRails ||
            nb.orchardCluster !== null ||
            nb.seed.ringFrac >= 0.68 ||
            nb.stats.area < 2200 ||
            angDiff(nb.ang, anchorAng) > 0.62
          ) {
            continue;
          }
          if (
            rawPolysAbut(
              cur.rawClipped,
              nb.rawClipped,
              cur.stats.cx,
              cur.stats.cy,
              nb.stats.cx,
              nb.stats.cy,
            )
          ) {
            candidates.push({ idx: j, score: -angDiff(nb.ang, anchorAng) - nb.seed.ringFrac * 0.5 });
          }
        }
        candidates.sort((a, b) => b.score - a.score);
        for (let k = 0; k < candidates.length && count < maxCells; k++) {
          const idx = candidates[k]!.idx;
          clippedCells[idx]!.orchardCluster = label;
          queue.push(idx);
          count++;
        }
      }
    };

    growOrchardCluster('A', orchardSectorA, scaleBand === 'metropolis' ? 6 : 5);
    growOrchardCluster('B', orchardSectorB, 4);

    // Re-inset contiguous orchard/vineyard cells with a seamless 0.35 m seam (no dividing windbreaks!)
    for (let i = 0; i < clippedCells.length; i++) {
      const c = clippedCells[i]!;
      if (!c.orchardCluster) continue;
      const seamless = insetConvexPoly(c.rawClipped, 0.35);
      if (seamless.length >= 3) {
        c.poly = seamless;
        c.stats = polygonStats(seamless);
      }
    }
  }
  // Collect final contiguous orchard/vineyard polygons per cluster for exterior-only fencing
  const clusterAPolys = clippedCells.filter((c) => c.orchardCluster === 'A').map((c) => c.poly);
  const clusterBPolys = clippedCells.filter((c) => c.orchardCluster === 'B').map((c) => c.poly);
  return { clusterAPolys, clusterBPolys };
}

export type PeriUrbanBeltClusterAPolys = ReturnType<typeof periUrbanBeltClusterAPolys>;
