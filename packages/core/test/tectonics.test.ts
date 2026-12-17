import { describe, expect, it } from 'vitest';
import {
  classifySeismicHazard,
  createEmptyWorldCells,
  createEmptyWorldState,
  type MeshGraph,
} from '../src/index.js';
import { fixtureWorldMeta } from './fixtures/world-meta.js';

function stubMesh(cellCount: number): MeshGraph {
  return {
    cellCount,
    vertexCount: 0,
    cellLon: new Float32Array(cellCount),
    cellLat: new Float32Array(cellCount),
    vertexLon: new Float32Array(0),
    vertexLat: new Float32Array(0),
    cellVertexOffsets: new Uint32Array(cellCount + 1),
    cellVertexIds: new Uint32Array(0),
    cellNeighborOffsets: new Uint32Array(cellCount + 1),
    cellNeighborIds: new Uint32Array(0),
    cellBoundaryFlags: new Uint8Array(cellCount),
  };
}

describe('core tectonic data model', () => {
  it('classifies seismic hazard thresholds cleanly', () => {
    expect(classifySeismicHazard(0)).toBe('minimal');
    expect(classifySeismicHazard(64)).toBe('minimal');
    expect(classifySeismicHazard(65)).toBe('moderate');
    expect(classifySeismicHazard(124)).toBe('moderate');
    expect(classifySeismicHazard(125)).toBe('high');
    expect(classifySeismicHazard(189)).toBe('high');
    expect(classifySeismicHazard(190)).toBe('severe');
    expect(classifySeismicHazard(255)).toBe('severe');
  });

  it('initializes per-cell tectonic arrays and world-level collections to empty/zero', () => {
    const cells = createEmptyWorldCells(40);
    expect(cells.plateId).toBeInstanceOf(Uint8Array);
    expect(cells.crustType).toBeInstanceOf(Uint8Array);
    expect(cells.seismicHazard).toBeInstanceOf(Uint8Array);
    expect(cells.plateId.length).toBe(40);
    expect(cells.crustType.length).toBe(40);
    expect(cells.seismicHazard.length).toBe(40);
    expect(cells.plateId.every((v) => v === 0)).toBe(true);
    expect(cells.crustType.every((v) => v === 0)).toBe(true);
    expect(cells.seismicHazard.every((v) => v === 0)).toBe(true);

    const state = createEmptyWorldState(fixtureWorldMeta(2026), stubMesh(40));
    expect(state.tectonicPlates).toEqual([]);
    expect(state.tectonicBoundaries).toEqual([]);
    expect(state.volcanoes).toEqual([]);
  });
});
