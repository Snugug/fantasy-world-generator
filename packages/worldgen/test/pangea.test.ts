import { describe, expect, it } from 'vitest';
import type { MapAspectId, WorldState } from '@fantasy-maps/core';
import { generateWorld } from '../src/index.js';

const NO_TRANSPORT = { rail: false, airship: false, teleportation: false };

function makePangea(
  seed: number,
  targetCellCount: number = 4000,
  aspectPreset: MapAspectId = '16:9',
): WorldState {
  // Landform claims only: no rail, airships or teleportation to plan.
  return generateWorld({
    worldSeed: seed,
    targetCellCount,
    template: 'pangea',
    aspectPreset,
    transportTech: NO_TRANSPORT,
  });
}

interface PangeaMetrics {
  landFrac: number;
  dominantFrac: number;
  secondCompFrac: number;
  centroidU: number;
  centroidV: number;
  boundaryLandCount: number;
  rim5LandFrac: number;
  rim10LandFrac: number;
  lowlandFrac: number;
  mountainFrac: number;
  coastalLowlandFrac: number;
  maxElev: number;
}

function cellTouchesOcean(mesh: WorldState['mesh'], elev: Float32Array, c: number): boolean {
  const s = mesh.cellNeighborOffsets[c]!;
  const en = mesh.cellNeighborOffsets[c + 1]!;
  for (let i = s; i < en; i++) {
    if (elev[mesh.cellNeighborIds[i]!]! < 0) return true;
  }
  return false;
}

function floodFillLandComponent(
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
    const cs = mesh.cellNeighborOffsets[cur]!;
    const ce = mesh.cellNeighborOffsets[cur + 1]!;
    for (let i = cs; i < ce; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (compByCell[nb] === -1 && elev[nb]! >= 0) {
        compByCell[nb] = id;
        q.push(nb);
      }
    }
  }
  return q.length;
}

function computeLandComponentSizes(mesh: WorldState['mesh'], elev: Float32Array): number[] {
  const n = mesh.cellCount;
  const compByCell = new Int32Array(n).fill(-1);
  const comps: number[] = [];
  for (let c = 0; c < n; c++) {
    if (elev[c]! < 0 || compByCell[c] !== -1) continue;
    comps.push(floodFillLandComponent(mesh, elev, compByCell, c, comps.length));
  }
  comps.sort((a, b) => b - a);
  return comps;
}

function measurePangea(state: WorldState): PangeaMetrics {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const cu = mesh.canonicalCellU!;
  const cv = mesh.canonicalCellV!;
  const elev = cells.elevationMeters;

  let land = 0;
  let sumU = 0;
  let sumV = 0;
  let boundaryLandCount = 0;
  let rim5 = 0;
  let rim5Land = 0;
  let rim10 = 0;
  let rim10Land = 0;
  let lowland = 0;
  let mountain = 0;
  let coastal = 0;
  let coastalLowland = 0;
  let maxElev = -Infinity;

  for (let c = 0; c < n; c++) {
    const u = cu[c]!;
    const v = cv[c]!;
    const ed = Math.min(u, 1 - u, v, 1 - v);
    const e = elev[c]!;
    const isLand = e >= 0;

    if (ed < 0.05) {
      rim5++;
      if (isLand) rim5Land++;
    }
    if (ed < 0.10) {
      rim10++;
      if (isLand) rim10Land++;
    }
    if (!isLand) continue;

    land++;
    sumU += u;
    sumV += v;
    if (mesh.cellBoundaryFlags[c] === 1) boundaryLandCount++;
    if (e < 600) lowland++;
    if (e >= 1200) mountain++;
    if (e > maxElev) maxElev = e;

    if (cellTouchesOcean(mesh, elev, c)) {
      coastal++;
      if (e < 600) coastalLowland++;
    }
  }
  const comps = computeLandComponentSizes(mesh, elev);

  return {
    landFrac: land / n,
    dominantFrac: land > 0 ? comps[0]! / land : 0,
    secondCompFrac: land > 0 && comps.length > 1 ? comps[1]! / land : 0,
    centroidU: land > 0 ? sumU / land : 0.5,
    centroidV: land > 0 ? sumV / land : 0.5,
    boundaryLandCount,
    rim5LandFrac: rim5 > 0 ? rim5Land / rim5 : 0,
    rim10LandFrac: rim10 > 0 ? rim10Land / rim10 : 0,
    lowlandFrac: land > 0 ? lowland / land : 0,
    mountainFrac: land > 0 ? mountain / land : 0,
    coastalLowlandFrac: coastal > 0 ? coastalLowland / coastal : 0,
    maxElev,
  };
}

