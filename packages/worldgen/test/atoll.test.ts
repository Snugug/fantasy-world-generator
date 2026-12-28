import { describe, expect, it } from 'vitest';
import type { MapAspectId, WorldState } from '@fantasy-maps/core';
import { generateWorld } from '../src/index.js';

const NO_TRANSPORT = { rail: false, airship: false, teleportation: false };

function makeAtoll(
  seed: number,
  targetCellCount: number = 4000,
  aspectPreset: MapAspectId = '16:9',
): WorldState {
  return generateWorld({
    worldSeed: seed,
    targetCellCount,
    template: 'atoll',
    aspectPreset,
    transportTech: NO_TRANSPORT,
  });
}

interface AtollMetrics {
  landFrac: number;
  motuCount: number;
  largestMotuFrac: number;
  enclosedLagoonCells: number;
  lagoonToLandRatio: number;
  lagoonMedianElev: number;
  abyssMedianElev: number;
  landReliefSpan: number;
  maxLandElev: number;
  boundaryLandCount: number;
  rim3LandFrac: number;
  principalAngleDeg: number;
  landBboxArea: number;
}

function floodFillLand(
  mesh: WorldState['mesh'],
  elev: Float32Array,
  seen: Uint8Array,
  start: number,
): number[] {
  const q = [start];
  seen[start] = 1;
  let head = 0;
  while (head < q.length) {
    const cur = q[head++]!;
    const s = mesh.cellNeighborOffsets[cur]!;
    const e = mesh.cellNeighborOffsets[cur + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (seen[nb] === 0 && elev[nb]! >= 0) {
        seen[nb] = 1;
        q.push(nb);
      }
    }
  }
  return q;
}

function measureEnclosedLagoon(state: WorldState): { count: number; lagMed: number; abyMed: number } {
  const n = state.mesh.cellCount;
  const G = Math.max(16, Math.min(56, Math.round(Math.sqrt(n) * 0.52)));
  const cu = state.mesh.canonicalCellU!;
  const cv = state.mesh.canonicalCellV!;
  const elev = state.cells.elevationMeters;
  const wb = state.cells.waterbodyId;

  const landGrid = new Uint8Array(G * G);
  for (let c = 0; c < n; c++) {
    if (elev[c]! >= 0) {
      const gx = Math.min(G - 1, Math.floor(cu[c]! * G));
      const gy = Math.min(G - 1, Math.floor(cv[c]! * G));
      landGrid[gy * G + gx] = 1;
    }
  }

  const hasLandDir = (gx: number, gy: number, dx: number, dy: number): boolean => {
    let x = gx + dx;
    let y = gy + dy;
    while (x >= 0 && x < G && y >= 0 && y < G) {
      if (landGrid[y * G + x] === 1) return true;
      x += dx;
      y += dy;
    }
    return false;
  };

  const enclosedBin = new Uint8Array(G * G);
  const dirs: ReadonlyArray<[number, number]> = [
    [1, 0], [-1, 0], [0, 1], [0, -1],
    [1, 1], [-1, -1], [1, -1], [-1, 1],
  ];
  for (let gy = 0; gy < G; gy++) {
    for (let gx = 0; gx < G; gx++) {
      if (landGrid[gy * G + gx] === 1) continue;
      let hit = 0;
      for (const [dx, dy] of dirs) {
        if (hasLandDir(gx, gy, dx, dy)) hit++;
      }
      if (hit >= 5) enclosedBin[gy * G + gx] = 1;
    }
  }

  const lagElevs: number[] = [];
  const abyElevs: number[] = [];
  for (let c = 0; c < n; c++) {
    const e = elev[c]!;
    if (e < 0 && wb[c] === 0) {
      const u = cu[c]!;
      const v = cv[c]!;
      const gx = Math.min(G - 1, Math.floor(u * G));
      const gy = Math.min(G - 1, Math.floor(v * G));
      if (enclosedBin[gy * G + gx] === 1) lagElevs.push(e);
      if (Math.min(u, 1 - u, v, 1 - v) < 0.05) abyElevs.push(e);
    }
  }
  lagElevs.sort((a, b) => a - b);
  abyElevs.sort((a, b) => a - b);
  return {
    count: lagElevs.length,
    lagMed: lagElevs[Math.floor(lagElevs.length / 2)] ?? 0,
    abyMed: abyElevs[Math.floor(abyElevs.length / 2)] ?? 0,
  };
}

function computePrincipalAngleDeg(
  cu: Float32Array,
  cv: Float32Array,
  elev: Float32Array,
  meanU: number,
  meanV: number,
): number {
  let cxx = 0, cyy = 0, cxy = 0;
  for (let c = 0; c < elev.length; c++) {
    if (elev[c]! < 0) continue;
    const du = cu[c]! - meanU;
    const dv = cv[c]! - meanV;
    cxx += du * du;
    cyy += dv * dv;
    cxy += du * dv;
  }
  return (0.5 * Math.atan2(2 * cxy, cxx - cyy) * 180) / Math.PI;
}

