import { describe, expect, it } from 'vitest';
import { type WorldState } from '@fantasy-maps/core';
import { extractNaturalLandmarks } from '@fantasy-maps/worldgen';
import { syntheticWorld } from './helpers/synthetic-world.js';

/** Two cells, one under the lake Lake Verdan whose drawn outline is `ring`. */
function twoCellLakeWorld(ring: Array<[number, number]>): WorldState {
  return syntheticWorld({
    meta: { worldSeed: 2026 },
    mesh: {
      cellCount: 2,
      cellLon: new Float32Array([1.5, 2.5]),
      cellLat: new Float32Array([1.5, 1.5]),
      vertexLon: new Float32Array([0.0, 2.0, 2.0, 0.0]),
      vertexLat: new Float32Array([0.0, 0.0, 2.0, 2.0]),
      cellVertexOffsets: new Uint32Array([0, 4, 4]),
      cellVertexIds: new Uint32Array([0, 1, 2, 3]),
      cellNeighborOffsets: new Uint32Array([0, 1, 2]),
      cellNeighborIds: new Uint32Array([1, 0]),
    },
    cells: {
      elevationMeters: new Float32Array([45, 80]),
      waterbodyId: new Int32Array([7, -1]),
      tempMeanC: new Float32Array([14, 14]),
      tempSeasonalityC: new Float32Array([10, 10]),
      precipMm: new Float32Array([800, 800]),
      runoffFlux: new Float32Array([10, 10]),
      biomeId: new Uint8Array([1, 6]),
    },
    waterbodies: [
      {
        id: 7,
        kind: 'freshwater-lake',
        name: 'Lake Verdan',
        surfaceElevationMeters: 45,
        polygonRings: [ring],
      },
    ],
  });
}

describe('extractNaturalLandmarks lake outline identity & Rust name preference', () => {
  it('prefers exact rendered w.polygonRings over raw Voronoi boundary cells even when cids.length > 0', () => {
    const smoothRing: Array<[number, number]> = [
      [1.05, 1.02],
      [1.48, 1.04],
      [1.92, 1.15],
      [1.88, 1.84],
      [1.22, 1.91],
      [1.05, 1.02],
    ];
    const state = twoCellLakeWorld(smoothRing);

    const result = extractNaturalLandmarks(state);
    const expectedFlat = smoothRing.flatMap(([x, y]) => [x, y]);
    expect(result.lakeNames[7]).toBe('Lake Verdan');
    expect(result.lakeOutlines[7]).toEqual([expectedFlat]);

    const landmark = result.naturalLandmarks.find((l) => l.id === 'lake:7');
    expect(landmark?.name).toBe('Lake Verdan');
    expect(landmark?.outlines).toEqual([expectedFlat]);
  });
});
