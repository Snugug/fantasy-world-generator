import { describe, expect, it } from 'vitest';
import {
  lonLatToMercatorNormalized,
  type MapAspectId,
  type MapOrientation,
  type WorldState,
} from '@fantasy-maps/core';
import { generateWorld } from '../src/index.js';

const NO_TRANSPORT = { rail: false, airship: false, teleportation: false };

function makeMediterranean(
  seed: number,
  targetCellCount: number = 4000,
  aspectPreset: MapAspectId = '16:9',
  rotationQuarterTurns?: 0 | 1 | 2 | 3,
  landmassOrientation?: MapOrientation,
): WorldState {
  return generateWorld({
    worldSeed: seed,
    targetCellCount,
    template: 'mediterranean',
    aspectPreset,
    ...(rotationQuarterTurns !== undefined ? { rotationQuarterTurns } : {}),
    ...(landmassOrientation !== undefined ? { landmassOrientation } : {}),
    transportTech: NO_TRANSPORT,
  });
}

interface PerimeterSummary {
  openingCount: number;
  openingEdges: [boolean, boolean, boolean, boolean];
  maxOpeningFrac: number;
  edgeLand: [number, number, number, number];
  borderLandFrac: number;
}

interface MedMetrics extends PerimeterSummary {
  landFrac: number;
  seaFrac: number;
  interiorSeaFrac: number;
  domSeaShare: number;
  islandCount: number;
  shoreComplexity: number;
  seaGrid: boolean[];
}

function screenUv(state: WorldState): { su: Float32Array; sv: Float32Array } {
  const { mesh, meta } = state;
  const n = mesh.cellCount;
  const [nxMin, nySouth] = lonLatToMercatorNormalized(meta.bounds.minLon, meta.bounds.minLat);
  const [nxMax, nyNorth] = lonLatToMercatorNormalized(meta.bounds.maxLon, meta.bounds.maxLat);
  const invX = 1 / (nxMax - nxMin);
  const invY = 1 / (nyNorth - nySouth);
  const su = new Float32Array(n);
  const sv = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    const [nx, ny] = lonLatToMercatorNormalized(mesh.cellLon[c]!, mesh.cellLat[c]!);
    su[c] = Math.max(0, Math.min(1, (nx - nxMin) * invX));
    sv[c] = Math.max(0, Math.min(1, (ny - nySouth) * invY));
  }
  return { su, sv };
}

function measurePerimeter(state: WorldState, su: Float32Array, sv: Float32Array): PerimeterSummary {
  const { mesh, cells } = state;
  const ring: Array<{ t: number; isWater: boolean; edge: number }> = [];
  const edgeTot = [0, 0, 0, 0];
  const edgeLand = [0, 0, 0, 0];
  for (let c = 0; c < mesh.cellCount; c++) {
    if (mesh.cellBoundaryFlags[c] !== 1) continue;
    const u = su[c]!;
    const v = sv[c]!;
    const isLand = cells.waterbodyId[c] !== 0;
    const dists = [u, 1 - u, v, 1 - v];
    let edge = 0;
    for (let k = 1; k < 4; k++) if (dists[k]! < dists[edge]!) edge = k;
    edgeTot[edge]!++;
    if (isLand) edgeLand[edge]!++;
    const t = edge === 0 ? v : edge === 3 ? 1 + u : edge === 1 ? 2 + (1 - v) : 3 + (1 - u);
    ring.push({ t, isWater: !isLand, edge });
  }
  ring.sort((a, b) => a.t - b.t);
  return summarizeRing(ring, edgeTot, edgeLand);
}

