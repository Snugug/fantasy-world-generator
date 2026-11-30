import { clamp } from './build-warp-grid.js';
import type { TectonicTopologyFindNearestCell } from './find-nearest-cell.js';
import type { GenerateTectonicTopologyArgs } from './generate-tectonic-topology-args.js';

/** Part of `generateTectonicTopology`: `sculptTectonicRidge`, `continentsStraitBlock`. */
export function tectonicTopologySculptTectonicRidge(
  args: GenerateTectonicTopologyArgs, findNearestCellPart: TectonicTopologyFindNearestCell,
) {
  const { gen } = args;
  const { bfsChange, bfsStamp, cellX, cellY, detailNoise, linePower, mesh, nextBfsId, rng } = findNearestCellPart;
  /**
   * Authentic FMG `expandRidgeAlongSpine`: sculpts a sharp, branching alpine mountain range with
   * natural passes, lateral spur ridges, and exponential `linePower` foothills along a tectonic spine!
   */
  const sculptTectonicRidge = (
    spine: readonly number[],
    peakBase: number,
    ridgeSalt: number,
    preferLand: boolean,
    volcSettingCode: number,
    volcScoreOut: Float32Array,
    volcSettingOut: Uint8Array,
  ): void => {
    if (spine.length < 3) return;
    const id = nextBfsId();
    const passPosA = rng.range(0.26, 0.46);
    const passPosB = rng.range(0.56, 0.78);

    const queue: number[] = [];
    const touched: number[] = [];

    for (let i = 0; i < spine.length; i++) {
      const c = spine[i]!;
      if (bfsStamp[c] === id) continue;
      const u = i / Math.max(1, spine.length - 1);
      const endTaper = Math.sin(Math.PI * clamp(u, 0.06, 0.94));
      const passDipA = 1 - 0.44 * Math.exp(-((u - passPosA) ** 2) / 0.0028);
      const passDipB = 1 - 0.40 * Math.exp(-((u - passPosB) ** 2) / 0.0028);
      const ridgeMod =
        0.78 +
        0.44 * detailNoise.ridge(cellX[c]! * 10.5 + ridgeSalt * 3.1, cellY[c]! * 10.5 - ridgeSalt * 2.3, 3);
      const prominence = (0.62 + 0.38 * endTaper) * passDipA * passDipB * ridgeMod;

      bfsStamp[c] = id;
      bfsChange[c] = peakBase * prominence;
      queue.push(c);
      touched.push(c);

      if (volcSettingCode > 0 && gen.h[c]! >= 19.5) {
        const vs = clamp(prominence * 0.85, 0.25, 1.0);
        if (vs > volcScoreOut[c]!) {
          volcScoreOut[c] = vs;
          volcSettingOut[c] = volcSettingCode;
        }
      }

      // Sprout natural branching lateral spur ridges (FMG signature!)
      if (i % 5 === 0 && i > 1 && i < spine.length - 2) {
        let spurCur = c;
        for (let step = 0; step < 2; step++) {
          const s = mesh.cellNeighborOffsets[spurCur]!;
          const e = mesh.cellNeighborOffsets[spurCur + 1]!;
          if (e <= s) break;
          const nb = mesh.cellNeighborIds[rng.int(s, e - 1)]!;
          if (bfsStamp[nb] === id) break;
          if (preferLand && gen.h[nb]! < 19.0) break;
          bfsStamp[nb] = id;
          bfsChange[nb] = bfsChange[spurCur]! * (0.70 + rng.next() * 0.16);
          queue.push(nb);
          touched.push(nb);
          spurCur = nb;
        }
      }
    }

    let head = 0;
    while (head < queue.length) {
      const q = queue[head++]!;
      const curVal = bfsChange[q]!;
      if (curVal <= 1.8) continue;
      const s = mesh.cellNeighborOffsets[q]!;
      const e = mesh.cellNeighborOffsets[q + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (bfsStamp[nb] === id) continue;
        const nextVal = Math.pow(curVal, linePower) * (0.87 + rng.next() * 0.26);
        if (nextVal > 1.6) {
          bfsStamp[nb] = id;
          bfsChange[nb] = nextVal;
          touched.push(nb);
          queue.push(nb);
        }
      }
    }

    for (let i = 0; i < touched.length; i++) {
      const c = touched[i]!;
      const boost = bfsChange[c]!;
      if (boost <= 0) continue;
      const factor = preferLand ? (gen.h[c]! >= 19.5 ? 1.0 : 0.08) : 1.0;
      gen.h[c] = Math.min(97, gen.h[c]! + boost * factor);
    }
  };
  // --- 4A. Sculpt solid, broad FMG continental crusts inside each continental plate ---
  const continentsStraitBlock: { now: Uint8Array | null } = { now: null };
  return { continentsStraitBlock, sculptTectonicRidge };
}

export type TectonicTopologySculptTectonicRidge = ReturnType<typeof tectonicTopologySculptTectonicRidge>;
