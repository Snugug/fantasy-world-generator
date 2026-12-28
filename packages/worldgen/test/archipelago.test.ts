import { describe, expect, it } from 'vitest';
import type { MapAspectId, WorldState } from '@fantasy-maps/core';
import { generateWorld } from '../src/index.js';

const NO_TRANSPORT = { rail: false, airship: false, teleportation: false };

function makeArchipelago(
  seed: number,
  targetCellCount: number = 4000,
  aspectPreset: MapAspectId = '16:9',
): WorldState {
  return generateWorld({
    worldSeed: seed,
    targetCellCount,
    template: 'archipelago',
    aspectPreset,
    transportTech: NO_TRANSPORT,
  });
}

interface ArchipelagoMetrics {
  landFrac: number;
  islandCount: number;
  significantIslandCount: number;
  largestIslandFrac: number;
  top2IslandFrac: number;
  sizeRatioMaxToMedian: number;
  boundaryLandCount: number;
  rim3LandFrac: number;
  maxElev: number;
  principalAngleDeg: number;
  spacingCv: number;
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

function computeSpacingCv(cu: Float32Array, cv: Float32Array, comps: number[][]): number {
  const centroids = comps
    .filter((c) => c.length >= 3)
    .map((comp) => {
      let su = 0;
      let sv = 0;
      for (const c of comp) {
        su += cu[c]!;
        sv += cv[c]!;
      }
      return [su / comp.length, sv / comp.length] as const;
    });
  if (centroids.length < 4) return 0;
  const nn = centroids.map(([ux, uy], i) => {
    let best = Infinity;
    for (let j = 0; j < centroids.length; j++) {
      if (j === i) continue;
      const [vx, vy] = centroids[j]!;
      const d = Math.hypot(ux - vx, uy - vy);
      if (d < best) best = d;
    }
    return best;
  });
  const mean = nn.reduce((a, b) => a + b, 0) / nn.length;
  if (mean < 1e-6) return 0;
  const variance = nn.reduce((acc, d) => acc + (d - mean) ** 2, 0) / nn.length;
  return Math.sqrt(variance) / mean;
}

function computePrincipalAngleDeg(
  cu: Float32Array,
  cv: Float32Array,
  elev: Float32Array,
  meanU: number,
  meanV: number,
): number {
  let cxx = 0;
  let cyy = 0;
  let cxy = 0;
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

function measureArchipelago(state: WorldState): ArchipelagoMetrics {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const cu = mesh.canonicalCellU!;
  const cv = mesh.canonicalCellV!;
  const elev = cells.elevationMeters;

  let land = 0, sumU = 0, sumV = 0, boundaryLandCount = 0, rim3 = 0, rim3Land = 0;
  let maxElev = -Infinity;
  for (let c = 0; c < n; c++) {
    const u = cu[c]!, v = cv[c]!;
    const e = elev[c]!;
    const isLand = e >= 0;
    if (Math.min(u, 1 - u, v, 1 - v) < 0.03) {
      rim3++;
      if (isLand) rim3Land++;
    }
    if (!isLand) continue;
    land++;
    sumU += u;
    sumV += v;
    if (mesh.cellBoundaryFlags[c] === 1) boundaryLandCount++;
    if (e > maxElev) maxElev = e;
  }

  const principalAngleDeg = computePrincipalAngleDeg(cu, cv, elev, land > 0 ? sumU / land : 0.5, land > 0 ? sumV / land : 0.5);
  const seen = new Uint8Array(n);
  const comps: number[][] = [];
  for (let c = 0; c < n; c++) {
    if (elev[c]! >= 0 && seen[c] === 0) comps.push(floodFillLand(mesh, elev, seen, c));
  }
  comps.sort((a, b) => b.length - a.length);
  const multi = comps.filter((c) => c.length >= 2);
  const minSig = Math.max(3, Math.ceil(n * 0.0025));
  const largest = multi[0]?.length ?? 0;
  const second = multi[1]?.length ?? 0;
  const median = Math.max(1, multi[Math.floor(multi.length / 2)]?.length ?? 1);

  return {
    landFrac: land / n,
    islandCount: multi.length,
    significantIslandCount: multi.filter((c) => c.length >= minSig).length,
    largestIslandFrac: land > 0 ? largest / land : 0,
    top2IslandFrac: land > 0 ? (largest + second) / land : 0,
    sizeRatioMaxToMedian: largest / median,
    boundaryLandCount,
    rim3LandFrac: rim3 > 0 ? rim3Land / rim3 : 0,
    maxElev,
    principalAngleDeg,
    spacingCv: computeSpacingCv(cu, cv, comps),
  };
}

function expectArchipelagoStandard(state: WorldState, targetCellCount: number) {
  const m = measureArchipelago(state);
  expect(m.landFrac).toBeGreaterThanOrEqual(0.11);
  expect(m.landFrac).toBeLessThanOrEqual(0.33);
  expect(m.islandCount).toBeGreaterThanOrEqual(targetCellCount <= 1200 ? 6 : 10);
  expect(m.significantIslandCount).toBeGreaterThanOrEqual(targetCellCount <= 1200 ? 5 : 7);
  // Rejects single carved landmass + separate island regression
  expect(m.largestIslandFrac).toBeLessThanOrEqual(0.42);
  expect(m.top2IslandFrac).toBeLessThanOrEqual(0.66);
  // Genuine archipelago size hierarchy (anchor islands + medium + islets)
  expect(m.sizeRatioMaxToMedian).toBeGreaterThanOrEqual(2.0);
  // Open-ocean framing with zero boundary clipping
  expect(m.boundaryLandCount).toBe(0);
  expect(m.rim3LandFrac).toBeLessThanOrEqual(0.01);
  expect(m.maxElev).toBeGreaterThanOrEqual(900);
  expect(m.spacingCv).toBeGreaterThanOrEqual(targetCellCount <= 1200 ? 0.08 : 0.14);
  return m;
}

describe('archipelago multi-island chains & tectonic arcs (#58)', () => {
  const SEEDS = [1, 2, 7, 14, 42, 77, 101, 256, 777, 2026] as const;

  it('generates genuine multi-island chains with strong seed-to-seed structural diversity', () => {
    const angles: number[] = [];
    const counts: number[] = [];
    const largestFracs: number[] = [];

    for (const seed of SEEDS) {
      const state = makeArchipelago(seed, 4000, '16:9');
      const m = expectArchipelagoStandard(state, 4000);
      angles.push(m.principalAngleDeg);
      counts.push(m.islandCount);
      largestFracs.push(m.largestIslandFrac);

      expect(state.tectonicPlates.length).toBeGreaterThanOrEqual(4);
      const kinds = new Set(state.tectonicBoundaries.map((b) => b.kind));
      expect(kinds.has('convergent-subduction')).toBe(true);
      expect(state.volcanoes.length).toBeGreaterThanOrEqual(5);
    }

    expect(Math.max(...angles) - Math.min(...angles)).toBeGreaterThanOrEqual(55);
    expect(Math.max(...counts) - Math.min(...counts)).toBeGreaterThanOrEqual(4);
    expect(Math.max(...largestFracs) - Math.min(...largestFracs)).toBeGreaterThanOrEqual(0.08);
  });

  it('holds island-chain structure across preview (1k), standard (4k), and high (16k) resolutions', () => {
    for (const cells of [1000, 4000, 16000] as const) {
      for (const seed of [7, 42, 2026] as const) {
        expectArchipelagoStandard(makeArchipelago(seed, cells, '16:9'), cells);
      }
    }
  });

  it('adapts naturally across landscape (16:9, 4:3) and portrait (3:4, 9:16) aspects', () => {
    for (const aspect of ['4:3', '3:4', '9:16'] as const) {
      for (const seed of [7, 42, 2026] as const) {
        expectArchipelagoStandard(makeArchipelago(seed, 4000, aspect), 4000);
      }
    }
  });
});
