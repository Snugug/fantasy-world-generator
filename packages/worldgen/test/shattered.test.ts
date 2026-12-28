import { describe, expect, it } from 'vitest';
import type { MapAspectId, MapOrientation, WorldState } from '@fantasy-maps/core';
import { generateWorld } from '../src/index.js';

const NO_TRANSPORT = { rail: false, airship: false, teleportation: false };

function makeShattered(
  seed: number,
  targetCellCount: number = 4000,
  aspectPreset: MapAspectId = '16:9',
  rotationQuarterTurns?: 0 | 1 | 2 | 3,
  landmassOrientation?: MapOrientation,
): WorldState {
  return generateWorld({
    worldSeed: seed,
    targetCellCount,
    template: 'shattered',
    aspectPreset,
    ...(rotationQuarterTurns !== undefined ? { rotationQuarterTurns } : {}),
    ...(landmassOrientation !== undefined ? { landmassOrientation } : {}),
    transportTech: NO_TRANSPORT,
  });
}

interface ShatteredMetrics {
  landFrac: number;
  boundaryLandCount: number;
  rim3LandFrac: number;
  compCount: number;
  majorCompCount: number;
  mediumCompCount: number;
  largestCompFrac: number;
  top3CompFrac: number;
  channelSamples: number;
  channelP10: number;
  channelP90: number;
  channelP90P10: number;
  channelCv: number;
  lowlandFrac: number;
  mountainFrac: number;
  maxElev: number;
}

function floodFillLand(
  mesh: WorldState['mesh'],
  elev: Float32Array,
  compByCell: Int32Array,
  start: number,
  id: number,
): number {
  const q = [start];
  compByCell[start] = id;
  let head = 0;
  while (head < q.length) {
    const cur = q[head++]!;
    const s = mesh.cellNeighborOffsets[cur]!;
    const e = mesh.cellNeighborOffsets[cur + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (compByCell[nb] === -1 && elev[nb]! >= 0) {
        compByCell[nb] = id;
        q.push(nb);
      }
    }
  }
  return q.length;
}

function computeComponents(state: WorldState): { comp: Int32Array; sizes: number[] } {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const comp = new Int32Array(n).fill(-1);
  const sizes: number[] = [];
  for (let c = 0; c < n; c++) {
    if (cells.elevationMeters[c]! < 0 || comp[c] !== -1) continue;
    sizes.push(floodFillLand(mesh, cells.elevationMeters, comp, c, sizes.length));
  }
  return { comp, sizes };
}

function aspectSpans(aspect: MapAspectId): [number, number] {
  switch (aspect) {
    case '16:9': return [16 / 9, 1];
    case '9:16': return [1, 16 / 9];
    case '4:3': return [4 / 3, 1];
    case '3:4': return [1, 4 / 3];
    default: return [16 / 9, 1];
  }
}

interface TwoNearest {
  d1: Float64Array;
  c1: Int32Array;
  sx1: Float64Array;
  sy1: Float64Array;
  d2: Float64Array;
  c2: Int32Array;
  sx2: Float64Array;
  sy2: Float64Array;
}

function updateTwoNearest(
  t: TwoNearest,
  cell: number,
  dist: number,
  compId: number,
  srcX: number,
  srcY: number,
): boolean {
  if (t.c1[cell] === compId) {
    if (dist < t.d1[cell]!) {
      t.d1[cell] = dist; t.sx1[cell] = srcX; t.sy1[cell] = srcY;
      return true;
    }
    return false;
  }
  if (dist < t.d1[cell]!) {
    t.d2[cell] = t.d1[cell]!; t.c2[cell] = t.c1[cell]!; t.sx2[cell] = t.sx1[cell]!; t.sy2[cell] = t.sy1[cell]!;
    t.d1[cell] = dist; t.c1[cell] = compId; t.sx1[cell] = srcX; t.sy1[cell] = srcY;
    return true;
  }
  if (t.c2[cell] === compId) {
    if (dist < t.d2[cell]!) {
      t.d2[cell] = dist; t.sx2[cell] = srcX; t.sy2[cell] = srcY;
      return true;
    }
    return false;
  }
  if (dist < t.d2[cell]!) {
    t.d2[cell] = dist; t.c2[cell] = compId; t.sx2[cell] = srcX; t.sy2[cell] = srcY;
    return true;
  }
  return false;
}

