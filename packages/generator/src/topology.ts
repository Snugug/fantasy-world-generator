import {
  createPrng,
  deriveSeed,
  PIN_ELEVATION,
  type LandmassTemplate,
  type MeshGraph,
  type Prng,
  type WorldMeta,
  type WorldState,
} from '@fantasy-maps/core';
import { createNoise2D } from './noise.js';
import { findNearestCell } from './voronoi-geom.js';

export const BOUNDARY_OPEN_TEMPLATES: ReadonlySet<LandmassTemplate> = new Set<LandmassTemplate>([
  'old-world',
  'mediterranean',
  'inland-sea',
  'peninsula',
  'isthmus',
  'taklamakan',
  'fractious',
]);

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function getBlobPower(cellCount: number): number {
  const hopScale = Math.sqrt(5000 / Math.max(500, cellCount));
  return Math.pow(0.968, hopScale);
}

export function getLinePower(cellCount: number): number {
  const hopScale = Math.sqrt(5000 / Math.max(500, cellCount));
  return Math.pow(0.85, hopScale);
}

const GRID_DIM = 32;

export class HeightmapGenerator {
  readonly h: Float32Array;
  private readonly mesh: MeshGraph;
  private readonly meta: WorldMeta;
  private readonly rng: Prng;
  private readonly blobPower: number;
  private readonly linePower: number;
  private readonly rawNx: Float32Array;
  private readonly rawNy: Float32Array;
  private readonly gridHints: Int32Array;
  private readonly change: Float32Array;
  private readonly stamp: Uint32Array;
  private runId: number = 0;
  private flipX: boolean = false;
  private flipY: boolean = false;
  private hasData: boolean = false;
  private readonly warpNoise: ReturnType<typeof createNoise2D>;

  constructor(mesh: MeshGraph, meta: WorldMeta, rng: Prng) {
    this.mesh = mesh;
    this.meta = meta;
    this.rng = rng;
    const n = mesh.cellCount;
    this.h = new Float32Array(n);
    this.change = new Float32Array(n);
    this.stamp = new Uint32Array(n);
    this.blobPower = getBlobPower(n);
    this.linePower = getLinePower(n);
    this.warpNoise = createNoise2D(deriveSeed(meta.worldSeed, 'stage:topology-coastal'));

    const { minLon, minLat, maxLon, maxLat } = meta.bounds;
    const spanLon = Math.max(1e-6, maxLon - minLon);
    const spanLat = Math.max(1e-6, maxLat - minLat);
    this.rawNx = new Float32Array(n);
    this.rawNy = new Float32Array(n);

    this.gridHints = new Int32Array(GRID_DIM * GRID_DIM);
    this.gridHints.fill(-1);

    for (let c = 0; c < n; c++) {
      const x = clamp((mesh.cellLon[c]! - minLon) / spanLon, 0, 1);
      const y = clamp((mesh.cellLat[c]! - minLat) / spanLat, 0, 1);
      this.rawNx[c] = x;
      this.rawNy[c] = y;
      const gx = Math.min(GRID_DIM - 1, Math.floor(x * GRID_DIM));
      const gy = Math.min(GRID_DIM - 1, Math.floor(y * GRID_DIM));
      const gIdx = gy * GRID_DIM + gx;
      if (this.gridHints[gIdx] === -1) {
        this.gridHints[gIdx] = c;
      }
    }

    // Ensure every bucket has a valid O(1) starting cell hint
    let lastValid = 0;
    for (let i = 0; i < this.gridHints.length; i++) {
      if (this.gridHints[i]! >= 0) {
        lastValid = this.gridHints[i]!;
      } else {
        this.gridHints[i] = lastValid;
      }
    }
  }

  private cellNx(c: number): number {
    const x = this.rawNx[c]!;
    return this.flipX ? 1 - x : x;
  }

  private cellNy(c: number): number {
    const y = this.rawNy[c]!;
    return this.flipY ? 1 - y : y;
  }

  /**
   * Maps template normalized `(tx, ty)` in `[0..1]^2` (respecting `invert` axes) to nearest cell in O(1).
   */
  findCellAtNorm(tx: number, ty: number): number {
    const rx = clamp(this.flipX ? 1 - tx : tx, 0.001, 0.999);
    const ry = clamp(this.flipY ? 1 - ty : ty, 0.001, 0.999);
    const gx = Math.min(GRID_DIM - 1, Math.floor(rx * GRID_DIM));
    const gy = Math.min(GRID_DIM - 1, Math.floor(ry * GRID_DIM));
    const hint = this.gridHints[gy * GRID_DIM + gx]!;
    const { minLon, minLat, maxLon, maxLat } = this.meta.bounds;
    const lon = minLon + rx * (maxLon - minLon);
    const lat = minLat + ry * (maxLat - minLat);
    return findNearestCell(this.mesh, lon, lat, hint);
  }

  private pickCellInRange(rangeX: [number, number], rangeY: [number, number]): number {
    const tx = this.rng.range(rangeX[0], rangeX[1]);
    const ty = this.rng.range(rangeY[0], rangeY[1]);
    return this.findCellAtNorm(tx, ty);
  }

  private nextRunId(): number {
    this.runId += 1;
    if (this.runId >= 0xfffffff0) {
      this.stamp.fill(0);
      this.runId = 1;
    }
    return this.runId;
  }

  invert(prob: number, axes: 'x' | 'y' | 'xy' = 'xy'): void {
    const doX = (axes === 'x' || axes === 'xy') && this.rng.next() < prob;
    const doY = (axes === 'y' || axes === 'xy') && this.rng.next() < prob;
    if (!doX && !doY) return;

    if (!this.hasData) {
      if (doX) this.flipX = !this.flipX;
      if (doY) this.flipY = !this.flipY;
      return;
    }

    const n = this.mesh.cellCount;
    const copy = Float32Array.from(this.h);
    const { minLon, minLat, maxLon, maxLat } = this.meta.bounds;
    for (let c = 0; c < n; c++) {
      const sx = doX ? 1 - this.rawNx[c]! : this.rawNx[c]!;
      const sy = doY ? 1 - this.rawNy[c]! : this.rawNy[c]!;
      const gx = Math.min(GRID_DIM - 1, Math.floor(sx * GRID_DIM));
      const gy = Math.min(GRID_DIM - 1, Math.floor(sy * GRID_DIM));
      const src = findNearestCell(
        this.mesh,
        minLon + sx * (maxLon - minLon),
        minLat + sy * (maxLat - minLat),
        this.gridHints[gy * GRID_DIM + gx]!,
      );
      this.h[c] = copy[src]!;
    }
  }

