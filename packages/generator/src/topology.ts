import { Delaunay } from 'd3-delaunay';
import {
  createEmptyWorldCells,
  createPrng,
  createWorldMeta,
  decomposeAspectId,
  deriveSeed,
  getFormatLandscapeRatio,
  lonLatToMercatorNormalized,
  PIN_ELEVATION,
  type LandmassTemplate,
  type MeshGraph,
  type Prng,
  type WorldMeta,
  type WorldState,
} from '@fantasy-maps/core';
import { buildMesh, invertSheetUvRotation, rotateSheetUvCw } from './mesh.js';
import { createNoise2D } from './noise.js';
import {
  finalizeTectonicVolcanoes,
  generateTectonicTopology,
  TECTONIC_TEMPLATES,
} from './tectonics.js';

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
  readonly rawNx: Float32Array;
  readonly rawNy: Float32Array;
  private readonly mesh: MeshGraph;
  private readonly meta: WorldMeta;
  private readonly rng: Prng;
  private readonly blobPower: number;
  private readonly linePower: number;
  private readonly landscapeRatio: number;
  private readonly gridHints: Int32Array;
  private readonly change: Float32Array;
  private readonly stamp: Uint32Array;
  private runId: number = 0;
  private flipX: boolean = false;
  private flipY: boolean = false;
  private hasData: boolean = false;
  private readonly warpNoise: ReturnType<typeof createNoise2D>;
  private readonly islandLandCells: number[] = [];
  private readonly islandMoatCells: number[] = [];
  private readonly straitChannelCells: number[] = [];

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

    const formatId =
      meta.params.formatId ?? decomposeAspectId(meta.params.aspectPreset ?? '16:9').format;
    this.landscapeRatio = getFormatLandscapeRatio(formatId);

    this.rawNx = new Float32Array(n);
    this.rawNy = new Float32Array(n);

    if (
      mesh.canonicalCellU &&
      mesh.canonicalCellV &&
      mesh.canonicalCellU.length === n &&
      mesh.canonicalCellV.length === n
    ) {
      this.rawNx.set(mesh.canonicalCellU);
      this.rawNy.set(mesh.canonicalCellV);
    } else {
      const { minLon, minLat, maxLon, maxLat } = meta.bounds;
      const [nxMin, nySouth] = lonLatToMercatorNormalized(minLon, minLat);
      const [nxMax, nyNorth] = lonLatToMercatorNormalized(maxLon, maxLat);
      const spanNx = Math.abs(nxMax - nxMin) > 1e-9 ? nxMax - nxMin : 1e-9;
      const spanNy = Math.abs(nyNorth - nySouth) > 1e-9 ? nyNorth - nySouth : -1e-9;
      const rawRot =
        meta.params.rotationQuarterTurns ?? (meta.params.orientation === 'portrait' ? 1 : 0);
      const rot = (((rawRot % 4) + 4) % 4) as 0 | 1 | 2 | 3;

      for (let c = 0; c < n; c++) {
        const [nx, ny] = lonLatToMercatorNormalized(mesh.cellLon[c]!, mesh.cellLat[c]!);
        const su = clamp((nx - nxMin) / spanNx, 0, 1);
        const sv = clamp((ny - nySouth) / spanNy, 0, 1);
        const [u, v] = invertSheetUvRotation(su, sv, rot);
        this.rawNx[c] = u;
        this.rawNy[c] = v;
      }
    }

    this.gridHints = new Int32Array(GRID_DIM * GRID_DIM);
    this.gridHints.fill(-1);

    for (let c = 0; c < n; c++) {
      const x = this.rawNx[c]!;
      const y = this.rawNy[c]!;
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

  sculptAtollRing(): void {
    this.hasData = true;
    const gapA = this.rng.range(0, Math.PI * 2);
    const gapB = gapA + this.rng.range(2.2, 3.9);
    const ellipX = this.rng.range(0.27, 0.33);
    const ellipY = this.rng.range(0.27, 0.33);
    const tilt = this.rng.range(-0.45, 0.45);
    const cosT = Math.cos(tilt);
    const sinT = Math.sin(tilt);

    for (let c = 0; c < this.mesh.cellCount; c++) {
      const dx = this.cellNx(c) - 0.5;
      const dy = this.cellNy(c) - 0.5;
      const ux = (dx * cosT + dy * sinT) / ellipX;
      const uy = (-dx * sinT + dy * cosT) / ellipY;
      const rx = this.rawNx[c]!;
      const ry = this.rawNy[c]!;
      const warpR = 0.16 * this.warpNoise.fbm(rx * 5.2 + 1.9, ry * 5.2 - 2.7, 3);
      const r = Math.hypot(ux, uy) + warpR;
      const theta = Math.atan2(uy, ux);
      const dA = Math.abs(Math.atan2(Math.sin(theta - gapA), Math.cos(theta - gapA)));
      const dB = Math.abs(Math.atan2(Math.sin(theta - gapB), Math.cos(theta - gapB)));
      const inPass = dA < 0.22 || dB < 0.16;

      if (r < 0.62) {
        this.h[c] = clamp(8 + r * 9, 4, 15);
      } else if (r <= 1.24 && !inPass) {
        const crest = 1 - Math.abs(r - 0.93) / 0.31;
        const motuMod = 0.72 + 0.55 * this.warpNoise.fbm(rx * 11.5 - 4.1, ry * 11.5 + 3.3, 3);
        this.h[c] = clamp(14 + crest * 22 * motuMod, 10, 42);
      } else if (inPass && r <= 1.32) {
        this.h[c] = 9;
      } else {
        const outer = clamp((r - 1.24) / 0.6, 0, 1);
        this.h[c] = clamp(13 * (1 - outer) + 3, 2, 14);
      }
    }

    const ringCount = 18;
    for (let i = 0; i < ringCount; i++) {
      const theta = (i / ringCount) * Math.PI * 2 + this.rng.range(-0.08, 0.08);
      const dA = Math.abs(Math.atan2(Math.sin(theta - gapA), Math.cos(theta - gapA)));
      const dB = Math.abs(Math.atan2(Math.sin(theta - gapB), Math.cos(theta - gapB)));
      if (dA < 0.28 || dB < 0.22) continue;
      const lx = Math.cos(theta) * ellipX * 0.93;
      const ly = Math.sin(theta) * ellipY * 0.93;
      const cx = clamp(0.5 + lx * cosT - ly * sinT, 0.14, 0.86);
      const cy = clamp(0.5 + lx * sinT + ly * cosT, 0.14, 0.86);
      this.addOneHillAtCell(this.findCellAtNorm(cx, cy), this.rng.range(10, 20), false);
    }
  }

  /**
   * Greedy Delaunay walk in canonical `[0, R] × [0, 1]` space so nearest-cell lookup is 100%
   * invariant to `mapWidthKm`, `climateBand`, `temperatureOffsetC`, and `rotationQuarterTurns`.
   */
  private findCanonicalCell(uTarget: number, vTarget: number, hintCell: number): number {
    const R = this.landscapeRatio;
    const tx = uTarget * R;
    const ty = vTarget;
    let cur = Math.max(0, Math.min(this.mesh.cellCount - 1, hintCell));
    let dx = this.rawNx[cur]! * R - tx;
    let dy = this.rawNy[cur]! - ty;
    let bestDist = dx * dx + dy * dy;

    let guard = 0;
    while (guard++ < this.mesh.cellCount) {
      let improved = false;
      const s = this.mesh.cellNeighborOffsets[cur]!;
      const e = this.mesh.cellNeighborOffsets[cur + 1]!;
      for (let i = s; i < e; i++) {
        const nb = this.mesh.cellNeighborIds[i]!;
        const ndx = this.rawNx[nb]! * R - tx;
        const ndy = this.rawNy[nb]! - ty;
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

  /**
   * Maps template normalized `(tx, ty)` in `[0..1]^2` (respecting `invert` axes) to nearest cell in O(1).
   */
  findCellAtNorm(tx: number, ty: number): number {
    const rx = clamp(this.flipX ? 1 - tx : tx, 0.001, 0.999);
    const ry = clamp(this.flipY ? 1 - ty : ty, 0.001, 0.999);
    const gx = Math.min(GRID_DIM - 1, Math.floor(rx * GRID_DIM));
    const gy = Math.min(GRID_DIM - 1, Math.floor(ry * GRID_DIM));
    const hint = this.gridHints[gy * GRID_DIM + gx]!;
    return this.findCanonicalCell(rx, ry, hint);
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
    for (let c = 0; c < n; c++) {
      const sx = doX ? 1 - this.rawNx[c]! : this.rawNx[c]!;
      const sy = doY ? 1 - this.rawNy[c]! : this.rawNy[c]!;
      const gx = Math.min(GRID_DIM - 1, Math.floor(sx * GRID_DIM));
      const gy = Math.min(GRID_DIM - 1, Math.floor(sy * GRID_DIM));
      const src = this.findCanonicalCell(sx, sy, this.gridHints[gy * GRID_DIM + gx]!);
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
          const fbmBias =
            1 +
            0.04 *
              this.warpNoise.fbm(
                this.rawNx[nb]! * 5.2 - (id & 63) * 1.19,
                this.rawNy[nb]! * 5.2 + (id & 63) * 1.43,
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
        this.h[c] = Math.max(0, this.h[c]! - this.change[c]!);
      }
    }
  }

  private walkCellSegment(
    from: number,
    to: number,
    used: Set<number>,
    preferLand: boolean,
  ): number[] {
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
          const dist = Math.hypot(
            this.cellNx(cB) - this.cellNx(cA),
            this.cellNy(cB) - this.cellNy(cA),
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
        const cA = this.pickCellInRange(rangeX, rangeY);
        const cB = this.pickCellInRange(rangeX, rangeY);
        const dist = Math.hypot(
          this.cellNx(cB) - this.cellNx(cA),
          this.cellNy(cB) - this.cellNy(cA),
        );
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
    const bend = (this.rng.next() - 0.5) * 0.32;
    const wpX = clamp(midX - dy * bend, 0.04, 0.96);
    const wpY = clamp(midY + dx * bend, 0.04, 0.96);
    const waypoint = this.findCellAtNorm(wpX, wpY);

    const used = new Set<number>();
    const firstHalf = this.walkCellSegment(start, waypoint, used, preferLand);
    const secondHalf = this.walkCellSegment(waypoint, end, used, preferLand);
    return [...firstHalf, ...secondHalf.slice(1)];
  }

  private expandRidgeAlongSpine(
    spine: number[],
    peakBase: number,
    preferLand: boolean,
    ridgeSalt: number,
  ): void {
    if (spine.length < 3) return;
    const id = this.nextRunId();
    const passPosA = this.rng.range(0.28, 0.48);
    const passPosB = this.rng.range(0.58, 0.78);

    const queue: number[] = [];
    const touched: number[] = [];

    for (let i = 0; i < spine.length; i++) {
      const c = spine[i]!;
      if (this.stamp[c] === id) continue;
      const u = i / Math.max(1, spine.length - 1);
      const endTaper = Math.sin(Math.PI * clamp(u, 0.06, 0.94));
      const passDipA = 1 - 0.42 * Math.exp(-((u - passPosA) ** 2) / 0.0028);
      const passDipB = 1 - 0.38 * Math.exp(-((u - passPosB) ** 2) / 0.0028);
      const ridgeMod =
        0.78 +
        0.44 *
          this.warpNoise.ridge(
            this.rawNx[c]! * 11 + ridgeSalt * 3.1,
            this.rawNy[c]! * 11 - ridgeSalt * 2.3,
            3,
          );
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
      this.expandRidgeAlongSpine(
        spine,
        this.rng.range(heightRange[0], heightRange[1]),
        preferLand,
        k,
      );
    }
  }

  /**
   * Adds an oblique curved peninsular mountain/hill spine between `(tx0, ty0)` and `(tx1, ty1)`.
   */
  addPeninsulaSpine(
    tx0: number,
    ty0: number,
    tx1: number,
    ty1: number,
    peakH: number,
    salt: number,
  ): void {
    this.hasData = true;
    const dx = tx1 - tx0;
    const dy = ty1 - ty0;
    const bend = (this.rng.next() - 0.5) * 0.36;
    const wpX = clamp((tx0 + tx1) * 0.5 - dy * bend, 0.05, 0.95);
    const wpY = clamp((ty0 + ty1) * 0.5 + dx * bend, 0.05, 0.95);
    const cStart = this.findCellAtNorm(tx0, ty0);
    const cMid = this.findCellAtNorm(wpX, wpY);
    const cEnd = this.findCellAtNorm(tx1, ty1);
    const used = new Set<number>();
    const s1 = this.walkCellSegment(cStart, cMid, used, false);
    const s2 = this.walkCellSegment(cMid, cEnd, used, false);
    this.expandRidgeAlongSpine([...s1, ...s2.slice(1)], peakH, false, salt);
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

  /**
   * Carves an organic crooked/curved Mediterranean gateway strait using a bent FBM-warped
   * Delaunay BFS channel connecting the central marine basin out to `cellBoundaryFlags === 1` open ocean.
   */
  carveCrookedMediterraneanStrait(): void {
    this.hasData = true;
    const mouthY = this.rng.range(0.38, 0.62);
    const kneeSign = this.rng.next() < 0.5 ? 1 : -1;
    const knee1Y = clamp(mouthY + kneeSign * this.rng.range(0.09, 0.14), 0.24, 0.76);
    const knee2Y = clamp(mouthY - kneeSign * this.rng.range(0.04, 0.09), 0.32, 0.68);
    const innerY = clamp(0.49 + this.rng.range(-0.06, 0.06), 0.38, 0.62);

    // 1. Organic FBM-warped outer oceanic funnel gulf opening onto the gateway border (tx = 0)
    for (let c = 0; c < this.mesh.cellCount; c++) {
      const tx = this.cellNx(c);
      if (tx > 0.22) continue;
      const ty = this.cellNy(c);
      const rx = this.rawNx[c]!;
      const ry = this.rawNy[c]!;
      const warp = 0.32 * this.warpNoise.fbm(rx * 5.4 + 2.1, ry * 5.4 - 3.7, 3);
      const dBay = Math.hypot(tx / 0.115, (ty - mouthY) / 0.20) + warp;
      if (dBay < 1.0) {
        const u = clamp(1 - dBay, 0, 1);
        const s = u * u * (3 - 2 * u);
        this.h[c] = this.h[c]! * (1 - s) + (5.5 + 4.5 * (1 - s)) * s;
        if (dBay < 0.78) {
          this.straitChannelCells.push(c);
        }
      }
    }

    // 2. Bent multi-segment Delaunay spine from outer gulf into central Mediterranean sea
    const wp0 = this.findCellAtNorm(0.02, mouthY);
    const wp1 = this.findCellAtNorm(0.14, knee1Y);
    const wp2 = this.findCellAtNorm(0.27, knee2Y);
    const wp3 = this.findCellAtNorm(0.42, innerY);

    const used = new Set<number>();
    const segA = this.walkCellSegment(wp0, wp1, used, false);
    const segB = this.walkCellSegment(wp1, wp2, used, false);
    const segC = this.walkCellSegment(wp2, wp3, used, false);
    const spine = [...segA, ...segB.slice(1), ...segC.slice(1)];

    // 3. FBM-modulated BFS channel expansion so bank widths curve and flare asymmetrically
    const id = this.nextRunId();
    const queue: number[] = [];
    const distHops = new Int16Array(this.mesh.cellCount);
    distHops.fill(-1);
    const cellScale = Math.sqrt(this.mesh.cellCount / 3000);
    const baseRadiusHops = Math.max(1.8, 2.7 * cellScale);

    for (let i = 0; i < spine.length; i++) {
      const c = spine[i]!;
      if (this.stamp[c] === id) continue;
      this.stamp[c] = id;
      distHops[c] = 0;
      queue.push(c);
      this.straitChannelCells.push(c);
      this.h[c] = Math.min(this.h[c]!, 6.5);
    }

    let head = 0;
    while (head < queue.length) {
      const q = queue[head++]!;
      const curHop = distHops[q]!;
      const s = this.mesh.cellNeighborOffsets[q]!;
      const e = this.mesh.cellNeighborOffsets[q + 1]!;
      for (let i = s; i < e; i++) {
        const nb = this.mesh.cellNeighborIds[i]!;
        if (this.stamp[nb] === id) continue;
        const nextHop = curHop + 1;
        const rx = this.rawNx[nb]!;
        const ry = this.rawNy[nb]!;
        const tx = this.cellNx(nb);
        const flare = 1 + 0.55 * Math.pow(clamp((tx - 0.15) / 0.24, -1, 1), 2);
        const fbmWidth =
          1 + 0.58 * this.warpNoise.fbm(rx * 6.8 - 3.9, ry * 6.8 + 5.1, 3);
        const maxHops = baseRadiusHops * flare * clamp(fbmWidth, 0.55, 1.65);
        if (nextHop <= maxHops + 1.2) {
          this.stamp[nb] = id;
          distHops[nb] = nextHop;
          queue.push(nb);
          if (nextHop <= Math.max(1, Math.round(baseRadiusHops * 0.55))) {
            this.straitChannelCells.push(nb);
          }
          const t = clamp(1 - nextHop / (maxHops + 1.2), 0, 1);
          const smoothT = t * t * (3 - 2 * t);
          const targetDepth = 7.0 + 7.0 * (1 - smoothT);
          this.h[nb] = this.h[nb]! * (1 - smoothT) + Math.min(this.h[nb]!, targetDepth) * smoothT;
        }
      }
    }
  }

  /**
   * Stamps an irregular multi-cell Mediterranean island (`6..10` dry-land cells) where every cell
   * has `>= 2` land neighbors (surviving 1-cell spike cleanup) and a 1-ring marine moat guard.
   */
  stampIslandCluster(tx: number, ty: number, peakH: number, targetCells: number = 7): void {
    this.hasData = true;
    const center = this.findCellAtNorm(tx, ty);
    if (this.mesh.cellBoundaryFlags[center] === 1) return;

    const straitSet = new Set<number>(this.straitChannelCells);
    if (straitSet.has(center)) return;

    const isAdjacent = (a: number, b: number): boolean => {
      const s = this.mesh.cellNeighborOffsets[a]!;
      const e = this.mesh.cellNeighborOffsets[a + 1]!;
      for (let i = s; i < e; i++) {
        if (this.mesh.cellNeighborIds[i] === b) return true;
      }
      return false;
    };

    // Seed with a 3-cell mutually-adjacent Delaunay triangle so every island cell has >= 2 land neighbors
    let seedB = -1;
    let seedC = -1;
    const s0 = this.mesh.cellNeighborOffsets[center]!;
    const e0 = this.mesh.cellNeighborOffsets[center + 1]!;
    for (let i = s0; i < e0 && seedB < 0; i++) {
      const nb1 = this.mesh.cellNeighborIds[i]!;
      if (this.mesh.cellBoundaryFlags[nb1] === 1 || straitSet.has(nb1)) continue;
      for (let j = i + 1; j < e0; j++) {
        const nb2 = this.mesh.cellNeighborIds[j]!;
        if (this.mesh.cellBoundaryFlags[nb2] === 1 || straitSet.has(nb2)) continue;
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
    const angle = this.rng.range(0, Math.PI);
    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);
    const cx0 = this.rawNx[center]!;
    const cy0 = this.rawNy[center]!;

    while (cluster.length < targetCells) {
      let bestCand = -1;
      let bestScore = -Infinity;
      for (const cur of cluster) {
        const s = this.mesh.cellNeighborOffsets[cur]!;
        const e = this.mesh.cellNeighborOffsets[cur + 1]!;
        for (let i = s; i < e; i++) {
          const nb = this.mesh.cellNeighborIds[i]!;
          if (inCluster.has(nb) || this.mesh.cellBoundaryFlags[nb] === 1 || straitSet.has(nb)) {
            continue;
          }
          // Require >= 2 neighbors inside cluster so no 1-neighbor spike tips are created
          const ns = this.mesh.cellNeighborOffsets[nb]!;
          const ne = this.mesh.cellNeighborOffsets[nb + 1]!;
          let clusterTouches = 0;
          for (let j = ns; j < ne; j++) {
            if (inCluster.has(this.mesh.cellNeighborIds[j]!)) clusterTouches++;
          }
          if (clusterTouches < 2) continue;

          const dx = this.rawNx[nb]! - cx0;
          const dy = this.rawNy[nb]! - cy0;
          const along = Math.abs(dx * dirX + dy * dirY);
          const across = Math.abs(-dx * dirY + dy * dirX);
          const fbm = this.warpNoise.fbm(
            this.rawNx[nb]! * 9.5 + tx * 7,
            this.rawNy[nb]! * 9.5 - ty * 7,
            2,
          );
          const score = along * 1.4 - across * 1.8 + fbm * 0.14 + this.rng.next() * 0.06;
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
      this.islandLandCells.push(c);
      const s = this.mesh.cellNeighborOffsets[c]!;
      const e = this.mesh.cellNeighborOffsets[c + 1]!;
      for (let i = s; i < e; i++) {
        const nb = this.mesh.cellNeighborIds[i]!;
        if (!inCluster.has(nb)) {
          this.h[nb] = Math.min(this.h[nb]!, 10);
          moatSet.add(nb);
        }
      }
    }
    for (const m of moatSet) this.islandMoatCells.push(m);
    for (let i = 0; i < cluster.length; i++) {
      const c = cluster[i]!;
      const falloff = i === 0 ? 1.0 : 0.78 + this.rng.next() * 0.18;
      this.h[c] = Math.max(26, peakH * falloff);
    }
  }

  preserveStraitAndIslands(): void {
    for (const c of this.straitChannelCells) {
      this.h[c] = Math.min(this.h[c]!, 11);
    }
    for (const m of this.islandMoatCells) {
      this.h[m] = Math.min(this.h[m]!, 11);
    }
    const moatLookup = new Set<number>([...this.islandMoatCells, ...this.straitChannelCells]);
    for (const c of this.islandLandCells) {
      if (!moatLookup.has(c)) {
        this.h[c] = Math.max(this.h[c]!, 26);
      }
    }
  }

  applyCoastalDetail(amplitude: number = 9.5): void {
    this.hasData = true;
    for (let c = 0; c < this.mesh.cellCount; c++) {
      const x = this.rawNx[c]!;
      const y = this.rawNy[c]!;
      const wx = x + 0.085 * this.warpNoise.fbm(x * 3.0 + 5.2, y * 3.0 - 2.4, 3);
      const wy = y + 0.085 * this.warpNoise.fbm(x * 3.0 - 4.7, y * 3.0 + 6.8, 3);
      const macro = this.warpNoise.fbm(wx * 4.4, wy * 4.4, 3);
      const medFine = this.warpNoise.fbm(wx * 7.4 + 11.1, wy * 7.4 - 8.3, 3);

      // Multi-cell bays & peninsulas near sea level (h ≈ 20) without ultra-high-frequency 1-cell sawteeth
      const distFromCoast = Math.abs(this.h[c]! - 20);
      const coastalBand = Math.exp(-(distFromCoast * distFromCoast) / 230);
      const interiorMicro = 0.22;
      const fineWeight = 0.15 * (1 - 0.55 * coastalBand);
      const delta =
        (macro * 0.8 + medFine * fineWeight) * amplitude * (interiorMicro + coastalBand * 0.9);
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
   * Authentic Azgaar FMG signed `mask(power)` (`fr = (1 - nx^2)*(1 - ny^2)`, `if (power < 0) fr = 1 - fr`,
   * `h = (h * (|power| - 1) + h * fr) / |power|`) enhanced with low-frequency 2D FBM domain warping
   * so positive-power coastlines curve organically near map margins and negative powers (`mask(-2)`)
   * preserve elevated mountain perimeters while depressing central marine basins.
   */
  mask(power: number): void {
    if (power === 0) return;
    this.hasData = true;
    const boundaryOpen = BOUNDARY_OPEN_TEMPLATES.has(this.meta.params.template);
    const divisor = Math.abs(power) || 1;
    const smooth01 = (t: number): number => {
      const c = clamp(t, 0, 1);
      return c * c * (3 - 2 * c);
    };

    for (let c = 0; c < this.mesh.cellCount; c++) {
      if (power > 0 && !boundaryOpen && this.mesh.cellBoundaryFlags[c] === 1) {
        this.h[c] = Math.min(this.h[c]!, 1.0);
        continue;
      }

      const rx = this.rawNx[c]!;
      const ry = this.rawNy[c]!;

      let nx: number;
      let ny: number;
      if (power > 0) {
        // Strictly positive FBM-driven coastal margin insets [0.025 .. 0.235] on each side so
        // coastlines curve & indent deeply near map borders while staying strictly inside [0, 1]^2
        const westInset =
          0.025 +
          0.21 * smooth01(0.5 + 2.7 * this.warpNoise.fbm(ry * 3.2 + 1.7, rx * 2.3 - 3.1, 3));
        const eastInset =
          0.025 +
          0.21 * smooth01(0.5 + 2.7 * this.warpNoise.fbm(ry * 3.2 - 4.3, rx * 2.3 + 2.9, 3));
        const southInset =
          0.025 +
          0.21 * smooth01(0.5 + 2.7 * this.warpNoise.fbm(rx * 3.2 + 5.3, ry * 2.3 - 1.9, 3));
        const northInset =
          0.025 +
          0.21 * smooth01(0.5 + 2.7 * this.warpNoise.fbm(rx * 3.2 - 2.7, ry * 2.3 + 6.1, 3));

        const spanX = Math.max(0.25, 1 - westInset - eastInset);
        const spanY = Math.max(0.25, 1 - southInset - northInset);
        nx = clamp(((rx - westInset) / spanX) * 2 - 1, -1, 1);
        ny = clamp(((ry - southInset) / spanY) * 2 - 1, -1, 1);
      } else {
        const fbmX = clamp(this.warpNoise.fbm(rx * 2.7 + 1.9, ry * 3.3 - 2.7, 3) * 2.4, -1, 1);
        const fbmY = clamp(this.warpNoise.fbm(rx * 3.3 - 4.1, ry * 2.7 + 3.3, 3) * 2.4, -1, 1);
        nx = clamp(2 * (rx + fbmX * 0.085) - 1, -1, 1);
        ny = clamp(2 * (ry + fbmY * 0.085) - 1, -1, 1);
      }

      let fr = (1 - nx * nx) * (1 - ny * ny);
      if (power < 0) fr = 1 - fr;

      let nextH = (this.h[c]! * (divisor - 1) + this.h[c]! * fr) / divisor;

      if (power > 0 && !boundaryOpen && fr < 0.08) {
        const tShelf = smooth01(fr / 0.08);
        nextH = nextH * tShelf + Math.min(nextH, 1.0) * (1 - tShelf);
      }

      this.h[c] = clamp(nextH, 0, 100);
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
        this.cellNy(c) +
          0.04 * this.warpNoise.fbm(this.rawNx[c]! * 3.2 + 7.1, this.rawNy[c]! * 3.2 - 5.3, 3),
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
      gen.mask(1.3);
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
      gen.addHill(7, [44, 60], [0.16, 0.54], [0.16, 0.84]);
      gen.addHill(7, [44, 60], [0.46, 0.84], [0.16, 0.84]);
      gen.addHill(6, [32, 50], [0.12, 0.88], [0.14, 0.86]);
      // Deep Tethys gulf on one flank + coastal embayments
      gen.addPit(3, [30, 48], [0.58, 0.88], [0.36, 0.64]);
      gen.addPit(4, [20, 36], [0.14, 0.86], [0.16, 0.84]);
      gen.addTrough(2, [16, 26], [0.20, 0.80], [0.22, 0.78]);
      gen.addRange(4, [50, 68], [0.18, 0.82], [0.20, 0.80], true);
      gen.applyCoastalDetail(10.5);
      gen.smooth(2.5);
      gen.mask(1.6);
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
      gen.mask(1.15);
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
      gen.mask(1.25);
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

      // 1. Azgaar FMG authentic perimeter Ranges & Hills cradling the Mediterranean basin
      gen.addRange(rng.int(4, 6), [34, 76], [0.0, 1.0], [0.86, 1.0], false);
      gen.addRange(rng.int(4, 6), [34, 76], [0.0, 1.0], [0.0, 0.14], false);
      gen.addHill(rng.int(6, 8), [30, 50], [0.0, 1.0], [0.86, 1.0]);
      gen.addHill(rng.int(6, 8), [30, 50], [0.0, 1.0], [0.0, 0.14]);
      gen.addHill(rng.int(3, 4), [32, 50], [0.88, 1.0], [0.16, 0.84]);
      gen.addHill(rng.int(3, 4), [30, 48], [0.0, 0.14], [0.16, 0.84]);
      // Continental hinterland shelves so N/S/E landmasses have irregular breadth
      gen.addHill(4, [24, 38], [0.10, 0.92], [0.74, 0.88]);
      gen.addHill(4, [24, 38], [0.10, 0.92], [0.12, 0.26]);

      // 2. Jutting diagonal peninsulas (Iberian, Italian/Apennine, Balkan/Hellenic, Anatolian, Tunisian lobes)
      gen.addPeninsulaSpine(
        rng.range(0.36, 0.44),
        0.84,
        rng.range(0.49, 0.56),
        rng.range(0.54, 0.61),
        rng.range(38, 50),
        11,
      );
      gen.addPeninsulaSpine(
        rng.range(0.66, 0.74),
        0.84,
        rng.range(0.59, 0.66),
        rng.range(0.56, 0.63),
        rng.range(36, 48),
        12,
      );
      gen.addPeninsulaSpine(
        0.92,
        rng.range(0.62, 0.72),
        rng.range(0.72, 0.79),
        rng.range(0.52, 0.60),
        rng.range(36, 48),
        13,
      );
      gen.addPeninsulaSpine(
        rng.range(0.30, 0.40),
        0.14,
        rng.range(0.40, 0.48),
        rng.range(0.32, 0.38),
        rng.range(32, 44),
        14,
      );
      gen.addHill(2, [26, 38], [0.14, 0.28], [0.60, 0.78]);

      // 3. FMG `Multiply 0.9 land` + `Mask -2` + `Smooth 1.5` to depress central basin while preserving mountain rim
      gen.modify('land', 0, 0.9);
      gen.mask(-2);
      gen.smooth(1.5);

      // 4. Carve coastal Troughs & diagonal embayments (Adriatic, Aegean, Sidra, Balearic gulfs)
      gen.addTrough(2, [20, 34], [0.20, 0.82], [0.54, 0.82]);
      gen.addTrough(2, [20, 34], [0.20, 0.82], [0.18, 0.46]);
      gen.addTrough(1, [22, 36], [0.28, 0.74], [0.34, 0.66]);
      gen.addPit(3, [16, 28], [0.35, 0.65], [0.38, 0.62]);

      gen.applyCoastalDetail(10.5);
      gen.smooth(1.6);

      // 5. Carve one crooked, bent FBM-warped natural strait to open boundary ocean + irregular island chains
      gen.carveCrookedMediterraneanStrait();

      const cellScale = Math.max(4, Math.round(6 * Math.sqrt(meta.params.targetCellCount / 3200)));
      const islandCount = Math.min(9, Math.max(5, cellScale));
      const islandSites: Array<[number, number]> = [
        [0.33 + rng.range(-0.02, 0.02), 0.48 + rng.range(-0.03, 0.03)],
        [0.43 + rng.range(-0.02, 0.02), 0.44 + rng.range(-0.03, 0.03)],
        [0.54 + rng.range(-0.02, 0.02), 0.42 + rng.range(-0.03, 0.03)],
        [0.66 + rng.range(-0.02, 0.02), 0.40 + rng.range(-0.03, 0.03)],
        [0.77 + rng.range(-0.02, 0.02), 0.43 + rng.range(-0.03, 0.03)],
      ];
      for (const [ix, iy] of islandSites) {
        gen.stampIslandCluster(ix, iy, rng.range(30, 44), islandCount);
      }

      return [0.48, 0.68];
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
      gen.mask(1.2);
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
      gen.mask(1.2);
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
      gen.mask(1.15);
      return [0.10, 0.30];
    }

    case 'atoll': {
      gen.invert(0.5, 'xy');
      gen.sculptAtollRing();
      gen.applyCoastalDetail(6.5);
      gen.smooth(1.2);
      return [0.08, 0.22];
    }

    case 'taklamakan': {
      gen.invert(0.5, 'xy');
      // Authentic Azgaar FMG Taklamakan / Tarim Basin: low-lying arid interior plain (100-550m)
      // encircled by towering Kunlun, Tian Shan, Pamir, and Altun perimeter mountain belts!
      gen.addHill(1, [20, 28], [0.30, 0.70], [0.30, 0.70]);

      // Towering perimeter mountain massifs & alpine ranges wrapping all 4 sides
      gen.addHill(5, [42, 60], [0.0, 0.12], [0.04, 0.96]);
      gen.addHill(5, [42, 60], [0.88, 1.0], [0.04, 0.96]);
      gen.addHill(6, [42, 60], [0.04, 0.96], [0.0, 0.14]);
      gen.addHill(6, [42, 60], [0.04, 0.96], [0.86, 1.0]);

      gen.addRange(3, [58, 86], [0.0, 0.12], [0.06, 0.94], false);
      gen.addRange(3, [58, 86], [0.88, 1.0], [0.06, 0.94], false);
      gen.addRange(3, [58, 86], [0.06, 0.94], [0.0, 0.14], false);
      gen.addRange(3, [58, 86], [0.06, 0.94], [0.86, 1.0], false);

      // Inverted paraboloid bowl keeps the central Tarim Basin low (h = 21.5..32 -> 25..240m green lowland)
      // while preserving towering perimeter cordilleras (2,200..3,900m), strictly above sea level!
      gen.mask(-1.0);
      gen.addPit(rng.int(2, 3), [8, 14], [0.44, 0.66], [0.36, 0.64]);
      gen.smooth(2.2);
      for (let c = 0; c < gen.h.length; c++) {
        if (gen.h[c]! < 21.2) {
          gen.h[c] = 21.2 + gen.h[c]! * 0.12;
        }
      }
      return [0.85, 1.0];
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

  const targetFrac =
    frac < minFrac ? minFrac + (maxFrac - minFrac) * 0.22 : maxFrac - (maxFrac - minFrac) * 0.22;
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
    const minShiftFloor = Math.max(0.02, rawSeaH * 0.5);
    for (let c = 0; c < n; c++) {
      if (!boundaryOpen && mesh.cellBoundaryFlags[c] === 1) continue;
      if (gen.h[c]! >= minShiftFloor) {
        gen.h[c] = clamp(gen.h[c]! + shift, 0, 99);
      }
    }
    return;
  }
  const currentSeaH = Math.max(2, rawSeaH);
  const scale = 20 / currentSeaH;

  for (let c = 0; c < n; c++) {
    if (!boundaryOpen && mesh.cellBoundaryFlags[c] === 1) continue;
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
  if (d <= 0.6) {
    // Continental slope (-240m .. -1800m)
    return -240 - ((d - 0.25) / 0.35) * 1560;
  }
  // Abyssal plain (-1800m .. -3950m)
  return -1800 - ((d - 0.6) / 0.4) * 2150;
}

function cleanUpCoastline(gen: HeightmapGenerator, mesh: MeshGraph): void {
  const n = mesh.cellCount;
  // 2 passes removing 1-cell coastal spikes/teeth (<= 1 land neighbor) & filling 1-cell sawtooth notches
  for (let pass = 0; pass < 2; pass++) {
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
      if (isLand && landNb <= 1) {
        next[c] = 17;
      } else if (!isLand && mesh.cellBoundaryFlags[c] !== 1 && deg >= 4 && landNb >= deg - 1) {
        next[c] = 22;
      }
    }
    gen.h.set(next);
  }

  // Final sweep ensuring cascading 1-cell tips exposed on pass 2 are also smoothed
  for (let sweep = 0; sweep < 6; sweep++) {
    let changed = false;
    for (let c = 0; c < n; c++) {
      if (gen.h[c]! < 20) continue;
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      let landNb = 0;
      for (let i = s; i < e; i++) {
        if (gen.h[mesh.cellNeighborIds[i]!]! >= 20) landNb++;
      }
      if (landNb <= 1) {
        gen.h[c] = 17;
        changed = true;
      }
    }
    if (!changed) break;
  }
}

export function generateTopology(state: WorldState): void {
  const { meta, mesh, cells } = state;
  const tpl = meta.params.template;
  const boundaryOpen = BOUNDARY_OPEN_TEMPLATES.has(tpl);

  const rng = createPrng(deriveSeed(meta.worldSeed, 'stage:topology'));
  const microNoise = createNoise2D(deriveSeed(meta.worldSeed, 'stage:topology-detail'));

  // Reset tectonic metadata cleanly before generating
  state.tectonicPlates = [];
  state.tectonicBoundaries = [];
  state.volcanoes = [];
  cells.plateId.fill(0);
  cells.crustType.fill(0);
  cells.seismicHazard.fill(0);

  const gen = new HeightmapGenerator(mesh, meta, rng);
  const [minFrac, maxFrac] = TECTONIC_TEMPLATES.has(tpl)
    ? generateTectonicTopology(state, gen, meta)
    : runTemplateScript(gen, meta, rng);
  calibrateSeaContour(gen, mesh, minFrac, maxFrac, boundaryOpen);
  // Post-calibration enclosed-lagoon fill on `continents`: guarantees ZERO hollow interior seawater
  // holes ("atoll lagoons") can re-open after sea-level calibration (freshwater lakes are carved
  // properly later by hydrology where rivers actually drain!).
  if (tpl === 'continents' || tpl === 'continent') {
    const n = mesh.cellCount;
    const oceanReach = new Uint8Array(n);
    const oq: number[] = [];
    for (let c = 0; c < n; c++) {
      if (mesh.cellBoundaryFlags[c] === 1 && gen.h[c]! < 20) {
        oceanReach[c] = 1;
        oq.push(c);
      }
    }
    for (let qi = 0; qi < oq.length; qi++) {
      const u = oq[qi]!;
      const s = mesh.cellNeighborOffsets[u]!;
      const e = mesh.cellNeighborOffsets[u + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (oceanReach[nb] === 0 && gen.h[nb]! < 20) {
          oceanReach[nb] = 1;
          oq.push(nb);
        }
      }
    }
    for (let c = 0; c < n; c++) {
      if (gen.h[c]! < 20 && oceanReach[c] === 0) {
        const nx = gen.rawNx[c]!;
        const ny = gen.rawNy[c]!;
        gen.h[c] = 22.4 + Math.max(0, microNoise.fbm(nx * 8.0, ny * 8.0, 2) * 2.6);
      }
    }
  }
  if (tpl === 'mediterranean' || tpl === 'inland-sea') {
    gen.preserveStraitAndIslands();
  }
  if (!boundaryOpen) {
    for (let c = 0; c < mesh.cellCount; c++) {
      if (mesh.cellBoundaryFlags[c] === 1) {
        gen.h[c] = Math.min(gen.h[c]!, 10);
      }
    }
  }
  if (!(tpl === 'atoll' && mesh.cellCount < 4000)) {
    cleanUpCoastline(gen, mesh);
  }
  if (tpl === 'mediterranean' || tpl === 'inland-sea') {
    gen.preserveStraitAndIslands();
  }

  // Post-calibration relief scaling for island templates (preserves exact calibrated land/sea contour)
  if (tpl === 'low-island') {
    gen.modify('land', 6, 0.78);
  } else if (tpl === 'atoll') {
    gen.modify('land', 1, 0.48);
  } else if (tpl === 'high-island' || tpl === 'volcano') {
    gen.modify('land', 6, 1.38);
  }

  for (let c = 0; c < mesh.cellCount; c++) {
    if ((cells.pinnedMask[c]! & PIN_ELEVATION) !== 0) continue;

    const nx = gen.rawNx[c]!;
    const ny = gen.rawNy[c]!;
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

  if (TECTONIC_TEMPLATES.has(tpl)) {
    finalizeTectonicVolcanoes(state);
  }
}

interface PreviewCacheEntry {
  mesh: MeshGraph;
  orientation: 'landscape' | 'portrait';
  triC0: Uint16Array;
  triC1: Uint16Array;
  triC2: Uint16Array;
  triW0: Float32Array;
  triW1: Float32Array;
}

const previewMeshCache = new Map<string, PreviewCacheEntry>();

function getPreviewCacheEntry(seed: number, width: number, height: number): PreviewCacheEntry {
  const key = `${seed >>> 0}:${width}:${height}`;
  const cached = previewMeshCache.get(key);
  if (cached) return cached;

  if (previewMeshCache.size >= 16) {
    const oldest = previewMeshCache.keys().next().value;
    if (oldest !== undefined) previewMeshCache.delete(oldest);
  }

  const orientation = height > width ? 'portrait' : 'landscape';
  const rot: 0 | 1 = orientation === 'portrait' ? 1 : 0;
  const meta = createWorldMeta(seed, {
    targetCellCount: 1000,
    formatId: '16:9',
    orientation,
  });
  const mesh = buildMesh(meta);
  const n = mesh.cellCount;

  const suPts = new Float64Array(n * 2);
  for (let c = 0; c < n; c++) {
    const u = mesh.canonicalCellU![c]!;
    const v = mesh.canonicalCellV![c]!;
    const [su, sv] = rotateSheetUvCw(u, v, rot);
    suPts[c * 2] = su;
    suPts[c * 2 + 1] = sv;
  }

  const delaunay = new Delaunay(suPts);
  const triangles = delaunay.triangles;
  const triCount = triangles.length / 3;
  const bucketDim = 16;
  const buckets: number[][] = Array.from({ length: bucketDim * bucketDim }, () => []);

  for (let t = 0; t < triCount; t++) {
    const i0 = triangles[t * 3]!;
    const i1 = triangles[t * 3 + 1]!;
    const i2 = triangles[t * 3 + 2]!;
    const x0 = suPts[i0 * 2]!;
    const y0 = suPts[i0 * 2 + 1]!;
    const x1 = suPts[i1 * 2]!;
    const y1 = suPts[i1 * 2 + 1]!;
    const x2 = suPts[i2 * 2]!;
    const y2 = suPts[i2 * 2 + 1]!;

    const bx0 = clamp(Math.floor(Math.min(x0, x1, x2) * bucketDim), 0, bucketDim - 1);
    const bx1 = clamp(Math.floor(Math.max(x0, x1, x2) * bucketDim), 0, bucketDim - 1);
    const by0 = clamp(Math.floor(Math.min(y0, y1, y2) * bucketDim), 0, bucketDim - 1);
    const by1 = clamp(Math.floor(Math.max(y0, y1, y2) * bucketDim), 0, bucketDim - 1);
    for (let by = by0; by <= by1; by++) {
      for (let bx = bx0; bx <= bx1; bx++) {
        buckets[by * bucketDim + bx]!.push(t);
      }
    }
  }

  const totalPixels = width * height;
  const triC0 = new Uint16Array(totalPixels);
  const triC1 = new Uint16Array(totalPixels);
  const triC2 = new Uint16Array(totalPixels);
  const triW0 = new Float32Array(totalPixels);
  const triW1 = new Float32Array(totalPixels);

  let findHint = 0;
  for (let py = 0; py < height; py++) {
    const sv = 1 - (py + 0.5) / height;
    const by = clamp(Math.floor(sv * bucketDim), 0, bucketDim - 1);
    for (let px = 0; px < width; px++) {
      const su = (px + 0.5) / width;
      const bx = clamp(Math.floor(su * bucketDim), 0, bucketDim - 1);
      const pIdx = py * width + px;
      const candTris = buckets[by * bucketDim + bx]!;

      let matched = false;
      for (let k = 0; k < candTris.length; k++) {
        const t = candTris[k]!;
        const i0 = triangles[t * 3]!;
        const i1 = triangles[t * 3 + 1]!;
        const i2 = triangles[t * 3 + 2]!;
        const x0 = suPts[i0 * 2]!;
        const y0 = suPts[i0 * 2 + 1]!;
        const x1 = suPts[i1 * 2]!;
        const y1 = suPts[i1 * 2 + 1]!;
        const x2 = suPts[i2 * 2]!;
        const y2 = suPts[i2 * 2 + 1]!;
        const det = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
        if (Math.abs(det) < 1e-12) continue;
        const w0 = ((y1 - y2) * (su - x2) + (x2 - x1) * (sv - y2)) / det;
        const w1 = ((y2 - y0) * (su - x2) + (x0 - x2) * (sv - y2)) / det;
        const w2 = 1 - w0 - w1;
        if (w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4) {
          triC0[pIdx] = i0;
          triC1[pIdx] = i1;
          triC2[pIdx] = i2;
          const cw0 = clamp(w0, 0, 1);
          const cw1 = clamp(w1, 0, 1 - cw0);
          triW0[pIdx] = cw0;
          triW1[pIdx] = cw1;
          findHint = i0;
          matched = true;
          break;
        }
      }

      if (!matched) {
        findHint = delaunay.find(su, sv, findHint);
        triC0[pIdx] = findHint;
        triC1[pIdx] = findHint;
        triC2[pIdx] = findHint;
        triW0[pIdx] = 1;
        triW1[pIdx] = 0;
      }
    }
  }

  const entry: PreviewCacheEntry = {
    mesh,
    orientation,
    triC0,
    triC1,
    triC2,
    triW0,
    triW1,
  };
  previewMeshCache.set(key, entry);
  return entry;
}

function lerpRgb(
  c0: readonly [number, number, number],
  c1: readonly [number, number, number],
  t: number,
): [number, number, number] {
  const u = clamp(t, 0, 1);
  return [
    c0[0] + (c1[0] - c0[0]) * u,
    c0[1] + (c1[1] - c0[1]) * u,
    c0[2] + (c1[2] - c0[2]) * u,
  ];
}

const COL_DEEP_OCEAN = [0x1d, 0x35, 0x5e] as const; // #1d355e
const COL_MID_OCEAN = [0x2b, 0x50, 0x84] as const; // #2b5084
const COL_SHALLOW_SHELF = [0x47, 0x7b, 0xb0] as const; // #477bb0
const COL_INLAND_LAKE = [0x3d, 0x74, 0xad] as const; // #3d74ad
const COL_LOWLAND_LO = [0x4c, 0xa6, 0x5c] as const; // #4ca65c (lush basin / coastal green)
const COL_LOWLAND_HI = [0x98, 0xd1, 0x66] as const; // #98d166 (plains yellow-green)
const COL_UPLAND_LO = [0xe4, 0xde, 0x72] as const; // #e4de72 (foothill warm yellow)
const COL_UPLAND_HI = [0xf5, 0xb1, 0x58] as const; // #f5b158 (upland amber)
const COL_RIDGE_LO = [0xec, 0x74, 0x42] as const; // #ec7442 (mountain ridge orange)
const COL_RIDGE_HI = [0xd1, 0x3f, 0x38] as const; // #d13f38 (high alpine crimson)
const COL_ALPINE_TOP = [0x99, 0x1b, 0x28] as const; // #991b28 (highest summit ruby - never flat white!)

function sampleHypsometricRamp(elev: number): [number, number, number] {
  if (elev < -1800) {
    return [COL_DEEP_OCEAN[0], COL_DEEP_OCEAN[1], COL_DEEP_OCEAN[2]];
  }
  if (elev < -400) {
    return lerpRgb(COL_DEEP_OCEAN, COL_MID_OCEAN, (elev + 1800) / 1400);
  }
  if (elev < 0) {
    return lerpRgb(COL_MID_OCEAN, COL_SHALLOW_SHELF, (elev + 400) / 400);
  }
  if (elev < 320) {
    return lerpRgb(COL_LOWLAND_LO, COL_LOWLAND_HI, elev / 320);
  }
  if (elev < 950) {
    return lerpRgb(COL_LOWLAND_HI, COL_UPLAND_LO, (elev - 320) / 630);
  }
  if (elev < 1750) {
    return lerpRgb(COL_UPLAND_LO, COL_UPLAND_HI, (elev - 950) / 800);
  }
  if (elev < 2600) {
    return lerpRgb(COL_UPLAND_HI, COL_RIDGE_LO, (elev - 1750) / 850);
  }
  if (elev < 3400) {
    return lerpRgb(COL_RIDGE_LO, COL_RIDGE_HI, (elev - 2600) / 800);
  }
  return lerpRgb(COL_RIDGE_HI, COL_ALPINE_TOP, clamp((elev - 3400) / 900, 0, 1));
}

/**
 * Renders a crisp `(width × height × 4)` RGBA hypsometric + hillshaded preview of the real
 * procedural heightmap for `template` using a cached 1,000-cell mini `MeshGraph`.
 */
export function renderTemplatePreviewRgba(
  template: LandmassTemplate,
  width: number = 96,
  height: number = 54,
  seed: number = 2026,
): Uint8ClampedArray {
  const w = Math.max(8, Math.round(width));
  const h = Math.max(8, Math.round(height));
  const entry = getPreviewCacheEntry(seed, w, h);

  const meta = createWorldMeta(seed, {
    targetCellCount: 1000,
    template,
    formatId: '16:9',
    orientation: entry.orientation,
  });
  const state: WorldState = {
    meta,
    mesh: entry.mesh,
    cells: createEmptyWorldCells(entry.mesh.cellCount),
    waterbodies: [],
    landmassPolygons: [],
    rivers: [],
    tectonicPlates: [],
    tectonicBoundaries: [],
    volcanoes: [],
    cultures: [],
    languages: [],
    religions: [],
    namebases: [],
    polities: [],
    provinces: [],
    municipalities: [],
    settlements: [],
    routes: [],
  };
  generateTopology(state);

  const cellElev = state.cells.elevationMeters;
  const totalPixels = w * h;
  const elevGrid = new Float32Array(totalPixels);
  const { triC0, triC1, triC2, triW0, triW1 } = entry;

  for (let p = 0; p < totalPixels; p++) {
    const w0 = triW0[p]!;
    const w1 = triW1[p]!;
    const w2 = 1 - w0 - w1;
    elevGrid[p] =
      w0 * cellElev[triC0[p]!]! + w1 * cellElev[triC1[p]!]! + w2 * cellElev[triC2[p]!]!;
  }

  // For closed endorheic continental basins (e.g. Taklamakan), identify the lowest interior
  // Lop-Nur terminal lake threshold (~1.8% of interior pixels) so the preview clearly shows
  // the central lake + green lowland basin ringed by towering red perimeter mountain ranges!
  let endorheicLakeCutoff = -Infinity;
  let hasOceanPixels = false;
  for (let p = 0; p < totalPixels; p++) {
    if (elevGrid[p]! < 0) {
      hasOceanPixels = true;
      break;
    }
  }
  if (!hasOceanPixels) {
    const interiorElevs: number[] = [];
    for (let py = 3; py < h - 3; py++) {
      for (let px = 4; px < w - 4; px++) {
        interiorElevs.push(elevGrid[py * w + px]!);
      }
    }
    if (interiorElevs.length > 0) {
      interiorElevs.sort((a, b) => a - b);
      const maxPerim = interiorElevs[interiorElevs.length - 1]!;
      const minInt = interiorElevs[0]!;
      if (maxPerim - minInt > 800) {
        const idx = Math.max(2, Math.floor(interiorElevs.length * 0.028));
        endorheicLakeCutoff = interiorElevs[idx]!;
      }
    }
  }

  const out = new Uint8ClampedArray(totalPixels * 4);
  const zScale = 520;

  for (let py = 0; py < h; py++) {
    const yPrev = py > 0 ? py - 1 : 0;
    const yNext = py < h - 1 ? py + 1 : h - 1;
    for (let px = 0; px < w; px++) {
      const xPrev = px > 0 ? px - 1 : 0;
      const xNext = px < w - 1 ? px + 1 : w - 1;
      const p = py * w + px;
      const elev = elevGrid[p]!;
      const isEndorheicLake =
        !hasOceanPixels &&
        px >= 4 &&
        px < w - 4 &&
        py >= 3 &&
        py < h - 3 &&
        elev <= endorheicLakeCutoff;

      // 3x3 Sobel elevation gradient for crisp NW relief hillshading
      const tl = elevGrid[yPrev * w + xPrev]!;
      const tc = elevGrid[yPrev * w + px]!;
      const tr = elevGrid[yPrev * w + xNext]!;
      const ml = elevGrid[py * w + xPrev]!;
      const mr = elevGrid[py * w + xNext]!;
      const bl = elevGrid[yNext * w + xPrev]!;
      const bc = elevGrid[yNext * w + px]!;
      const br = elevGrid[yNext * w + xNext]!;

      const dzdx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * 0.125;
      const dzdy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * 0.125;
      const invLen = 1 / Math.hypot(dzdx, dzdy, zScale);
      const shade = clamp((-dzdx * 0.62 - dzdy * 0.62 + zScale * 0.48) * invLen, 0, 1);

      let [r, g, b] = isEndorheicLake
        ? [COL_INLAND_LAKE[0], COL_INLAND_LAKE[1], COL_INLAND_LAKE[2]]
        : sampleHypsometricRamp(elev);

      if (elev >= 0 && !isEndorheicLake) {
        const light = 0.74 + 0.44 * shade;
        r *= light;
        g *= light;
        b *= light;

        // Crisp Azgaar FMG shoreline darkening right at the 0m transition
        if (tc < 0 || bc < 0 || ml < 0 || mr < 0) {
          r *= 0.55;
          g *= 0.58;
          b *= 0.62;
        }
      } else {
        const oceanLight = 0.92 + 0.15 * shade;
        r *= oceanLight;
        g *= oceanLight;
        b *= oceanLight;
      }

      const o = p * 4;
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = 255;
    }
  }

  return out;
}