function relaxOceanChannels(
  state: WorldState,
  comp: Int32Array,
  sizes: number[],
  minSig: number,
  maxHalf: number,
  sx: number,
  sy: number,
): TwoNearest {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const cu = mesh.canonicalCellU!;
  const cv = mesh.canonicalCellV!;
  const elev = cells.elevationMeters;
  const t: TwoNearest = {
    d1: new Float64Array(n).fill(Infinity), c1: new Int32Array(n).fill(-1),
    sx1: new Float64Array(n), sy1: new Float64Array(n),
    d2: new Float64Array(n).fill(Infinity), c2: new Int32Array(n).fill(-1),
    sx2: new Float64Array(n), sy2: new Float64Array(n),
  };
  const qCell: number[] = [];
  const qComp: number[] = [];
  const qDist: number[] = [];
  const qSx: number[] = [];
  const qSy: number[] = [];
  for (let c = 0; c < n; c++) {
    if (elev[c]! >= 0) continue;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      const cid = comp[nb]!;
      if (cid >= 0 && sizes[cid]! >= minSig) {
        const d = Math.hypot((cu[c]! - cu[nb]!) * sx, (cv[c]! - cv[nb]!) * sy) * 0.5;
        if (updateTwoNearest(t, c, d, cid, cu[nb]! * sx, cv[nb]! * sy)) {
          qCell.push(c); qComp.push(cid); qDist.push(d); qSx.push(cu[nb]! * sx); qSy.push(cv[nb]! * sy);
        }
      }
    }
  }
  for (let head = 0; head < qCell.length; head++) {
    const c = qCell[head]!;
    const cid = qComp[head]!;
    const dist = qDist[head]!;
    if (dist > maxHalf) continue;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (elev[nb]! >= 0) continue;
      const nd = dist + Math.hypot((cu[nb]! - cu[c]!) * sx, (cv[nb]! - cv[c]!) * sy);
      if (nd <= maxHalf && updateTwoNearest(t, nb, nd, cid, qSx[head]!, qSy[head]!)) {
        qCell.push(nb); qComp.push(cid); qDist.push(nd); qSx.push(qSx[head]!); qSy.push(qSy[head]!);
      }
    }
  }
  return t;
}

function measureChannelWidths(
  state: WorldState,
  comp: Int32Array,
  sizes: number[],
  land: number,
  aspect: MapAspectId,
): number[] {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const [sx, sy] = aspectSpans(aspect);
  const cu = mesh.canonicalCellU!;
  const cv = mesh.canonicalCellV!;
  const minSig = Math.max(4, Math.round(land * 0.012));
  const minMajor = Math.max(12, Math.round(land * 0.04));
  const avgStep = Math.sqrt((sx * sy) / n);
  const maxHalf = 0.28 * Math.min(sx, sy);
  const t = relaxOceanChannels(state, comp, sizes, minSig, maxHalf, sx, sy);

  const widths: number[] = [];
  for (let c = 0; c < n; c++) {
    if (cells.elevationMeters[c]! >= 0) continue;
    const c1 = t.c1[c]!;
    const c2 = t.c2[c]!;
    if (c1 < 0 || c2 < 0 || c1 === c2) continue;
    if (sizes[c1]! < minMajor && sizes[c2]! < minMajor) continue;
    if (Math.abs(t.d2[c]! - t.d1[c]!) > avgStep * 1.35) continue;
    const x = cu[c]! * sx;
    const y = cv[c]! * sy;
    const v1x = t.sx1[c]! - x;
    const v1y = t.sy1[c]! - y;
    const v2x = t.sx2[c]! - x;
    const v2y = t.sy2[c]! - y;
    const cosAng = (v1x * v2x + v1y * v2y) / (Math.max(1e-6, Math.hypot(v1x, v1y)) * Math.max(1e-6, Math.hypot(v2x, v2y)));
    if (cosAng <= 0.25) widths.push(t.d1[c]! + t.d2[c]!);
  }
  widths.sort((a, b) => a - b);
  return widths;
}

