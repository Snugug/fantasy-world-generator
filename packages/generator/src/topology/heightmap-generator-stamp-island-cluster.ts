// `heightmapGeneratorAddStrait`, `heightmapGeneratorCarveCrookedMediterraneanStrait`, `heightmapGeneratorStampIslandCluster`.
import { clamp } from './get-blob-power.js';
import type { HeightmapGenerator } from './heightmap-generator.js';

/**
 * Carves an organic S-curved, 2D-modulated oceanic sound/strait with irregular coves,
 * asymmetric bank widths, and occasional stepping-stone islets (never a parallel canal).
 */
export function heightmapGeneratorAddStrait(self: HeightmapGenerator, widthParam: number, direction: 'vertical' | 'horizontal'): void {
  self.hasData = true;
  const n = self.mesh.cellCount;
  const gridSpan = Math.sqrt(n);
  const baseHalfWidthFrac =
    widthParam < 1
      ? clamp(widthParam * 1.15, 0.022, 0.18)
      : clamp((widthParam * Math.sqrt(5000 / Math.max(500, n))) / gridSpan, 0.025, 0.15);

  const baseOffset = self.rng.range(0.36, 0.64);
  const sAmp = self.rng.range(0.08, 0.16) * (self.rng.next() < 0.5 ? 1 : -1);
  const sAmp2 = self.rng.range(0.035, 0.075) * (self.rng.next() < 0.5 ? 1 : -1);
  const sPhase = self.rng.range(0, Math.PI * 2);
  const sPhase2 = self.rng.range(0, Math.PI * 2);
  const skew = self.rng.range(-0.18, 0.18);

  for (let c = 0; c < n; c++) {
    const x = self.cellNx(c);
    const y = self.cellNy(c);
    const along = direction === 'vertical' ? y : x;
    const across = direction === 'vertical' ? x : y;

    const fbmWiggle =
      0.075 * self.warpNoise.fbm(x * 3.4 + sPhase, y * 3.4 - sPhase * 0.7, 3);
    const center = clamp(
      baseOffset +
        skew * (along - 0.5) +
        sAmp * Math.sin(along * Math.PI * 1.5 + sPhase) +
        sAmp2 * Math.sin(along * Math.PI * 3.3 + sPhase2) +
        fbmWiggle,
      0.14,
      0.86,
    );

    // Independent 2D bank-width noise on each side so opposite shores are never parallel
    const signedDelta = across - center;
    const bankModNeg = clamp(
      0.92 + 0.85 * self.warpNoise.fbm(x * 5.6 + 4.1, y * 5.6 - 2.3, 3),
      0.32,
      1.95,
    );
    const bankModPos = clamp(
      0.92 + 0.85 * self.warpNoise.fbm(x * 5.6 - 7.3, y * 5.6 + 5.9, 3),
      0.32,
      1.95,
    );
    const mouthFlare = 1 + 0.65 * Math.pow(Math.abs(along - 0.5) * 2, 2);
    const halfWidth =
      baseHalfWidthFrac * mouthFlare * (signedDelta < 0 ? bankModNeg : bankModPos);
    const dist = Math.abs(signedDelta);
    if (dist >= halfWidth) continue;

    const u = 1 - dist / halfWidth;
    const strength = u * u * (3 - 2 * u);
    const isletKeep =
      u < 0.78 && self.warpNoise.ridge(x * 13.5 + sPhase, y * 13.5 - sPhase2, 2) > 0.82
        ? 0.35
        : 1.0;
    const eff = strength * isletKeep;
    const carved = self.h[c]! * (1 - 0.84 * eff) - 11.5 * eff;
    self.h[c] = Math.max(4, carved);
  }
}

/**
 * Carves an organic crooked/curved Mediterranean gateway strait using a bent FBM-warped
 * Delaunay BFS channel connecting the central marine basin out to `cellBoundaryFlags === 1` open ocean.
 */