  modify(target: 'all' | 'land' | 'ocean', add: number, mult: number): void {
    this.hasData = true;
    const n = this.mesh.cellCount;
    for (let c = 0; c < n; c++) {
      const cur = this.h[c]!;
      if (target === 'land') {
        if (cur < 20) continue;
        this.h[c] = clamp(20 + (cur - 20) * mult + add, 0, 100);
      } else if (target === 'ocean') {
        if (cur >= 20) continue;
        this.h[c] = clamp(cur * mult + add, 0, 100);
      } else {
        this.h[c] = clamp(cur * mult + add, 0, 100);
      }
    }
  }

  addHill(
    count: number,
    heightRange: [number, number],
    rangeX: [number, number],
    rangeY: [number, number],
    sharpPeak: boolean = false,
  ): void {
    this.hasData = true;
    for (let k = 0; k < count; k++) {
      const start = this.pickCellInRange(rangeX, rangeY);
      this.addOneHillAtCell(start, this.rng.range(heightRange[0], heightRange[1]), sharpPeak);
    }
  }

  addOneHillAtCell(start: number, peakH: number, sharpPeak: boolean = false): void {
    this.hasData = true;
    const id = this.nextRunId();
    this.stamp[start] = id;
    this.change[start] = peakH;

    // True Azgaar FMG FIFO BFS queue
    const queue: number[] = [start];
    const touched: number[] = [start];
    let head = 0;

    while (head < queue.length) {
      const q = queue[head++]!;
      const curChange = this.change[q]!;
      const s = this.mesh.cellNeighborOffsets[q]!;
      const e = this.mesh.cellNeighborOffsets[q + 1]!;
      for (let i = s; i < e; i++) {
        const nb = this.mesh.cellNeighborIds[i]!;
        if (this.stamp[nb] === id) continue;
        this.stamp[nb] = id;
        const fbmBias =
          1 +
          0.035 *
            this.warpNoise.fbm(
              this.rawNx[nb]! * 4.8 + (id & 63) * 1.37,
              this.rawNy[nb]! * 4.8 - (id & 63) * 1.13,
              3,
            );
        const val = Math.pow(curChange, this.blobPower) * (0.9 + this.rng.next() * 0.2) * fbmBias;
        this.change[nb] = val;
        touched.push(nb);
        if (val > 1.0) {
          queue.push(nb);
        }
      }
    }

    for (let i = 0; i < touched.length; i++) {
      const c = touched[i]!;
      const delta = this.change[c]!;
      if (delta <= 0) continue;
      const cur = this.h[c]!;
      if (sharpPeak) {
        this.h[c] = Math.min(100, cur + delta);
      } else {
        // Softly compress overlapping continental shield hills above lowland plateau height (h=35)
        // so hills form broad subcontinents & plains while Ranges form sharp alpine peaks.
        const atten = cur > 35 ? Math.max(0.2, 1 - (cur - 35) / 46) : 1.0;
        this.h[c] = Math.min(100, cur + delta * atten);
      }
    }
  }

  addPit(
    count: number,
    heightRange: [number, number],
    rangeX: [number, number],
    rangeY: [number, number],
  ): void {
    this.hasData = true;
    for (let k = 0; k < count; k++) {
      const start = this.pickCellInRange(rangeX, rangeY);
      const id = this.nextRunId();
      this.stamp[start] = id;
      this.change[start] = this.rng.range(heightRange[0], heightRange[1]);

      // True Azgaar FMG FIFO BFS queue
      const queue: number[] = [start];
      const touched: number[] = [start];
      let head = 0;

      while (head < queue.length) {
        const q = queue[head++]!;
        const curChange = this.change[q]!;
        const s = this.mesh.cellNeighborOffsets[q]!;
        const e = this.mesh.cellNeighborOffsets[q + 1]!;
        for (let i = s; i < e; i++) {
          const nb = this.mesh.cellNeighborIds[i]!;
          if (this.stamp[nb] === id) continue;
          this.stamp[nb] = id;
          const val = Math.pow(curChange, this.blobPower) * (0.9 + this.rng.next() * 0.2);
          this.change[nb] = val;
          touched.push(nb);
          if (val > 1.0) {
            queue.push(nb);
          }
        }
      }

      for (let i = 0; i < touched.length; i++) {
        const c = touched[i]!;
        this.h[c] = Math.max(0, this.h[c]! - this.change[c]!);
      }
    }
  }