function measureShattered(state: WorldState, aspect: MapAspectId): ShatteredMetrics {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const cu = mesh.canonicalCellU!;
  const cv = mesh.canonicalCellV!;
  const elev = cells.elevationMeters;
  let land = 0, boundaryLandCount = 0, rim3 = 0, rim3Land = 0;
  let lowland = 0, mountain = 0, maxElev = -Infinity;
  for (let c = 0; c < n; c++) {
    const ed = Math.min(cu[c]!, 1 - cu[c]!, cv[c]!, 1 - cv[c]!);
    const isLand = elev[c]! >= 0;
    if (ed < 0.03) { rim3++; if (isLand) rim3Land++; }
    if (!isLand) continue;
    land++;
    if (mesh.cellBoundaryFlags[c] === 1) boundaryLandCount++;
    if (elev[c]! < 600) lowland++;
    if (elev[c]! >= 1200) mountain++;
    if (elev[c]! > maxElev) maxElev = elev[c]!;
  }
  const { comp, sizes } = computeComponents(state);
  const sorted = [...sizes].sort((a, b) => b - a);
  const majorThresh = Math.max(12, Math.round(land * 0.045));
  const medThresh = Math.max(4, Math.round(land * 0.012));
  const widths = measureChannelWidths(state, comp, sizes, land, aspect);
  const pct = (p: number) => (widths.length ? widths[Math.round((widths.length - 1) * p)]! : 0);
  const mean = widths.length ? widths.reduce((a, b) => a + b, 0) / widths.length : 0;
  const variance = widths.length ? widths.reduce((a, w) => a + (w - mean) ** 2, 0) / widths.length : 0;
  const p10 = pct(0.10);
  const p90 = pct(0.90);
  return {
    landFrac: land / n,
    boundaryLandCount,
    rim3LandFrac: rim3Land / Math.max(1, rim3),
    compCount: sizes.length,
    majorCompCount: sorted.filter((s) => s >= majorThresh).length,
    mediumCompCount: sorted.filter((s) => s >= medThresh && s < majorThresh).length,
    largestCompFrac: (sorted[0] ?? 0) / Math.max(1, land),
    top3CompFrac: sorted.slice(0, 3).reduce((a, b) => a + b, 0) / Math.max(1, land),
    channelSamples: widths.length,
    channelP10: p10,
    channelP90: p90,
    channelP90P10: p10 > 1e-6 ? p90 / p10 : 0,
    channelCv: mean > 1e-6 ? Math.sqrt(variance) / mean : 0,
    lowlandFrac: lowland / Math.max(1, land),
    mountainFrac: mountain / Math.max(1, land),
    maxElev,
  };
}

function expectShatteredStandard(state: WorldState, aspect: MapAspectId, cells: number = 4000): ShatteredMetrics {
  const m = measureShattered(state, aspect);
  expect(m.landFrac).toBeGreaterThanOrEqual(0.21);
  expect(m.landFrac).toBeLessThanOrEqual(0.41);
  expect(m.boundaryLandCount).toBe(0);
  expect(m.rim3LandFrac).toBeLessThanOrEqual(0.01);
  expect(m.majorCompCount + m.mediumCompCount).toBeGreaterThanOrEqual(5);
  expect(m.compCount).toBeGreaterThanOrEqual(6);
  expect(m.largestCompFrac).toBeGreaterThanOrEqual(0.16);
  expect(m.largestCompFrac).toBeLessThanOrEqual(0.75);
  expect(m.top3CompFrac).toBeGreaterThanOrEqual(0.45);
  if (cells >= 4000) {
    expect(m.channelSamples).toBeGreaterThanOrEqual(60);
    expect(m.channelP10).toBeLessThanOrEqual(0.062);
    expect(m.channelP90).toBeGreaterThanOrEqual(0.145);
    expect(m.channelP90P10).toBeGreaterThanOrEqual(2.75);
    expect(m.channelCv).toBeGreaterThanOrEqual(0.42);
  }
  expect(m.lowlandFrac).toBeGreaterThanOrEqual(0.40);
  expect(m.mountainFrac).toBeGreaterThanOrEqual(0.01);
  expect(m.mountainFrac).toBeLessThanOrEqual(0.32);
  expect(m.maxElev).toBeGreaterThanOrEqual(1600);
  return m;
}