export function heightmapGeneratorCarveCrookedMediterraneanStrait(self: HeightmapGenerator): void {
  self.hasData = true;
  const mouthY = self.rng.range(0.38, 0.62);
  const kneeSign = self.rng.next() < 0.5 ? 1 : -1;
  const knee1Y = clamp(mouthY + kneeSign * self.rng.range(0.09, 0.14), 0.24, 0.76);
  const knee2Y = clamp(mouthY - kneeSign * self.rng.range(0.04, 0.09), 0.32, 0.68);
  const innerY = clamp(0.49 + self.rng.range(-0.06, 0.06), 0.38, 0.62);

  // 1. Organic FBM-warped outer oceanic funnel gulf opening onto the gateway border (tx = 0)
  for (let c = 0; c < self.mesh.cellCount; c++) {
    const tx = self.cellNx(c);
    if (tx > 0.22) continue;
    const ty = self.cellNy(c);
    const rx = self.rawNx[c]!;
    const ry = self.rawNy[c]!;
    const warp = 0.32 * self.warpNoise.fbm(rx * 5.4 + 2.1, ry * 5.4 - 3.7, 3);
    const dBay = Math.hypot(tx / 0.115, (ty - mouthY) / 0.20) + warp;
    if (dBay < 1.0) {
      const u = clamp(1 - dBay, 0, 1);
      const s = u * u * (3 - 2 * u);
      self.h[c] = self.h[c]! * (1 - s) + (5.5 + 4.5 * (1 - s)) * s;
      if (dBay < 0.78) {
        self.straitChannelCells.push(c);
      }
    }
  }

  // 2. Bent multi-segment Delaunay spine from outer gulf into central Mediterranean sea
  const wp0 = self.findCellAtNorm(0.02, mouthY);
  const wp1 = self.findCellAtNorm(0.14, knee1Y);
  const wp2 = self.findCellAtNorm(0.27, knee2Y);
  const wp3 = self.findCellAtNorm(0.42, innerY);

  const used = new Set<number>();
  const segA = self.walkCellSegment(wp0, wp1, used, false);
  const segB = self.walkCellSegment(wp1, wp2, used, false);
  const segC = self.walkCellSegment(wp2, wp3, used, false);
  const spine = [...segA, ...segB.slice(1), ...segC.slice(1)];

  // 3. FBM-modulated BFS channel expansion so bank widths curve and flare asymmetrically
  const id = self.nextRunId();
  const queue: number[] = [];
  const distHops = new Int16Array(self.mesh.cellCount);
  distHops.fill(-1);
  const cellScale = Math.sqrt(self.mesh.cellCount / 3000);
  const baseRadiusHops = Math.max(1.8, 2.7 * cellScale);

  for (let i = 0; i < spine.length; i++) {
    const c = spine[i]!;
    if (self.stamp[c] === id) continue;
    self.stamp[c] = id;
    distHops[c] = 0;
    queue.push(c);
    self.straitChannelCells.push(c);
    self.h[c] = Math.min(self.h[c]!, 6.5);
  }

  let head = 0;
  while (head < queue.length) {
    const q = queue[head++]!;
    const curHop = distHops[q]!;
    const s = self.mesh.cellNeighborOffsets[q]!;
    const e = self.mesh.cellNeighborOffsets[q + 1]!;
    for (let i = s; i < e; i++) {
      const nb = self.mesh.cellNeighborIds[i]!;
      if (self.stamp[nb] === id) continue;
      const nextHop = curHop + 1;
      const rx = self.rawNx[nb]!;
      const ry = self.rawNy[nb]!;
      const tx = self.cellNx(nb);
      const flare = 1 + 0.55 * Math.pow(clamp((tx - 0.15) / 0.24, -1, 1), 2);
      const fbmWidth =
        1 + 0.58 * self.warpNoise.fbm(rx * 6.8 - 3.9, ry * 6.8 + 5.1, 3);
      const maxHops = baseRadiusHops * flare * clamp(fbmWidth, 0.55, 1.65);
      if (nextHop <= maxHops + 1.2) {
        self.stamp[nb] = id;
        distHops[nb] = nextHop;
        queue.push(nb);
        if (nextHop <= Math.max(1, Math.round(baseRadiusHops * 0.55))) {
          self.straitChannelCells.push(nb);
        }
        const t = clamp(1 - nextHop / (maxHops + 1.2), 0, 1);
        const smoothT = t * t * (3 - 2 * t);
        const targetDepth = 7.0 + 7.0 * (1 - smoothT);
        self.h[nb] = self.h[nb]! * (1 - smoothT) + Math.min(self.h[nb]!, targetDepth) * smoothT;
      }
    }
  }
}

/**
 * Stamps an irregular multi-cell Mediterranean island (`6..10` dry-land cells) where every cell
 * has `>= 2` land neighbors (surviving 1-cell spike cleanup) and a 1-ring marine moat guard.
 */
