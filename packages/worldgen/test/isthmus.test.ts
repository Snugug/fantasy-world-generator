import { describe, expect, it } from 'vitest';
import { lonLatToMercatorNormalized, type MapAspectId, type MapOrientation, type WorldState } from '@fantasy-maps/core';
import { generateWorld } from '../src/index.js';

const NO_TRANSPORT = { rail: false, airship: false, teleportation: false };

function makeIsthmus(
  seed: number,
  targetCellCount: number = 4000,
  aspectPreset: MapAspectId = '16:9',
  rotationQuarterTurns?: 0 | 1 | 2 | 3,
  landmassOrientation?: MapOrientation,
): WorldState {
  return generateWorld({
    worldSeed: seed,
    targetCellCount,
    template: 'isthmus',
    aspectPreset,
    ...(rotationQuarterTurns !== undefined ? { rotationQuarterTurns } : {}),
    ...(landmassOrientation !== undefined ? { landmassOrientation } : {}),
    transportTech: NO_TRANSPORT,
  });
}

interface MetricCoords {
  xs: Float64Array;
  ys: Float64Array;
  maxHullEdge: number;
  cellDiam: number;
}

function metricCoords(state: WorldState): MetricCoords {
  const { mesh, meta } = state;
  const n = mesh.cellCount;
  const [nxMin, nySouth] = lonLatToMercatorNormalized(meta.bounds.minLon, meta.bounds.minLat);
  const [nxMax, nyNorth] = lonLatToMercatorNormalized(meta.bounds.maxLon, meta.bounds.maxLat);
  const dxSpan = nxMax - nxMin;
  const dySpan = nyNorth - nySouth;
  const absX = Math.max(1e-9, Math.abs(dxSpan));
  const absY = Math.max(1e-9, Math.abs(dySpan));
  const minS = Math.min(absX, absY);
  const sx = absX / minS;
  const sy = absY / minS;
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  for (let c = 0; c < n; c++) {
    const [nx, ny] = lonLatToMercatorNormalized(mesh.cellLon[c]!, mesh.cellLat[c]!);
    xs[c] = Math.max(0, Math.min(1, (nx - nxMin) / dxSpan)) * sx;
    ys[c] = Math.max(0, Math.min(1, (ny - nySouth) / dySpan)) * sy;
  }
  const cellDiam = Math.sqrt((sx * sy) / n);
  return { xs, ys, maxHullEdge: cellDiam * 3.5, cellDiam };
}

function isRealEdge(mesh: WorldState['mesh'], mc: MetricCoords, u: number, v: number): boolean {
  if (mesh.cellBoundaryFlags[u] !== 1 || mesh.cellBoundaryFlags[v] !== 1) return true;
  return Math.hypot(mc.xs[v]! - mc.xs[u]!, mc.ys[v]! - mc.ys[u]!) <= mc.maxHullEdge;
}

function connectedComponents(
  mesh: WorldState['mesh'],
  mc: MetricCoords,
  isMember: (c: number) => boolean,
): { comp: Int32Array; sizes: Array<[number, number]> } {
  const n = mesh.cellCount;
  const comp = new Int32Array(n).fill(-1);
  const sizes: Array<[number, number]> = [];
  let nextId = 0;
  for (let c = 0; c < n; c++) {
    if (!isMember(c) || comp[c] !== -1) continue;
    const cid = nextId++;
    const q = [c];
    comp[c] = cid;
    let head = 0;
    while (head < q.length) {
      const u = q[head++]!;
      const s = mesh.cellNeighborOffsets[u]!;
      const e = mesh.cellNeighborOffsets[u + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (comp[nb] === -1 && isMember(nb) && isRealEdge(mesh, mc, u, nb)) {
          comp[nb] = cid;
          q.push(nb);
        }
      }
    }
    sizes.push([cid, q.length]);
  }
  sizes.sort((a, b) => b[1] - a[1]);
  return { comp, sizes };
}