function coarseLandGrid(state: WorldState): Uint8Array {
  const cu = state.mesh.canonicalCellU!;
  const cv = state.mesh.canonicalCellV!;
  const elev = state.cells.elevationMeters;
  const land = new Uint16Array(192);
  const tot = new Uint16Array(192);
  for (let c = 0; c < state.mesh.cellCount; c++) {
    const gx = Math.min(15, Math.floor(cu[c]! * 16));
    const gy = Math.min(11, Math.floor(cv[c]! * 12));
    const idx = gy * 16 + gx;
    tot[idx] = tot[idx]! + 1;
    if (elev[c]! >= 0) land[idx] = land[idx]! + 1;
  }
  const mask = new Uint8Array(192);
  for (let i = 0; i < 192; i++) {
    if (tot[i]! > 0 && land[i]! / tot[i]! >= 0.45) mask[i] = 1;
  }
  return mask;
}

describe('shattered organically fractured landmasses (#59)', () => {
  const SEEDS = [1, 2, 7, 14, 42, 77, 101, 256, 777, 2026] as const;

  it.each(SEEDS)(
    'seed %i: generates organically fractured landmasses with varied channel widths and secondary islands',
    (seed) => {
      const state = makeShattered(seed, 4000, '16:9');
      expectShatteredStandard(state, '16:9', 4000);
      expect(state.tectonicPlates.length).toBeGreaterThanOrEqual(8);
      const kinds = new Set(state.tectonicBoundaries.map((b) => b.kind));
      expect(kinds.has('divergent-rift') || kinds.has('divergent-ridge')).toBe(true);
      expect(state.volcanoes.length).toBeGreaterThanOrEqual(6);
      expect(state.rivers.length).toBeGreaterThan(4);
    },
  );

  it('produces genuinely diverse macro-layouts across seeds (anti-cookie-cutter)', () => {
    const grids: Uint8Array[] = [];
    const top1s: number[] = [];
    const majorCounts = new Set<number>();
    let totalComps = 0;
    for (const seed of SEEDS) {
      const state = makeShattered(seed, 4000, '16:9');
      const m = measureShattered(state, '16:9');
      grids.push(coarseLandGrid(state));
      top1s.push(m.largestCompFrac);
      majorCounts.add(m.majorCompCount);
      totalComps += m.compCount;
    }
    expect(Math.max(...top1s) - Math.min(...top1s)).toBeGreaterThanOrEqual(0.16);
    expect(majorCounts.size).toBeGreaterThanOrEqual(3);
    expect(totalComps).toBeGreaterThanOrEqual(SEEDS.length * 10);

    let sumIou = 0;
    let maxIou = 0;
    let pairs = 0;
    for (let i = 0; i < grids.length; i++) {
      for (let j = i + 1; j < grids.length; j++) {
        let inter = 0;
        let union = 0;
        for (let k = 0; k < 192; k++) {
          if (grids[i]![k] === 1 && grids[j]![k] === 1) inter++;
          if (grids[i]![k] === 1 || grids[j]![k] === 1) union++;
        }
        const iou = inter / Math.max(1, union);
        sumIou += iou;
        if (iou > maxIou) maxIou = iou;
        pairs++;
      }
    }
    expect(sumIou / pairs).toBeLessThanOrEqual(0.50);
    expect(maxIou).toBeLessThanOrEqual(0.72);
  });

  it('works cleanly across landscape (16:9, 4:3) and portrait (3:4, 9:16) map aspect presets', () => {
    for (const aspect of ['16:9', '4:3', '3:4', '9:16'] as const) {
      for (const seed of [1, 42, 2026] as const) {
        expectShatteredStandard(makeShattered(seed, 4000, aspect), aspect, 4000);
      }
    }
  });

  it('maintains fractured structure across preview (1k), standard (4k), and full (32k) resolutions', () => {
    for (const cells of [1000, 4000, 32000] as const) {
      for (const seed of [1, 2026] as const) {
        expectShatteredStandard(makeShattered(seed, cells, '16:9'), '16:9', cells);
      }
    }
  });
});
