import {
  createPrng,
  deriveSeed,
  PIN_ELEVATION,
  type MeshGraph,
  type Prng,
  type WorldMeta,
  type WorldState,
} from '@fantasy-maps/core';
import { createNoise2D } from './noise.js';
import { findNearestCell } from './voronoi-geom.js';

const BLOB_POWER_CURVE: ReadonlyArray<[number, number]> = [
  [1000, 0.93],
  [2000, 0.95],
  [5000, 0.97],
  [10000, 0.98],
  [20000, 0.987],
  [50000, 0.992],
];

const LINE_POWER_CURVE: ReadonlyArray<[number, number]> = [
  [1000, 0.75],
  [2000, 0.78],
  [5000, 0.81],
  [10000, 0.83],
  [20000, 0.86],
  [50000, 0.89],
];

function interpolateCurve(curve: ReadonlyArray<[number, number]>, cellCount: number): number {
  if (cellCount <= curve[0]![0]) return curve[0]![1];
  const last = curve[curve.length - 1]!;
  if (cellCount >= last[0]) return last[1];
  for (let i = 0; i < curve.length - 1; i++) {
    const [x0, y0] = curve[i]!;
    const [x1, y1] = curve[i + 1]!;
    if (cellCount >= x0 && cellCount <= x1) {
      const t = (cellCount - x0) / (x1 - x0);
      return y0 + (y1 - y0) * t;
    }
  }
  return last[1];
}

export function getBlobPower(cellCount: number): number {
  return interpolateCurve(BLOB_POWER_CURVE, cellCount);
}

export function getLinePower(cellCount: number): number {
  return interpolateCurve(LINE_POWER_CURVE, cellCount);
}

export class HeightmapGenerator {
  readonly h: Float32Array;
  private readonly mesh: MeshGraph;
  private readonly meta: WorldMeta;
  private readonly rng: Prng;
  private readonly blobPower: number;
  private readonly linePower: number;
  private readonly nx: Float32Array;
  private readonly ny: Float32Array;
  private readonly warpNoise: ReturnType<typeof createNoise2D>;

  constructor(mesh: MeshGraph, meta: WorldMeta, rng: Prng) {
    this.mesh = mesh;
    this.meta = meta;
    this.rng = rng;
    this.h = new Float32Array(mesh.cellCount);
    this.blobPower = getBlobPower(mesh.cellCount);
    this.linePower = getLinePower(mesh.cellCount);
    this.warpNoise = createNoise2D(deriveSeed(meta.worldSeed, 'stage:topology-coastal'));

    const { minLon, minLat, maxLon, maxLat } = meta.bounds;
    const spanLon = Math.max(1e-6, maxLon - minLon);
    const spanLat = Math.max(1e-6, maxLat - minLat);
    this.nx = new Float32Array(mesh.cellCount);
    this.ny = new Float32Array(mesh.cellCount);
    for (let c = 0; c < mesh.cellCount; c++) {
      this.nx[c] = (mesh.cellLon[c]! - minLon) / spanLon;
      this.ny[c] = (mesh.cellLat[c]! - minLat) / spanLat;
    }
  }

  private pickCellInRange(rangeX: [number, number], rangeY: [number, number]): number {
    const { minLon, minLat, maxLon, maxLat } = this.meta.bounds;
    const tx = this.rng.range(rangeX[0], rangeX[1]);
    const ty = this.rng.range(rangeY[0], rangeY[1]);
    const lon = minLon + tx * (maxLon - minLon);
    const lat = minLat + ty * (maxLat - minLat);
    const hint = this.rng.int(0, this.mesh.cellCount - 1);
    return findNearestCell(this.mesh, lon, lat, hint);
  }

