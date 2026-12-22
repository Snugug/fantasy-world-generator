import { describe, expect, it } from 'vitest';
import { lonLatToMercatorNormalized, type MapAspectId, type MapOrientation, type WorldState } from '@fantasy-maps/core';
import { generateWorld } from '../src/index.js';

const NO_TRANSPORT = { rail: false, airship: false, teleportation: false };

function makeOldWorld(
  seed: number,
  targetCellCount: number = 4000,
  aspectPreset: MapAspectId = '16:9',
  rotationQuarterTurns?: 0 | 1 | 2 | 3,
  landmassOrientation?: MapOrientation,
): WorldState {
  return generateWorld({
    worldSeed: seed,
    targetCellCount,
    template: 'old-world',
    aspectPreset,
    ...(rotationQuarterTurns !== undefined ? { rotationQuarterTurns } : {}),
    ...(landmassOrientation !== undefined ? { landmassOrientation } : {}),
    transportTech: NO_TRANSPORT,
  });
}

interface OldWorldMetrics {
  landFrac: number;
  anchoredSideLandFrac: number;
  anchoredStrip5LandFrac: number;
  anchoredMaxGapFrac: number;
  oceanSideLandFrac: number;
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

function measureMaxGap(cells: Array<{ sv: number; isLand: boolean; c: number }>): number {
  cells.sort((a, b) => a.sv - b.sv);
  const mid = cells.filter((x) => x.sv >= 0.08 && x.sv <= 0.92);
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
  const { mesh, cells, meta } = state;
  const n = mesh.cellCount;
  const elev = cells.elevationMeters;
  const [nxMin, nySouth] = lonLatToMercatorNormalized(meta.bounds.minLon, meta.bounds.minLat);
  const [nxMax, nyNorth] = lonLatToMercatorNormalized(meta.bounds.maxLon, meta.bounds.maxLat);
  const invSpanX = 1 / (nxMax - nxMin);
  const invSpanY = 1 / (nyNorth - nySouth);

  let land = 0;
  let w10N = 0, w10L = 0, e10N = 0, e10L = 0;
  let w5N = 0, w5L = 0, e5N = 0, e5L = 0;
  let nTot = 0, nLand = 0, sTot = 0, sLand = 0;
  const west: Array<{ sv: number; isLand: boolean; c: number }> = [];
  const east: Array<{ sv: number; isLand: boolean; c: number }> = [];

  for (let c = 0; c < n; c++) {
    const [nx, ny] = lonLatToMercatorNormalized(mesh.cellLon[c]!, mesh.cellLat[c]!);
    const su = Math.max(0, Math.min(1, (nx - nxMin) * invSpanX));
    const sv = Math.max(0, Math.min(1, (ny - nySouth) * invSpanY));
    const isLand = elev[c]! >= 0;
    if (isLand) land++;
    if (su < 0.1) { w10N++; if (isLand) w10L++; }
    if (su > 0.9) { e10N++; if (isLand) e10L++; }
    if (su < 0.05) { w5N++; if (isLand) w5L++; }
    if (su > 0.95) { e5N++; if (isLand) e5L++; }
    if (mesh.cellBoundaryFlags[c] !== 1) continue;
    const minD = Math.min(su, 1 - su, sv, 1 - sv);
    if (su === minD || su < 0.025) west.push({ sv, isLand, c });
    if (1 - su === minD || su > 0.975) east.push({ sv, isLand, c });
    if (1 - sv === minD || sv > 0.975) { nTot++; if (isLand) nLand++; }
    if (sv === minD || sv < 0.025) { sTot++; if (isLand) sLand++; }
  }

  const anchorEast = e10L / Math.max(1, e10N) >= w10L / Math.max(1, w10N);
  const anchorCells = anchorEast ? east : west;
  const oceanCells = anchorEast ? west : east;
  const compByCell = new Int32Array(n).fill(-1);
  let domId = -1, domSize = 0, nextId = 0;
  for (let c = 0; c < n; c++) {
    if (elev[c]! < 0 || compByCell[c] !== -1) continue;
    const sz = floodFillLand(mesh, elev, compByCell, c, nextId);
    if (sz > domSize) { domSize = sz; domId = nextId; }
    nextId++;
  }

  const frac = (xs: Array<{ isLand: boolean }>) => xs.filter((x) => x.isLand).length / Math.max(1, xs.length);
  return {
    landFrac: land / n,
    anchoredSideLandFrac: frac(anchorCells),
    anchoredStrip5LandFrac: anchorEast ? e5L / Math.max(1, e5N) : w5L / Math.max(1, w5N),
    anchoredMaxGapFrac: measureMaxGap(anchorCells),
    oceanSideLandFrac: frac(oceanCells),
    oceanStrip10LandFrac: anchorEast ? w10L / Math.max(1, w10N) : e10L / Math.max(1, e10N),
    northEdgeLandFrac: nLand / Math.max(1, nTot),
    southEdgeLandFrac: sLand / Math.max(1, sTot),
    dominantCompFrac: domSize / Math.max(1, land),
    dominantTouchesAnchor: anchorCells.some((x) => x.isLand && compByCell[x.c] === domId),
  };
}

function expectOldWorldStandard(state: WorldState) {
  const m = measureOldWorld(state);
  expect(m.landFrac).toBeGreaterThanOrEqual(0.34);
  expect(m.landFrac).toBeLessThanOrEqual(0.58);
  expect(m.anchoredSideLandFrac).toBeGreaterThanOrEqual(0.90);
  expect(m.anchoredStrip5LandFrac).toBeGreaterThanOrEqual(0.92);
  expect(m.anchoredMaxGapFrac).toBeLessThanOrEqual(0.08);
  expect(m.oceanSideLandFrac).toBeLessThanOrEqual(0.02);
  expect(m.oceanStrip10LandFrac).toBeLessThanOrEqual(0.06);
  expect(m.northEdgeLandFrac).toBeGreaterThanOrEqual(0.10);
  expect(m.southEdgeLandFrac).toBeGreaterThanOrEqual(0.10);
  expect(m.northEdgeLandFrac + m.southEdgeLandFrac).toBeGreaterThanOrEqual(0.45);
  expect(m.dominantTouchesAnchor).toBe(true);
  expect(m.dominantCompFrac).toBeGreaterThanOrEqual(0.70);
}

describe('old-world open-boundary continental framing (#57)', () => {
  const SEEDS = [1, 2, 7, 14, 42, 101, 256, 777, 2026] as const;

  it.each(SEEDS)(
    'seed %i: extends main continental landmass cleanly to anchored side with open opposite ocean',
    (seed) => {
      const state = makeOldWorld(seed, 4000, '16:9');
      expectOldWorldStandard(state);
      expect(state.tectonicPlates.length).toBeGreaterThanOrEqual(6);
      const boundaryKinds = new Set(state.tectonicBoundaries.map((b) => b.kind));
      expect(boundaryKinds.has('convergent-collision')).toBe(true);
      expect(state.volcanoes.length).toBeGreaterThanOrEqual(6);
    },
  );

  it('maintains anchored side continuity across preview (1k), standard (4k), and full (32k) resolutions', () => {
    for (const cells of [1000, 4000, 32000] as const) {
      for (const seed of [2, 256, 2026] as const) {
        expectOldWorldStandard(makeOldWorld(seed, cells, '16:9'));
      }
    }
  });

  it('runs landmass along East/West sides in portrait (Sword Coast) and landscape orientations', () => {
    expectOldWorldStandard(makeOldWorld(2026, 4000, '4:3'));
    expectOldWorldStandard(makeOldWorld(2026, 4000, '9:16', 1));
    expectOldWorldStandard(makeOldWorld(328923, 4000, '9:16', 1));
    expectOldWorldStandard(makeOldWorld(328923, 4000, '9:16', 3));
  });

  it('preserves identical landmass geometry and rotates landmass 90 degrees when locked', () => {
    const assertSameLandmass = (a: WorldState, b: WorldState) => {
      expect(b.mesh.cellCount).toBe(a.mesh.cellCount);
      expect(b.mesh.vertexCount).toBe(a.mesh.vertexCount);
      expect(b.mesh.canonicalCellU).toEqual(a.mesh.canonicalCellU);
      expect(b.mesh.canonicalCellV).toEqual(a.mesh.canonicalCellV);
      expect(b.cells.plateId).toEqual(a.cells.plateId);
      expect(b.cells.crustType).toEqual(a.cells.crustType);
      // Full generateWorld re-runs hydrology (including coastal delta progradation) for the
      // rotated wind/rainfall pattern, so a handful of shallow river-mouth cells may differ;
      // bit-for-bit pre-hydrology elevation equality is asserted in Rust (`old_world_invariants`).
      let flipped = 0;
      for (let c = 0; c < a.mesh.cellCount; c++) {
        if ((b.cells.elevationMeters[c]! >= 0) !== (a.cells.elevationMeters[c]! >= 0)) {
          flipped++;
        }
      }
      expect(flipped / a.mesh.cellCount).toBeLessThanOrEqual(0.01);

      // Rotating a native East/West-anchored Old World landmass 90° must anchor North/South.
      const mb = measureOldWorld(b);
      expect(Math.max(mb.northEdgeLandFrac, mb.southEdgeLandFrac)).toBeGreaterThanOrEqual(0.90);
      expect(Math.min(mb.northEdgeLandFrac, mb.southEdgeLandFrac)).toBeLessThanOrEqual(0.02);
    };

    const portraitNative = makeOldWorld(328923, 4000, '9:16', 1, 'portrait');
    const portraitLockedLandscape = makeOldWorld(328923, 4000, '16:9', 2, 'portrait');
    assertSameLandmass(portraitNative, portraitLockedLandscape);

    const landscapeNative = makeOldWorld(2026, 4000, '16:9', 0, 'landscape');
    const landscapeLockedPortrait = makeOldWorld(2026, 4000, '9:16', 1, 'landscape');
    assertSameLandmass(landscapeNative, landscapeLockedPortrait);
  });
});