function shortestNeckCut(
  mesh: WorldState['mesh'],
  mc: MetricCoords,
  landComp: Int32Array,
  domLand: number,
  waterComp: Int32Array,
  w1: number,
  w2: number,
): { neckWidth: number; path: number[] } {
  const n = mesh.cellCount;
  const dist = new Float64Array(n).fill(Infinity);
  const parent = new Int32Array(n).fill(-1);
  const isTarget = new Uint8Array(n);
  const open: number[] = [];

  for (let c = 0; c < n; c++) {
    if (landComp[c] !== domLand) continue;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    let a1 = false;
    let a2 = false;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (!isRealEdge(mesh, mc, c, nb)) continue;
      if (waterComp[nb] === w1) a1 = true;
      else if (waterComp[nb] === w2) a2 = true;
    }
    if (a1) {
      dist[c] = 0;
      open.push(c);
    }
    if (a2) isTarget[c] = 1;
  }

  const visited = new Uint8Array(n);
  let goal = -1;
  let goalDist = Infinity;
  while (open.length > 0) {
    let bestIdx = 0;
    for (let i = 1; i < open.length; i++) {
      if (dist[open[i]!]! < dist[open[bestIdx]!]!) bestIdx = i;
    }
    const u = open[bestIdx]!;
    open[bestIdx] = open[open.length - 1]!;
    open.pop();
    if (visited[u]) continue;
    visited[u] = 1;
    if (isTarget[u]) {
      goal = u;
      goalDist = dist[u]!;
      break;
    }
    const s = mesh.cellNeighborOffsets[u]!;
    const e = mesh.cellNeighborOffsets[u + 1]!;
    for (let i = s; i < e; i++) {
      const v = mesh.cellNeighborIds[i]!;
      if (landComp[v] !== domLand || visited[v] || !isRealEdge(mesh, mc, u, v)) continue;
      const nd = dist[u]! + Math.hypot(mc.xs[v]! - mc.xs[u]!, mc.ys[v]! - mc.ys[u]!);
      if (nd < dist[v]!) {
        dist[v] = nd;
        parent[v] = u;
        open.push(v);
      }
    }
  }

  const path: number[] = [];
  for (let cur = goal; cur !== -1; cur = parent[cur]!) path.push(cur);
  return { neckWidth: goalDist + mc.cellDiam, path };
}

interface IsthmusMetrics {
  landFrac: number;
  domLandFrac: number;
  sea1Frac: number;
  sea2Frac: number;
  twoSeasCoverFrac: number;
  neckWidth: number;
  lobeSmallFrac: number;
  lobeLargeFrac: number;
  twoLobesCoverFrac: number;
  lobeRatio: number;
  axisAngleDeg: number;
  neckMaxElev: number;
  neckMeanElev: number;
}

function lobeAxisAngle(mc: MetricCoords, lobeComp: Int32Array, laId: number, lbId: number): number {
  let ax = 0, ay = 0, ac = 0, bx = 0, by = 0, bc = 0;
  for (let c = 0; c < lobeComp.length; c++) {
    if (lobeComp[c] === laId) { ax += mc.xs[c]!; ay += mc.ys[c]!; ac++; }
    else if (lobeComp[c] === lbId) { bx += mc.xs[c]!; by += mc.ys[c]!; bc++; }
  }
  let deg = (Math.atan2(by / Math.max(1, bc) - ay / Math.max(1, ac), bx / Math.max(1, bc) - ax / Math.max(1, ac)) * 180) / Math.PI;
  if (deg < 0) deg += 180;
  return deg;
}

