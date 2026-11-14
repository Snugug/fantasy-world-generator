import { describe, expect, it } from 'vitest';
import {
  createEmptyWorldCells,
  createWorldMeta,
  PIN_ELEVATION,
  type LandmassTemplate,
  type WorldState,
} from '@fantasy-maps/core';
import { buildMesh, createNoise2D, evaluateTemplateMask, generateTopology } from '../src/index.js';

function makeBaseState(seed: number, template: LandmassTemplate = 'continent'): WorldState {
  const meta = createWorldMeta(seed, { targetCellCount: 2500, template });
  const mesh = buildMesh(meta);
  return {
    meta,
    mesh,
    cells: createEmptyWorldCells(mesh.cellCount),
    waterbodies: [],
    landmassPolygons: [],
    rivers: [],
    polities: [],
    settlements: [],
    routes: [],
  };
}

describe('Stage 0 Mesh & Stage 1 Topology', () => {
  it('creates deterministic 2D gradient, fbm, and ridge noise fields', () => {
    const n1 = createNoise2D(12345);
    const n2 = createNoise2D(12345);
    const nOther = createNoise2D(99999);

    expect(n1.noise2D(1.37, -2.84)).toBe(n2.noise2D(1.37, -2.84));
    expect(n1.fbm(0.75, 1.25)).toBe(n2.fbm(0.75, 1.25));
    expect(n1.ridge(2.1, -0.4)).toBe(n2.ridge(2.1, -0.4));
    expect(n1.fbm(0.75, 1.25)).not.toBe(nOther.fbm(0.75, 1.25));

    const r = n1.ridge(3.3, 4.4, 4);
    expect(r).toBeGreaterThanOrEqual(0);
    expect(r).toBeLessThanOrEqual(1);
  });

  it('builds a valid connected Voronoi CSR MeshGraph deterministically', () => {
    const s1 = makeBaseState(42);
    const s2 = makeBaseState(42);
    expect(s1.mesh.cellCount).toBe(s2.mesh.cellCount);
    expect(s1.mesh.cellCount).toBeGreaterThan(1800);
    expect(Array.from(s1.mesh.cellLon)).toEqual(Array.from(s2.mesh.cellLon));

    for (let c = 0; c < s1.mesh.cellCount; c++) {
      const nStart = s1.mesh.cellNeighborOffsets[c]!;
      const nEnd = s1.mesh.cellNeighborOffsets[c + 1]!;
      expect(nEnd - nStart).toBeGreaterThanOrEqual(2);
      const vStart = s1.mesh.cellVertexOffsets[c]!;
      const vEnd = s1.mesh.cellVertexOffsets[c + 1]!;
      expect(vEnd - vStart).toBeGreaterThanOrEqual(3);
    }
  });

  it('generates both land and ocean elevations and preserves PIN_ELEVATION cells', () => {
    const state = makeBaseState(77);
    generateTopology(state);

    let land = 0;
    let ocean = 0;
    for (let i = 0; i < state.mesh.cellCount; i++) {
      if (state.cells.elevationMeters[i]! >= 0) land++;
      else ocean++;
    }
    expect(land).toBeGreaterThan(200);
    expect(ocean).toBeGreaterThan(200);

    state.cells.elevationMeters[10] = 3333;
    state.cells.pinnedMask[10] |= PIN_ELEVATION;
    generateTopology(state);
    expect(state.cells.elevationMeters[10]).toBe(3333);
  });

  it('evaluates finite masks across all landmass templates', () => {
    const templates: LandmassTemplate[] = [
      'continent',
      'archipelago',
      'inland-sea',
      'peninsula',
      'isthmus',
    ];
    for (const tpl of templates) {
      const val = evaluateTemplateMask(0.5, 0.5, tpl, 0.1);
      expect(Number.isFinite(val)).toBe(true);
    }
  });
});
