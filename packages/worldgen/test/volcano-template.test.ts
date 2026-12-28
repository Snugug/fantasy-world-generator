import { describe, expect, it } from 'vitest';
import type { MapAspectId, WorldState } from '@fantasy-maps/core';
import { generateWorld } from '../src/index.js';

const NO_TRANSPORT = { rail: false, airship: false, teleportation: false };

function makeVolcanoWorld(
  seed: number,
  targetCellCount: number = 3000,
  aspectPreset: MapAspectId = '16:9',
  aspectRatio?: number,
): WorldState {
  return generateWorld({
    worldSeed: seed,
    targetCellCount,
    template: 'volcano',
    ...(aspectRatio !== undefined ? { aspectRatio } : { aspectPreset }),
    transportTech: NO_TRANSPORT,
  });
}

function landComponentSizes(state: WorldState): number[] {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const seen = new Uint8Array(n);
  const sizes: number[] = [];
  for (let c = 0; c < n; c++) {
    if (seen[c] || cells.elevationMeters[c]! < 0) continue;
    seen[c] = 1;
    const q = [c];
    for (let head = 0; head < q.length; head++) {
      const u = q[head]!;
      const s = mesh.cellNeighborOffsets[u]!;
      const e = mesh.cellNeighborOffsets[u + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (!seen[nb] && cells.elevationMeters[nb]! >= 0) {
          seen[nb] = 1;
          q.push(nb);
        }
      }
    }
    sizes.push(q.length);
  }
  sizes.sort((a, b) => b - a);
  return sizes;
}

function assertVolcanoWorld(state: WorldState) {
  const { mesh, cells, volcanoes } = state;
  const n = mesh.cellCount;
  let land = 0;
  let boundaryLand = 0;
  let maxElev = -Infinity;
  let peakSeismic = 0;
  for (let c = 0; c < n; c++) {
    if (cells.seismicHazard[c]! > peakSeismic) peakSeismic = cells.seismicHazard[c]!;
    const e = cells.elevationMeters[c]!;
    if (e < 0) continue;
    land++;
    if (e > maxElev) maxElev = e;
    if (mesh.cellBoundaryFlags[c] === 1) boundaryLand++;
  }
  const landFrac = land / n;
  expect(landFrac).toBeGreaterThanOrEqual(0.10);
  expect(landFrac).toBeLessThanOrEqual(0.31);
  expect(boundaryLand).toBe(0);
  expect(maxElev).toBeGreaterThanOrEqual(1900);

  expect(state.tectonicPlates.length).toBeGreaterThanOrEqual(2);
  expect(state.tectonicBoundaries.length).toBeGreaterThanOrEqual(1);
  expect(peakSeismic).toBeGreaterThanOrEqual(140);

  expect(volcanoes.length).toBeGreaterThanOrEqual(3);
  expect(volcanoes.some((v) => v.activity === 'active')).toBe(true);

  const usedCells = new Set<number>();
  let maxSummit = 0;
  for (const v of volcanoes) {
    expect(v.name.length).toBeGreaterThan(2);
    expect(usedCells.has(v.cellId)).toBe(false);
    usedCells.add(v.cellId);
    expect(mesh.cellBoundaryFlags[v.cellId]).toBe(0);
    expect(cells.elevationMeters[v.cellId]!).toBeGreaterThanOrEqual(280);
    expect(cells.seismicHazard[v.cellId]!).toBeGreaterThanOrEqual(v.activity === 'active' ? 185 : 120);
    expect(v.elevationMeters).toBeGreaterThanOrEqual(v.kind === 'rift-fissure' ? 650 : 900);
    if (v.elevationMeters > maxSummit) maxSummit = v.elevationMeters;
  }
  expect(maxSummit).toBeGreaterThanOrEqual(1800);
}

describe('volcano template: authentic volcanoes and varied volcanic islands (#62)', () => {
  const SEEDS = [1, 2, 3, 7, 11, 17, 23, 42, 77, 101, 256, 777, 2026] as const;

  it('populates real volcanoes, seismic metadata, and diverse volcanic landforms across seeds', () => {
    const kinds = new Set<string>();
    const settings = new Set<string>();
    const activities = new Set<string>();
    let compactIslands = 0;
    let multiIslandComplexes = 0;

    for (const seed of SEEDS) {
      const state = makeVolcanoWorld(seed, 3000, '16:9');
      assertVolcanoWorld(state);
      for (const v of state.volcanoes) {
        kinds.add(v.kind);
        settings.add(v.tectonicSetting);
        activities.add(v.activity);
      }
      const comps = landComponentSizes(state);
      const totalLand = comps.reduce((a, b) => a + b, 0);
      const domFrac = comps[0]! / Math.max(1, totalLand);
      const majorIslands = comps.filter((sz) => sz >= 10).length;
      if (domFrac >= 0.72) compactIslands++;
      if (majorIslands >= 3 || domFrac < 0.68) multiIslandComplexes++;
    }

    expect(kinds.has('stratovolcano')).toBe(true);
    expect(kinds.has('caldera')).toBe(true);
    expect(kinds.has('shield')).toBe(true);
    expect(kinds.has('rift-fissure')).toBe(true);
    expect(settings.has('island-arc')).toBe(true);
    expect(settings.has('hotspot')).toBe(true);
    expect(settings.has('rift')).toBe(true);
    expect(activities.has('active')).toBe(true);
    expect(activities.has('dormant')).toBe(true);
    expect(compactIslands).toBeGreaterThanOrEqual(2);
    expect(multiIslandComplexes).toBeGreaterThanOrEqual(2);
  });

  it('maintains authentic volcanoes and framing across landscape, square, and portrait aspects', () => {
    for (const aspect of ['16:9', '4:3', '9:16', '3:4'] as const) {
      assertVolcanoWorld(makeVolcanoWorld(42, 2500, aspect));
      assertVolcanoWorld(makeVolcanoWorld(2026, 2500, aspect));
    }
    assertVolcanoWorld(makeVolcanoWorld(42, 2500, '16:9', 1.0));
    assertVolcanoWorld(makeVolcanoWorld(2026, 2500, '16:9', 1.0));
  });
});
