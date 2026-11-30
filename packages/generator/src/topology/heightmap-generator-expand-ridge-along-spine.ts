// `heightmapGeneratorTraceJitteredSpine`, `heightmapGeneratorExpandRidgeAlongSpine`, `heightmapGeneratorAddRange`, `heightmapGeneratorAddPeninsulaSpine`, `heightmapGeneratorAddTrough`.
import { clamp } from './get-blob-power.js';
import type { HeightmapGenerator } from './heightmap-generator.js';

/** `HeightmapGenerator.traceJitteredSpine`. */
export function heightmapGeneratorTraceJitteredSpine(self: HeightmapGenerator, rangeX: [number, number], rangeY: [number, number], minSpanFrac: number, maxSpanFrac: number, preferLand: boolean): number[] {
  let start = -1;
  let end = -1;

  if (preferLand) {
    const landInBox: number[] = [];
    for (let c = 0; c < self.mesh.cellCount; c++) {
      const x = self.cellNx(c);
      const y = self.cellNy(c);
      if (
        self.h[c]! >= 21 &&
        x >= rangeX[0] &&
        x <= rangeX[1] &&
        y >= rangeY[0] &&
        y <= rangeY[1]
      ) {
        landInBox.push(c);
      }
    }
    if (landInBox.length >= 12) {
      for (let attempt = 0; attempt < 60; attempt++) {
        const cA = self.rng.pick(landInBox);
        const cB = self.rng.pick(landInBox);
        const dist = Math.hypot(
          self.cellNx(cB) - self.cellNx(cA),
          self.cellNy(cB) - self.cellNy(cA),
        );
        if (dist >= minSpanFrac && dist <= maxSpanFrac) {
          start = cA;
          end = cB;
          break;
        }
        if (attempt === 59) {
          start = cA;
          end = cB;
        }
      }
    }
  }

  if (start < 0 || end < 0) {
    for (let attempt = 0; attempt < 45; attempt++) {
      const cA = self.pickCellInRange(rangeX, rangeY);
      const cB = self.pickCellInRange(rangeX, rangeY);
      const dist = Math.hypot(
        self.cellNx(cB) - self.cellNx(cA),
        self.cellNy(cB) - self.cellNy(cA),
      );
      start = cA;
      end = cB;
      if (dist >= minSpanFrac && dist <= maxSpanFrac) break;
    }
  }

  // Curved midpoint deflection so tectonic belts and trenches arc organically
  const sx = self.cellNx(start);
  const sy = self.cellNy(start);
  const ex = self.cellNx(end);
  const ey = self.cellNy(end);
  const midX = (sx + ex) * 0.5;
  const midY = (sy + ey) * 0.5;
  const dx = ex - sx;
  const dy = ey - sy;
  const bend = (self.rng.next() - 0.5) * 0.32;
  const wpX = clamp(midX - dy * bend, 0.04, 0.96);
  const wpY = clamp(midY + dx * bend, 0.04, 0.96);
  const waypoint = self.findCellAtNorm(wpX, wpY);

  const used = new Set<number>();
  const firstHalf = self.walkCellSegment(start, waypoint, used, preferLand);
  const secondHalf = self.walkCellSegment(waypoint, end, used, preferLand);
  return [...firstHalf, ...secondHalf.slice(1)];
}

/** `HeightmapGenerator.expandRidgeAlongSpine`. */
export function heightmapGeneratorExpandRidgeAlongSpine(self: HeightmapGenerator, spine: number[], peakBase: number, preferLand: boolean, ridgeSalt: number): void {
  if (spine.length < 3) return;
  const id = self.nextRunId();
  const passPosA = self.rng.range(0.28, 0.48);
  const passPosB = self.rng.range(0.58, 0.78);

  const queue: number[] = [];
  const touched: number[] = [];

  for (let i = 0; i < spine.length; i++) {
    const c = spine[i]!;
    if (self.stamp[c] === id) continue;
    const u = i / Math.max(1, spine.length - 1);
    const endTaper = Math.sin(Math.PI * clamp(u, 0.06, 0.94));
    const passDipA = 1 - 0.42 * Math.exp(-((u - passPosA) ** 2) / 0.0028);
    const passDipB = 1 - 0.38 * Math.exp(-((u - passPosB) ** 2) / 0.0028);
    const ridgeMod =
      0.78 +
      0.44 *
        self.warpNoise.ridge(
          self.rawNx[c]! * 11 + ridgeSalt * 3.1,
          self.rawNy[c]! * 11 - ridgeSalt * 2.3,
          3,
        );
    const prominence = (0.64 + 0.36 * endTaper) * passDipA * passDipB * ridgeMod;

    self.stamp[c] = id;
    self.change[c] = peakBase * prominence;
    queue.push(c);
    touched.push(c);

    // Sprout occasional lateral spur ridges (Azgaar FMG `i % 6 === 0`)
    if (i % 6 === 0 && i > 1 && i < spine.length - 2) {
      let spurCur = c;
      for (let step = 0; step < 2; step++) {
        const s = self.mesh.cellNeighborOffsets[spurCur]!;
        const e = self.mesh.cellNeighborOffsets[spurCur + 1]!;
        if (e <= s) break;
        const nb = self.mesh.cellNeighborIds[self.rng.int(s, e - 1)]!;
        if (self.stamp[nb] === id) break;
        self.stamp[nb] = id;
        self.change[nb] = self.change[spurCur]! * (0.72 + self.rng.next() * 0.14);
        queue.push(nb);
        touched.push(nb);
        spurCur = nb;
      }
    }
  }

  let head = 0;
  while (head < queue.length) {
    const q = queue[head++]!;
    const curVal = self.change[q]!;
    if (curVal <= 1.8) continue;
    const s = self.mesh.cellNeighborOffsets[q]!;
    const e = self.mesh.cellNeighborOffsets[q + 1]!;
    for (let i = s; i < e; i++) {
      const nb = self.mesh.cellNeighborIds[i]!;
      if (self.stamp[nb] === id) continue;
      const nextVal = Math.pow(curVal, self.linePower) * (0.88 + self.rng.next() * 0.24);
      if (nextVal > 1.6) {
        self.stamp[nb] = id;
        self.change[nb] = nextVal;
        touched.push(nb);
        queue.push(nb);
      }
    }
  }

  for (let i = 0; i < touched.length; i++) {
    const c = touched[i]!;
    const boost = self.change[c]!;
    if (boost <= 0) continue;
    const factor = preferLand ? (self.h[c]! >= 19 ? 1.0 : 0.42) : 1.0;
    self.h[c] = Math.min(99, self.h[c]! + boost * factor);
  }
}

