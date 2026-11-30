// `heightmapGeneratorSculptAtollRing`, `heightmapGeneratorFindCanonicalCell`, `heightmapGeneratorInvert`, `heightmapGeneratorModify`, `heightmapGeneratorAddOneHillAtCell`, `heightmapGeneratorAddPit` and what goes with them.
import { clamp, GRID_DIM } from './get-blob-power.js';
import type { HeightmapGenerator } from './heightmap-generator.js';

/** `HeightmapGenerator.sculptAtollRing`. */
export function heightmapGeneratorSculptAtollRing(self: HeightmapGenerator): void {
  self.hasData = true;
  const gapA = self.rng.range(0, Math.PI * 2);
  const gapB = gapA + self.rng.range(2.2, 3.9);
  const ellipX = self.rng.range(0.27, 0.33);
  const ellipY = self.rng.range(0.27, 0.33);
  const tilt = self.rng.range(-0.45, 0.45);
  const cosT = Math.cos(tilt);
  const sinT = Math.sin(tilt);

  for (let c = 0; c < self.mesh.cellCount; c++) {
    const dx = self.cellNx(c) - 0.5;
    const dy = self.cellNy(c) - 0.5;
    const ux = (dx * cosT + dy * sinT) / ellipX;
    const uy = (-dx * sinT + dy * cosT) / ellipY;
    const rx = self.rawNx[c]!;
    const ry = self.rawNy[c]!;
    const warpR = 0.16 * self.warpNoise.fbm(rx * 5.2 + 1.9, ry * 5.2 - 2.7, 3);
    const r = Math.hypot(ux, uy) + warpR;
    const theta = Math.atan2(uy, ux);
    const dA = Math.abs(Math.atan2(Math.sin(theta - gapA), Math.cos(theta - gapA)));
    const dB = Math.abs(Math.atan2(Math.sin(theta - gapB), Math.cos(theta - gapB)));
    const inPass = dA < 0.22 || dB < 0.16;

    if (r < 0.62) {
      self.h[c] = clamp(8 + r * 9, 4, 15);
    } else if (r <= 1.24 && !inPass) {
      const crest = 1 - Math.abs(r - 0.93) / 0.31;
      const motuMod = 0.72 + 0.55 * self.warpNoise.fbm(rx * 11.5 - 4.1, ry * 11.5 + 3.3, 3);
      self.h[c] = clamp(14 + crest * 22 * motuMod, 10, 42);
    } else if (inPass && r <= 1.32) {
      self.h[c] = 9;
    } else {
      const outer = clamp((r - 1.24) / 0.6, 0, 1);
      self.h[c] = clamp(13 * (1 - outer) + 3, 2, 14);
    }
  }

  const ringCount = 18;
  for (let i = 0; i < ringCount; i++) {
    const theta = (i / ringCount) * Math.PI * 2 + self.rng.range(-0.08, 0.08);
    const dA = Math.abs(Math.atan2(Math.sin(theta - gapA), Math.cos(theta - gapA)));
    const dB = Math.abs(Math.atan2(Math.sin(theta - gapB), Math.cos(theta - gapB)));
    if (dA < 0.28 || dB < 0.22) continue;
    const lx = Math.cos(theta) * ellipX * 0.93;
    const ly = Math.sin(theta) * ellipY * 0.93;
    const cx = clamp(0.5 + lx * cosT - ly * sinT, 0.14, 0.86);
    const cy = clamp(0.5 + lx * sinT + ly * cosT, 0.14, 0.86);
    self.addOneHillAtCell(self.findCellAtNorm(cx, cy), self.rng.range(10, 20), false);
  }
}

/**
 * Greedy Delaunay walk in canonical `[0, R] × [0, 1]` space so nearest-cell lookup is 100%
 * invariant to `mapWidthKm`, `climateBand`, `temperatureOffsetC`, and `rotationQuarterTurns`.
 */