function summarizeRing(
  ring: Array<{ t: number; isWater: boolean; edge: number }>,
  edgeTot: number[],
  edgeLand: number[],
): PerimeterSummary {
  const m = ring.length;
  const borderLandFrac = edgeLand.reduce((a, b) => a + b, 0) / Math.max(1, m);
  const edgeFrac: [number, number, number, number] = [
    edgeLand[0]! / Math.max(1, edgeTot[0]!),
    edgeLand[1]! / Math.max(1, edgeTot[1]!),
    edgeLand[2]! / Math.max(1, edgeTot[2]!),
    edgeLand[3]! / Math.max(1, edgeTot[3]!),
  ];
  const openingEdges: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  if (m === 0 || ring.every((r) => !r.isWater)) {
    return { openingCount: 0, openingEdges, maxOpeningFrac: 0, edgeLand: edgeFrac, borderLandFrac };
  }
  const start = Math.max(0, ring.findIndex((r) => !r.isWater));
  let openingCount = 0;
  let maxRun = 0;
  for (let i = 0; i < m; ) {
    if (!ring[(start + i) % m]!.isWater) {
      i++;
      continue;
    }
    let run = 0;
    const hit = [false, false, false, false];
    while (i < m && ring[(start + i) % m]!.isWater) {
      hit[ring[(start + i) % m]!.edge] = true;
      run++;
      i++;
    }
    if (run >= 2) {
      openingCount++;
      maxRun = Math.max(maxRun, run);
      for (let k = 0; k < 4; k++) openingEdges[k] = openingEdges[k]! || hit[k]!;
    }
  }
  return { openingCount, openingEdges, maxOpeningFrac: maxRun / Math.max(1, m / 4), edgeLand: edgeFrac, borderLandFrac };
}

function measureComponents(state: WorldState): { domSeaShare: number; islandCount: number; shoreComplexity: number } {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const seen = new Uint8Array(n);
  let totalSea = 0;
  let maxSea = 0;
  let islandCount = 0;
  let coastEdges = 0;

  for (let c = 0; c < n; c++) {
    const isSea = cells.waterbodyId[c] === 0;
    if (isSea) totalSea++;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (isSea && cells.waterbodyId[nb] !== 0) coastEdges++;
    }
    if (seen[c]) continue;
    const q = [c];
    seen[c] = 1;
    let touchesEdge = mesh.cellBoundaryFlags[c] === 1;
    for (let h = 0; h < q.length; h++) {
      const u = q[h]!;
      const us = mesh.cellNeighborOffsets[u]!;
      const ue = mesh.cellNeighborOffsets[u + 1]!;
      for (let i = us; i < ue; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (!seen[nb] && (cells.waterbodyId[nb] === 0) === isSea) {
          seen[nb] = 1;
          touchesEdge ||= mesh.cellBoundaryFlags[nb] === 1;
          q.push(nb);
        }
      }
    }
    if (isSea) maxSea = Math.max(maxSea, q.length);
    else if (!touchesEdge && q.length >= 2) islandCount++;
  }
  return {
    domSeaShare: maxSea / Math.max(1, totalSea),
    islandCount,
    shoreComplexity: coastEdges / Math.max(1, Math.sqrt(totalSea)),
  };
}

function measureMed(state: WorldState): MedMetrics {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const { su, sv } = screenUv(state);
  const gridTot = new Uint32Array(256);
  const gridSea = new Uint32Array(256);
  let land = 0;
  let intTot = 0;
  let intSea = 0;

  for (let c = 0; c < n; c++) {
    const isSea = cells.waterbodyId[c] === 0;
    const gx = Math.min(15, Math.floor(su[c]! * 16));
    const gy = Math.min(15, Math.floor(sv[c]! * 16));
    gridTot[gy * 16 + gx]!++;
    if (isSea) gridSea[gy * 16 + gx]!++;
    else land++;
    if (su[c]! >= 0.16 && su[c]! <= 0.84 && sv[c]! >= 0.16 && sv[c]! <= 0.84) {
      intTot++;
      if (isSea) intSea++;
    }
  }
  const seaGrid = Array.from({ length: 256 }, (_, i) => gridTot[i]! > 0 && gridSea[i]! * 2 >= gridTot[i]!);
  const perim = measurePerimeter(state, su, sv);
  const comps = measureComponents(state);
  return {
    ...perim,
    ...comps,
    landFrac: land / n,
    seaFrac: (n - land) / n,
    interiorSeaFrac: intSea / Math.max(1, intTot),
    seaGrid,
  };
}

function jaccardDistance(a: boolean[], b: boolean[]): number {
  let inter = 0;
  let uni = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] && b[i]) inter++;
    if (a[i] || b[i]) uni++;
  }
  return uni === 0 ? 0 : 1 - inter / uni;
}