  private traceJitteredSpine(
    rangeX: [number, number],
    rangeY: [number, number],
    minSpanFrac: number,
    maxSpanFrac: number,
    preferLand: boolean,
  ): number[] {
    let start = -1;
    let end = -1;

    if (preferLand) {
      const landInBox: number[] = [];
      for (let c = 0; c < this.mesh.cellCount; c++) {
        const x = this.cellNx(c);
        const y = this.cellNy(c);
        if (
          this.h[c]! >= 21 &&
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
          const cA = this.rng.pick(landInBox);
          const cB = this.rng.pick(landInBox);
          const dist = Math.hypot(this.cellNx(cB) - this.cellNx(cA), this.cellNy(cB) - this.cellNy(cA));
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
        const cA = this.pickCellInRange(rangeX, rangeY);
        const cB = this.pickCellInRange(rangeX, rangeY);
        const dist = Math.hypot(this.cellNx(cB) - this.cellNx(cA), this.cellNy(cB) - this.cellNy(cA));
        start = cA;
        end = cB;
        if (dist >= minSpanFrac && dist <= maxSpanFrac) break;
      }
    }

    // Curved midpoint deflection so tectonic belts and trenches arc organically
    const sx = this.cellNx(start);
    const sy = this.cellNy(start);
    const ex = this.cellNx(end);
    const ey = this.cellNy(end);
    const midX = (sx + ex) * 0.5;
    const midY = (sy + ey) * 0.5;
    const dx = ex - sx;
    const dy = ey - sy;
    const bend = (this.rng.next() - 0.5) * 0.3;
    const wpX = clamp(midX - dy * bend, 0.06, 0.94);
    const wpY = clamp(midY + dx * bend, 0.06, 0.94);
    const waypoint = this.findCellAtNorm(wpX, wpY);

    const walkSegment = (from: number, to: number, used: Set<number>): number[] => {
      const seg: number[] = [];
      let cur = from;
      const tx = this.cellNx(to);
      const ty = this.cellNy(to);
      let guard = 0;
      const maxSteps = Math.ceil(Math.sqrt(this.mesh.cellCount) * 3.5);

      while (cur !== to && guard++ < maxSteps) {
        seg.push(cur);
        used.add(cur);
        const curDist = Math.hypot(tx - this.cellNx(cur), ty - this.cellNy(cur));
        if (curDist < 0.012) break;

        const s = this.mesh.cellNeighborOffsets[cur]!;
        const e = this.mesh.cellNeighborOffsets[cur + 1]!;
        let bestNb = -1;
        let bestScore = Infinity;
        for (let i = s; i < e; i++) {
          const nb = this.mesh.cellNeighborIds[i]!;
          if (used.has(nb) && nb !== to) continue;
          const d = Math.hypot(tx - this.cellNx(nb), ty - this.cellNy(nb));
          // Azgaar FMG ~0.85 distance progress + random jitter
          const progressPenalty = d > curDist * 0.98 ? 0.03 : 0;
          const waterPenalty = preferLand && this.h[nb]! < 20 ? 0.045 : 0;
          const jitter = (this.rng.next() - 0.5) * 0.026;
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
    };

    const used = new Set<number>();
    const firstHalf = walkSegment(start, waypoint, used);
    const secondHalf = walkSegment(waypoint, end, used);
    return [...firstHalf, ...secondHalf.slice(1)];
  }

  addRange(
    count: number,
    heightRange: [number, number],
    rangeX: [number, number],
    rangeY: [number, number],
    preferLand: boolean = true,
  ): void {
    this.hasData = true;

    for (let k = 0; k < count; k++) {
      const spine = this.traceJitteredSpine(rangeX, rangeY, 0.14, 0.48, preferLand);
      if (spine.length < 3) continue;

      const id = this.nextRunId();
      const peakBase = this.rng.range(heightRange[0], heightRange[1]);
      const passPosA = this.rng.range(0.28, 0.48);
      const passPosB = this.rng.range(0.58, 0.78);

      const queue: number[] = [];
      const touched: number[] = [];

      for (let i = 0; i < spine.length; i++) {
        const c = spine[i]!;
        if (this.stamp[c] === id) continue;
        const u = i / Math.max(1, spine.length - 1);
        const endTaper = Math.sin(Math.PI * clamp(u, 0.06, 0.94));
        const passDipA = 1 - 0.44 * Math.exp(-((u - passPosA) ** 2) / 0.0028);
        const passDipB = 1 - 0.4 * Math.exp(-((u - passPosB) ** 2) / 0.0028);
        const ridgeMod =
          0.78 + 0.44 * this.warpNoise.ridge(this.rawNx[c]! * 11 + k * 3.1, this.rawNy[c]! * 11 - k * 2.3, 3);
        const prominence = (0.64 + 0.36 * endTaper) * passDipA * passDipB * ridgeMod;

        this.stamp[c] = id;
        this.change[c] = peakBase * prominence;
        queue.push(c);
        touched.push(c);

        // Sprout occasional lateral spur ridges (Azgaar FMG `i % 6 === 0`)
        if (i % 6 === 0 && i > 1 && i < spine.length - 2) {
          let spurCur = c;
          for (let step = 0; step < 2; step++) {
            const s = this.mesh.cellNeighborOffsets[spurCur]!;
            const e = this.mesh.cellNeighborOffsets[spurCur + 1]!;
            if (e <= s) break;
            const nb = this.mesh.cellNeighborIds[this.rng.int(s, e - 1)]!;
            if (this.stamp[nb] === id) break;
            this.stamp[nb] = id;
            this.change[nb] = this.change[spurCur]! * (0.72 + this.rng.next() * 0.14);
            queue.push(nb);
            touched.push(nb);
            spurCur = nb;
          }
        }
      }

      // True FIFO BFS cross-ridge flank expansion with cell-count-invariant `linePower`
      let head = 0;
      while (head < queue.length) {
        const q = queue[head++]!;
        const curVal = this.change[q]!;
        if (curVal <= 1.8) continue;
        const s = this.mesh.cellNeighborOffsets[q]!;
        const e = this.mesh.cellNeighborOffsets[q + 1]!;
        for (let i = s; i < e; i++) {
          const nb = this.mesh.cellNeighborIds[i]!;
          if (this.stamp[nb] === id) continue;
          const nextVal = Math.pow(curVal, this.linePower) * (0.88 + this.rng.next() * 0.24);
          if (nextVal > 1.6) {
            this.stamp[nb] = id;
            this.change[nb] = nextVal;
            touched.push(nb);
            queue.push(nb);
          }
        }
      }

      for (let i = 0; i < touched.length; i++) {
        const c = touched[i]!;
        const boost = this.change[c]!;
        if (boost <= 0) continue;
        const factor = preferLand ? (this.h[c]! >= 19 ? 1.0 : 0.42) : 1.0;
        this.h[c] = Math.min(99, this.h[c]! + boost * factor);
      }
    }
  }

  addTrough(
    count: number,
    heightRange: [number, number],
    rangeX: [number, number],
    rangeY: [number, number],
  ): void {
    this.hasData = true;

    for (let k = 0; k < count; k++) {
      const spine = this.traceJitteredSpine(rangeX, rangeY, 0.14, 0.48, false);
      if (spine.length < 3) continue;

      const id = this.nextRunId();
      const depthBase = this.rng.range(heightRange[0], heightRange[1]);
      const queue: number[] = [];
      const touched: number[] = [];

      for (let i = 0; i < spine.length; i++) {
        const c = spine[i]!;
        if (this.stamp[c] === id) continue;
        const u = i / Math.max(1, spine.length - 1);
        const taper = 0.52 + 0.48 * Math.sin(Math.PI * u);
        this.stamp[c] = id;
        this.change[c] = depthBase * taper * (0.86 + this.rng.next() * 0.28);
        queue.push(c);
        touched.push(c);
      }

      let head = 0;
      while (head < queue.length) {
        const q = queue[head++]!;
        const curVal = this.change[q]!;
        if (curVal <= 1.6) continue;
        const s = this.mesh.cellNeighborOffsets[q]!;
        const e = this.mesh.cellNeighborOffsets[q + 1]!;
        for (let i = s; i < e; i++) {
          const nb = this.mesh.cellNeighborIds[i]!;
          if (this.stamp[nb] === id) continue;
          const nextVal = Math.pow(curVal, this.linePower) * (0.82 + this.rng.next() * 0.24);
          if (nextVal > 1.5) {
            this.stamp[nb] = id;
            this.change[nb] = nextVal;
            touched.push(nb);
            queue.push(nb);
          }
        }
      }

      for (let i = 0; i < touched.length; i++) {
        const c = touched[i]!;
        this.h[c] = Math.max(0, this.h[c]! - this.change[c]!);
      }
    }
  }

  /**
   * Carves an organic S-curved, 2D-modulated oceanic sound/strait with irregular coves,
   * asymmetric bank widths, and occasional stepping-stone islets (never a parallel canal).
   */
  addStrait(widthParam: number, direction: 'vertical' | 'horizontal'): void {
    this.hasData = true;
    const n = this.mesh.cellCount;
    const gridSpan = Math.sqrt(n);
    const baseHalfWidthFrac =
      widthParam < 1
        ? clamp(widthParam * 1.15, 0.022, 0.18)
        : clamp((widthParam * Math.sqrt(5000 / Math.max(500, n))) / gridSpan, 0.025, 0.15);

    const baseOffset = this.rng.range(0.36, 0.64);
    const sAmp = this.rng.range(0.08, 0.16) * (this.rng.next() < 0.5 ? 1 : -1);
    const sAmp2 = this.rng.range(0.035, 0.075) * (this.rng.next() < 0.5 ? 1 : -1);
    const sPhase = this.rng.range(0, Math.PI * 2);
    const sPhase2 = this.rng.range(0, Math.PI * 2);
    const skew = this.rng.range(-0.18, 0.18);

    for (let c = 0; c < n; c++) {
      const x = this.cellNx(c);
      const y = this.cellNy(c);
      const along = direction === 'vertical' ? y : x;
      const across = direction === 'vertical' ? x : y;

      const fbmWiggle =
        0.075 * this.warpNoise.fbm(x * 3.4 + sPhase, y * 3.4 - sPhase * 0.7, 3);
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
        0.92 + 0.85 * this.warpNoise.fbm(x * 5.6 + 4.1, y * 5.6 - 2.3, 3),
        0.32,
        1.95,
      );
      const bankModPos = clamp(
        0.92 + 0.85 * this.warpNoise.fbm(x * 5.6 - 7.3, y * 5.6 + 5.9, 3),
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
        u < 0.78 && this.warpNoise.ridge(x * 13.5 + sPhase, y * 13.5 - sPhase2, 2) > 0.82
          ? 0.35
          : 1.0;
      const eff = strength * isletKeep;
      const carved = this.h[c]! * (1 - 0.84 * eff) - 11.5 * eff;
      this.h[c] = Math.max(4, carved);
    }
  }

  applyCoastalDetail(amplitude: number = 9.5): void {
    this.hasData = true;
    for (let c = 0; c < this.mesh.cellCount; c++) {
      const x = this.rawNx[c]!;
      const y = this.rawNy[c]!;
      const wx = x + 0.085 * this.warpNoise.fbm(x * 3.1 + 5.2, y * 3.1 - 2.4, 3);
      const wy = y + 0.085 * this.warpNoise.fbm(x * 3.1 - 4.7, y * 3.1 + 6.8, 3);
      const macro = this.warpNoise.fbm(wx * 5.2, wy * 5.2, 4);
      const fine = this.warpNoise.fbm(wx * 14.0 + 11.1, wy * 14.0 - 8.3, 4);

      // Concentrate shoreline articulation near sea level (h ≈ 20) to sculpt bays, capes & islets
      const distFromCoast = Math.abs(this.h[c]! - 20);
      const coastalBand = Math.exp(-(distFromCoast * distFromCoast) / 230);
      const interiorMicro = 0.22;
      const delta = (macro * 0.72 + fine * 0.44) * amplitude * (interiorMicro + coastalBand * 0.98);
      this.h[c] = clamp(this.h[c]! + delta, 0, 100);
    }
  }

  smooth(fr: number = 2): void {
    const f = Math.max(1.05, fr);
    const n = this.mesh.cellCount;
    const next = new Float32Array(n);
    for (let c = 0; c < n; c++) {
      const s = this.mesh.cellNeighborOffsets[c]!;
      const e = this.mesh.cellNeighborOffsets[c + 1]!;
      if (e <= s) {
        next[c] = this.h[c]!;
        continue;
      }
      let sum = 0;
      for (let i = s; i < e; i++) {
        sum += this.h[this.mesh.cellNeighborIds[i]!]!;
      }
      const meanNb = sum / (e - s);
      next[c] = (this.h[c]! * (f - 1) + meanNb) / f;
    }
    this.h.set(next);
  }

  /**
   * Azgaar FMG `mask(power)` without harsh rectangular pillow corners:
   * - `power > 0`: fades outer edges smoothly to ocean (`0`).
   * - `power < 0`: carves an open central sea while preserving outer continental rims.
   */
  mask(power: number): void {
    if (power === 0) return;
    this.hasData = true;
    const absPower = Math.max(0.35, Math.abs(power));
    const invPower = 1 / absPower;
    const smooth01 = (t: number): number => {
      const c = clamp(t, 0, 1);
      return c * c * (3 - 2 * c);
    };

    for (let c = 0; c < this.mesh.cellCount; c++) {
      const rx = this.rawNx[c]!;
      const ry = this.rawNy[c]!;
      const edgeAtten = clamp(16 * rx * (1 - rx) * ry * (1 - ry), 0, 1);
      const wx = clamp(
        rx + 0.055 * edgeAtten * this.warpNoise.fbm(rx * 3.4 + 1.9, ry * 3.4 - 2.7, 3),
        0,
        1,
      );
      const wy = clamp(
        ry + 0.055 * edgeAtten * this.warpNoise.fbm(rx * 3.4 - 4.1, ry * 3.4 + 3.3, 3),
        0,
        1,
      );

      const rectFr = clamp(16 * wx * (1 - wx) * wy * (1 - wy), 0, 1);
      const radDist = Math.hypot((wx - 0.5) * 2, (wy - 0.5) * 2);
      const radialFade = clamp(1 - Math.pow(radDist / 1.08, 3.0), 0, 1);
      const fr = clamp(rectFr * (0.42 + 0.58 * radialFade), 0, 1);

      if (power > 0) {
        // Guarantee a clean ocean margin along outer edges on ocean-surrounded templates
        const oceanRim =
          smooth01(rx / 0.065) *
          smooth01((1 - rx) / 0.065) *
          smooth01(ry / 0.075) *
          smooth01((1 - ry) / 0.075);
        const k = Math.pow(fr, invPower) * oceanRim;
        this.h[c] = this.h[c]! * k;
      } else {
        const k = 1 - Math.pow(fr, invPower);
        this.h[c] = Math.max(4, this.h[c]! * clamp(k * 1.35, 0, 1));
      }
    }
  }

  maskDirectional(anchorEdge: 'W' | 'E' | 'N' | 'S', power: number = 2.0): void {
    this.hasData = true;
    const invPower = 1 / Math.max(0.5, power);
    for (let c = 0; c < this.mesh.cellCount; c++) {
      const x = clamp(
        this.cellNx(c) + 0.04 * this.warpNoise.fbm(this.rawNx[c]! * 3.2, this.rawNy[c]! * 3.2, 3),
        0,
        1,
      );
      const y = clamp(
        this.cellNy(c) + 0.04 * this.warpNoise.fbm(this.rawNx[c]! * 3.2 + 7.1, this.rawNy[c]! * 3.2 - 5.3, 3),
        0,
        1,
      );
      const fx =
        anchorEdge === 'W'
          ? Math.min(1, (1 - x) * 2.25)
          : anchorEdge === 'E'
            ? Math.min(1, x * 2.25)
            : Math.min(1, x * (1 - x) * 4.2);
      const fy =
        anchorEdge === 'S'
          ? Math.min(1, (1 - y) * 2.25)
          : anchorEdge === 'N'
            ? Math.min(1, y * 2.25)
            : Math.min(1, y * (1 - y) * 4.2);
      const raw = clamp(fx * fy, 0, 1);
      this.h[c] = this.h[c]! * Math.pow(raw, invPower);
    }
  }
}

function runTemplateScript(gen: HeightmapGenerator, meta: WorldMeta, rng: Prng): [number, number] {
  const tpl = meta.params.template;

  switch (tpl) {
    case 'continents':
    case 'continent': {
      gen.invert(0.5, 'xy');
      // Two distinct offset continental cores + secondary subcontinents (never a single center blob!)
      gen.addHill(4, [42, 58], [0.15, 0.43], [0.22, 0.78]);
      gen.addHill(4, [42, 58], [0.57, 0.85], [0.20, 0.78]);
      gen.addHill(5, [30, 48], [0.16, 0.84], [0.18, 0.82]);
      gen.addStrait(rng.range(0.042, 0.062), rng.next() < 0.75 ? 'vertical' : 'horizontal');
      gen.addPit(5, [24, 42], [0.15, 0.85], [0.18, 0.82]);
      gen.addTrough(2, [14, 24], [0.18, 0.82], [0.18, 0.82]);
      gen.addRange(4, [50, 68], [0.16, 0.84], [0.18, 0.82], true);
      gen.applyCoastalDetail(10.5);
      gen.smooth(2.4);
      gen.mask(2.9);
      return [0.24, 0.54];
    }

    case 'old-world': {
      gen.invert(0.5, 'xy');
      // Broad Eurasian/Mediterranean-style continental mass spanning E/N/S borders with western ocean & peninsulas
      gen.addHill(6, [44, 60], [0.46, 0.96], [0.10, 0.90]);
      gen.addHill(4, [40, 56], [0.24, 0.70], [0.58, 0.94]);
      gen.addHill(4, [38, 54], [0.26, 0.74], [0.06, 0.36]);
      gen.addHill(5, [28, 46], [0.14, 0.52], [0.18, 0.82]);
      // Western ocean & deep interior Mediterranean/Black seas
      gen.addPit(6, [38, 60], [0.01, 0.20], [0.06, 0.94]);
      gen.addPit(5, [34, 54], [0.24, 0.64], [0.34, 0.64]);
      gen.addTrough(3, [18, 30], [0.18, 0.76], [0.24, 0.74]);
      gen.applyCoastalDetail(10.0);
      gen.smooth(2.4);
      gen.addRange(3, [50, 68], [0.24, 0.90], [0.18, 0.84], true);
      return [0.36, 0.72];
    }

    case 'pangea': {
      gen.invert(0.5, 'xy');
      gen.addHill(6, [42, 58], [0.18, 0.54], [0.20, 0.80]);
      gen.addHill(6, [42, 58], [0.46, 0.82], [0.20, 0.80]);
      gen.addHill(5, [30, 48], [0.15, 0.85], [0.18, 0.82]);
      // Deep Tethys gulf on one flank + coastal embayments
      gen.addPit(3, [34, 54], [0.58, 0.88], [0.36, 0.64]);
      gen.addPit(5, [24, 42], [0.14, 0.86], [0.16, 0.84]);
      gen.addTrough(2, [16, 26], [0.20, 0.80], [0.22, 0.78]);
      gen.addRange(4, [50, 68], [0.18, 0.82], [0.20, 0.80], true);
      gen.applyCoastalDetail(10.5);
      gen.smooth(2.5);
      gen.mask(2.9);
      return [0.42, 0.66];
    }

    case 'archipelago': {
      gen.invert(0.5, 'xy');
      gen.addRange(3, [30, 46], [0.16, 0.84], [0.18, 0.82], false);
      gen.addHill(24, [20, 40], [0.12, 0.88], [0.14, 0.86]);
      gen.addPit(9, [20, 36], [0.10, 0.90], [0.12, 0.88]);
      gen.addStrait(0.05, rng.next() < 0.5 ? 'vertical' : 'horizontal');
      gen.applyCoastalDetail(11.5);
      gen.smooth(2.0);
      gen.mask(2.4);
      return [0.09, 0.30];
    }

    case 'shattered': {
      gen.invert(0.5, 'xy');
      gen.addHill(18, [30, 52], [0.12, 0.88], [0.14, 0.86]);
      gen.addStrait(0.045, 'vertical');
      gen.addStrait(0.042, 'horizontal');
      gen.addTrough(4, [18, 30], [0.14, 0.86], [0.16, 0.84]);
      gen.addPit(7, [24, 42], [0.12, 0.88], [0.14, 0.86]);
      gen.addRange(3, [46, 62], [0.16, 0.84], [0.18, 0.82], true);
      gen.applyCoastalDetail(11.0);
      gen.smooth(2.0);
      gen.mask(2.7);
      return [0.18, 0.44];
    }

    case 'fractious': {
      gen.invert(0.5, 'xy');
      gen.addHill(18, [34, 56], [0.06, 0.94], [0.08, 0.92]);
      gen.addTrough(5, [22, 36], [0.08, 0.92], [0.10, 0.90]);
      gen.addPit(7, [28, 48], [0.10, 0.90], [0.12, 0.88]);
      gen.addStrait(0.038, rng.next() < 0.5 ? 'vertical' : 'horizontal');
      gen.applyCoastalDetail(10.5);
      gen.smooth(2.2);
      gen.addRange(4, [46, 64], [0.10, 0.90], [0.12, 0.88], true);
      return [0.28, 0.58];
    }

    case 'mediterranean':
    case 'inland-sea': {
      gen.invert(0.5, 'xy');
      // Broad outer continental landmass with negative central-sea mask + irregular gulfs & peninsulas
      gen.modify('all', 28, 1.0);
      gen.addHill(6, [34, 52], [0.06, 0.94], [0.74, 0.97]);
      gen.addHill(6, [34, 52], [0.06, 0.94], [0.03, 0.26]);
      gen.addHill(4, [34, 52], [0.03, 0.24], [0.20, 0.80]);
      gen.addHill(4, [34, 52], [0.76, 0.97], [0.20, 0.80]);
      // Peninsulas (Iberia/Italy/Greece/Anatolia style) jutting partway toward center
      gen.addHill(4, [24, 38], [0.18, 0.82], [0.66, 0.80]);
      gen.addHill(3, [22, 34], [0.20, 0.80], [0.20, 0.34]);
      gen.mask(-2.4);
      // Deep irregular central Mediterranean basin + western Gibraltar-style strait opening
      gen.addPit(8, [34, 56], [0.28, 0.72], [0.30, 0.70]);
      gen.addTrough(2, [18, 30], [0.24, 0.76], [0.28, 0.72]);
      gen.addPit(3, [40, 58], [0.0, 0.22], [0.42, 0.58]);
      gen.applyCoastalDetail(9.8);
      gen.smooth(2.2);
      // Hinterland mountain belts along northern (Alpine) and southern (Atlas/Taurus) rims
      gen.addRange(2, [46, 64], [0.12, 0.88], [0.72, 0.94], true);
      gen.addRange(1, [44, 60], [0.14, 0.88], [0.06, 0.28], true);
      return [0.32, 0.68];
    }

    case 'peninsula': {
      gen.invert(0.5, 'xy');
      const verticalAxis = rng.next() < 0.35;
      if (!verticalAxis) {
        gen.addHill(5, [48, 64], [0.02, 0.22], [0.14, 0.86]);
        gen.addHill(6, [36, 52], [0.18, 0.72], [0.24, 0.76]);
        gen.addHill(5, [20, 36], [0.38, 0.86], [0.18, 0.82]);
        gen.addPit(7, [24, 42], [0.16, 0.86], [0.14, 0.86]);
        gen.addTrough(2, [14, 24], [0.18, 0.82], [0.18, 0.82]);
        gen.applyCoastalDetail(10.2);
        gen.smooth(2.2);
        gen.maskDirectional('W', 1.95);
        gen.addRange(2, [44, 60], [0.08, 0.74], [0.22, 0.78], true);
      } else {
        gen.addHill(5, [48, 64], [0.14, 0.86], [0.02, 0.22]);
        gen.addHill(6, [36, 52], [0.24, 0.76], [0.18, 0.72]);
        gen.addHill(5, [20, 36], [0.18, 0.82], [0.38, 0.86]);
        gen.addPit(7, [24, 42], [0.14, 0.86], [0.16, 0.86]);
        gen.addTrough(2, [14, 24], [0.18, 0.82], [0.18, 0.82]);
        gen.applyCoastalDetail(10.2);
        gen.smooth(2.2);
        gen.maskDirectional('S', 1.95);
        gen.addRange(2, [44, 60], [0.22, 0.78], [0.08, 0.74], true);
      }
      return [0.18, 0.56];
    }

    case 'isthmus': {
      gen.invert(0.5, 'xy');
      // Continental anchors in NW and SE corners connected by a winding S-curved land bridge
      gen.addHill(7, [48, 64], [0.03, 0.36], [0.60, 0.96]);
      gen.addHill(7, [48, 64], [0.64, 0.97], [0.04, 0.40]);
      for (let i = 0; i < 8; i++) {
        const t = (i + 0.5) / 8;
        const bx = clamp(0.18 + t * 0.64 + 0.07 * Math.sin(t * Math.PI * 2), 0.12, 0.88);
        const by = clamp(0.82 - t * 0.64 + 0.07 * Math.cos(t * Math.PI * 2), 0.12, 0.88);
        const c = gen.findCellAtNorm(bx, by);
        gen.addOneHillAtCell(c, rng.range(36, 52), false);
      }
      // Sculpt irregular bays along SW and NE flanking oceans
      gen.addPit(4, [20, 36], [0.06, 0.40], [0.06, 0.40]);
      gen.addPit(4, [20, 36], [0.60, 0.94], [0.60, 0.94]);
      gen.applyCoastalDetail(9.5);
      gen.smooth(2.2);
      gen.addRange(2, [42, 60], [0.12, 0.88], [0.12, 0.88], true);
      return [0.18, 0.52];
    }

    case 'high-island': {
      gen.invert(0.5, 'xy');
      // Rugged asymmetric island with flanking peninsulas, satellite islets, and highland cordillera
      gen.addHill(5, [38, 56], [0.24, 0.54], [0.26, 0.72]);
      gen.addHill(5, [34, 52], [0.46, 0.76], [0.28, 0.74]);
      gen.addHill(6, [20, 36], [0.16, 0.84], [0.18, 0.82]);
      gen.addPit(6, [22, 40], [0.16, 0.84], [0.18, 0.82]);
      gen.addTrough(2, [14, 24], [0.20, 0.80], [0.20, 0.80]);
      gen.addRange(2, [54, 70], [0.24, 0.76], [0.26, 0.74], true);
      gen.applyCoastalDetail(10.8);
      gen.smooth(2.2);
      gen.mask(2.6);
      return [0.17, 0.40];
    }

    case 'low-island': {
      gen.invert(0.5, 'xy');
      gen.addHill(5, [36, 52], [0.22, 0.54], [0.24, 0.74]);
      gen.addHill(5, [34, 50], [0.46, 0.78], [0.26, 0.76]);
      gen.addHill(6, [20, 34], [0.16, 0.84], [0.18, 0.82]);
      gen.addPit(7, [22, 38], [0.18, 0.82], [0.20, 0.80]);
      gen.addTrough(2, [12, 22], [0.20, 0.80], [0.22, 0.78]);
      gen.addRange(1, [36, 48], [0.26, 0.74], [0.28, 0.72], true);
      gen.applyCoastalDetail(10.5);
      gen.smooth(2.4);
      gen.mask(2.6);
      return [0.17, 0.40];
    }

    case 'volcano': {
      gen.invert(0.5, 'xy');
      // Asymmetric volcanic island group: main rift massif + secondary island cone + lava-delta peninsulas + collapsed caldera bay
      gen.addHill(4, [38, 54], [0.28, 0.52], [0.34, 0.66]);
      gen.addHill(4, [30, 46], [0.54, 0.76], [0.26, 0.64]);
      gen.addHill(5, [20, 34], [0.18, 0.82], [0.20, 0.80]);
      // Deep Santorini/Krakatoa-style collapsed flank caldera bay & inter-island channels
      gen.addPit(2, [38, 58], [0.42, 0.58], [0.38, 0.62]);
      gen.addPit(5, [24, 42], [0.20, 0.80], [0.20, 0.80]);
      gen.addTrough(2, [16, 28], [0.24, 0.76], [0.24, 0.76]);
      // Towering stratovolcano summit ridge along the main volcanic massif
      gen.addRange(2, [58, 74], [0.28, 0.72], [0.30, 0.70], true);
      gen.applyCoastalDetail(11.2);
      gen.smooth(1.9);
      gen.mask(2.7);
      return [0.10, 0.30];
    }

    case 'atoll': {
      gen.invert(0.5, 'xy');
      // Broken ring of coral/reef islands and motus surrounding a deep central marine lagoon
      const ringCount = 24;
      const gapA = rng.range(0, Math.PI * 2);
      const gapB = gapA + rng.range(2.1, 3.8);
      for (let i = 0; i < ringCount; i++) {
        const theta = (i / ringCount) * Math.PI * 2 + rng.range(-0.08, 0.08);
        const dA = Math.abs(Math.atan2(Math.sin(theta - gapA), Math.cos(theta - gapA)));
        const dB = Math.abs(Math.atan2(Math.sin(theta - gapB), Math.cos(theta - gapB)));
        if (dA < 0.24 || dB < 0.20) continue; // Reef-pass channels into lagoon!

        const rx = 0.28 + rng.range(-0.04, 0.05);
        const ry = 0.28 + rng.range(-0.04, 0.05);
        const cx = clamp(0.5 + Math.cos(theta) * rx, 0.14, 0.86);
        const cy = clamp(0.5 + Math.sin(theta) * ry, 0.14, 0.86);
        gen.addOneHillAtCell(gen.findCellAtNorm(cx, cy), rng.range(24, 42), false);
      }
      // Deep central lagoon + reef-pass troughs
      gen.addPit(6, [36, 56], [0.36, 0.64], [0.36, 0.64]);
      gen.addTrough(2, [18, 30], [0.24, 0.76], [0.24, 0.76]);
      gen.applyCoastalDetail(8.8);
      gen.smooth(1.8);
      gen.mask(2.5);
      return [0.05, 0.22];
    }

    case 'taklamakan': {
      gen.invert(0.5, 'xy');
      // Towering perimeter mountain belts enclosing a vast arid interior Tarim-style basin,
      // with a coastal sea margin along one corner/edge
      gen.modify('all', 25, 1.0);
      gen.addHill(5, [34, 52], [0.12, 0.94], [0.74, 0.96]);
      gen.addHill(5, [34, 52], [0.12, 0.94], [0.04, 0.26]);
      gen.addHill(4, [34, 52], [0.74, 0.96], [0.22, 0.78]);
      gen.addHill(3, [30, 46], [0.16, 0.38], [0.26, 0.74]);
      // Depress interior Tarim basin into flat low desert/steppe plain (just above sea level)
      gen.addPit(6, [10, 20], [0.34, 0.68], [0.34, 0.66]);
      // Carve western coastal sea margin so ocean advection & coastline irregularity exist
      gen.addPit(6, [38, 58], [0.0, 0.18], [0.06, 0.94]);
      gen.applyCoastalDetail(8.8);
      gen.smooth(2.2);
      gen.addRange(4, [50, 68], [0.16, 0.92], [0.10, 0.90], true);
      return [0.52, 0.88];
    }
  }
}

function calibrateSeaContour(
  gen: HeightmapGenerator,
  mesh: MeshGraph,
  minFrac: number,
  maxFrac: number,
  boundaryOpen: boolean,
): void {
  const n = mesh.cellCount;
  let landCount = 0;
  for (let c = 0; c < n; c++) {
    if (!boundaryOpen && mesh.cellBoundaryFlags[c] === 1) continue;
    if (gen.h[c]! >= 20) landCount++;
  }
  const frac = landCount / n;
  if (frac >= minFrac && frac <= maxFrac) return;

  const targetFrac = frac < minFrac ? minFrac + (maxFrac - minFrac) * 0.22 : maxFrac - (maxFrac - minFrac) * 0.22;
  const interior: number[] = [];
  for (let c = 0; c < n; c++) {
    if (!boundaryOpen && mesh.cellBoundaryFlags[c] === 1) continue;
    interior.push(gen.h[c]!);
  }
  if (interior.length === 0) return;
  interior.sort((a, b) => a - b);
  const idx = clamp(Math.floor((1 - targetFrac) * interior.length), 0, interior.length - 1);
  const rawSeaH = interior[idx]!;
  if (rawSeaH <= 1.5) {
    const shift = 20 - rawSeaH;
    for (let c = 0; c < n; c++) {
      if (gen.h[c]! > 0.2) {
        gen.h[c] = clamp(gen.h[c]! + shift, 0, 99);
      }
    }
    return;
  }
  const currentSeaH = Math.max(2, rawSeaH);
  const scale = 20 / currentSeaH;

  for (let c = 0; c < n; c++) {
    const v = gen.h[c]!;
    if (v < currentSeaH * 1.5) {
      gen.h[c] = clamp(v * scale, 0, 99);
    } else {
      gen.h[c] = clamp(v + (20 - currentSeaH) * 0.55, 0, 99);
    }
  }
}

function fmgHeightToMeters(h: number): number {
  if (h >= 20) {
    const t = Math.min(1, (h - 20) / 80);
    // Lowland-rich FMG hypsometric curve: broad plains (5..450m), foothills (450..1200m),
    // and sharp alpine peaks (1200..4100m) along tectonic ranges.
    return 6 + Math.pow(t, 2.2) * 4080;
  }
  const d = Math.min(1, (20 - h) / 20);
  if (d <= 0.25) {
    // Continental shelf (-15m .. -240m)
    return -15 - (d / 0.25) * 225;
  }
  if (d <= 0.60) {
    // Continental slope (-240m .. -1800m)
    return -240 - ((d - 0.25) / 0.35) * 1560;
  }
  // Abyssal plain (-1800m .. -3950m)
  return -1800 - ((d - 0.60) / 0.40) * 2150;
}

function cleanUpCoastline(gen: HeightmapGenerator, mesh: MeshGraph): void {
  const n = mesh.cellCount;
  const next = Float32Array.from(gen.h);
  for (let c = 0; c < n; c++) {
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    const deg = e - s;
    if (deg < 3) continue;
    let landNb = 0;
    for (let i = s; i < e; i++) {
      if (gen.h[mesh.cellNeighborIds[i]!]! >= 20) landNb++;
    }
    const isLand = gen.h[c]! >= 20;
    // Remove isolated 1-cell coastal confetti skerries & 1-cellcoastal pinholes (Azgaar FMG cleanUp)
    if (isLand && landNb === 0) {
      next[c] = 16;
    } else if (!isLand && landNb >= deg - 1 && gen.h[c]! > 14) {
      next[c] = 21;
    }
  }
  gen.h.set(next);
}

export function generateTopology(state: WorldState): void {
  const { meta, mesh, cells } = state;
  const tpl = meta.params.template;
  const boundaryOpen = BOUNDARY_OPEN_TEMPLATES.has(tpl);

  const rng = createPrng(deriveSeed(meta.worldSeed, 'stage:topology'));
  const microNoise = createNoise2D(deriveSeed(meta.worldSeed, 'stage:topology-detail'));

  const gen = new HeightmapGenerator(mesh, meta, rng);
  const [minFrac, maxFrac] = runTemplateScript(gen, meta, rng);
  calibrateSeaContour(gen, mesh, minFrac, maxFrac, boundaryOpen);
  cleanUpCoastline(gen, mesh);

  // Post-calibration gentle relief scaling for low-island & atoll so peaks stay gentle uplands
  if (tpl === 'low-island') {
    gen.modify('land', 3, 0.68);
  } else if (tpl === 'atoll') {
    gen.modify('land', 1, 0.48);
  }

  const { minLon, minLat, maxLon, maxLat } = meta.bounds;
  const spanLon = Math.max(1e-6, maxLon - minLon);
  const spanLat = Math.max(1e-6, maxLat - minLat);

  for (let c = 0; c < mesh.cellCount; c++) {
    if ((cells.pinnedMask[c]! & PIN_ELEVATION) !== 0) continue;

    const nx = (mesh.cellLon[c]! - minLon) / spanLon;
    const ny = (mesh.cellLat[c]! - minLat) / spanLat;
    const detail = microNoise.fbm(nx * 16.0, ny * 16.0, 3);
    const ridgeDetail = microNoise.ridge(nx * 22.0 + 3.7, ny * 22.0 - 4.9, 3);

    let hVal = gen.h[c]!;
    if (!boundaryOpen && mesh.cellBoundaryFlags[c] === 1) {
      hVal = Math.min(hVal, 12);
    }

    const baseMeters = fmgHeightToMeters(hVal);
    const mountainRelief = baseMeters > 900 ? (ridgeDetail - 0.35) * 260 : 0;
    let elevMeters =
      baseMeters +
      (baseMeters >= 0 ? detail * 26 + mountainRelief : detail * 90) +
      meta.params.seaLevelOffsetMeters;

    if (hVal >= 20 && meta.params.seaLevelOffsetMeters >= 0 && elevMeters < 5) {
      elevMeters = 5;
    } else if (hVal < 20 && meta.params.seaLevelOffsetMeters <= 0 && elevMeters > -8) {
      elevMeters = -8;
    }

    if (!boundaryOpen && mesh.cellBoundaryFlags[c] === 1) {
      elevMeters = Math.min(elevMeters, -120);
    }

    cells.elevationMeters[c] = elevMeters;
  }
}
