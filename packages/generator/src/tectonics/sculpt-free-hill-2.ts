import { smoothstep } from './build-warp-grid.js';
import type { TectonicTopologySculptFreeHillArgs } from './tectonic-topology-sculpt-free-hill-args.js';

/** Part of `tectonicTopologySculptFreeHill`: `gen`, `bfsChange`, `bfsStamp`, `cellU`, `cellV`, `cellX` and what goes with them. */
export function tectonicTopologySculptFreeHillSculptFreeHill(given: TectonicTopologySculptFreeHillArgs) {
  const { args, findNearestCellPart, sculptTectonicRidgePart } = given;
  const { gen } = args;
  const {
    R, bfsChange, bfsStamp, cellU, cellV, cellX, cellY, detailNoise, findNearestCell, hopScale, mesh, n, nextBfsId, noise, plates, rng,
  } = findNearestCellPart;
  const { continentsStraitBlock } = sculptTectonicRidgePart;
  // Grow EACH continent SEQUENTIALLY in wide open ocean using strictly subcritical FMG
  // Voronoi-BFS growth + SOFT-MAX lobe union (`hi + lo * blend`). Accounting for the 6-neighbor
  // BFS max-bias (~1.09x), `dragFactor ~ 0.90` keeps every continent crisp and naturally sized
  // (~13-17% each for 2 continents, ~9-12% each for 3 continents) separated by vast, sweeping,
  // irregular open oceans — ZERO Voronoi slicing, ZERO straight channels, ZERO moat rings!
  const contPlates = plates.filter((p) => p.crustKind === 'continental');
  const isThree = contPlates.length >= 3;
  const coreBlobPower = Math.pow(isThree ? 0.935 : 0.950, hopScale);
  const lobeBlobPower = Math.pow(isThree ? 0.923 : 0.938, hopScale);
  const capeBlobPower = Math.pow(isThree ? 0.910 : 0.924, hopScale);
  const dragBase = isThree ? 0.885 : 0.908;
  const maxShieldFree = 50.0;
  // Save baseline ocean floor so merging continents uses `Math.max(gen.h[c], oceanBase[c] + b)`
  // — NEVER summing two underwater continental shelves into an accidental land bridge!
  const oceanBase = Float32Array.from(gen.h);
  const sculptFreeHill = (
    target: Float32Array,
    startCell: number,
    peakH: number,
    basePow: number,
    prevLandDist: Float32Array | null,
    contIdx: number,
    maxCap = maxShieldFree,
  ): void => {
    if (prevLandDist && prevLandDist[startCell]! < 0.125) return;
    const sx = cellX[startCell]!;
    const sy = cellY[startCell]!;
    if (contIdx >= 0) {
      for (let oi = 0; oi < contPlates.length; oi++) {
        if (oi === contIdx) continue;
        const op = contPlates[oi]!;
        if (Math.hypot(sx - op.cx, sy - op.cy) < (isThree ? 0.28 : 0.34)) return;
      }
    }
    const id = nextBfsId();
    bfsStamp[startCell] = id;
    bfsChange[startCell] = peakH;
    const queue: number[] = [startCell];
    const touched: number[] = [startCell];
    let head = 0;

    while (head < queue.length) {
      const q = queue[head++]!;
      const curChange = bfsChange[q]!;
      if (curChange <= 0.9) continue;
      const s = mesh.cellNeighborOffsets[q]!;
      const e = mesh.cellNeighborOffsets[q + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (bfsStamp[nb] === id) continue;
        bfsStamp[nb] = id;
        // Resolution-invariant FMG Voronoi-BFS decay (`^hopScale` on BOTH drag AND jitter so
        // 8,000-cell and 32,000-cell worlds have identical physical continent sizes!).
        const stepMul = Math.pow(dragBase * (0.87 + rng.next() * 0.26), hopScale);
        let val = Math.pow(curChange, basePow) * stepMul;
        const x = cellX[nb]!;
        const y = cellY[nb]!;
        // Keep EVERY continent (including Continent 0!) from invading another continent's basin!
        if (contIdx >= 0) {
          let minOtherCenter = Infinity;
          for (let oi = 0; oi < contPlates.length; oi++) {
            if (oi === contIdx) continue;
            const op = contPlates[oi]!;
            const dc = Math.hypot(x - op.cx, y - op.cy);
            if (dc < minOtherCenter) minOtherCenter = dc;
          }
          const basinGuard = (isThree ? 0.34 : 0.42) + 0.065 * noise.fbm(x * 2.1 - contIdx * 4.3, y * 2.1 + contIdx * 5.7, 2);
          if (minOtherCenter < basinGuard) {
            if (minOtherCenter < (isThree ? 0.24 : 0.30)) continue;
            val *= smoothstep(isThree ? 0.24 : 0.30, basinGuard, minOtherCenter);
          }
        }
        if (prevLandDist) {
          const dPrev = prevLandDist[nb]!;
          if (dPrev < 0.105) continue;
          // Wildly FBM-warped ocean clearance (0.11..0.29) measured from earlier continents'
          // outer shelf (`h >= 16.5`) so any approaching peninsula tapers organically into open
          // sea well before `applyCoastalDetail` could ever bridge two shores — ZERO straight lines!
          const clearDist =
            0.205 +
            0.090 * noise.fbm(x * 1.9 + contIdx * 7.1 + 1.9, y * 1.9 - contIdx * 5.3 - 2.4, 3) +
            0.028 * detailNoise.fbm(x * 5.0 - contIdx * 4.7, y * 5.0 + contIdx * 6.1, 2);
          if (dPrev < clearDist) {
            val *= smoothstep(0.105, clearDist, dPrev);
          }
        }
        bfsChange[nb] = val;
        if (val > 0.85) {
          touched.push(nb);
          queue.push(nb);
        }
      }
    }

    for (let i = 0; i < touched.length; i++) {
      const c = touched[i]!;
      const delta = bfsChange[c]!;
      const cur = target[c]!;
      const hi = Math.max(cur, delta);
      const lo = Math.min(cur, delta);
      const blend = lo > 8 ? 0.16 : 0.03;
      target[c] = Math.min(maxCap, hi + lo * blend);
    }
  };
  const prevLandDist: { now: Float32Array | null } = { now: null };
  const perContLandDists: Float32Array[] = [];
  return {
    R, capeBlobPower, cellU, cellV, cellX, cellY, contPlates, continentsStraitBlock, coreBlobPower, detailNoise, findNearestCell, gen,
    hopScale, isThree, lobeBlobPower, mesh, n, noise, oceanBase, perContLandDists, prevLandDist, rng, sculptFreeHill,
  };
}

export type TectonicTopologySculptFreeHillSculptFreeHill = ReturnType<typeof tectonicTopologySculptFreeHillSculptFreeHill>;