export function heightmapGeneratorFindCanonicalCell(self: HeightmapGenerator, uTarget: number, vTarget: number, hintCell: number): number {
  const R = self.landscapeRatio;
  const tx = uTarget * R;
  const ty = vTarget;
  let cur = Math.max(0, Math.min(self.mesh.cellCount - 1, hintCell));
  let dx = self.rawNx[cur]! * R - tx;
  let dy = self.rawNy[cur]! - ty;
  let bestDist = dx * dx + dy * dy;

  let guard = 0;
  while (guard++ < self.mesh.cellCount) {
    let improved = false;
    const s = self.mesh.cellNeighborOffsets[cur]!;
    const e = self.mesh.cellNeighborOffsets[cur + 1]!;
    for (let i = s; i < e; i++) {
      const nb = self.mesh.cellNeighborIds[i]!;
      const ndx = self.rawNx[nb]! * R - tx;
      const ndy = self.rawNy[nb]! - ty;
      const d = ndx * ndx + ndy * ndy;
      if (d < bestDist - 1e-14) {
        bestDist = d;
        cur = nb;
        improved = true;
      }
    }
    if (!improved) break;
  }
  return cur;
}

/** `HeightmapGenerator.invert`. */
export function heightmapGeneratorInvert(self: HeightmapGenerator, prob: number, axes: 'x' | 'y' | 'xy'): void {
  const doX = (axes === 'x' || axes === 'xy') && self.rng.next() < prob;
  const doY = (axes === 'y' || axes === 'xy') && self.rng.next() < prob;
  if (!doX && !doY) return;

  if (!self.hasData) {
    if (doX) self.flipX = !self.flipX;
    if (doY) self.flipY = !self.flipY;
    return;
  }

  const n = self.mesh.cellCount;
  const copy = Float32Array.from(self.h);
  for (let c = 0; c < n; c++) {
    const sx = doX ? 1 - self.rawNx[c]! : self.rawNx[c]!;
    const sy = doY ? 1 - self.rawNy[c]! : self.rawNy[c]!;
    const gx = Math.min(GRID_DIM - 1, Math.floor(sx * GRID_DIM));
    const gy = Math.min(GRID_DIM - 1, Math.floor(sy * GRID_DIM));
    const src = self.findCanonicalCell(sx, sy, self.gridHints[gy * GRID_DIM + gx]!);
    self.h[c] = copy[src]!;
  }
}

/** `HeightmapGenerator.modify`. */
export function heightmapGeneratorModify(self: HeightmapGenerator, target: 'all' | 'land' | 'ocean', add: number, mult: number): void {
  self.hasData = true;
  const n = self.mesh.cellCount;
  for (let c = 0; c < n; c++) {
    const cur = self.h[c]!;
    if (target === 'land') {
      if (cur < 20) continue;
      self.h[c] = clamp(20 + (cur - 20) * mult + add, 0, 100);
    } else if (target === 'ocean') {
      if (cur >= 20) continue;
      self.h[c] = clamp(cur * mult + add, 0, 100);
    } else {
      self.h[c] = clamp(cur * mult + add, 0, 100);
    }
  }
}

/** `HeightmapGenerator.addOneHillAtCell`. */
export function heightmapGeneratorAddOneHillAtCell(self: HeightmapGenerator, start: number, peakH: number, sharpPeak: boolean): void {
  self.hasData = true;
  const id = self.nextRunId();
  self.stamp[start] = id;
  self.change[start] = peakH;

  // True Azgaar FMG FIFO BFS queue
  const queue: number[] = [start];
  const touched: number[] = [start];
  let head = 0;

  while (head < queue.length) {
    const q = queue[head++]!;
    const curChange = self.change[q]!;
    const s = self.mesh.cellNeighborOffsets[q]!;
    const e = self.mesh.cellNeighborOffsets[q + 1]!;
    for (let i = s; i < e; i++) {
      const nb = self.mesh.cellNeighborIds[i]!;
      if (self.stamp[nb] === id) continue;
      self.stamp[nb] = id;
      const fbmBias =
        1 +
        0.035 *
          self.warpNoise.fbm(
            self.rawNx[nb]! * 4.8 + (id & 63) * 1.37,
            self.rawNy[nb]! * 4.8 - (id & 63) * 1.13,
            3,
          );
      const val = Math.pow(curChange, self.blobPower) * (0.9 + self.rng.next() * 0.2) * fbmBias;
      self.change[nb] = val;
      touched.push(nb);
      if (val > 1.0) {
        queue.push(nb);
      }
    }
  }

  for (let i = 0; i < touched.length; i++) {
    const c = touched[i]!;
    const delta = self.change[c]!;
    if (delta <= 0) continue;
    const cur = self.h[c]!;
    if (sharpPeak) {
      self.h[c] = Math.min(100, cur + delta);
    } else {
      // Softly compress overlapping continental shield hills above lowland plateau height (h=35)
      // so hills form broad subcontinents & plains while Ranges form sharp alpine peaks.
      const atten = cur > 35 ? Math.max(0.2, 1 - (cur - 35) / 46) : 1.0;
      self.h[c] = Math.min(100, cur + delta * atten);
    }
  }
}