function expectMediterraneanStandard(state: WorldState): MedMetrics {
  const m = measureMed(state);
  expect(m.landFrac).toBeGreaterThanOrEqual(0.40);
  expect(m.landFrac).toBeLessThanOrEqual(0.73);
  expect(m.interiorSeaFrac).toBeGreaterThanOrEqual(0.24);
  expect(m.domSeaShare).toBeGreaterThanOrEqual(0.90);
  expect(m.borderLandFrac).toBeGreaterThanOrEqual(0.45);
  expect(m.edgeLand.filter((f) => f >= 0.35).length).toBeGreaterThanOrEqual(3);
  expect(m.shoreComplexity).toBeGreaterThanOrEqual(5.0);
  expect(state.tectonicPlates.length).toBeGreaterThanOrEqual(5);
  expect(state.tectonicBoundaries.length).toBeGreaterThanOrEqual(4);
  expect(state.volcanoes.length).toBeGreaterThanOrEqual(4);
  return m;
}

describe('mediterranean enclosed/semi-enclosed sea diversity (#60)', () => {
  const SEEDS = [1, 2, 3, 5, 7, 11, 13, 17, 23, 29, 37, 42, 67, 79, 101, 256, 777, 2026] as const;

  it('produces varied straits, enclosed variants, islands, and strong seed-to-seed diversity', () => {
    const grids: boolean[][] = [];
    let zeroOpen = 0;
    let oneOpen = 0;
    let twoOpen = 0;
    let narrowCnt = 0;
    let wideCnt = 0;
    let totalIslands = 0;
    const edgeHits = [0, 0, 0, 0];

    for (const seed of SEEDS) {
      const m = expectMediterraneanStandard(makeMediterranean(seed, 4000, '16:9'));
      if (m.openingCount === 0) zeroOpen++;
      else if (m.openingCount === 1) oneOpen++;
      else twoOpen++;
      for (let k = 0; k < 4; k++) if (m.openingEdges[k]) edgeHits[k]!++;
      if (m.openingCount > 0) {
        if (m.maxOpeningFrac <= 0.22) narrowCnt++;
        if (m.maxOpeningFrac >= 0.24) wideCnt++;
      }
      totalIslands += m.islandCount;
      grids.push(m.seaGrid);
    }

    expect(oneOpen).toBeGreaterThanOrEqual(6);
    expect(twoOpen).toBeGreaterThanOrEqual(2);
    expect(zeroOpen).toBeGreaterThanOrEqual(1);
    for (const hits of edgeHits) expect(hits).toBeGreaterThanOrEqual(2);
    expect(narrowCnt).toBeGreaterThanOrEqual(4);
    expect(wideCnt).toBeGreaterThanOrEqual(2);
    expect(totalIslands / SEEDS.length).toBeGreaterThanOrEqual(2.5);

    let sumJ = 0;
    let pairs = 0;
    for (let i = 0; i < grids.length; i++) {
      for (let j = i + 1; j < grids.length; j++) {
        sumJ += jaccardDistance(grids[i]!, grids[j]!);
        pairs++;
      }
    }
    expect(sumJ / pairs).toBeGreaterThanOrEqual(0.34);
  });

  it('holds across landscape, 4:3, 3:4, portrait 9:16, and A4 portrait aspect ratios', () => {
    for (const aspect of ['16:9', '4:3', '3:4', '9:16', 'a4-portrait'] as const) {
      for (const seed of [7, 11, 79, 2026]) {
        expectMediterraneanStandard(makeMediterranean(seed, 4000, aspect));
      }
    }
  });

  it('preserves basin structure across 1k, 4k, and 16k resolutions and locked 90° rotation', () => {
    for (const cells of [1000, 4000, 16000] as const) {
      expectMediterraneanStandard(makeMediterranean(11, cells, '16:9'));
    }
    const native = makeMediterranean(11, 4000, '16:9', 0, 'landscape');
    const rotated = makeMediterranean(11, 4000, '9:16', 1, 'landscape');
    expect(rotated.mesh.cellCount).toBe(native.mesh.cellCount);
    expect(rotated.cells.plateId).toEqual(native.cells.plateId);
    let flipped = 0;
    for (let c = 0; c < native.mesh.cellCount; c++) {
      if ((rotated.cells.waterbodyId[c] === 0) !== (native.cells.waterbodyId[c] === 0)) flipped++;
    }
    expect(flipped / native.mesh.cellCount).toBeLessThanOrEqual(0.01);
  });
});
