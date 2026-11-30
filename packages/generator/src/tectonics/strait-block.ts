import { clamp, smoothstep } from './build-warp-grid.js';
import { propagateBoundaryField } from './extract-tectonic-boundaries.js';
import type { TectonicTopologySculptFreeHillSculptFreeHill } from './sculpt-free-hill-2.js';

/** Part of `tectonicTopologySculptFreeHill`: `straitBlock`, `shelfCells`, `islandCount`, `compactIslandPow`. */
export function tectonicTopologySculptFreeHillStraitBlock(sculptFreeHillPart: TectonicTopologySculptFreeHillSculptFreeHill) {
  const {
    R, capeBlobPower, cellU, cellV, cellX, cellY, contPlates, continentsStraitBlock, coreBlobPower, detailNoise, findNearestCell, gen,
    hopScale, isThree, lobeBlobPower, mesh, n, noise, oceanBase, perContLandDists, prevLandDist, rng, sculptFreeHill,
  } = sculptFreeHillPart;
  for (let contIdx = 0; contIdx < contPlates.length; contIdx++) {
    const plate = contPlates[contIdx]!;
    const buf = new Float32Array(n);
    const coreCell = findNearestCell(plate.cx, plate.cy);
    const coreX = cellX[coreCell]!;
    const coreY = cellY[coreCell]!;

    // Pick a candidate offset cell that naturally steers toward open sea (away from ALL other continents)
    const pickOpenCell = (dx: number, dy: number, minX: number, maxX: number, minY: number, maxY: number): number => {
      const baseAng = Math.atan2(dy, dx);
      const rad = Math.hypot(dx, dy);
      const clearanceAt = (cell: number): number => {
        const cx = cellX[cell]!;
        const cy = cellY[cell]!;
        let minD = prevLandDist.now ? prevLandDist.now[cell]! : Infinity;
        for (let oi = 0; oi < contPlates.length; oi++) {
          if (oi === contIdx) continue;
          const op = contPlates[oi]!;
          const dc = Math.hypot(cx - op.cx, cy - op.cy) - (isThree ? 0.16 : 0.20);
          if (dc < minD) minD = dc;
        }
        return minD;
      };
      let bestCell = findNearestCell(clamp(coreX + dx, minX, maxX), clamp(coreY + dy, minY, maxY));
      let bestD = clearanceAt(bestCell);
      if (bestD >= 0.28) return bestCell;
      for (const rot of [0.55, -0.55, 1.1, -1.1, 1.8, -1.8, 2.5, -2.5]) {
        const rx = clamp(coreX + Math.cos(baseAng + rot) * rad, minX, maxX);
        const ry = clamp(coreY + Math.sin(baseAng + rot) * rad, minY, maxY);
        const cand = findNearestCell(rx, ry);
        const d = clearanceAt(cand);
        if (d > bestD) {
          bestD = d;
          bestCell = cand;
        }
      }
      return bestCell;
    };

    // 1. Asymmetric bent continental spine (head block + offset waist + tapering tail block)
    //    instead of a single round potato blob!
    const scale = isThree ? rng.range(0.78, 0.88) : rng.range(0.95, 1.05);
    const axisAngle = rng.range(0, Math.PI);
    const axX = Math.cos(axisAngle);
    const axY = Math.sin(axisAngle);
    const pxX = -axY;
    const pxY = axX;
    const bendSign = rng.next() < 0.5 ? 1 : -1;

    // Primary continental heart slightly offset along the spine
    const headCell = pickOpenCell(
      axX * rng.range(0.03, 0.08) * scale + pxX * bendSign * rng.range(0.01, 0.05) * scale,
      axY * rng.range(0.03, 0.08) * scale + pxY * bendSign * rng.range(0.01, 0.05) * scale,
      0.13 * R,
      0.87 * R,
      0.15,
      0.85,
    );
    sculptFreeHill(buf, headCell, isThree ? rng.range(43, 49) : rng.range(46, 52), coreBlobPower, prevLandDist.now, contIdx);

    // 2. Curved tectonic sub-blocks (broad northern/western shoulder + bent waist + tapering tail)
    const lobeTargets: Array<{ dx: number; dy: number; peak: [number, number]; pow: number }> = [
      {
        dx: axX * rng.range(0.11, 0.19) * scale - pxX * bendSign * rng.range(0.02, 0.07) * scale,
        dy: axY * rng.range(0.11, 0.19) * scale - pxY * bendSign * rng.range(0.02, 0.07) * scale,
        peak: isThree ? [38, 45] : [41, 48],
        pow: lobeBlobPower,
      },
      {
        dx: axX * rng.range(0.01, 0.08) * scale + pxX * bendSign * rng.range(0.09, 0.16) * scale,
        dy: axY * rng.range(0.01, 0.08) * scale + pxY * bendSign * rng.range(0.09, 0.16) * scale,
        peak: isThree ? [35, 42] : [38, 45],
        pow: lobeBlobPower,
      },
      {
        dx: -axX * rng.range(0.11, 0.20) * scale + pxX * bendSign * rng.range(0.03, 0.09) * scale,
        dy: -axY * rng.range(0.11, 0.20) * scale + pxY * bendSign * rng.range(0.03, 0.09) * scale,
        peak: isThree ? [35, 42] : [38, 45],
        pow: lobeBlobPower,
      },
      {
        dx: -axX * rng.range(0.16, 0.25) * scale - pxX * bendSign * rng.range(0.02, 0.08) * scale,
        dy: -axY * rng.range(0.16, 0.25) * scale - pxY * bendSign * rng.range(0.02, 0.08) * scale,
        peak: isThree ? [29, 37] : [33, 41],
        pow: capeBlobPower,
      },
    ];

    for (const lt of lobeTargets) {
      const cell = pickOpenCell(lt.dx, lt.dy, 0.11 * R, 0.89 * R, 0.13, 0.87);
      sculptFreeHill(buf, cell, rng.range(lt.peak[0], lt.peak[1]), lt.pow, prevLandDist.now, contIdx);
    }

    // 3. 3 dramatic asymmetric peninsulas / capes jutting organically into the open ocean
    const capeCount = 3;
    for (let k = 0; k < capeCount; k++) {
      const ang = axisAngle + (k / capeCount) * Math.PI * 2 + rng.range(-0.42, 0.42);
      const rad = rng.range(0.16, 0.26) * scale;
      const cell = pickOpenCell(Math.cos(ang) * rad, Math.sin(ang) * rad, 0.09 * R, 0.91 * R, 0.11, 0.89);
      sculptFreeHill(buf, cell, rng.range(31, 40), capeBlobPower, prevLandDist.now, contIdx);
    }

    // 4. 2 open-coastline bays / gulfs (carved strictly from the OUTER shoreline inward — NEVER
    //    interior pits or enclosed lagoons! Gives Hudson Bay / Gulf of Mexico / Bay of Biscay feel!)
    const coastCells: number[] = [];
    for (let c = 0; c < n; c++) {
      const b = buf[c]!;
      if (b >= 11 && b <= 19) coastCells.push(c);
    }
    const bayCount = isThree ? 2 : 3;
    for (let bi = 0; bi < bayCount && coastCells.length > 0; bi++) {
      const bayCenter = coastCells[rng.int(0, coastCells.length - 1)]!;
      const bx = cellX[bayCenter]!;
      const by = cellY[bayCenter]!;
      const bayRad = rng.range(0.065, 0.115) * scale;
      for (let c = 0; c < n; c++) {
        if (buf[c]! <= 0) continue;
        const x = cellX[c]!;
        const y = cellY[c]!;
        const d = Math.hypot(x - bx, y - by);
        const warp = 0.024 * detailNoise.fbm(x * 7.2 + bi * 5.1 + contIdx * 3.3, y * 7.2 - bi * 4.7, 2);
        if (d + warp < bayRad) {
          const cut = smoothstep(bayRad, bayRad * 0.12, d + warp);
          buf[c] = buf[c]! * (1 - 0.78 * cut);
        }
      }
    }

    // 5. Interior-only rolling upland plateaus (`h = 50..63` -> 480-1100m Brazilian/Ethiopian
    //    highlands) strictly inside existing continental land (`buf >= 17`) — ZERO coastal bloat!
    const p1x = coreX + axX * rng.range(0.02, 0.08) * scale + pxX * rng.range(-0.04, 0.04);
    const p1y = coreY + axY * rng.range(0.02, 0.08) * scale + pxY * rng.range(-0.04, 0.04);
    const p2x = coreX - axX * rng.range(0.03, 0.10) * scale - pxX * rng.range(-0.04, 0.04);
    const p2y = coreY - axY * rng.range(0.03, 0.10) * scale - pxY * rng.range(-0.04, 0.04);
    const pRad = isThree ? 0.14 : 0.18;
    for (let c = 0; c < n; c++) {
      const b = buf[c]!;
      if (b < 17) continue;
      const x = cellX[c]!;
      const y = cellY[c]!;
      const d1 = Math.hypot(x - p1x, y - p1y);
      const d2 = Math.hypot(x - p2x, y - p2y);
      const dome = Math.max(
        Math.exp(-(d1 * d1) / (pRad * pRad)),
        0.92 * Math.exp(-(d2 * d2) / (pRad * pRad)),
      );
      const ridgeMod = 0.70 + 0.50 * detailNoise.fbm(x * 6.2 + contIdx * 3.7, y * 6.2 - contIdx * 4.1, 3);
      const interiorMask = smoothstep(17, 26, b);
      const uplift = 32.0 * dome * clamp(ridgeMod, 0.30, 1.25) * interiorMask;
      if (uplift > 0.5) {
        buf[c] = Math.min(62.5, b + uplift);
      }
    }

    // Merge via `Math.max(gen.h, oceanBase + b)` so two underwater shelves NEVER sum into a fake land bridge!
    for (let c = 0; c < n; c++) {
      const b = buf[c]!;
      if (b > 0) {
        const candH = clamp(oceanBase[c]! + b, 0, 97);
        if (candH > gen.h[c]!) gen.h[c] = candH;
      }
    }

    // Track this continent's own coastal shelf distance (so offshore islands stay on open-ocean
    // flanks and never plug a narrow strait between two continents!)
    const thisContSeeds: number[] = [];
    const thisContInts: number[] = [];
    for (let c = 0; c < n; c++) {
      if (oceanBase[c]! + buf[c]! >= 16.5) {
        thisContSeeds.push(c);
        thisContInts.push(1);
      }
    }
    if (thisContSeeds.length > 0) {
      perContLandDists.push(
        propagateBoundaryField(mesh, cellX, cellY, thisContSeeds, thisContInts, 0.35).dist,
      );
    }

    // Update geodesic distance from ALL placed continental shelves (`gen.h >= 16.5`) so
    // `applyCoastalDetail` can NEVER bridge two continents across a shallow shelf!
    if (contIdx + 1 < contPlates.length) {
      const landSeeds: number[] = [];
      const landInts: number[] = [];
      for (let c = 0; c < n; c++) {
        if (gen.h[c]! >= 16.5) {
          landSeeds.push(c);
          landInts.push(1);
        }
      }
      if (landSeeds.length > 0) {
        prevLandDist.now = propagateBoundaryField(mesh, cellX, cellY, landSeeds, landInts, R + 1.5).dist;
      }
    }
  }
  // Natural offshore shelf island clusters (Britain / Japan / Madagascar / Caribbean feel)
  // Only spawn on open-ocean flanks (second-nearest continent >= 0.16 away) so an island NEVER
  // plugs a strait between two continents! Also mark narrow inter-continental strait ocean cells
  // so random volcanic arcs / hotspots don't accidentally weld two continents together.
  const straitBlock = new Uint8Array(n);
  continentsStraitBlock.now = straitBlock;
  const shelfCells: number[] = [];
  for (let c = 0; c < n; c++) {
    let d1 = Infinity;
    let d2 = Infinity;
    for (let k = 0; k < perContLandDists.length; k++) {
      const d = perContLandDists[k]![c]!;
      if (d < d1) {
        d2 = d1;
        d1 = d;
      } else if (d < d2) {
        d2 = d;
      }
    }
    if (d2 < 0.22 && gen.h[c]! < 19.5) {
      straitBlock[c] = 1;
      continue;
    }
    const h = gen.h[c]!;
    const eu = Math.min(cellU[c]!, 1 - cellU[c]!);
    const ev = Math.min(cellV[c]!, 1 - cellV[c]!);
    if (h < 9 || h > 16.0 || eu <= 0.11 || ev <= 0.11) continue;
    if (d2 >= 0.30) shelfCells.push(c);
  }
  const islandCount = rng.int(4, 6);
  const compactIslandPow = Math.pow(0.875, hopScale);
  for (let i = 0; i < islandCount && shelfCells.length > 0; i++) {
    const c = shelfCells[rng.int(0, shelfCells.length - 1)]!;
    const ibuf = new Float32Array(n);
    sculptFreeHill(ibuf, c, rng.range(22, 30), compactIslandPow, null, -1, 34.0);
    for (let j = 0; j < n; j++) {
      if (ibuf[j]! > 0 && straitBlock[j] === 0) {
        const candH = clamp(oceanBase[j]! + ibuf[j]!, 0, 97);
        if (candH > gen.h[j]!) gen.h[j] = candH;
      }
    }
  }
  // Rim-only FBM-indented coastal water margin (leaves the entire interior 100% full height so
  // continents keep rich uplands and natural land fraction without needing ocean-draining shifts!)
  for (let c = 0; c < n; c++) {
    const u = cellU[c]!;
    const v = cellV[c]!;
    const fbmEdge = 0.028 * noise.fbm(cellX[c]! * 4.2 + 1.7, cellY[c]! * 4.2 - 2.3, 3);
    const rimDist = Math.min(u, 1 - u, v, 1 - v) + fbmEdge;
    if (rimDist < 0.12) {
      const t = smoothstep(0.032, 0.12, rimDist);
      gen.h[c] = 5.5 + (gen.h[c]! - 5.5) * t;
    }
  }
}

export type TectonicTopologySculptFreeHillStraitBlock = ReturnType<typeof tectonicTopologySculptFreeHillStraitBlock>;