function measureIsthmus(state: WorldState): IsthmusMetrics {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const elev = cells.elevationMeters;
  const mc = metricCoords(state);
  const { comp: landComp, sizes: landSizes } = connectedComponents(mesh, mc, (c) => elev[c]! >= 0);
  const { comp: waterComp, sizes: waterSizes } = connectedComponents(mesh, mc, (c) => elev[c]! < 0);

  const totalLand = landSizes.reduce((a, b) => a + b[1], 0);
  const totalWater = waterSizes.reduce((a, b) => a + b[1], 0);
  const [domLand, domLandSize] = landSizes[0] ?? [-1, 0];
  const [w1, w1Sz] = waterSizes[0] ?? [-1, 0];
  const [w2, w2Sz] = waterSizes[1] ?? [-1, 0];

  const { neckWidth, path } = shortestNeckCut(mesh, mc, landComp, domLand, waterComp, w1, w2);
  const removed = new Uint8Array(n);
  for (const c of path) {
    removed[c] = 1;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (isRealEdge(mesh, mc, c, nb)) removed[nb] = 1;
    }
  }

  const { comp: lobeComp, sizes: lobeSizes } = connectedComponents(mesh, mc, (c) => landComp[c] === domLand && removed[c] === 0);
  const [laId, laSz] = lobeSizes[0] ?? [-1, 0];
  const [lbId, lbSz] = lobeSizes[1] ?? [-1, 0];

  let neckMaxElev = -Infinity;
  let neckElevSum = 0;
  for (const c of path) {
    const e = elev[c]!;
    if (e > neckMaxElev) neckMaxElev = e;
    neckElevSum += e;
  }

  return {
    landFrac: totalLand / n,
    domLandFrac: domLandSize / Math.max(1, totalLand),
    sea1Frac: w1Sz / n,
    sea2Frac: w2Sz / n,
    twoSeasCoverFrac: (w1Sz + w2Sz) / Math.max(1, totalWater),
    neckWidth,
    lobeSmallFrac: lbSz / Math.max(1, domLandSize),
    lobeLargeFrac: laSz / Math.max(1, domLandSize),
    twoLobesCoverFrac: (laSz + lbSz) / Math.max(1, domLandSize),
    lobeRatio: lbSz / Math.max(1, laSz),
    axisAngleDeg: lobeAxisAngle(mc, lobeComp, laId, lbId),
    neckMaxElev,
    neckMeanElev: neckElevSum / Math.max(1, path.length),
  };
}

function expectIsthmusStandard(state: WorldState): IsthmusMetrics {
  const m = measureIsthmus(state);
  // Full generateWorld includes hydrology coastal delta progradation (+0.5–1.5% at coarse 1k cells);
  // strict pre-hydrology land_frac <= 0.58 is enforced in Rust (`isthmus_invariants`).
  expect(m.landFrac).toBeGreaterThanOrEqual(0.2);
  expect(m.landFrac).toBeLessThanOrEqual(0.6);
  expect(m.domLandFrac).toBeGreaterThanOrEqual(0.78);
  expect(m.sea1Frac).toBeGreaterThanOrEqual(0.14);
  expect(m.sea2Frac).toBeGreaterThanOrEqual(0.1);
  expect(m.twoSeasCoverFrac).toBeGreaterThanOrEqual(0.85);
  expect(m.neckWidth).toBeGreaterThanOrEqual(0.03);
  expect(m.neckWidth).toBeLessThanOrEqual(0.25);
  expect(m.lobeSmallFrac).toBeGreaterThanOrEqual(0.18);
  expect(m.lobeLargeFrac).toBeLessThanOrEqual(0.78);
  expect(m.twoLobesCoverFrac).toBeGreaterThanOrEqual(0.76);
  return m;
}

