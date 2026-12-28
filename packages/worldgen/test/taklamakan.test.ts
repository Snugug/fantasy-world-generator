import { describe, expect, it } from 'vitest';
import { lonLatToMercatorNormalized, type MapAspectId, type MapOrientation, type WorldState } from '@fantasy-maps/core';
import { generateWorld } from '../src/index.js';

const NO_TRANSPORT = { rail: false, airship: false, teleportation: false };

function makeTaklamakan(
  seed: number,
  targetCellCount: number = 4000,
  aspectPreset: MapAspectId = '16:9',
  rotationQuarterTurns?: 0 | 1 | 2 | 3,
  landmassOrientation?: MapOrientation,
): WorldState {
  return generateWorld({
    worldSeed: seed,
    targetCellCount,
    template: 'taklamakan',
    aspectPreset,
    ...(rotationQuarterTurns !== undefined ? { rotationQuarterTurns } : {}),
    ...(landmassOrientation !== undefined ? { landmassOrientation } : {}),
    transportTech: NO_TRANSPORT,
  });
}

interface TaklamakanStats {
  oceanCells: number;
  lakeCells: number;
  bndMeanElev: number;
  bndP10Elev: number;
  bndMtn15Frac: number;
  intMinElev: number;
  maxElev: number;
  p99Elev: number;
  lowlandFrac: number;
  mtn15Frac: number;
  outer5MtnShare: number;
  outer10MtnShare: number;
  interior12MtnShare: number;
  mtnMask: Uint8Array;
}

function cellEdgeDist(state: WorldState, c: number, nx0: number, ny0: number, dx: number, dy: number): number {
  const [nx, ny] = lonLatToMercatorNormalized(state.mesh.cellLon[c]!, state.mesh.cellLat[c]!);
  const u = Math.max(0, Math.min(1, (nx - nx0) / dx));
  const v = Math.max(0, Math.min(1, (ny - ny0) / dy));
  return Math.min(u, 1 - u, v, 1 - v);
}

function measureTaklamakan(state: WorldState): TaklamakanStats {
  const { mesh, cells, meta } = state;
  const n = mesh.cellCount;
  const [nx0, ny0] = lonLatToMercatorNormalized(meta.bounds.minLon, meta.bounds.minLat);
  const [nx1, ny1] = lonLatToMercatorNormalized(meta.bounds.maxLon, meta.bounds.maxLat);
  const elevs = new Float64Array(n);
  const bndElevs: number[] = [];
  const mtnMask = new Uint8Array(n);
  let oceanCells = 0, lakeCells = 0, bndSum = 0, bndMtn15 = 0;
  let intMin = Infinity, lowland = 0, totMtn15 = 0, outer5Mtn = 0, outer10Mtn = 0, interior12Mtn = 0;

  for (let c = 0; c < n; c++) {
    const e = cells.elevationMeters[c]!;
    elevs[c] = e;
    if (e < 0) oceanCells++;
    if (cells.waterbodyId[c]! > 0) lakeCells++;
    if (e <= 650) lowland++;
    const d = cellEdgeDist(state, c, nx0, ny0, nx1 - nx0, ny1 - ny0);
    if (mesh.cellBoundaryFlags[c] === 1) {
      bndElevs.push(e); bndSum += e;
      if (e >= 1500) bndMtn15++;
    } else if (e < intMin) intMin = e;
    if (e >= 1500) {
      totMtn15++; mtnMask[c] = 1;
      if (d <= 0.05) outer5Mtn++;
      if (d <= 0.1) outer10Mtn++;
      if (d >= 0.12) interior12Mtn++;
    }
  }
  elevs.sort();
  bndElevs.sort((a, b) => a - b);
  const bndCnt = Math.max(1, bndElevs.length);
  return {
    oceanCells, lakeCells, bndMeanElev: bndSum / bndCnt,
    bndP10Elev: bndElevs[Math.floor(bndElevs.length * 0.1)] ?? 0,
    bndMtn15Frac: bndMtn15 / bndCnt, intMinElev: intMin,
    maxElev: elevs[n - 1] ?? 0, p99Elev: elevs[Math.min(n - 1, Math.floor(n * 0.99))] ?? 0,
    lowlandFrac: lowland / Math.max(1, n), mtn15Frac: totMtn15 / Math.max(1, n),
    outer5MtnShare: outer5Mtn / Math.max(1, totMtn15), outer10MtnShare: outer10Mtn / Math.max(1, totMtn15),
    interior12MtnShare: interior12Mtn / Math.max(1, totMtn15), mtnMask,
  };
}