/** `HeightmapGenerator.addRange`. */
export function heightmapGeneratorAddRange(self: HeightmapGenerator, count: number, heightRange: [number, number], rangeX: [number, number], rangeY: [number, number], preferLand: boolean): void {
  self.hasData = true;
  for (let k = 0; k < count; k++) {
    const spine = self.traceJitteredSpine(rangeX, rangeY, 0.14, 0.48, preferLand);
    self.expandRidgeAlongSpine(
      spine,
      self.rng.range(heightRange[0], heightRange[1]),
      preferLand,
      k,
    );
  }
}

/**
 * Adds an oblique curved peninsular mountain/hill spine between `(tx0, ty0)` and `(tx1, ty1)`.
 */
export function heightmapGeneratorAddPeninsulaSpine(self: HeightmapGenerator, tx0: number, ty0: number, tx1: number, ty1: number, peakH: number, salt: number): void {
  self.hasData = true;
  const dx = tx1 - tx0;
  const dy = ty1 - ty0;
  const bend = (self.rng.next() - 0.5) * 0.36;
  const wpX = clamp((tx0 + tx1) * 0.5 - dy * bend, 0.05, 0.95);
  const wpY = clamp((ty0 + ty1) * 0.5 + dx * bend, 0.05, 0.95);
  const cStart = self.findCellAtNorm(tx0, ty0);
  const cMid = self.findCellAtNorm(wpX, wpY);
  const cEnd = self.findCellAtNorm(tx1, ty1);
  const used = new Set<number>();
  const s1 = self.walkCellSegment(cStart, cMid, used, false);
  const s2 = self.walkCellSegment(cMid, cEnd, used, false);
  self.expandRidgeAlongSpine([...s1, ...s2.slice(1)], peakH, false, salt);
}

/** `HeightmapGenerator.addTrough`. */
export function heightmapGeneratorAddTrough(self: HeightmapGenerator, count: number, heightRange: [number, number], rangeX: [number, number], rangeY: [number, number]): void {
  self.hasData = true;

  for (let k = 0; k < count; k++) {
    const spine = self.traceJitteredSpine(rangeX, rangeY, 0.14, 0.48, false);
    if (spine.length < 3) continue;

    const id = self.nextRunId();
    const depthBase = self.rng.range(heightRange[0], heightRange[1]);
    const queue: number[] = [];
    const touched: number[] = [];

    for (let i = 0; i < spine.length; i++) {
      const c = spine[i]!;
      if (self.stamp[c] === id) continue;
      const u = i / Math.max(1, spine.length - 1);
      const taper = 0.52 + 0.48 * Math.sin(Math.PI * u);
      self.stamp[c] = id;
      self.change[c] = depthBase * taper * (0.86 + self.rng.next() * 0.28);
      queue.push(c);
      touched.push(c);
    }

    let head = 0;
    while (head < queue.length) {
      const q = queue[head++]!;
      const curVal = self.change[q]!;
      if (curVal <= 1.6) continue;
      const s = self.mesh.cellNeighborOffsets[q]!;
      const e = self.mesh.cellNeighborOffsets[q + 1]!;
      for (let i = s; i < e; i++) {
        const nb = self.mesh.cellNeighborIds[i]!;
        if (self.stamp[nb] === id) continue;
        const nextVal = Math.pow(curVal, self.linePower) * (0.82 + self.rng.next() * 0.24);
        if (nextVal > 1.5) {
          self.stamp[nb] = id;
          self.change[nb] = nextVal;
          touched.push(nb);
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