function measureAtoll(state: WorldState): AtollMetrics {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const cu = mesh.canonicalCellU!;
  const cv = mesh.canonicalCellV!;
  const elev = cells.elevationMeters;

  let land = 0, sumU = 0, sumV = 0, boundaryLandCount = 0, rim3 = 0, rim3Land = 0;
  let minU = 1, maxU = 0, minV = 1, maxV = 0;
  const landElevs: number[] = [];
  for (let c = 0; c < n; c++) {
    const u = cu[c]!, v = cv[c]!, e = elev[c]!;
    const isLand = e >= 0;
    if (Math.min(u, 1 - u, v, 1 - v) < 0.03) {
      rim3++;
      if (isLand) rim3Land++;
    }
    if (!isLand) continue;
    land++;
    sumU += u;
    sumV += v;
    minU = Math.min(minU, u);
    maxU = Math.max(maxU, u);
    minV = Math.min(minV, v);
    maxV = Math.max(maxV, v);
    if (mesh.cellBoundaryFlags[c] === 1) boundaryLandCount++;
    landElevs.push(e);
  }
  landElevs.sort((a, b) => a - b);
  const p10 = landElevs[Math.floor(landElevs.length * 0.1)] ?? 0;
  const p95 = landElevs[Math.floor(landElevs.length * 0.95)] ?? 0;
  const maxLandElev = landElevs[landElevs.length - 1] ?? 0;
  const principalAngleDeg = computePrincipalAngleDeg(cu, cv, elev, land > 0 ? sumU / land : 0.5, land > 0 ? sumV / land : 0.5);

  const seen = new Uint8Array(n);
  const comps: number[][] = [];
  for (let c = 0; c < n; c++) {
    if (elev[c]! >= 0 && seen[c] === 0) comps.push(floodFillLand(mesh, elev, seen, c));
  }
  comps.sort((a, b) => b.length - a.length);
  const motus = comps.filter((c) => c.length >= (n <= 1500 ? 2 : 3));
  const largest = motus[0]?.length ?? 0;
  const { count: enclosedLagoonCells, lagMed, abyMed } = measureEnclosedLagoon(state);

  return {
    landFrac: land / n,
    motuCount: motus.length,
    largestMotuFrac: land > 0 ? largest / land : 0,
    enclosedLagoonCells,
    lagoonToLandRatio: land > 0 ? enclosedLagoonCells / land : 0,
    lagoonMedianElev: lagMed,
    abyssMedianElev: abyMed,
    landReliefSpan: p95 - p10,
    maxLandElev,
    boundaryLandCount,
    rim3LandFrac: rim3 > 0 ? rim3Land / rim3 : 0,
    principalAngleDeg,
    landBboxArea: Math.max(0, maxU - minU) * Math.max(0, maxV - minV),
  };
}

function expectAtollStandard(state: WorldState, targetCellCount: number) {
  const m = measureAtoll(state);
  expect(m.landFrac).toBeGreaterThanOrEqual(0.032);
  expect(m.landFrac).toBeLessThanOrEqual(0.23);
  expect(m.motuCount).toBeGreaterThanOrEqual(targetCellCount <= 1200 ? 3 : 4);
  expect(m.largestMotuFrac).toBeLessThanOrEqual(0.62);
  expect(m.enclosedLagoonCells).toBeGreaterThan(0);
  expect(m.lagoonToLandRatio).toBeGreaterThanOrEqual(0.35);
  expect(m.lagoonMedianElev).toBeGreaterThanOrEqual(-190);
  expect(m.lagoonMedianElev).toBeLessThanOrEqual(-8);
  expect(m.abyssMedianElev).toBeLessThanOrEqual(-2000);
  expect(m.lagoonMedianElev - m.abyssMedianElev).toBeGreaterThanOrEqual(1800);
  expect(m.landReliefSpan).toBeGreaterThanOrEqual(14);
  expect(m.boundaryLandCount).toBe(0);
  expect(m.rim3LandFrac).toBeLessThanOrEqual(0.005);
  return m;
}

describe('atoll coral geomorphology, submerged lagoons & seed diversity (Epic #28)', () => {
  const SEEDS = [1, 2, 3, 5, 7, 11, 19, 42, 77, 256, 777, 2026] as const;

  it('generates genuine submerged lagoons, fragmented motus, and diverse archetypes across seeds', () => {
    const angles: number[] = [];
    const motuCounts: number[] = [];
    const bboxes: number[] = [];
    let lowCoralCount = 0;
    let barrierPeakCount = 0;

    for (const seed of SEEDS) {
      const state = makeAtoll(seed, 4000, '16:9');
      const m = expectAtollStandard(state, 4000);
      angles.push(m.principalAngleDeg);
      motuCounts.push(m.motuCount);
      bboxes.push(m.landBboxArea);
      if (m.maxLandElev <= 240) lowCoralCount++;
      if (m.maxLandElev >= 340) barrierPeakCount++;
    }

    expect(Math.max(...angles) - Math.min(...angles)).toBeGreaterThanOrEqual(65);
    expect(Math.max(...motuCounts) - Math.min(...motuCounts)).toBeGreaterThanOrEqual(4);
    expect(Math.max(...bboxes) - Math.min(...bboxes)).toBeGreaterThanOrEqual(0.12);
    expect(lowCoralCount).toBeGreaterThanOrEqual(6);
    expect(barrierPeakCount).toBeGreaterThanOrEqual(1);
  });

  it('preserves coral atoll structure across preview (1k), standard (4k), and high (16k) resolutions', () => {
    for (const cells of [1000, 4000, 16000] as const) {
      for (const seed of [1, 7, 42, 2026] as const) {
        expectAtollStandard(makeAtoll(seed, cells, '16:9'), cells);
      }
    }
  });

  it('adapts cleanly across landscape (4:3) and portrait (3:4, 9:16) aspect ratios', () => {
    for (const aspect of ['4:3', '3:4', '9:16'] as const) {
      for (const seed of [1, 7, 42, 2026] as const) {
        expectAtollStandard(makeAtoll(seed, 4000, aspect), 4000);
      }
    }
  });
});