  addHill(
    count: number,
    heightRange: [number, number],
    rangeX: [number, number],
    rangeY: [number, number],
  ): void {
    const n = this.mesh.cellCount;
    const change = new Float32Array(n);

    for (let k = 0; k < count; k++) {
      change.fill(0);
      const start = this.pickCellInRange(rangeX, rangeY);
      change[start] = this.rng.range(heightRange[0], heightRange[1]);
      const queue: number[] = [start];

      while (queue.length > 0) {
        // Randomized frontier pop prevents isotropic grid artifacts and grows natural peninsulas
        const pickIdx = queue.length > 4 ? this.rng.int(0, Math.min(queue.length - 1, 7)) : 0;
        const q = queue[pickIdx]!;
        queue[pickIdx] = queue[queue.length - 1]!;
        queue.pop();

        const curChange = change[q]!;
        const s = this.mesh.cellNeighborOffsets[q]!;
        const e = this.mesh.cellNeighborOffsets[q + 1]!;
        for (let i = s; i < e; i++) {
          const nb = this.mesh.cellNeighborIds[i]!;
          if (change[nb]! > 0) continue;
          const fbmBias = 1 + 0.03 * this.warpNoise.fbm(this.nx[nb]! * 4.5 + k * 1.7, this.ny[nb]! * 4.5 - k * 1.3, 3);
          const val = Math.pow(curChange, this.blobPower) * (0.9 + this.rng.next() * 0.2) * fbmBias;
          change[nb] = val;
          if (val > 1.0) {
            queue.push(nb);
          }
        }
      }

      // Softly compress overlapping hill platforms above lowland plateau height so hills widen
      // continents into subcontinents & peninsulas rather than piling into central mountain domes.
      for (let c = 0; c < n; c++) {
        const delta = change[c]!;
        if (delta <= 0) continue;
        const cur = this.h[c]!;
        const atten = cur > 31 ? Math.max(0.18, 1 - (cur - 31) / 36) : 1.0;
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
    const n = this.mesh.cellCount;
    const change = new Float32Array(n);

    for (let k = 0; k < count; k++) {
      change.fill(0);
      const start = this.pickCellInRange(rangeX, rangeY);
      change[start] = this.rng.range(heightRange[0], heightRange[1]);
      const queue: number[] = [start];

      while (queue.length > 0) {
        const pickIdx = queue.length > 4 ? this.rng.int(0, Math.min(queue.length - 1, 6)) : 0;
        const q = queue[pickIdx]!;
        queue[pickIdx] = queue[queue.length - 1]!;
        queue.pop();

        const curChange = change[q]!;
        const s = this.mesh.cellNeighborOffsets[q]!;
        const e = this.mesh.cellNeighborOffsets[q + 1]!;
        for (let i = s; i < e; i++) {
          const nb = this.mesh.cellNeighborIds[i]!;
          if (change[nb]! > 0) continue;
          const val = Math.pow(curChange, this.blobPower) * (0.9 + this.rng.next() * 0.2);
          change[nb] = val;
          if (val > 1.0) {
            queue.push(nb);
          }
        }
      }

      for (let c = 0; c < n; c++) {
        if (change[c]! > 0) {
          this.h[c] = Math.max(0, this.h[c]! - change[c]!);
        }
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
    let start = 0;
    let end = 0;

    if (preferLand) {
      const landInBox: number[] = [];
      for (let c = 0; c < this.mesh.cellCount; c++) {
        if (
          this.h[c]! >= 22 &&
          this.nx[c]! >= rangeX[0] &&
          this.nx[c]! <= rangeX[1] &&
          this.ny[c]! >= rangeY[0] &&
          this.ny[c]! <= rangeY[1]
        ) {
          landInBox.push(c);
        }
      }
      if (landInBox.length >= 12) {
        for (let attempt = 0; attempt < 60; attempt++) {
          const cA = this.rng.pick(landInBox);
          const cB = this.rng.pick(landInBox);
          const dist = Math.hypot(this.nx[cB]! - this.nx[cA]!, this.ny[cB]! - this.ny[cA]!);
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

    if (start === 0 && end === 0) {
      for (let attempt = 0; attempt < 40; attempt++) {
        const cA = this.pickCellInRange(rangeX, rangeY);
        const cB = this.pickCellInRange(rangeX, rangeY);
        const dist = Math.hypot(this.nx[cB]! - this.nx[cA]!, this.ny[cB]! - this.ny[cA]!);
        if (dist >= minSpanFrac && dist <= maxSpanFrac) {
          start = cA;
          end = cB;
          break;
        }
        start = cA;
        end = cB;
      }
    }

    // Add a gentle mid-curve waypoint so tectonic spines arc naturally
    const midX = (this.nx[start]! + this.nx[end]!) * 0.5;
    const midY = (this.ny[start]! + this.ny[end]!) * 0.5;
    const dx = this.nx[end]! - this.nx[start]!;
    const dy = this.ny[end]! - this.ny[start]!;
    const bend = (this.rng.next() - 0.5) * 0.26;
    const wpNx = Math.min(0.92, Math.max(0.08, midX - dy * bend));
    const wpNy = Math.min(0.92, Math.max(0.08, midY + dx * bend));
    const { minLon, minLat, maxLon, maxLat } = this.meta.bounds;
    const waypoint = findNearestCell(
      this.mesh,
      minLon + wpNx * (maxLon - minLon),
      minLat + wpNy * (maxLat - minLat),
      start,
    );

    const walkSegment = (from: number, to: number, used: Set<number>): number[] => {
      const seg: number[] = [];
      let cur = from;
      const tx = this.nx[to]!;
      const ty = this.ny[to]!;
      let guard = 0;
      const maxSteps = Math.ceil(Math.sqrt(this.mesh.cellCount) * 3);

      while (cur !== to && guard++ < maxSteps) {
        seg.push(cur);
        used.add(cur);
        const curDist = Math.hypot(tx - this.nx[cur]!, ty - this.ny[cur]!);
        if (curDist < 0.015) break;

        const s = this.mesh.cellNeighborOffsets[cur]!;
        const e = this.mesh.cellNeighborOffsets[cur + 1]!;
        let bestNb = -1;
        let bestScore = Infinity;
        for (let i = s; i < e; i++) {
          const nb = this.mesh.cellNeighborIds[i]!;
          if (used.has(nb) && nb !== to) continue;
          const d = Math.hypot(tx - this.nx[nb]!, ty - this.ny[nb]!);
          const waterPenalty = preferLand && this.h[nb]! < 20 ? 0.045 : 0;
          const jitter = (this.rng.next() - 0.5) * 0.024;
          const score = d + waterPenalty + jitter;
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
    const n = this.mesh.cellCount;
    const ridgeChange = new Float32Array(n);

    for (let k = 0; k < count; k++) {
      const spine = this.traceJitteredSpine(rangeX, rangeY, 0.24, 0.58, preferLand);
      if (spine.length < 3) continue;

      ridgeChange.fill(0);
      const peakBase = this.rng.range(heightRange[0], heightRange[1]);
      const passPosA = this.rng.range(0.30, 0.48);
      const passPosB = this.rng.range(0.60, 0.78);
      let frontier: number[] = [];

      for (let i = 0; i < spine.length; i++) {
        const c = spine[i]!;
        const u = i / Math.max(1, spine.length - 1);
        const endTaper = Math.sin(Math.PI * Math.min(0.95, Math.max(0.05, u)));
        const passDipA = 1 - 0.48 * Math.exp(-((u - passPosA) ** 2) / 0.0025);
        const passDipB = 1 - 0.42 * Math.exp(-((u - passPosB) ** 2) / 0.0025);
        const prominence = (0.88 + 0.24 * this.rng.next()) * (0.62 + 0.38 * endTaper) * passDipA * passDipB;
        ridgeChange[c] = peakBase * prominence;
        frontier.push(c);
      }

      // Outward foothill propagation using FMG linePower
      let gen = 0;
      while (frontier.length > 0 && gen++ < 9) {
        const nextFrontier: number[] = [];
        for (const q of frontier) {
          const curVal = ridgeChange[q]!;
          if (curVal <= 2.2) continue;
          const s = this.mesh.cellNeighborOffsets[q]!;
          const e = this.mesh.cellNeighborOffsets[q + 1]!;
          for (let i = s; i < e; i++) {
            const nb = this.mesh.cellNeighborIds[i]!;
            if (ridgeChange[nb]! > 0) continue;
            const nextVal = curVal * this.linePower * (0.85 + this.rng.next() * 0.3);
            if (nextVal > 2.0) {
              ridgeChange[nb] = nextVal;
              nextFrontier.push(nb);
            }
          }
        }
        frontier = nextFrontier;
      }

      for (let c = 0; c < n; c++) {
        const boost = ridgeChange[c]!;
        if (boost <= 0) continue;
        const x = this.nx[c]!;
        const y = this.ny[c]!;
        const borderGuard = Math.min(1, x * (1 - x) * y * (1 - y) * 36);
        const factor = (this.h[c]! >= 19 ? 1.0 : 0.45) * borderGuard;
        this.h[c] = Math.min(98, this.h[c]! + boost * factor);
      }
    }
  }

  addTrough(
    count: number,
    heightRange: [number, number],
    rangeX: [number, number],
    rangeY: [number, number],
  ): void {
    const n = this.mesh.cellCount;
    const troughChange = new Float32Array(n);

    for (let k = 0; k < count; k++) {
      const spine = this.traceJitteredSpine(rangeX, rangeY, 0.18, 0.55, false);
      if (spine.length < 3) continue;

      troughChange.fill(0);
      const depthBase = this.rng.range(heightRange[0], heightRange[1]);
      let frontier: number[] = [];
      for (let i = 0; i < spine.length; i++) {
        const c = spine[i]!;
        const u = i / Math.max(1, spine.length - 1);
        const taper = 0.5 + 0.5 * Math.sin(Math.PI * u);
        troughChange[c] = depthBase * taper * (0.85 + this.rng.next() * 0.3);
        frontier.push(c);
      }

      let gen = 0;
      while (frontier.length > 0 && gen++ < 5) {
        const nextFrontier: number[] = [];
        for (const q of frontier) {
          const curVal = troughChange[q]!;
          if (curVal <= 1.5) continue;
          const s = this.mesh.cellNeighborOffsets[q]!;
          const e = this.mesh.cellNeighborOffsets[q + 1]!;
          for (let i = s; i < e; i++) {
            const nb = this.mesh.cellNeighborIds[i]!;
            if (troughChange[nb]! > 0) continue;
            const nextVal = curVal * this.linePower * (0.82 + this.rng.next() * 0.28) * 0.85;
            if (nextVal > 1.5) {
              troughChange[nb] = nextVal;
              nextFrontier.push(nb);
            }
          }
        }
        frontier = nextFrontier;
      }

      for (let c = 0; c < n; c++) {
        if (troughChange[c]! > 0) {
          this.h[c] = Math.max(0, this.h[c]! - troughChange[c]!);
        }
      }
    }
  }

  addStrait(widthCells: number, direction: 'vertical' | 'horizontal'): void {
    const { minLon, minLat, maxLon, maxLat } = this.meta.bounds;
    const steps = Math.max(24, Math.round(Math.sqrt(this.mesh.cellCount) * 1.4));
    let pos = this.rng.range(0.32, 0.68);
    const spineSet = new Set<number>();

    let hint = 0;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      pos = Math.min(0.84, Math.max(0.16, pos + (this.rng.next() - 0.5) * 0.06));
      const curNx = direction === 'vertical' ? pos : t;
      const curNy = direction === 'vertical' ? t : pos;
      const lon = minLon + curNx * (maxLon - minLon);
      const lat = minLat + curNy * (maxLat - minLat);
      hint = findNearestCell(this.mesh, lon, lat, hint);
      spineSet.add(hint);
    }

    const dist = new Int16Array(this.mesh.cellCount);
    dist.fill(-1);
    let frontier = Array.from(spineSet);
    for (const c of frontier) dist[c] = 0;

    for (let d = 0; d < widthCells; d++) {
      const next: number[] = [];
      for (const q of frontier) {
        const s = this.mesh.cellNeighborOffsets[q]!;
        const e = this.mesh.cellNeighborOffsets[q + 1]!;
        for (let i = s; i < e; i++) {
          const nb = this.mesh.cellNeighborIds[i]!;
          if (dist[nb] !== -1) continue;
          dist[nb] = d + 1;
          next.push(nb);
        }
      }
      frontier = next;
    }

    const maxD = Math.max(1, widthCells);
    for (let c = 0; c < this.mesh.cellCount; c++) {
      const d = dist[c]!;
      if (d < 0) continue;
      const strength = 1 - d / (maxD + 0.6);
      const carved = this.h[c]! * (1 - 0.78 * strength) - 10 * strength;
      this.h[c] = Math.max(4, carved);
    }
  }

  applyCoastalDetail(amplitude: number = 9.5): void {
    for (let c = 0; c < this.mesh.cellCount; c++) {
      const x = this.nx[c]!;
      const y = this.ny[c]!;
      const wx = x + 0.08 * this.warpNoise.fbm(x * 3.1 + 5.2, y * 3.1 - 2.4, 3);
      const wy = y + 0.08 * this.warpNoise.fbm(x * 3.1 - 4.7, y * 3.1 + 6.8, 3);
      const macro = this.warpNoise.fbm(wx * 5.2, wy * 5.2, 4);
      const fine = this.warpNoise.fbm(wx * 13.5 + 11.1, wy * 13.5 - 8.3, 4);

      // Concentrate shoreline articulation near sea level (h ≈ 20) to sculpt bays, capes & islets
      const distFromCoast = Math.abs(this.h[c]! - 20);
      const coastalBand = Math.exp(-(distFromCoast * distFromCoast) / 220);
      const interiorMicro = 0.22;
      const delta = (macro * 0.72 + fine * 0.42) * amplitude * (interiorMicro + coastalBand * 0.95);
      this.h[c] = Math.max(0, Math.min(100, this.h[c]! + delta));
    }
  }

  smooth(fr: number = 2): void {
    const f = Math.max(1.05, fr);
    const next = new Float32Array(this.mesh.cellCount);
    for (let c = 0; c < this.mesh.cellCount; c++) {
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

  mask(power: number): void {
    if (power <= 0) return;
    const invPower = 1 / power;
    for (let c = 0; c < this.mesh.cellCount; c++) {
      const x = this.nx[c]!;
      const y = this.ny[c]!;
      const raw = Math.max(0, Math.min(1, x * (1 - x) * y * (1 - y) * 16));
      this.h[c] = this.h[c]! * Math.pow(raw, invPower);
    }
  }

  maskDirectional(anchorEdge: 'W' | 'E' | 'N' | 'S', power: number = 2.0): void {
    const invPower = 1 / Math.max(0.5, power);
    for (let c = 0; c < this.mesh.cellCount; c++) {
      const x = this.nx[c]!;
      const y = this.ny[c]!;
      const fx =
        anchorEdge === 'W'
          ? Math.min(1, (1 - x) * 2.2)
          : anchorEdge === 'E'
            ? Math.min(1, x * 2.2)
            : Math.min(1, x * (1 - x) * 4);
      const fy =
        anchorEdge === 'S'
          ? Math.min(1, (1 - y) * 2.2)
          : anchorEdge === 'N'
            ? Math.min(1, y * 2.2)
            : Math.min(1, y * (1 - y) * 4);
      const raw = Math.max(0, Math.min(1, fx * fy));
      this.h[c] = this.h[c]! * Math.pow(raw, invPower);
    }
  }
}

function runTemplateScript(gen: HeightmapGenerator, meta: WorldMeta, rng: Prng): void {
  switch (meta.params.template) {
    case 'continent': {
      // Asymmetric multi-blob continent with peninsulas, gulfs, offshore islands & 1-2 linear ranges
      const shiftX = rng.range(-0.08, 0.08);
      const shiftY = rng.range(-0.07, 0.07);
      gen.addHill(1, [54, 66], [0.36 + shiftX, 0.64 + shiftX], [0.36 + shiftY, 0.64 + shiftY]);
      gen.addHill(6, [36, 50], [0.18, 0.82], [0.18, 0.82]);
      gen.addHill(10, [20, 34], [0.12, 0.88], [0.12, 0.88]);
      gen.addPit(6, [24, 42], [0.14, 0.86], [0.14, 0.86]);
      if (rng.next() < 0.55) {
        gen.addStrait(rng.int(1, 2), rng.next() < 0.5 ? 'vertical' : 'horizontal');
      }
      gen.addTrough(2, [12, 22], [0.22, 0.78], [0.22, 0.78]);
      gen.applyCoastalDetail(10.5);
      gen.smooth(2);
      gen.mask(2.0);
      // Add 2 distinct linear tectonic mountain chains on the masked continental platform
      gen.addRange(2, [50, 64], [0.16, 0.84], [0.16, 0.84], true);
      break;
    }

    case 'archipelago': {
      gen.addHill(20, [24, 42], [0.12, 0.88], [0.12, 0.88]);
      gen.addPit(12, [18, 34], [0.10, 0.90], [0.10, 0.90]);
      gen.addTrough(3, [16, 26], [0.15, 0.85], [0.15, 0.85]);
      gen.applyCoastalDetail(11.0);
      gen.smooth(2);
      gen.addRange(rng.int(2, 3), [30, 44], [0.18, 0.82], [0.18, 0.82], false);
      gen.mask(2.2);
      break;
    }

    case 'inland-sea': {
      // Continental landmasses around N/S/E/W perimeter enclosing an irregular central sea
      gen.addHill(5, [44, 58], [0.08, 0.92], [0.06, 0.26]);
      gen.addHill(5, [44, 58], [0.08, 0.92], [0.74, 0.94]);
      gen.addHill(4, [44, 58], [0.06, 0.25], [0.22, 0.78]);
      gen.addHill(4, [44, 58], [0.75, 0.94], [0.22, 0.78]);
      gen.addHill(6, [22, 36], [0.14, 0.86], [0.14, 0.86]);

      // Carve deep irregular central sea + narrow strait opening to map edge
      gen.addPit(8, [42, 64], [0.24, 0.76], [0.24, 0.76]);
      gen.addTrough(2, [20, 34], [0.22, 0.78], [0.22, 0.78]);
      const openSide = rng.pick(['W', 'E', 'N', 'S'] as const);
      if (openSide === 'W') gen.addPit(3, [40, 56], [0.0, 0.24], [0.38, 0.62]);
      else if (openSide === 'E') gen.addPit(3, [40, 56], [0.76, 1.0], [0.38, 0.62]);
      else if (openSide === 'S') gen.addPit(3, [40, 56], [0.38, 0.62], [0.0, 0.24]);
      else gen.addPit(3, [40, 56], [0.38, 0.62], [0.76, 1.0]);

      gen.applyCoastalDetail(9.5);
      gen.smooth(2);
      gen.addRange(2, [34, 50], [0.10, 0.90], [0.10, 0.90], true);
      break;
    }

    case 'peninsula': {
      const anchor = rng.pick(['W', 'E', 'N', 'S'] as const);
      if (anchor === 'W') {
        gen.addHill(5, [48, 62], [0.02, 0.24], [0.15, 0.85]);
        gen.addHill(6, [36, 50], [0.20, 0.74], [0.28, 0.72]);
        gen.addHill(5, [18, 32], [0.45, 0.88], [0.20, 0.80]);
      } else if (anchor === 'E') {
        gen.addHill(5, [48, 62], [0.76, 0.98], [0.15, 0.85]);
        gen.addHill(6, [36, 50], [0.26, 0.80], [0.28, 0.72]);
        gen.addHill(5, [18, 32], [0.12, 0.55], [0.20, 0.80]);
      } else if (anchor === 'S') {
        gen.addHill(5, [48, 62], [0.15, 0.85], [0.02, 0.24]);
        gen.addHill(6, [36, 50], [0.28, 0.72], [0.20, 0.74]);
        gen.addHill(5, [18, 32], [0.20, 0.80], [0.45, 0.88]);
      } else {
        gen.addHill(5, [48, 62], [0.15, 0.85], [0.76, 0.98]);
        gen.addHill(6, [36, 50], [0.28, 0.72], [0.26, 0.80]);
        gen.addHill(5, [18, 32], [0.20, 0.80], [0.12, 0.55]);
      }
      gen.addPit(7, [24, 40], [0.15, 0.85], [0.15, 0.85]);
      gen.addTrough(2, [14, 24], [0.18, 0.82], [0.18, 0.82]);
      gen.applyCoastalDetail(10.0);
      gen.smooth(2);
      gen.addRange(1, [42, 56], [0.18, 0.82], [0.18, 0.82], true);
      gen.maskDirectional(anchor, 2.0);
      break;
    }

    case 'isthmus': {
      const diagNWSE = rng.next() < 0.5;
      if (diagNWSE) {
        // Landmasses in NW and SE corners, oceans in SW and NE
        gen.addHill(5, [46, 60], [0.06, 0.34], [0.66, 0.94]);
        gen.addHill(5, [46, 60], [0.66, 0.94], [0.06, 0.34]);
        gen.addHill(5, [32, 44], [0.30, 0.70], [0.30, 0.70]);
        gen.addPit(7, [38, 58], [0.05, 0.42], [0.05, 0.42]);
        gen.addPit(7, [38, 58], [0.58, 0.95], [0.58, 0.95]);
      } else {
        // Landmasses in SW and NE corners, oceans in NW and SE
        gen.addHill(5, [46, 60], [0.06, 0.34], [0.06, 0.34]);
        gen.addHill(5, [46, 60], [0.66, 0.94], [0.66, 0.94]);
        gen.addHill(5, [32, 44], [0.30, 0.70], [0.30, 0.70]);
        gen.addPit(7, [38, 58], [0.05, 0.42], [0.58, 0.95]);
        gen.addPit(7, [38, 58], [0.58, 0.95], [0.05, 0.42]);
      }
      gen.applyCoastalDetail(9.5);
      gen.smooth(2);
      gen.addRange(1, [36, 52], [0.20, 0.80], [0.20, 0.80], true);
      break;
    }
  }
}

function fmgHeightToMeters(h: number): number {
  if (h >= 20) {
    const t = Math.min(1, (h - 20) / 80);
    // Realistic hypsometric curve: broad lowland plains (5..450m), moderate foothills (450..1200m),
    // and sharp alpine peaks (1200..4000m) only along tectonic ranges.
    return 6 + Math.pow(t, 2.15) * 4050;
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

export function generateTopology(state: WorldState): void {
  const { meta, mesh, cells } = state;
  const rng = createPrng(deriveSeed(meta.worldSeed, 'stage:topology'));
  const microNoise = createNoise2D(deriveSeed(meta.worldSeed, 'stage:topology-detail'));

  const gen = new HeightmapGenerator(mesh, meta, rng);
  runTemplateScript(gen, meta, rng);

  // Calibrate sea-level shift gently only if extreme random clustering pushed continent outside [0.24..0.58]
  if (meta.params.template === 'continent') {
    let landCount = 0;
    for (let c = 0; c < mesh.cellCount; c++) {
      if (mesh.cellBoundaryFlags[c] === 0 && gen.h[c]! >= 20) landCount++;
    }
    const frac = landCount / mesh.cellCount;
    if (frac < 0.24 || frac > 0.58) {
      const targetFrac = frac < 0.24 ? 0.28 : 0.54;
      const sorted = Float32Array.from(gen.h).sort();
      const thresholdIdx = Math.floor((1 - targetFrac) * mesh.cellCount);
      const currentSeaH = Math.max(6, sorted[thresholdIdx] ?? 20);
      const scale = 20 / currentSeaH;
      for (let c = 0; c < mesh.cellCount; c++) {
        if (gen.h[c]! < currentSeaH * 1.6) {
          gen.h[c] = Math.min(98, gen.h[c]! * scale);
        } else {
          gen.h[c] = Math.min(98, gen.h[c]! + (20 - currentSeaH) * 0.5);
        }
      }
    }
  }

  const { minLon, minLat, maxLon, maxLat } = meta.bounds;
  const spanLon = Math.max(1e-6, maxLon - minLon);
  const spanLat = Math.max(1e-6, maxLat - minLat);

  for (let c = 0; c < mesh.cellCount; c++) {
    if ((cells.pinnedMask[c]! & PIN_ELEVATION) !== 0) continue;

    const nx = (mesh.cellLon[c]! - minLon) / spanLon;
    const ny = (mesh.cellLat[c]! - minLat) / spanLat;
    const detail = microNoise.fbm(nx * 16.0, ny * 16.0, 3);

    let hVal = gen.h[c]!;
    if (
      mesh.cellBoundaryFlags[c] === 1 &&
      (meta.params.template === 'continent' || meta.params.template === 'archipelago')
    ) {
      hVal = Math.min(hVal, 12);
    }

    const baseMeters = fmgHeightToMeters(hVal);
    let elevMeters =
      baseMeters +
      (baseMeters >= 0 ? detail * 28 : detail * 90) +
      meta.params.seaLevelOffsetMeters;

    if (hVal >= 20 && meta.params.seaLevelOffsetMeters >= 0 && elevMeters < 5) {
      elevMeters = 5;
    } else if (hVal < 20 && meta.params.seaLevelOffsetMeters <= 0 && elevMeters > -8) {
      elevMeters = -8;
    }

    if (
      mesh.cellBoundaryFlags[c] === 1 &&
      (meta.params.template === 'continent' || meta.params.template === 'archipelago')
    ) {
      elevMeters = Math.min(elevMeters, -120);
    }

    cells.elevationMeters[c] = elevMeters;
  }
}