describe('isthmus twin-landmass narrow-bridge topology (#61)', () => {
  const SEEDS = [1, 2, 3, 7, 11, 14, 23, 37, 42, 58, 99, 137, 256, 777, 1337, 2026] as const;

  it('produces two distinct landmasses, narrow land bridge, dual flanking seas, and high seed diversity', () => {
    let horiz = 0, vert = 0, diag = 0, highNeck = 0, lowNeck = 0, asym = 0, sym = 0;
    const masks: Uint8Array[] = [];

    for (const seed of SEEDS) {
      const state = makeIsthmus(seed, 4000, '16:9');
      const m = expectIsthmusStandard(state);
      if (m.axisAngleDeg <= 25 || m.axisAngleDeg >= 155) horiz++;
      else if (m.axisAngleDeg >= 65 && m.axisAngleDeg <= 115) vert++;
      else diag++;
      if (m.neckMaxElev >= 700) highNeck++;
      if (m.neckMeanElev <= 420) lowNeck++;
      if (m.lobeRatio <= 0.65) asym++;
      else if (m.lobeRatio >= 0.75) sym++;

      const mask = new Uint8Array(state.mesh.cellCount);
      for (let c = 0; c < mask.length; c++) mask[c] = state.cells.elevationMeters[c]! >= 0 ? 1 : 0;
      masks.push(mask);
    }

    expect(horiz).toBeGreaterThanOrEqual(2);
    expect(vert).toBeGreaterThanOrEqual(2);
    expect(diag).toBeGreaterThanOrEqual(2);
    expect(highNeck).toBeGreaterThanOrEqual(3);
    expect(lowNeck).toBeGreaterThanOrEqual(3);
    expect(asym).toBeGreaterThanOrEqual(2);
    expect(sym).toBeGreaterThanOrEqual(2);

    let iouSum = 0;
    let pairs = 0;
    for (let i = 0; i < masks.length; i++) {
      for (let j = i + 1; j < masks.length; j++) {
        const len = Math.min(masks[i]!.length, masks[j]!.length);
        let inter = 0, uni = 0;
        for (let k = 0; k < len; k++) {
          if (masks[i]![k] && masks[j]![k]) inter++;
          if (masks[i]![k] || masks[j]![k]) uni++;
        }
        iouSum += inter / Math.max(1, uni);
        pairs++;
      }
    }
    expect(iouSum / Math.max(1, pairs)).toBeLessThanOrEqual(0.6);
  });

  it('maintains narrow-bridge twin-landmass structure across preview (1k), standard (4k), and high (16k) resolutions', () => {
    for (const cells of [1000, 4000, 16000] as const) {
      for (const seed of [1, 7, 42, 2026] as const) {
        expectIsthmusStandard(makeIsthmus(seed, cells, '16:9'));
      }
    }
  });

  it('adapts cleanly across landscape, near-square, and portrait aspect ratios including long-axis seeds', () => {
    for (const aspect of ['16:9', '4:3', 'letter-landscape', '3:4', '9:16', 'a4-portrait'] as const) {
      for (const seed of [3, 14, 42, 777] as const) {
        expectIsthmusStandard(makeIsthmus(seed, 4000, aspect));
      }
    }
    for (const [seed, aspect] of [
      [8675309, '16:9'],
      [9001, '16:9'],
      [98765, '16:9'],
      [123456, '9:16'],
      [77777, '9:16'],
    ] as const) {
      expectIsthmusStandard(makeIsthmus(seed, 4000, aspect));
    }
  });

  it('preserves identical landmass geometry across locked 90-degree rotations', () => {
    const a = makeIsthmus(42, 4000, '16:9', 0, 'landscape');
    const b = makeIsthmus(42, 4000, '9:16', 1, 'landscape');
    expect(b.mesh.cellCount).toBe(a.mesh.cellCount);
    expect(b.mesh.canonicalCellU).toEqual(a.mesh.canonicalCellU);
    expect(b.mesh.canonicalCellV).toEqual(a.mesh.canonicalCellV);
    let flipped = 0;
    for (let c = 0; c < a.mesh.cellCount; c++) {
      if ((b.cells.elevationMeters[c]! >= 0) !== (a.cells.elevationMeters[c]! >= 0)) flipped++;
    }
    expect(flipped / a.mesh.cellCount).toBeLessThanOrEqual(0.015);
  });
});