/** `HeightmapGenerator.addPit`. */
export function heightmapGeneratorAddPit(self: HeightmapGenerator, count: number, heightRange: [number, number], rangeX: [number, number], rangeY: [number, number]): void {
  self.hasData = true;
  for (let k = 0; k < count; k++) {
    const start = self.pickCellInRange(rangeX, rangeY);
    const id = self.nextRunId();
    self.stamp[start] = id;
    self.change[start] = self.rng.range(heightRange[0], heightRange[1]);

    // True Azgaar FMG FIFO BFS queue
    const queue: number[] = [start];
    const touched: number[] = [start];
    let head = 0;

    while (head < queue.length) {
      const q = queue[head++]!;
      const curChange = self.change[q]!;
      const s = self.mesh.cellNeighborOffsets[q]!;
      const e = self.mesh.cellNeighborOffsets[q + 1]!;
      for (let i = s; i < e; i++) {
        const nb = self.mesh.cellNeighborIds[i]!;
        if (self.stamp[nb] === id) continue;
        self.stamp[nb] = id;
        const fbmBias =
          1 +
          0.04 *
            self.warpNoise.fbm(
              self.rawNx[nb]! * 5.2 - (id & 63) * 1.19,
              self.rawNy[nb]! * 5.2 + (id & 63) * 1.43,
              3,
            );
        const val = Math.pow(curChange, self.blobPower) * (0.9 + self.rng.next() * 0.2) * fbmBias;
        self.change[nb] = val;
        touched.push(nb);
        if (val > 1.0) {
          queue.push(nb);
        }
      }
    }

    for (let i = 0; i < touched.length; i++) {
      const c = touched[i]!;
      self.h[c] = Math.max(0, self.h[c]! - self.change[c]!);
    }
  }
}

/** `HeightmapGenerator.walkCellSegment`. */
export function heightmapGeneratorWalkCellSegment(self: HeightmapGenerator, from: number, to: number, used: Set<number>, preferLand: boolean): number[] {
  const seg: number[] = [];
  let cur = from;
  const tx = self.cellNx(to);
  const ty = self.cellNy(to);
  let guard = 0;
  const maxSteps = Math.ceil(Math.sqrt(self.mesh.cellCount) * 3.5);

  while (cur !== to && guard++ < maxSteps) {
    seg.push(cur);
    used.add(cur);
    const curDist = Math.hypot(tx - self.cellNx(cur), ty - self.cellNy(cur));
    if (curDist < 0.012) break;

    const s = self.mesh.cellNeighborOffsets[cur]!;
    const e = self.mesh.cellNeighborOffsets[cur + 1]!;
    let bestNb = -1;
    let bestScore = Infinity;
    for (let i = s; i < e; i++) {
      const nb = self.mesh.cellNeighborIds[i]!;
      if (used.has(nb) && nb !== to) continue;
      const d = Math.hypot(tx - self.cellNx(nb), ty - self.cellNy(nb));
      const progressPenalty = d > curDist * 0.98 ? 0.03 : 0;
      const waterPenalty = preferLand && self.h[nb]! < 20 ? 0.045 : 0;
      const jitter = (self.rng.next() - 0.5) * 0.026;
      const score = d * 0.85 + progressPenalty + waterPenalty + jitter;
      if (score < bestScore) {
        bestScore = score;
        bestNb = nb;
      }
    }
    if (bestNb < 0) break;
    cur = bestNb;
  }
  seg.push(to);
  used.add(to);
  return seg;
}