function expectTaklamakanStandard(state: WorldState): TaklamakanStats {
  const m = measureTaklamakan(state);
  expect(m.oceanCells).toBe(0);
  expect(m.lakeCells).toBeGreaterThanOrEqual(6);
  expect(m.bndMeanElev).toBeLessThanOrEqual(1400);
  expect(m.bndMtn15Frac).toBeLessThanOrEqual(0.35);
  expect(m.outer5MtnShare).toBeLessThanOrEqual(0.24);
  expect(m.outer10MtnShare).toBeLessThanOrEqual(0.44);
  expect(m.interior12MtnShare).toBeGreaterThanOrEqual(0.5);
  expect(m.intMinElev).toBeLessThanOrEqual(220);
  expect(m.bndP10Elev).toBeGreaterThanOrEqual(m.intMinElev + 240);
  expect(m.lowlandFrac).toBeGreaterThanOrEqual(0.1);
  expect(m.mtn15Frac).toBeGreaterThanOrEqual(0.06);
  expect(m.mtn15Frac).toBeLessThanOrEqual(0.5);
  expect(m.p99Elev).toBeGreaterThanOrEqual(1850);
  expect(m.maxElev).toBeGreaterThanOrEqual(2250);
  return m;
}

describe('taklamakan organic intermontane basin topology (Epic #28)', () => {
  const SEEDS = [1, 7, 13, 42, 77, 101, 256, 777, 1337, 2026] as const;

  it('eliminates rectangular border mountain walls and achieves high seed-to-seed diversity', () => {
    const masks: Uint8Array[] = [];
    let bndMtnSum = 0;
    let o10ShareSum = 0;

    for (const seed of SEEDS) {
      const m = expectTaklamakanStandard(makeTaklamakan(seed, 4000, '16:9'));
      bndMtnSum += m.bndMtn15Frac;
      o10ShareSum += m.outer10MtnShare;
      masks.push(m.mtnMask);
    }

    expect(bndMtnSum / SEEDS.length).toBeLessThanOrEqual(0.15);
    expect(o10ShareSum / SEEDS.length).toBeLessThanOrEqual(0.29);

    let iouSum = 0;
    let pairs = 0;
    for (let i = 0; i < masks.length; i++) {
      for (let j = i + 1; j < masks.length; j++) {
        const len = Math.min(masks[i]!.length, masks[j]!.length);
        let inter = 0;
        let uni = 0;
        for (let k = 0; k < len; k++) {
          if (masks[i]![k] && masks[j]![k]) inter++;
          if (masks[i]![k] || masks[j]![k]) uni++;
        }
        iouSum += inter / Math.max(1, uni);
        pairs++;
      }
    }
    expect(iouSum / Math.max(1, pairs)).toBeLessThanOrEqual(0.34);
  });

  it('maintains authentic intermontane relief across 1k, 4k, and 16k resolutions', () => {
    for (const cells of [1000, 4000, 16000] as const) {
      for (const seed of [42, 2026] as const) {
        expectTaklamakanStandard(makeTaklamakan(seed, cells, '16:9'));
      }
    }
  });

  it('adapts cleanly across landscape and portrait aspect ratios', () => {
    for (const aspect of ['16:9', '4:3', '3:4', '9:16'] as const) {
      for (const seed of [7, 42, 77] as const) {
        expectTaklamakanStandard(makeTaklamakan(seed, 4000, aspect));
      }
    }
  });

  it('preserves canonical geometry across locked 90-degree rotations', () => {
    const a = makeTaklamakan(42, 4000, '16:9', 0, 'landscape');
    const b = makeTaklamakan(42, 4000, '9:16', 1, 'landscape');
    expect(b.mesh.cellCount).toBe(a.mesh.cellCount);
    expect(b.mesh.canonicalCellU).toEqual(a.mesh.canonicalCellU);
    expect(b.mesh.canonicalCellV).toEqual(a.mesh.canonicalCellV);
    let diff = 0;
    for (let c = 0; c < a.mesh.cellCount; c++) {
      diff += Math.abs(a.cells.elevationMeters[c]! - b.cells.elevationMeters[c]!);
    }
    expect(diff / a.mesh.cellCount).toBeLessThanOrEqual(5);
  });
});
