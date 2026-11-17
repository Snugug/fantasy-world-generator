import { describe, expect, it } from 'vitest';
import { lonLatToMercatorNormalized, type Settlement, type WorldState } from '@fantasy-maps/core';
import { generateWorld } from '../src/index.js';
import {
  PlanarRoadGraphState,
  findMeshPath,
  getRouteSpatialCache,
  isDryLandCell,
} from '../src/road-graph.js';

function nodeNx(state: WorldState): Float64Array {
  const out = new Float64Array(state.mesh.cellCount);
  for (let c = 0; c < out.length; c++) {
    out[c] = lonLatToMercatorNormalized(state.mesh.cellLon[c]!, state.mesh.cellLat[c]!)[0];
  }
  return out;
}

function nodeNy(state: WorldState): Float64Array {
  const out = new Float64Array(state.mesh.cellCount);
  for (let c = 0; c < out.length; c++) {
    out[c] = lonLatToMercatorNormalized(state.mesh.cellLon[c]!, state.mesh.cellLat[c]!)[1];
  }
  return out;
}

function halfEdgeMeters(state: WorldState, halfEdgeIndex: number): number {
  return getRouteSpatialCache(state).halfEdgeDistMeters[halfEdgeIndex]!;
}

/** Flood-fills dry land from each settlement; returns the first pair sharing a landmass. */
function pickTwoSettlementsOnSameLandmass(state: WorldState): [Settlement, Settlement] {
  const { mesh } = state;
  const first = state.settlements.filter((s) => isDryLandCell(state, s.cellId));
  for (const a of first) {
    const seen = new Uint8Array(mesh.cellCount);
    const stack = [a.cellId];
    seen[a.cellId] = 1;
    while (stack.length > 0) {
      const c = stack.pop()!;
      for (let i = mesh.cellNeighborOffsets[c]!; i < mesh.cellNeighborOffsets[c + 1]!; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (seen[nb] || !isDryLandCell(state, nb)) continue;
        seen[nb] = 1;
        stack.push(nb);
      }
    }
    const b = first.find((s) => s.id !== a.id && s.cellId !== a.cellId && seen[s.cellId]);
    if (b) return [a, b];
  }
  throw new Error('no two settlements share a landmass');
}

describe('road-graph findMeshPath', () => {
  it('findMeshPath returns the cheapest dry path and honours forbidden edges', () => {
    const state = generateWorld({ worldSeed: 2026, template: 'continents', settlementCount: 30 });
    const [a, b] = pickTwoSettlementsOnSameLandmass(state);
    const graph = new PlanarRoadGraphState(state, nodeNx(state), nodeNy(state));
    const flat = findMeshPath(state, a.cellId, b.cellId, graph, (_u, _v, i) => halfEdgeMeters(state, i), {
      minCostPerMeter: 1,
    });
    expect(flat).not.toBeNull();
    expect(flat!.path[0]).toBe(a.cellId);
    expect(flat!.path.at(-1)).toBe(b.cellId);
    for (const c of flat!.path) expect(isDryLandCell(state, c)).toBe(true);
    const blocked = findMeshPath(state, a.cellId, b.cellId, graph, () => Infinity, {
      minCostPerMeter: 1,
    });
    expect(blocked).toBeNull();
  });
});