export function heightmapGeneratorStampIslandCluster(self: HeightmapGenerator, tx: number, ty: number, peakH: number, targetCells: number): void {
  self.hasData = true;
  const center = self.findCellAtNorm(tx, ty);
  if (self.mesh.cellBoundaryFlags[center] === 1) return;

  const straitSet = new Set<number>(self.straitChannelCells);
  if (straitSet.has(center)) return;

  const isAdjacent = (a: number, b: number): boolean => {
    const s = self.mesh.cellNeighborOffsets[a]!;
    const e = self.mesh.cellNeighborOffsets[a + 1]!;
    for (let i = s; i < e; i++) {
      if (self.mesh.cellNeighborIds[i] === b) return true;
    }
    return false;
  };

  // Seed with a 3-cell mutually-adjacent Delaunay triangle so every island cell has >= 2 land neighbors
  let seedB = -1;
  let seedC = -1;
  const s0 = self.mesh.cellNeighborOffsets[center]!;
  const e0 = self.mesh.cellNeighborOffsets[center + 1]!;
  for (let i = s0; i < e0 && seedB < 0; i++) {
    const nb1 = self.mesh.cellNeighborIds[i]!;
    if (self.mesh.cellBoundaryFlags[nb1] === 1 || straitSet.has(nb1)) continue;
    for (let j = i + 1; j < e0; j++) {
      const nb2 = self.mesh.cellNeighborIds[j]!;
      if (self.mesh.cellBoundaryFlags[nb2] === 1 || straitSet.has(nb2)) continue;
      if (isAdjacent(nb1, nb2)) {
        seedB = nb1;
        seedC = nb2;
        break;
      }
    }
  }
  if (seedB < 0 || seedC < 0) return;

  const cluster: number[] = [center, seedB, seedC];
  const inCluster = new Set<number>(cluster);
  const angle = self.rng.range(0, Math.PI);
  const dirX = Math.cos(angle);
  const dirY = Math.sin(angle);
  const cx0 = self.rawNx[center]!;
  const cy0 = self.rawNy[center]!;

  while (cluster.length < targetCells) {
    let bestCand = -1;
    let bestScore = -Infinity;
    for (const cur of cluster) {
      const s = self.mesh.cellNeighborOffsets[cur]!;
      const e = self.mesh.cellNeighborOffsets[cur + 1]!;
      for (let i = s; i < e; i++) {
        const nb = self.mesh.cellNeighborIds[i]!;
        if (inCluster.has(nb) || self.mesh.cellBoundaryFlags[nb] === 1 || straitSet.has(nb)) {
          continue;
        }
        // Require >= 2 neighbors inside cluster so no 1-neighbor spike tips are created
        const ns = self.mesh.cellNeighborOffsets[nb]!;
        const ne = self.mesh.cellNeighborOffsets[nb + 1]!;
        let clusterTouches = 0;
        for (let j = ns; j < ne; j++) {
          if (inCluster.has(self.mesh.cellNeighborIds[j]!)) clusterTouches++;
        }
        if (clusterTouches < 2) continue;

        const dx = self.rawNx[nb]! - cx0;
        const dy = self.rawNy[nb]! - cy0;
        const along = Math.abs(dx * dirX + dy * dirY);
        const across = Math.abs(-dx * dirY + dy * dirX);
        const fbm = self.warpNoise.fbm(
          self.rawNx[nb]! * 9.5 + tx * 7,
          self.rawNy[nb]! * 9.5 - ty * 7,
          2,
        );
        const score = along * 1.4 - across * 1.8 + fbm * 0.14 + self.rng.next() * 0.06;
        if (score > bestScore) {
          bestScore = score;
          bestCand = nb;
        }
      }
    }
    if (bestCand < 0) break;
    inCluster.add(bestCand);
    cluster.push(bestCand);
  }

  const moatSet = new Set<number>();
  for (const c of cluster) {
    self.islandLandCells.push(c);
    const s = self.mesh.cellNeighborOffsets[c]!;
    const e = self.mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      const nb = self.mesh.cellNeighborIds[i]!;
      if (!inCluster.has(nb)) {
        self.h[nb] = Math.min(self.h[nb]!, 10);
        moatSet.add(nb);
      }
    }
  }
  for (const m of moatSet) self.islandMoatCells.push(m);
  for (let i = 0; i < cluster.length; i++) {
    const c = cluster[i]!;
    const falloff = i === 0 ? 1.0 : 0.78 + self.rng.next() * 0.18;
    self.h[c] = Math.max(26, peakH * falloff);
  }
}
