import { smoothstep } from './build-warp-grid.js';
import type { TectonicTopologyFindNearestCell } from './find-nearest-cell.js';
import type { GenerateTectonicTopologyArgs } from './generate-tectonic-topology-args.js';

/** Part of `generateTectonicTopology`: `sculptPlateHill`, `sculptPit`, `walkSpine`. */
export function tectonicTopologySculptPlateHill(args: GenerateTectonicTopologyArgs, findNearestCellPart: TectonicTopologyFindNearestCell) {
  const { gen } = args;
  const {
    bfsChange, bfsStamp, blobPower, cellU, cellV, cellX, cellY, detailNoise, divergentPairs, linePower, mesh, n, nextBfsId, noise, pairKey,
    plateIdArr, plates, riftClearField, rng, shelfBlobPower, tpl,
  } = findNearestCellPart;
  /**
   * Plate-constrained FMG Voronoi-BFS Hill: builds solid continental shields & asymmetric shelves
   * while halting cleanly at active divergent ocean rifts so continents never merge into a Pangea.
   */
  const sculptPlateHill = (
    startCell: number,
    peakH: number,
    ownerPlateId: number,
    riftBlockDist: number,
    basePow: number = blobPower,
    sharpPeak: boolean = false,
  ): void => {
    const id = nextBfsId();
    bfsStamp[startCell] = id;
    bfsChange[startCell] = peakH;
    const saltX = (id & 63) * 1.37;
    const saltY = (id & 63) * 1.13;

    const queue: number[] = [startCell];
    const touched: number[] = [startCell];
    let head = 0;

    while (head < queue.length) {
      const q = queue[head++]!;
      const curChange = bfsChange[q]!;
      const s = mesh.cellNeighborOffsets[q]!;
      const e = mesh.cellNeighborOffsets[q + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (bfsStamp[nb] === id) continue;
        bfsStamp[nb] = id;

        const fbmBias =
          1 + 0.038 * detailNoise.fbm(cellX[nb]! * 4.5 + saltX, cellY[nb]! * 4.5 - saltY, 3);
        let stepPow = basePow;
        let damp = 1.0;

        // Keep divergent continents separated on non-`continents` regimes (shattered, fractious);
        // `continents` grows each landmass independently in open ocean with ZERO eraser lines!
        if (riftBlockDist > 0 && tpl !== 'continents' && tpl !== 'continent') {
          const dRift = riftClearField.dist[nb]!;
          if (dRift < riftBlockDist) {
            const tR = smoothstep(riftBlockDist * 0.25, riftBlockDist, dRift);
            damp *= 0.28 + 0.72 * tR;
            if (dRift < riftBlockDist * 0.48) damp *= 0.30;
          }
        }

        const nbPlateId = plateIdArr[nb]!;
        if (ownerPlateId > 0 && nbPlateId !== ownerPlateId) {
          if (divergentPairs.has(pairKey(ownerPlateId, nbPlateId))) {
            if (tpl !== 'continents' && tpl !== 'continent') {
              damp *= 0.22;
            }
          } else if (plates[nbPlateId - 1]!.crustKind === 'oceanic') {
            stepPow = Math.min(basePow, tpl === 'pangea' ? linePower : shelfBlobPower);
          }
        }

        // Gentle organic oval margin damping ONLY near the outermost frame rim on `continents`
        // (because right-sized continental hills naturally taper into open ocean well inside the frame,
        // this only curves stray capes without flattening edges or bending continents into arcs!).
        if (tpl === 'continents' || tpl === 'continent') {
          const dxE = (cellU[nb]! - 0.5) * 2;
          const dyE = (cellV[nb]! - 0.5) * 2;
          const ellipDist = 1 - Math.hypot(dxE, dyE);
          const edgeWarp =
            0.14 * noise.fbm(cellX[nb]! * 2.3 + 1.5, cellY[nb]! * 2.3 - 2.4, 3) +
            0.045 * detailNoise.fbm(cellX[nb]! * 6.0 - 3.1, cellY[nb]! * 6.0 + 4.2, 2);
          const effClear = ellipDist * 0.5 + edgeWarp;
          if (effClear < 0.095) {
            damp *= 0.20 + 0.80 * smoothstep(-0.02, 0.095, effClear);
          }
        } else if (tpl === 'pangea') {
          const dxE = (cellU[nb]! - 0.5) * 2;
          const dyE = (cellV[nb]! - 0.5) * 2;
          const ellipDist = 1 - Math.hypot(dxE, dyE);
          const edgeWarp =
            0.11 * noise.fbm(cellX[nb]! * 2.4 + 2.1, cellY[nb]! * 2.4 - 1.7, 3) +
            0.035 * detailNoise.fbm(cellX[nb]! * 6.2 - 2.9, cellY[nb]! * 6.2 + 3.8, 2);
          const effClear = ellipDist * 0.5 + edgeWarp;
          if (effClear < 0.145) {
            damp *= 0.16 + 0.84 * smoothstep(0.015, 0.145, effClear);
          }
        }

        const val = Math.pow(curChange, stepPow) * (0.9 + rng.next() * 0.2) * fbmBias * damp;
        bfsChange[nb] = val;
        touched.push(nb);
        if (val > 1.0) queue.push(nb);
      }
    }

    for (let i = 0; i < touched.length; i++) {
      const c = touched[i]!;
      const delta = bfsChange[c]!;
      if (delta <= 0) continue;
      const cur = gen.h[c]!;
      if (sharpPeak) {
        gen.h[c] = Math.min(96, cur + delta);
      } else {
        // Gentle continental shield dome ceiling (h <= 47): overlapping core hills build a solid,
        // confident interior (lowlands + rolling uplands) that tapers naturally into varied shelves!
        const maxShield = tpl === 'pangea' ? 42.0 : tpl === 'old-world' ? 49.0 : 47.0;
        const headroom = Math.max(0, (maxShield - cur) / maxShield);
        const effDelta = cur < 24 ? delta : delta * (0.34 + 0.66 * headroom);
        gen.h[c] = Math.min(maxShield, cur + effDelta * (cur < 23 ? 1.0 : Math.max(0.14, headroom * 1.22)));
      }
    }
  };
  /**
   * FMG Voronoi-BFS Pit: carves organic coastal embayments, bays, and oceanic basins WITHOUT
   * punching artificial lagoon holes in the center of a continent!
   */
  const sculptPit = (startCell: number, depthH: number, pitPow: number = blobPower): void => {
    const id = nextBfsId();
    bfsStamp[startCell] = id;
    bfsChange[startCell] = depthH;
    const saltX = (id & 63) * 1.19;
    const saltY = (id & 63) * 1.43;

    const queue: number[] = [startCell];
    const touched: number[] = [startCell];
    let head = 0;

    while (head < queue.length) {
      const q = queue[head++]!;
      const curChange = bfsChange[q]!;
      const s = mesh.cellNeighborOffsets[q]!;
      const e = mesh.cellNeighborOffsets[q + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (bfsStamp[nb] === id) continue;
        bfsStamp[nb] = id;
        const fbmBias =
          1 + 0.04 * detailNoise.fbm(cellX[nb]! * 5.0 - saltX, cellY[nb]! * 5.0 + saltY, 3);
        const val = Math.pow(curChange, pitPow) * (0.9 + rng.next() * 0.2) * fbmBias;
        bfsChange[nb] = val;
        touched.push(nb);
        if (val > 1.0) queue.push(nb);
      }
    }

    for (let i = 0; i < touched.length; i++) {
      const c = touched[i]!;
      gen.h[c] = Math.max(1.5, gen.h[c]! - bfsChange[c]!);
    }
  };
  /**
   * Walks an organic jittered cell path between two cells, preferring a target zone / land.
   */
  const walkSpine = (
    fromCell: number,
    toCell: number,
    used: Set<number>,
    preferLand: boolean,
    bandMask?: Uint8Array,
  ): number[] => {
    const seg: number[] = [];
    let cur = fromCell;
    const tx = cellX[toCell]!;
    const ty = cellY[toCell]!;
    let guard = 0;
    const maxSteps = Math.ceil(Math.sqrt(n) * 3.0);

    while (cur !== toCell && guard++ < maxSteps) {
      seg.push(cur);
      used.add(cur);
      const curDist = Math.hypot(tx - cellX[cur]!, ty - cellY[cur]!);
      if (curDist < 0.015) break;

      const s = mesh.cellNeighborOffsets[cur]!;
      const e = mesh.cellNeighborOffsets[cur + 1]!;
      let bestNb = -1;
      let bestScore = Infinity;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (used.has(nb) && nb !== toCell) continue;
        const d = Math.hypot(tx - cellX[nb]!, ty - cellY[nb]!);
        const progressPenalty = d > curDist * 0.98 ? 0.032 : 0;
        const waterPenalty = preferLand && gen.h[nb]! < 19.5 ? 0.07 : 0;
        const offBandPenalty = bandMask && bandMask[nb] === 0 ? 0.045 : 0;
        const jitter = (rng.next() - 0.5) * 0.026;
        const score = d * 0.85 + progressPenalty + waterPenalty + offBandPenalty + jitter;
        if (score < bestScore) {
          bestScore = score;
          bestNb = nb;
        }
      }
      if (bestNb < 0) break;
      cur = bestNb;
    }
    seg.push(toCell);
    used.add(toCell);
    return seg;
  };
  return { sculptPit, sculptPlateHill, walkSpine };
}

export type TectonicTopologySculptPlateHill = ReturnType<typeof tectonicTopologySculptPlateHill>;