describe('pangea supercontinent paleogeography & framing (#56)', () => {
  // Include seeds 2, 14, and 41 which previously blew up to 93–98% edge-to-edge land!
  const SEEDS = [1, 2, 3, 7, 13, 14, 21, 41, 42, 77, 99, 101, 256, 777, 2026] as const;

  it.each(SEEDS)(
    'seed %i: generates one centered supercontinent surrounded by Panthalassa ocean with interior collisional orogens and mostly passive coasts',
    (seed) => {
      const state = makePangea(seed, 4000, '16:9');
      const m = measurePangea(state);

      // 1. Real-world supercontinent area fraction (~28–48% land, never edge-to-edge!)
      expect(m.landFrac).toBeGreaterThanOrEqual(0.28);
      expect(m.landFrac).toBeLessThanOrEqual(0.48);

      // 2. Centered in the map with generous surrounding Panthalassa ocean & zero wrapping
      expect(m.centroidU).toBeGreaterThanOrEqual(0.38);
      expect(m.centroidU).toBeLessThanOrEqual(0.62);
      expect(m.centroidV).toBeGreaterThanOrEqual(0.38);
      expect(m.centroidV).toBeLessThanOrEqual(0.62);
      expect(m.boundaryLandCount).toBe(0);
      expect(m.rim5LandFrac).toBe(0);
      expect(m.rim10LandFrac).toBeLessThan(0.10);

      // 3. Single dominant supercontinent (>= 82% of land, no competing second continent)
      expect(m.dominantFrac).toBeGreaterThanOrEqual(0.82);
      expect(m.secondCompFrac).toBeLessThan(0.14);

      // 4. Real Pangaean relief: broad cratonic lowlands, alpine interior orogens, and
      //    mostly passive low-relief coastline (no over-indexed coastal mountain ring!)
      expect(m.lowlandFrac).toBeGreaterThanOrEqual(0.55);
      expect(m.mountainFrac).toBeGreaterThanOrEqual(0.03);
      expect(m.mountainFrac).toBeLessThanOrEqual(0.22);
      expect(m.coastalLowlandFrac).toBeGreaterThanOrEqual(0.70);
      expect(m.maxElev).toBeGreaterThanOrEqual(2200);

      // 5. Multi-plate supercontinent assembly with collision sutures & volcanoes
      expect(state.tectonicPlates.length).toBeGreaterThanOrEqual(6);
      const boundaryKinds = new Set(state.tectonicBoundaries.map((b) => b.kind));
      expect(boundaryKinds.has('convergent-collision')).toBe(true);
      expect(state.volcanoes.length).toBeGreaterThanOrEqual(8);
    },
  );

  it('maintains centered supercontinent framing and proportions across preview (1k), standard (4k), and full (32k) resolutions', () => {
    for (const cells of [1000, 4000, 32000] as const) {
      for (const seed of [2, 14, 2026] as const) {
        const state = makePangea(seed, cells, '16:9');
        const m = measurePangea(state);
        expect(m.landFrac).toBeGreaterThanOrEqual(0.28);
        expect(m.landFrac).toBeLessThanOrEqual(0.48);
        expect(m.centroidU).toBeGreaterThanOrEqual(0.38);
        expect(m.centroidU).toBeLessThanOrEqual(0.62);
        expect(m.centroidV).toBeGreaterThanOrEqual(0.38);
        expect(m.centroidV).toBeLessThanOrEqual(0.62);
        expect(m.boundaryLandCount).toBe(0);
        expect(m.rim5LandFrac).toBe(0);
        expect(m.dominantFrac).toBeGreaterThanOrEqual(0.82);
      }
    }
  });

  it('works cleanly across landscape (4:3) and portrait (9:16) map aspect presets', () => {
    for (const aspect of ['4:3', '9:16'] as const) {
      const state = makePangea(2026, 4000, aspect);
      const m = measurePangea(state);
      expect(m.landFrac).toBeGreaterThanOrEqual(0.28);
      expect(m.landFrac).toBeLessThanOrEqual(0.48);
      expect(m.boundaryLandCount).toBe(0);
      expect(m.rim5LandFrac).toBe(0);
      expect(m.dominantFrac).toBeGreaterThanOrEqual(0.82);
    }
  });
});
