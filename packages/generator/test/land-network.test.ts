import { beforeAll, describe, expect, it } from 'vitest';
import {
  BIOMES,
  lonLatToMercatorNormalized,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { generateWorld } from '../src/index.js';
import {
  PlanarRoadGraphState,
  computeDelaunayAndUrquhartEdges,
  computeDryLandComponents,
  findMeshPath,
  getRouteSpatialCache,
  hasDryCellCrossing,
  isDryLandCell,
  riverThresholdFor,
  roadEdgeKey,
} from '../src/road-graph.js';
import {
  RULING_GRADE,
  buildCost,
  buildTrailWeb,
  halfEdgeGrade,
  type LandNetwork,
} from '../src/land-network.js';
import { findNearestCell } from '../src/voronoi-geom.js';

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

/** Settlements grouped by dry landmass, each group sorted by id; groups in landmass-id order. */
function settlementsByLandmass(state: WorldState): Settlement[][] {
  const comp = computeDryLandComponents(state);
  const groups = new Map<number, Settlement[]>();
  for (const s of [...state.settlements].sort((a, b) => a.id - b.id)) {
    const c = comp[s.cellId]!;
    if (c < 0) continue;
    const list = groups.get(c) ?? [];
    list.push(s);
    groups.set(c, list);
  }
  return [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([, list]) => list);
}

/** True when every settlement in `group` is reachable from the first over the network's edges. */
function isConnectedOver(net: LandNetwork, group: readonly Settlement[]): boolean {
  const adj = new Map<number, number[]>();
  for (const key of net.surfaceOfEdge.keys()) {
    const [u, v] = key.split(':').map(Number) as [number, number];
    (adj.get(u) ?? adj.set(u, []).get(u)!).push(v);
    (adj.get(v) ?? adj.set(v, []).get(v)!).push(u);
  }
  const start = group[0]!.cellId;
  const seen = new Set<number>([start]);
  const queue = [start];
  for (let q = 0; q < queue.length; q++) {
    for (const nb of adj.get(queue[q]!) ?? []) {
      if (seen.has(nb)) continue;
      seen.add(nb);
      queue.push(nb);
    }
  }
  return group.every((s) => seen.has(s.cellId));
}

function isIce(state: WorldState, c: number): boolean {
  return BIOMES[state.cells.biomeId[c]!] === 'ice';
}

function isIceOrSummit(state: WorldState, c: number): boolean {
  return isIce(state, c) || getRouteSpatialCache(state).peakClass[c] === 4;
}

/**
 * BFS over dry mesh neighbours with a dry crossing (the steps `findMeshPath` allows) that never
 * enters an ice or summit cell (endpoints exempt). Planarity is not modelled.
 */
function hasPathAvoidingIceAndSummits(state: WorldState, from: number, to: number): boolean {
  const { mesh } = state;
  const noSettlements = new Map<number, Settlement>();
  const seen = new Uint8Array(mesh.cellCount);
  seen[from] = 1;
  const queue = [from];
  for (let q = 0; q < queue.length; q++) {
    const c = queue[q]!;
    if (c === to) return true;
    for (let i = mesh.cellNeighborOffsets[c]!; i < mesh.cellNeighborOffsets[c + 1]!; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (seen[nb] || !isDryLandCell(state, nb)) continue;
      if (nb !== to && isIceOrSummit(state, nb)) continue;
      if (!hasDryCellCrossing(state, c, nb, noSettlements)) continue;
      seen[nb] = 1;
      queue.push(nb);
    }
  }
  return false;
}

/** True when the straight lon/lat line between two cells passes over an ice or summit cell. */
function straightLineHitsIceOrSummit(state: WorldState, a: number, b: number): boolean {
  const { mesh } = state;
  let hint = a;
  for (let k = 1; k < 50; k++) {
    const t = k / 50;
    const lon = mesh.cellLon[a]! + (mesh.cellLon[b]! - mesh.cellLon[a]!) * t;
    const lat = mesh.cellLat[a]! + (mesh.cellLat[b]! - mesh.cellLat[a]!) * t;
    hint = findNearestCell(mesh, lon, lat, hint);
    if (hint !== a && hint !== b && isIceOrSummit(state, hint)) return true;
  }
  return false;
}

function linkEdgeKeys(net: LandNetwork): string[] {
  const keys: string[] = [];
  for (const link of net.links) {
    for (let i = 0; i < link.cells.length - 1; i++) keys.push(roadEdgeKey(link.cells[i]!, link.cells[i + 1]!));
  }
  return keys;
}

describe('land-network trail web', () => {
  let state: WorldState;
  let net: LandNetwork;
  beforeAll(() => {
    state = generateWorld({ worldSeed: 2026, template: 'continents' });
    net = buildTrailWeb(state, riverThresholdFor(state));
  }, 300_000);

  it('connects every settlement on a multi-settlement landmass', () => {
    let multi = 0;
    for (const group of settlementsByLandmass(state)) {
      if (group.length < 2) continue;
      multi++;
      expect(isConnectedOver(net, group), `landmass of settlement ${group[0]!.id}`).toBe(true);
    }
    expect(multi).toBeGreaterThan(0);
  });

  it('gives each link ids in creation order and a dry path between its two settlements', () => {
    expect(net.links.length).toBeGreaterThan(0);
    const byId = new Map(state.settlements.map((s) => [s.id, s]));
    net.links.forEach((link, i) => {
      expect(link.id).toBe(i);
      expect(link.cells[0]).toBe(byId.get(link.fromSettlementId)!.cellId);
      expect(link.cells.at(-1)).toBe(byId.get(link.toSettlementId)!.cellId);
      for (const c of link.cells) expect(isDryLandCell(state, c)).toBe(true);
    });
  });

  it('marks every link edge as a trail when nothing is pinned', () => {
    expect(net.pinnedEdges.size).toBe(0);
    const keys = linkEdgeKeys(net);
    for (const key of keys) {
      expect(net.surfaceOfEdge.get(key)).toBe('trail');
      expect(net.roadGraph.edges.has(key)).toBe(true);
    }
    expect(net.surfaceOfEdge.size).toBe(new Set(keys).size);
  });

  it('buildCost forbids edges over the ruling grade and on ice', () => {
    const { mesh } = state;
    const threshold = riverThresholdFor(state);
    let overGrade = 0;
    let onIce = 0;
    let finite = 0;
    for (let u = 0; u < mesh.cellCount; u++) {
      if (!isDryLandCell(state, u)) continue;
      for (let i = mesh.cellNeighborOffsets[u]!; i < mesh.cellNeighborOffsets[u + 1]!; i++) {
        const v = mesh.cellNeighborIds[i]!;
        if (!isDryLandCell(state, v)) continue;
        const grade = halfEdgeGrade(state, u, v, i);
        const unpaved = buildCost(state, u, v, i, 'unpaved-road', threshold);
        const paved = buildCost(state, u, v, i, 'paved-road', threshold);
        if (isIce(state, u) || isIce(state, v)) {
          onIce++;
          expect(unpaved).toBe(Infinity);
          expect(paved).toBe(Infinity);
          continue;
        }
        if (grade > RULING_GRADE['unpaved-road']) {
          overGrade++;
          expect(unpaved).toBe(Infinity);
        } else {
          expect(Number.isFinite(unpaved)).toBe(true);
          finite++;
        }
        if (grade > RULING_GRADE['paved-road']) expect(paved).toBe(Infinity);
        else expect(paved).toBeGreaterThan(unpaved);
      }
    }
    expect(overGrade).toBeGreaterThan(0);
    expect(onIce).toBeGreaterThan(0);
    expect(finite).toBeGreaterThan(0);
  });

  it('is deterministic', () => {
    const again = buildTrailWeb(state, riverThresholdFor(state));
    expect(again.links).toEqual(net.links);
    expect([...again.surfaceOfEdge.entries()]).toEqual([...net.surfaceOfEdge.entries()]);
  }, 300_000);
});

describe('land-network edge cases', () => {
  it('case (a): on a frozen world, trails that cross ice or summits have no way round them', () => {
    const state = generateWorld({ worldSeed: 2026, climateBand: 'subarctic', temperatureOffsetC: -5 });
    const net = buildTrailWeb(state, riverThresholdFor(state));
    const crossing = net.links.filter((l) => l.cells.slice(1, -1).some((c) => isIceOrSummit(state, c)));
    // Every crossing link fell back to phase 2: either no ice-free dry path exists, or the
    // no-crossing rule blocked all of them (the BFS helper does not model planarity).
    const phase2 = new Set(net.icePhase2LinkIds);
    for (const link of crossing) expect(phase2.has(link.id), `link ${link.id}`).toBe(true);
    const terrainForced = crossing.filter(
      (l) => !hasPathAvoidingIceAndSummits(state, l.cells[0]!, l.cells.at(-1)!),
    );
    expect(terrainForced.length).toBeGreaterThan(0);
  }, 300_000);

  it('case (b): trails go round ice and summit cells that lie on the straight line between settlements', () => {
    const state = generateWorld({ worldSeed: 2026, template: 'pangea' });
    const net = buildTrailWeb(state, riverThresholdFor(state));
    const blockedLine = net.links.filter((l) =>
      straightLineHitsIceOrSummit(state, l.cells[0]!, l.cells.at(-1)!),
    );
    const avoidable = blockedLine.filter((l) =>
      hasPathAvoidingIceAndSummits(state, l.cells[0]!, l.cells.at(-1)!),
    );
    expect(avoidable.length).toBeGreaterThan(0);
    for (const link of avoidable) {
      expect(link.cells.slice(1, -1).some((c) => isIceOrSummit(state, c)), `link ${link.id}`).toBe(false);
    }
  }, 300_000);

  it('gives a lone-island settlement no link', () => {
    const state = generateWorld({ worldSeed: 1, template: 'shattered' });
    const lone = settlementsByLandmass(state).filter((g) => g.length === 1).map((g) => g[0]!.id);
    expect(lone.length).toBeGreaterThan(0);
    const net = buildTrailWeb(state, riverThresholdFor(state));
    for (const link of net.links) {
      expect(lone).not.toContain(link.fromSettlementId);
      expect(lone).not.toContain(link.toSettlementId);
    }
  }, 300_000);

  it('handles a one-settlement world', () => {
    const tiny = generateWorld({ worldSeed: 5, template: 'low-island', polityCount: 1, settlementCount: 1 });
    expect(tiny.settlements.length).toBe(1);
    expect(buildTrailWeb(tiny, riverThresholdFor(tiny)).links).toEqual([]);
  }, 300_000);

  it('seeds a pinned land route at its surface and keeps it out of the trail set', () => {
    const base = generateWorld({ worldSeed: 2026, template: 'continents', settlementCount: 30 });
    // Pin a route between two Urquhart neighbours, so the trail web has a link joining the same
    // pair and the reuse discount draws it onto the pinned edges.
    const urquhartPairs = new Set<string>();
    for (const group of settlementsByLandmass(base)) {
      for (const e of computeDelaunayAndUrquhartEdges(group, base.meta.planetRadiusMeters).urquhart) {
        urquhartPairs.add(`${e.a.id}:${e.b.id}`);
      }
    }
    const route = base.routes.find(
      (r) =>
        r.medium === 'land' &&
        r.cellPath.length > 2 &&
        urquhartPairs.has(
          `${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`,
        ),
    )!;
    expect(route).toBeDefined();
    const state: WorldState = {
      ...base,
      routes: [{ ...route, pinned: true, surface: 'paved-road' }],
    };
    const net = buildTrailWeb(state, riverThresholdFor(state));
    const pinnedKeys = new Set<string>();
    for (let i = 0; i < route.cellPath.length - 1; i++) {
      pinnedKeys.add(roadEdgeKey(route.cellPath[i]!, route.cellPath[i + 1]!));
    }
    expect(net.pinnedEdges).toEqual(pinnedKeys);
    for (const key of pinnedKeys) expect(net.surfaceOfEdge.get(key)).toBe('paved-road');
    const keys = linkEdgeKeys(net);
    expect(keys.some((k) => pinnedKeys.has(k))).toBe(true);
    for (const key of keys) {
      expect(net.surfaceOfEdge.get(key)).toBe(pinnedKeys.has(key) ? 'paved-road' : 'trail');
    }
    for (const group of settlementsByLandmass(state)) {
      if (group.length > 1) expect(isConnectedOver(net, group)).toBe(true);
    }
  }, 300_000);
});
