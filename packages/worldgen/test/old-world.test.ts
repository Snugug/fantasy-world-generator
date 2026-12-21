import { describe, expect, it } from 'vitest';
import type { MapAspectId, WorldState } from '@fantasy-maps/core';
import { generateWorld } from '../src/index.js';

const NO_TRANSPORT = { rail: false, airship: false, teleportation: false };

function makeOldWorld(
  seed: number,
  targetCellCount: number = 4000,
  aspectPreset: MapAspectId = '16:9',
): WorldState {
  return generateWorld({
    worldSeed: seed,
    targetCellCount,
    template: 'old-world',
    aspectPreset,
    transportTech: NO_TRANSPORT,
  });
}

interface OldWorldMetrics {
  landFrac: number;
  anchoredEdgeLandFrac: number;
  anchoredStrip5LandFrac: number;
  anchoredMaxGapFrac: number;
  oceanEdgeLandFrac: number;
  oceanStrip10LandFrac: number;
  northEdgeLandFrac: number;
  southEdgeLandFrac: number;
  dominantCompFrac: number;
  dominantTouchesAnchor: boolean;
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

function measureMaxGap(cells: Array<{ v: number; isLand: boolean; c: number }>): number {
  cells.sort((a, b) => a.v - b.v);
  const mid = cells.filter((x) => x.v >= 0.08 && x.v <= 0.92);
  let cur = 0;
  let best = 0;
  for (const item of mid) {
    if (!item.isLand) {
      cur++;
      if (cur > best) best = cur;
    } else {
      cur = 0;
    }
  }
  return mid.length > 0 ? best / mid.length : 1;
}

function measureOldWorld(state: WorldState): OldWorldMetrics {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const cu = mesh.canonicalCellU!;
  const cv = mesh.canonicalCellV!;
  const elev = cells.elevationMeters;

  let land = 0;
  let w10N = 0, w10L = 0, e10N = 0, e10L = 0;
  let w5N = 0, w5L = 0, e5N = 0, e5L = 0;
  let nTot = 0, nLand = 0, sTot = 0, sLand = 0;
  const west: Array<{ v: number; isLand: boolean; c: number }> = [];
  const east: Array<{ v: number; isLand: boolean; c: number }> = [];

  for (let c = 0; c < n; c++) {
    const u = cu[c]!;
    const v = cv[c]!;
    const isLand = elev[c]! >= 0;
    if (isLand) land++;
    if (u < 0.1) { w10N++; if (isLand) w10L++; }
    if (u > 0.9) { e10N++; if (isLand) e10L++; }
    if (u < 0.05) { w5N++; if (isLand) w5L++; }
    if (u > 0.95) { e5N++; if (isLand) e5L++; }
    if (mesh.cellBoundaryFlags[c] !== 1) continue;
    const minD = Math.min(u, 1 - u, v, 1 - v);
    if (u === minD || u < 0.025) west.push({ v, isLand, c });
    if (1 - u === minD || u > 0.975) east.push({ v, isLand, c });
    if (1 - v === minD || v > 0.975) { nTot++; if (isLand) nLand++; }
    if (v === minD || v < 0.025) { sTot++; if (isLand) sLand++; }
  }

  const anchorEast = e10L / Math.max(1, e10N) >= w10L / Math.max(1, w10N);
  const anchorCells = anchorEast ? east : west;
  const oceanCells = anchorEast ? west : east;
  const compByCell = new Int32Array(n).fill(-1);
  let domId = -1;
  let domSize = 0;
  let nextId = 0;
  for (let c = 0; c < n; c++) {
    if (elev[c]! < 0 || compByCell[c] !== -1) continue;
    const sz = floodFillLand(mesh, elev, compByCell, c, nextId);
    if (sz > domSize) { domSize = sz; domId = nextId; }
    nextId++;
  }

  const frac = (xs: Array<{ isLand: boolean }>) => xs.filter((x) => x.isLand).length / Math.max(1, xs.length);
  return {
    landFrac: land / n,
    anchoredEdgeLandFrac: frac(anchorCells),
    anchoredStrip5LandFrac: anchorEast ? e5L / Math.max(1, e5N) : w5L / Math.max(1, w5N),
    anchoredMaxGapFrac: measureMaxGap(anchorCells),
    oceanEdgeLandFrac: frac(oceanCells),
    oceanStrip10LandFrac: anchorEast ? w10L / Math.max(1, w10N) : e10L / Math.max(1, e10N),
    northEdgeLandFrac: nLand / Math.max(1, nTot),
    southEdgeLandFrac: sLand / Math.max(1, sTot),
    dominantCompFrac: domSize / Math.max(1, land),
    dominantTouchesAnchor: anchorCells.some((x) => x.isLand && compByCell[x.c] === domId),
  };
}

function expectOldWorldStandard(state: WorldState) {
  const m = measureOldWorld(state);
  expect(m.landFrac).toBeGreaterThanOrEqual(0.44);
  expect(m.landFrac).toBeLessThanOrEqual(0.64);
  expect(m.anchoredEdgeLandFrac).toBeGreaterThanOrEqual(0.90);
  expect(m.anchoredStrip5LandFrac).toBeGreaterThanOrEqual(0.92);
  expect(m.anchoredMaxGapFrac).toBeLessThanOrEqual(0.08);
  expect(m.oceanEdgeLandFrac).toBeLessThanOrEqual(0.02);
  expect(m.oceanStrip10LandFrac).toBeLessThanOrEqual(0.06);
  expect(m.northEdgeLandFrac).toBeGreaterThanOrEqual(0.30);
  expect(m.southEdgeLandFrac).toBeGreaterThanOrEqual(0.30);
  expect(m.dominantTouchesAnchor).toBe(true);
  expect(m.dominantCompFrac).toBeGreaterThanOrEqual(0.85);
}

describe('old-world open-boundary continental framing (#57)', () => {
  const SEEDS = [1, 2, 7, 14, 42, 101, 256, 777, 2026] as const;

  it.each(SEEDS)(
    'seed %i: extends main continental landmass cleanly to anchored edges with open opposite ocean',
    (seed) => {
      const state = makeOldWorld(seed, 4000, '16:9');
      expectOldWorldStandard(state);
      expect(state.tectonicPlates.length).toBeGreaterThanOrEqual(6);
      const boundaryKinds = new Set(state.tectonicBoundaries.map((b) => b.kind));
      expect(boundaryKinds.has('convergent-collision')).toBe(true);
      expect(state.volcanoes.length).toBeGreaterThanOrEqual(6);
    },
  );

  it('maintains anchored edge continuity across preview (1k), standard (4k), and full (32k) resolutions', () => {
    for (const cells of [1000, 4000, 32000] as const) {
      for (const seed of [2, 256, 2026] as const) {
        expectOldWorldStandard(makeOldWorld(seed, cells, '16:9'));
      }
    }
  });

  it('works cleanly across landscape (4:3) and portrait (9:16) orientations', () => {
    for (const aspect of ['4:3', '9:16'] as const) {
      expectOldWorldStandard(makeOldWorld(2026, 4000, aspect));
      expectOldWorldStandard(makeOldWorld(2, 4000, aspect));
    }
  });
});
