import { beforeAll, describe, expect, it } from 'vitest';
import {
  BIOMES,
  haversineMeters,
  lonLatToMercatorNormalized,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { generateWorld, rebuildTransportNetworks } from '../src/index.js';
import { CALIBRATION_WORLDS } from './helpers/golden-worlds.js';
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
  BUILD_COST_PER_KM,
  BUILD_FOREST_FACTOR,
  MAX_GRADE,
  RISE_AND_FALL_KM_PER_METER,
  SWITCHBACK_GRADE,
  TRAIL_BIOME_FACTOR,
  buildCost,
  buildTrailWeb,
  halfEdgeGrade,
  roadEffectiveKm,
  type LandLink,
  type LandNetwork,
  type RoadSurface,
} from '../src/land-network.js';
import { BASE_POPULATION_RANGE, MODE_COST_PER_TONNE_KM } from '../src/economy-trade.js';
import {
  ECONOMY_PASSES,
  FIRST_PAVING_PASS,
  SURFACE_RANK,
  TRADE_GROWTH_CAP,
  UPGRADE_SEARCH_BOUND_RATIO,
  buildPostRoads,
  endsJoinedByRoad,
  findUpgradeLine,
  runCartStep,
  runPavedStep,
  runRoadEconomy,
  type RoadEconomyResult,
  type WaterLane,
} from '../src/road-economy.js';
import { MinHeap } from '../src/min-heap.js';
import { findNearestCell } from '../src/voronoi-geom.js';
import { hashWorldState } from './helpers/hash-world.js';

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

  it('buildCost is Infinity exactly on ice and over the absolute grade limit, and finite well above the old ruling grades', () => {
    const { mesh } = state;
    const threshold = riverThresholdFor(state);
    let onIce = 0;
    const over = { 'unpaved-road': 0, 'paved-road': 0 };
    // Edges steeper than the old hard cutoffs (0.008 cart, 0.0047 paved) that may now be built.
    const steepButBuildable = { 'unpaved-road': 0, 'paved-road': 0 };
    for (let u = 0; u < mesh.cellCount; u++) {
      if (!isDryLandCell(state, u)) continue;
      for (let i = mesh.cellNeighborOffsets[u]!; i < mesh.cellNeighborOffsets[u + 1]!; i++) {
        const v = mesh.cellNeighborIds[i]!;
        if (!isDryLandCell(state, v)) continue;
        const grade = halfEdgeGrade(state, u, v, i);
        const ice = isIce(state, u) || isIce(state, v);
        if (ice) onIce++;
        for (const tier of ['unpaved-road', 'paved-road'] as const) {
          const cost = buildCost(state, u, v, i, tier, threshold);
          if (ice || grade > MAX_GRADE[tier]) {
            if (!ice) over[tier]++;
            expect(cost, `${u}->${v} ${tier}`).toBe(Infinity);
            continue;
          }
          expect(Number.isFinite(cost), `${u}->${v} ${tier}`).toBe(true);
          if (grade > (tier === 'paved-road' ? 0.0047 : 0.008)) steepButBuildable[tier]++;
        }
        if (!ice && grade <= MAX_GRADE['paved-road']) {
          expect(buildCost(state, u, v, i, 'paved-road', threshold)).toBeGreaterThan(
            buildCost(state, u, v, i, 'unpaved-road', threshold),
          );
        }
      }
    }
    expect(onIce).toBeGreaterThan(0);
    expect(over['paved-road']).toBeGreaterThan(0);
    expect(over['unpaved-road']).toBeGreaterThan(0);
    expect(steepButBuildable['paved-road']).toBeGreaterThan(over['paved-road']);
    expect(steepButBuildable['unpaved-road']).toBeGreaterThan(over['unpaved-road']);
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

// ---------------------------------------------------------------------------
// Upgrade line search and the three-pass loop (Task 6)
// ---------------------------------------------------------------------------

function halfEdgeOf(state: WorldState, u: number, v: number): number {
  const { mesh } = state;
  for (let i = mesh.cellNeighborOffsets[u]!; i < mesh.cellNeighborOffsets[u + 1]!; i++) {
    if (mesh.cellNeighborIds[i] === v) return i;
  }
  throw new Error(`cells ${u} and ${v} are not neighbours`);
}

function pathMeters(state: WorldState, cells: readonly number[]): number {
  let m = 0;
  for (let k = 0; k < cells.length - 1; k++) m += halfEdgeMeters(state, halfEdgeOf(state, cells[k]!, cells[k + 1]!));
  return m;
}

function overCartGrade(state: WorldState, u: number, v: number): boolean {
  return halfEdgeGrade(state, u, v, halfEdgeOf(state, u, v)) > MAX_GRADE['unpaved-road'];
}

let ridgeBase: WorldState | undefined;

/**
 * A real mesh turned into flat, dry grassland at 50 m, held by one polity, with a ridge band at
 * 3000 m running north–south across the whole map between two settlements. With `gap`, part of the
 * band is left flat: a gentle valley off the straight line. The link's trail runs straight over the
 * ridge. With `splitPolities`, cells east of the ridge's centre line belong to polity 2.
 */
function ridgeWorld(opts: { gap?: boolean; splitPolities?: boolean } = {}): { state: WorldState; net: LandNetwork; link: LandLink } {
  ridgeBase ??= generateWorld({ worldSeed: 2026, template: 'pangea', targetCellCount: 4000, settlementCount: 30 });
  const base = ridgeBase;
  const { mesh } = base;
  const { minLon, maxLon, minLat, maxLat } = base.meta.bounds;
  const lonSpan = maxLon - minLon;
  const latSpan = maxLat - minLat;
  const midLon = minLon + lonSpan / 2;
  const midLat = minLat + latSpan / 2;
  const grass = BIOMES.indexOf('temperate-grassland');
  const n = mesh.cellCount;
  const elevationMeters = new Float32Array(n).fill(50);
  const polityId = new Uint16Array(n).fill(1);
  for (let c = 0; c < n; c++) {
    if (opts.splitPolities && mesh.cellLon[c]! >= midLon) polityId[c] = 2;
    const inBand = Math.abs(mesh.cellLon[c]! - midLon) < 0.05 * lonSpan;
    const inGap = opts.gap === true && Math.abs(mesh.cellLat[c]! - (midLat + 0.15 * latSpan)) < 0.06 * latSpan;
    if (inBand && !inGap) elevationMeters[c] = 3000;
  }
  const state: WorldState = {
    ...base,
    cells: {
      ...base.cells,
      elevationMeters,
      waterbodyId: new Int32Array(n).fill(-1),
      biomeId: new Uint8Array(n).fill(grass),
      runoffFlux: new Float32Array(n),
      polityId,
    },
    routes: [],
  };
  const a = findNearestCell(state.mesh, minLon + 0.3 * lonSpan, midLat);
  const b = findNearestCell(state.mesh, minLon + 0.7 * lonSpan, midLat);
  const template = base.settlements[0]!;
  state.settlements = [a, b].map((cellId, id) => ({
    ...template,
    id,
    cellId,
    lon: mesh.cellLon[cellId]!,
    lat: mesh.cellLat[cellId]!,
    polityId: 1,
    administrativeTier: 'provincial' as const,
    pinned: false,
  }));
  const roadGraph = new PlanarRoadGraphState(state, nodeNx(state), nodeNy(state));
  const trail = findMeshPath(state, a, b, roadGraph, (_u, _v, i) => halfEdgeMeters(state, i), { minCostPerMeter: 1 })!;
  roadGraph.addPath(trail.path);
  const surfaceOfEdge = new Map<string, RoadSurface>();
  for (let k = 0; k < trail.path.length - 1; k++) surfaceOfEdge.set(roadEdgeKey(trail.path[k]!, trail.path[k + 1]!), 'trail');
  const link: LandLink = { id: 0, fromSettlementId: 0, toSettlementId: 1, cells: trail.path };
  return { state, net: { roadGraph, links: [link], surfaceOfEdge, pinnedEdges: new Set(), icePhase2LinkIds: [] }, link };
}

/** Cheapest dry path from the link's start to its end using only edges buildable at `tier`, within the search bound. */
function buildableOnlyPath(state: WorldState, net: LandNetwork, link: LandLink, tier: 'unpaved-road' | 'paved-road'): number[] | null {
  const found = findMeshPath(
    state,
    link.cells[0]!,
    link.cells.at(-1)!,
    net.roadGraph,
    (u, v, i) => (Number.isFinite(buildCost(state, u, v, i, tier, 1e9)) ? halfEdgeMeters(state, i) : Infinity),
    { minCostPerMeter: 1, maxRawMeters: UPGRADE_SEARCH_BOUND_RATIO * pathMeters(state, link.cells) },
  );
  return found?.path ?? null;
}

function polylineMeters(state: WorldState, coords: Float32Array): number {
  let m = 0;
  for (let k = 0; k + 3 < coords.length; k += 2) {
    m += haversineMeters(coords[k]!, coords[k + 1]!, coords[k + 2]!, coords[k + 3]!, state.meta.planetRadiusMeters);
  }
  return m;
}

function waterLanesOf(state: WorldState): WaterLane[] {
  return state.routes
    .filter((r) => r.medium === 'sea' || r.medium === 'river')
    .map((r) => ({
      fromSettlementId: r.fromSettlementId,
      toSettlementId: r.toSettlementId,
      lengthKm: (r.lengthMeters ?? polylineMeters(state, r.coordinates)) / 1000,
      mode: r.medium as 'sea' | 'river',
    }));
}

interface EconomyRun {
  state: WorldState;
  result: RoadEconomyResult;
  snapshots: Array<Map<string, RoadSurface>>;
  stateHashBefore: string;
  stateHashAfter: string;
}
type Template = 'continents' | 'pangea';
function runEconomy(seed: number, template: Template): EconomyRun {
  const state = generateWorld({ worldSeed: seed, template });
  const threshold = riverThresholdFor(state);
  const snapshots: Array<Map<string, RoadSurface>> = [];
  const net = buildTrailWeb(state, threshold);
  const stateHashBefore = hashWorldState(state);
  const result = runRoadEconomy(state, net, waterLanesOf(state), threshold, (_pass, n) =>
    snapshots.push(new Map(n.surfaceOfEdge)),
  );
  return { state, result, snapshots, stateHashBefore, stateHashAfter: hashWorldState(state) };
}
const economyRuns = new Map<string, EconomyRun>();
function economyRun(seed: number, template: Template = 'continents'): EconomyRun {
  const key = `${seed}:${template}`;
  let run = economyRuns.get(key);
  if (!run) {
    run = runEconomy(seed, template);
    economyRuns.set(key, run);
  }
  return run;
}
/** Seed 2026 continents builds cart roads only at current constants; seed 1 pangea also paves. */
const ECONOMY_WORLDS: ReadonlyArray<[number, Template]> = [
  [2026, 'continents'],
  [1, 'pangea'],
];
const runFor = (seed: number): RoadEconomyResult => economyRun(seed).result;
const sum = (xs: Iterable<number>): number => {
  let t = 0;
  for (const x of xs) t += x;
  return t;
};

/**
 * The ridge-world mesh made entirely flat, dry grassland at 50 m held by polity 1, with one
 * provincial seat at each `[lonFraction, latFraction]` of the bounds and an empty network. Cells for which
 * `ice(lonFraction, latFraction)` holds are ice instead.
 */
function flatWorld(
  points: ReadonlyArray<readonly [number, number]>,
  ice: (fx: number, fy: number) => boolean = () => false,
): { state: WorldState; net: LandNetwork } {
  ridgeBase ??= generateWorld({ worldSeed: 2026, template: 'pangea', targetCellCount: 4000, settlementCount: 30 });
  const base = ridgeBase;
  const { mesh } = base;
  const n = mesh.cellCount;
  const { minLon, maxLon, minLat, maxLat } = base.meta.bounds;
  const state: WorldState = {
    ...base,
    cells: {
      ...base.cells,
      elevationMeters: new Float32Array(n).fill(50),
      waterbodyId: new Int32Array(n).fill(-1),
      biomeId: Uint8Array.from({ length: n }, (_, c) =>
        BIOMES.indexOf(
          ice((mesh.cellLon[c]! - minLon) / (maxLon - minLon), (mesh.cellLat[c]! - minLat) / (maxLat - minLat))
            ? 'ice'
            : 'temperate-grassland',
        ),
      ),
      runoffFlux: new Float32Array(n),
      polityId: new Uint16Array(n).fill(1),
    },
    routes: [],
  };
  const template = base.settlements[0]!;
  state.settlements = points.map(([fx, fy], id) => {
    const cellId = findNearestCell(mesh, minLon + fx * (maxLon - minLon), minLat + fy * (maxLat - minLat));
    return {
      ...template,
      id,
      cellId,
      lon: mesh.cellLon[cellId]!,
      lat: mesh.cellLat[cellId]!,
      polityId: 1,
      administrativeTier: 'provincial' as const,
      pinned: false,
    };
  });
  const roadGraph = new PlanarRoadGraphState(state, nodeNx(state), nodeNy(state));
  return { state, net: { roadGraph, links: [], surfaceOfEdge: new Map(), pinnedEdges: new Set(), icePhase2LinkIds: [] } };
}

/**
 * The flat world with elevation `elevAt(lonFraction, latFraction)` metres on every cell (still dry
 * grassland held by polity 1), the given settlements, and an empty network.
 */
function terrainWorld(
  points: ReadonlyArray<readonly [number, number]>,
  elevAt: (fx: number, fy: number) => number,
): { state: WorldState; net: LandNetwork } {
  const { state, net } = flatWorld(points);
  const { mesh } = state;
  const { minLon, maxLon, minLat, maxLat } = state.meta.bounds;
  for (let c = 0; c < mesh.cellCount; c++) {
    state.cells.elevationMeters[c] = elevAt(
      (mesh.cellLon[c]! - minLon) / (maxLon - minLon),
      (mesh.cellLat[c]! - minLat) / (maxLat - minLat),
    );
  }
  return { state, net };
}

/** Adds a trail link between two settlements, preferring existing trail (half cost) so links share stretches. */
function addTrailLink(state: WorldState, net: LandNetwork, fromId: number, toId: number): LandLink {
  const a = state.settlements[fromId]!.cellId;
  const b = state.settlements[toId]!.cellId;
  const found = findMeshPath(
    state,
    a,
    b,
    net.roadGraph,
    (u, v, i) => halfEdgeMeters(state, i) * (net.roadGraph.edges.has(roadEdgeKey(u, v)) ? 0.5 : 1),
    { minCostPerMeter: 0.5 },
  )!;
  net.roadGraph.addPath(found.path);
  for (let k = 0; k < found.path.length - 1; k++) {
    const key = roadEdgeKey(found.path[k]!, found.path[k + 1]!);
    if (!net.surfaceOfEdge.has(key)) net.surfaceOfEdge.set(key, 'trail');
  }
  const link: LandLink = { id: net.links.length, fromSettlementId: fromId, toSettlementId: toId, cells: found.path };
  net.links.push(link);
  return link;
}

const edgeKeysOf = (cells: readonly number[]): string[] => cells.slice(1).map((c, k) => roadEdgeKey(cells[k]!, c));

describe('road grade cost (rework B)', () => {
  const tiers = ['unpaved-road', 'paved-road'] as const;
  /** The edge from the cell at (0.4, 0.5) towards the band at x ≥ 0.5: the first step of a straight line east. */
  function bandWorld(height: number): WorldState {
    return terrainWorld([[0.3, 0.5], [0.7, 0.5]], (fx) => (fx >= 0.5 && fx < 0.56 ? 50 + height : 50)).state;
  }
  /** The edge where a straight line east from (0.4, 0.5) first steps up onto the band. */
  const bandEdge = (() => {
    let edge: [number, number] | undefined;
    return (): [number, number] => {
      if (edge) return edge;
      const state = bandWorld(100);
      const { mesh } = state;
      const { minLon, maxLon, minLat, maxLat } = state.meta.bounds;
      const at = (fx: number) => findNearestCell(mesh, minLon + fx * (maxLon - minLon), minLat + 0.5 * (maxLat - minLat));
      const graph = new PlanarRoadGraphState(state, nodeNx(state), nodeNy(state));
      const { path } = findMeshPath(state, at(0.4), at(0.6), graph, (_u, _v, i) => halfEdgeMeters(state, i), { minCostPerMeter: 1 })!;
      const k = path.findIndex((c) => state.cells.elevationMeters[c]! > 100);
      edge = [path[k - 1]!, path[k]!];
      return edge;
    };
  })();
  function stepIntoBand(height: number): { state: WorldState; u: number; v: number; i: number } {
    const state = bandWorld(height);
    const [u, v] = bandEdge();
    return { state, u, v, i: halfEdgeOf(state, u, v) };
  }

  it('build cost and road travel length rise steeply with grade, up to the absolute limit and no further', () => {
    const heights = [0, 60, 150, 300, 600, 1200, 2400];
    const steps = heights.map(stepIntoBand);
    const grades = steps.map(({ state, u, v, i }) => halfEdgeGrade(state, u, v, i));
    for (let k = 1; k < grades.length; k++) expect(grades[k]!).toBeGreaterThan(grades[k - 1]!);
    for (const tier of tiers) {
      // Non-vacuous: both buildable steep steps and an unbuildable cliff are in the set.
      expect(grades.some((g) => g > SWITCHBACK_GRADE[tier] && g <= MAX_GRADE[tier]), tier).toBe(true);
      expect(grades.at(-1)!, tier).toBeGreaterThan(MAX_GRADE[tier]);
      let prevBuild = 0;
      let prevKm = 0;
      let prevMarginal = 0;
      steps.forEach(({ state, u, v, i }, k) => {
        const build = buildCost(state, u, v, i, tier, 1e9);
        const km = roadEffectiveKm(state, u, v, i, tier);
        expect(km, `${tier} h=${heights[k]}`).toBeGreaterThan(prevKm);
        if (grades[k]! > MAX_GRADE[tier]) {
          expect(build, `${tier} h=${heights[k]}`).toBe(Infinity);
          return;
        }
        expect(build, `${tier} h=${heights[k]}`).toBeGreaterThan(prevBuild);
        if (k > 0) {
          // Steeply: each extra unit of grade costs more than the last (convex in grade).
          const marginal = (build - prevBuild) / (grades[k]! - grades[k - 1]!);
          expect(marginal, `${tier} h=${heights[k]}`).toBeGreaterThan(prevMarginal);
          prevMarginal = marginal;
        }
        prevBuild = build;
        prevKm = km;
      });
      // On the flat a road is its plain length.
      const flat = steps[0]!;
      expect(roadEffectiveKm(flat.state, flat.u, flat.v, flat.i, tier)).toBeCloseTo(halfEdgeMeters(flat.state, flat.i) / 1000, 6);
    }
  }, 300_000);

  it('a long steady climb is not free: rise and fall is charged on every metre climbed, in build and in travel', () => {
    const line = (H: number) => {
      // A ramp rising H metres from west to east, gentle on every edge.
      const { state, net } = terrainWorld([[0.2, 0.5], [0.8, 0.5]], (fx) => 50 + H * fx);
      return { state, link: addTrailLink(state, net, 0, 1) };
    };
    const flat = line(0);
    const ramp = line(1500);
    expect(ramp.link.cells).toEqual(flat.link.cells);
    const cells = flat.link.cells;
    const vis = getRouteSpatialCache(ramp.state).cellVisualElev;
    let climb = 0;
    for (let k = 0; k < cells.length - 1; k++) climb += Math.abs(vis[cells[k + 1]!]! - vis[cells[k]!]!);
    // Precondition: a real climb, at a grade that the old model priced as nearly flat.
    expect(climb).toBeGreaterThan(500);
    for (let k = 0; k < cells.length - 1; k++) {
      const i = halfEdgeOf(ramp.state, cells[k]!, cells[k + 1]!);
      expect(halfEdgeGrade(ramp.state, cells[k]!, cells[k + 1]!, i)).toBeLessThan(SWITCHBACK_GRADE['paved-road']);
    }
    for (const tier of tiers) {
      let dKm = 0;
      let dBuild = 0;
      for (let k = 0; k < cells.length - 1; k++) {
        const [u, v] = [cells[k]!, cells[k + 1]!];
        const i = halfEdgeOf(flat.state, u, v);
        dKm += roadEffectiveKm(ramp.state, u, v, i, tier) - roadEffectiveKm(flat.state, u, v, i, tier);
        dBuild += buildCost(ramp.state, u, v, i, tier, 1e9) - buildCost(flat.state, u, v, i, tier, 1e9);
      }
      expect(dKm, tier).toBeGreaterThanOrEqual(RISE_AND_FALL_KM_PER_METER * climb * (1 - 1e-6));
      expect(dBuild, tier).toBeGreaterThanOrEqual(RISE_AND_FALL_KM_PER_METER * climb * BUILD_COST_PER_KM[tier] * (1 - 1e-6));
    }
  }, 300_000);
});

/** Surface of every edge along `cells` in `net` ('trail' where unset). */
const surfacesOn = (net: LandNetwork, cells: readonly number[]): RoadSurface[] =>
  cells.slice(1).map((c, k) => net.surfaceOfEdge.get(roadEdgeKey(cells[k]!, c)) ?? 'trail');

describe('land-network whole-link upgrades (rework A)', () => {
  it('a line is built at the tier end to end: every edge of it ends up at the tier', () => {
    const { state, net, link } = ridgeWorld({ gap: true });
    // Precondition: the straight trail crosses edges no cart road may take; a buildable way round exists.
    expect(link.cells.slice(1).some((c, k) => overCartGrade(state, link.cells[k]!, c))).toBe(true);
    expect(buildableOnlyPath(state, net, link, 'unpaved-road')).not.toBeNull();

    const line = findUpgradeLine(state, net, link, 'unpaved-road', 50_000, 1e9)!;
    expect(line).not.toBeNull();
    expect(line.builtEdges.length).toBe(line.cells.length - 1);
    for (let k = 0; k < line.cells.length - 1; k++) {
      expect(overCartGrade(state, line.cells[k]!, line.cells[k + 1]!), `edge ${k}`).toBe(false);
    }
    const oldKeys = new Set(edgeKeysOf(link.cells));
    expect(edgeKeysOf(line.cells).some((k) => !oldKeys.has(k))).toBe(true);
    runCartStep(state, net, new Map([[link.id, 50_000]]), 1e9);
    expect(surfacesOn(net, link.cells).every((sf) => sf === 'unpaved-road')).toBe(true);
  }, 300_000);

  it('a link across a ridge no road can climb, with no way round, stays trail as a whole', () => {
    const { state, net, link } = ridgeWorld();
    expect(buildableOnlyPath(state, net, link, 'unpaved-road')).toBeNull();
    expect(findUpgradeLine(state, net, link, 'unpaved-road', 50_000, 1e9)).toBeNull();
    const step = runCartStep(state, net, new Map([[link.id, 50_000]]), 1e9);
    expect(step.decisions.some((d) => d.built)).toBe(false);
    expect(surfacesOn(net, link.cells).every((sf) => sf === 'trail')).toBe(true);
  }, 300_000);

  it('a link that has to cross ice cannot be upgraded and stays trail throughout', () => {
    const { state, net } = flatWorld(
      [
        [0.3, 0.5],
        [0.7, 0.5],
      ],
      (fx) => Math.abs(fx - 0.5) < 0.02,
    );
    const link = addTrailLink(state, net, 0, 1);
    expect(link.cells.some((c) => isIce(state, c))).toBe(true);
    for (const tier of ['unpaved-road', 'paved-road'] as const) {
      expect(findUpgradeLine(state, net, link, tier, 1e7, 1e9), tier).toBeNull();
    }
    runCartStep(state, net, new Map([[link.id, 1e7]]), 1e9);
    runPavedStep(state, net, new Map([[link.id, 1e7]]), new Map([[1, 1e15]]), new Map(), 1e9);
    expect(surfacesOn(net, link.cells).every((sf) => sf === 'trail')).toBe(true);
  }, 300_000);

  it.each(['unpaved-road', 'paved-road'] as const)(
    'a short hard stretch is never upgraded alone: at any traffic the %s covers the whole link or none of it',
    (tier) => {
      let builtSome = false;
      let builtNone = false;
      for (const factor of [0.5, 1, 1.5, 2, 4, 8]) {
        // A long flat link with a short alpine stretch in the middle (trail cost x3 there).
        const { state, net } = flatWorld([
          [0.2, 0.5],
          [0.8, 0.5],
        ]);
        const { minLon, maxLon } = state.meta.bounds;
        for (let c = 0; c < state.mesh.cellCount; c++) {
          const fx = (state.mesh.cellLon[c]! - minLon) / (maxLon - minLon);
          if (Math.abs(fx - 0.5) < 0.03) state.cells.biomeId[c] = BIOMES.indexOf('alpine');
        }
        const link = addTrailLink(state, net, 0, 1);
        const W = factor * BUILD_COST_PER_KM[tier];
        const weights = new Map([[link.id, W]]);
        if (tier === 'unpaved-road') runCartStep(state, net, weights, 1e9);
        else runPavedStep(state, net, weights, new Map([[1, 1e15]]), new Map(), 1e9);
        const surfaces = surfacesOn(net, link.cells);
        const atTier = surfaces.filter((sf) => sf === tier).length;
        expect([0, surfaces.length], `W = ${factor} x build cost per km`).toContain(atTier);
        if (atTier > 0) builtSome = true;
        else builtNone = true;
      }
      // Non-vacuous: some traffic builds the link and some does not.
      expect(builtSome).toBe(true);
      expect(builtNone).toBe(true);
    },
    300_000,
  );

  it('one dear stretch inside a link that pays is built through', () => {
    // Pays per km on grass but not in the forest band (build x BUILD_FOREST_FACTOR): midway between.
    const cartMode = MODE_COST_PER_TONNE_KM['unpaved-road'];
    const W = (BUILD_COST_PER_KM['unpaved-road'] * (1 + BUILD_FOREST_FACTOR)) / 2 / (1 - cartMode);
    const { state, net } = flatWorld([
      [0.2, 0.5],
      [0.8, 0.5],
    ]);
    const { minLon, maxLon } = state.meta.bounds;
    const forest = BIOMES.indexOf('temperate-deciduous-forest');
    for (let c = 0; c < state.mesh.cellCount; c++) {
      const fx = (state.mesh.cellLon[c]! - minLon) / (maxLon - minLon);
      if (fx >= 0.48 && fx < 0.52) state.cells.biomeId[c] = forest;
    }
    const link = addTrailLink(state, net, 0, 1);
    expect(link.cells.some((c) => state.cells.biomeId[c] === forest)).toBe(true);
    const step = runCartStep(state, net, new Map([[link.id, W]]), 1e9);
    expect(step.decisions.map((d) => d.reason)).toEqual(['pays']);
    expect(surfacesOn(net, link.cells).every((sf) => sf === 'unpaved-road')).toBe(true);
  }, 300_000);

  it('an isolated good stretch between two worse stretches is not built where the same ground end to end is', () => {
    const cartMode = MODE_COST_PER_TONNE_KM['unpaved-road'];
    // Just above alpine break-even: a cart road pays per km only on alpine ground (trail x3).
    const W = (1.05 * BUILD_COST_PER_KM['unpaved-road']) / (TRAIL_BIOME_FACTOR.alpine - cartMode);
    const banded = (lo: number, hi: number) => {
      const { state, net } = flatWorld([
        [0.2, 0.5],
        [0.8, 0.5],
      ]);
      const { minLon, maxLon } = state.meta.bounds;
      for (let c = 0; c < state.mesh.cellCount; c++) {
        const fx = (state.mesh.cellLon[c]! - minLon) / (maxLon - minLon);
        if (fx >= lo && fx < hi) state.cells.biomeId[c] = BIOMES.indexOf('alpine');
      }
      return { state, net, link: addTrailLink(state, net, 0, 1) };
    };
    const middle = banded(0.48, 0.52);
    runCartStep(middle.state, middle.net, new Map([[middle.link.id, W]]), 1e9);
    expect([...middle.net.surfaceOfEdge.values()].every((sf) => sf === 'trail')).toBe(true);
    const whole = banded(0, 1);
    runCartStep(whole.state, whole.net, new Map([[whole.link.id, W]]), 1e9);
    expect(surfacesOn(whole.net, whole.link.cells).every((sf) => sf === 'unpaved-road')).toBe(true);
  }, 300_000);

  it('charges each newly built edge to the polity holding its destination cell', () => {
    const { state, net, link } = ridgeWorld({ gap: true, splitPolities: true });
    const line = findUpgradeLine(state, net, link, 'paved-road', 500_000, 1e9)!;
    expect(line).not.toBeNull();
    expect(line.builtEdges.length).toBe(line.cells.length - 1);
    const expected = new Map<number, number>();
    for (const [u, v] of line.builtEdges) {
      const polity = state.cells.polityId[v]!;
      expected.set(polity, (expected.get(polity) ?? 0) + buildCost(state, u, v, halfEdgeOf(state, u, v), 'paved-road', 1e9));
    }
    expect([...expected.keys()].sort()).toEqual([1, 2]);
    for (const [polity, cost] of expected) expect(line.candidate.buildCostByPolity.get(polity)).toBeCloseTo(cost, 6);
    expect(line.candidate.buildCostByPolity.size).toBe(2);
  }, 300_000);
});

describe('rework B calibration: steepness is a cost', () => {
  const tri = (x: number): number => 1 - Math.abs((((x % 2) + 2) % 2) - 1);
  /** A two-seat link from x = 0.2 to 0.8 over `elev(fx)`; cart then paved step at weight W, as a pass runs them. */
  function upgradeAt(elev: (fx: number) => number, W: number): { state: WorldState; net: LandNetwork; link: LandLink } {
    const { state, net } = terrainWorld(
      [
        [0.2, 0.5],
        [0.8, 0.5],
      ],
      elev,
    );
    const link = addTrailLink(state, net, 0, 1);
    const weights = new Map([[link.id, W]]);
    runCartStep(state, net, weights, 1e9);
    runPavedStep(state, net, weights, new Map([[1, 1e15]]), new Map(), 1e9);
    return { state, net, link };
  }
  const flat = () => 50;
  /** One narrow ridge 600 m high across the line: one or two steep steps in a gentle link. */
  const oneStep = (fx: number) => (fx >= 0.5 && fx < 0.515 ? 650 : 50);
  /** Ridges and valleys swinging 600 m over the middle half of the line: steep for about half its length. */
  const mountains = (fx: number) => (fx > 0.25 && fx < 0.75 ? 300 + 600 * tri((fx - 0.25) / 0.012) : 50);
  const steepShare = (state: WorldState, cells: readonly number[]): number =>
    cells.slice(1).filter((c, k) => halfEdgeGrade(state, cells[k]!, c, halfEdgeOf(state, cells[k]!, c)) > SWITCHBACK_GRADE['paved-road'])
      .length / (cells.length - 1);

  /** Smallest weight (to 2%) at which the flat link is paved. */
  let flatBreakEven = 0;
  beforeAll(() => {
    let lo = 1_000;
    let hi = 100_000;
    while (hi / lo > 1.02) {
      const mid = Math.sqrt(lo * hi);
      const { net, link } = upgradeAt(flat, mid);
      if (surfacesOn(net, link.cells).every((sf) => sf === 'paved-road')) hi = mid;
      else lo = mid;
    }
    flatBreakEven = hi;
  }, 600_000);

  it('a single steep step inside an otherwise gentle link is paved through at twice the flat break-even traffic', () => {
    const { state, net, link } = upgradeAt(oneStep, 2 * flatBreakEven);
    const share = steepShare(state, link.cells);
    expect(share).toBeGreaterThan(0);
    expect(share).toBeLessThan(0.1);
    expect(surfacesOn(net, link.cells).every((sf) => sf === 'paved-road')).toBe(true);
  }, 300_000);

  it('a link steep for about half its length is not paved at that traffic: it gets a cart road', () => {
    const { state, net, link } = upgradeAt(mountains, 2 * flatBreakEven);
    expect(steepShare(state, link.cells)).toBeGreaterThan(0.35);
    const surfaces = surfacesOn(net, link.cells);
    expect(surfaces).not.toContain('paved-road');
    expect(surfaces.every((sf) => sf === 'unpaved-road')).toBe(true);
  }, 300_000);
});

describe('land-network paved step', () => {
  const W = 1_000_000;

  it('paves edges into unclaimed land and charges them to the end settlements\' polities (rework C)', () => {
    const { state, net } = flatWorld([
      [0.2, 0.5],
      [0.8, 0.5],
    ]);
    // A strip of land no polity holds runs north–south across the whole map between the two; east of
    // it is polity 2, which holds the eastern settlement.
    const { minLon, maxLon } = state.meta.bounds;
    const unclaimed = (c: number): boolean => state.cells.polityId[c] === 0;
    for (let c = 0; c < state.mesh.cellCount; c++) {
      const fx = (state.mesh.cellLon[c]! - minLon) / (maxLon - minLon);
      if (Math.abs(fx - 0.5) < 0.03) state.cells.polityId[c] = 0;
      else if (fx > 0.5) state.cells.polityId[c] = 2;
    }
    state.settlements[1]!.polityId = 2;
    const link = addTrailLink(state, net, 0, 1);
    expect(link.cells.some(unclaimed)).toBe(true);

    const line = findUpgradeLine(state, net, link, 'paved-road', W, 1e9)!;
    expect(line.builtEdges.length).toBe(line.cells.length - 1);
    const expected = new Map<number, number>();
    for (const [u, v] of line.builtEdges) {
      const cost = buildCost(state, u, v, halfEdgeOf(state, u, v), 'paved-road', 1e9);
      const holder = state.cells.polityId[v]!;
      if (holder === 0) {
        expected.set(1, (expected.get(1) ?? 0) + cost / 2);
        expected.set(2, (expected.get(2) ?? 0) + cost / 2);
      } else expected.set(holder, (expected.get(holder) ?? 0) + cost);
    }
    expect([...line.candidate.buildCostByPolity.keys()].sort()).toEqual([1, 2]);
    for (const [polity, cost] of expected) expect(line.candidate.buildCostByPolity.get(polity)!).toBeCloseTo(cost, 6);

    const step = runPavedStep(state, net, new Map([[link.id, W]]), new Map([[1, 1e12], [2, 1e12]]), new Map(), 1e9);
    expect(step.decisions.map((d) => d.reason)).toEqual(['pays']);
    expect(surfacesOn(net, link.cells).every((sf) => sf === 'paved-road')).toBe(true);
  }, 300_000);

  it('unclaimed land on a link between two settlements of one polity is charged to that polity alone', () => {
    const { state, net } = flatWorld([
      [0.2, 0.5],
      [0.8, 0.5],
    ]);
    const { minLon, maxLon } = state.meta.bounds;
    for (let c = 0; c < state.mesh.cellCount; c++) {
      if (Math.abs((state.mesh.cellLon[c]! - minLon) / (maxLon - minLon) - 0.5) < 0.03) state.cells.polityId[c] = 0;
    }
    const link = addTrailLink(state, net, 0, 1);
    const line = findUpgradeLine(state, net, link, 'paved-road', W, 1e9)!;
    let total = 0;
    for (const [u, v] of line.builtEdges) total += buildCost(state, u, v, halfEdgeOf(state, u, v), 'paved-road', 1e9);
    expect([...line.candidate.buildCostByPolity.keys()]).toEqual([1]);
    expect(line.candidate.buildCostByPolity.get(1)!).toBeCloseTo(total, 6);
  }, 300_000);

  it('spends each polity budget once across calls: committed paving is subtracted, never refunded', () => {
    // Two separate links in polity 1, far apart.
    const { state, net } = flatWorld([
      [0.2, 0.25],
      [0.45, 0.25],
      [0.55, 0.75],
      [0.8, 0.75],
    ]);
    addTrailLink(state, net, 0, 1);
    addTrailLink(state, net, 2, 3);
    const [l0, l1] = net.links as [LandLink, LandLink];
    expect(edgeKeysOf(l0.cells).some((k) => edgeKeysOf(l1.cells).includes(k))).toBe(false);
    const cost = (link: LandLink): number =>
      sum(findUpgradeLine(state, net, link, 'paved-road', W, 1e9)!.candidate.buildCostByPolity.values());
    const c0 = cost(l0);
    const c1 = cost(l1);
    const budget = Math.max(c0, c1) * 1.01;
    // Precondition: either link alone fits the budget, both together do not.
    expect(budget).toBeLessThan(c0 + c1);
    const weights = new Map([
      [0, W],
      [1, W],
    ]);
    const budgets = new Map([[1, budget]]);

    const committed = new Map<number, number>();
    const first = runPavedStep(state, net, weights, budgets, committed, 1e9);
    expect(first.decisions.map((d) => d.reason).sort()).toEqual(['no-budget', 'pays']);
    const funded = first.decisions.find((d) => d.built)!;
    const refused = first.decisions.find((d) => !d.built)!;
    expect(committed.get(1)).toBeCloseTo(sum(funded.buildCostByPolity.values()), 6);

    // Same committed map: the refused link still cannot be funded.
    const again = runPavedStep(state, net, weights, budgets, committed, 1e9);
    const retry = again.decisions.find((d) => d.linkId === refused.linkId)!;
    expect(retry.reason).toBe('no-budget');
    expect(again.decisions.some((d) => d.built)).toBe(false);

    // A fresh committed map (nothing spent yet) funds it.
    const later = runPavedStep(state, net, weights, budgets, new Map(), 1e9);
    expect(later.decisions.find((d) => d.linkId === refused.linkId)!.built).toBe(true);
  }, 300_000);

  it('re-searches each candidate against the roads funded before it', () => {
    // Settlement 1 sits between 0 and 2, so link 0–2 reuses the trail of link 0–1.
    const { state, net } = flatWorld([
      [0.2, 0.5],
      [0.45, 0.5],
      [0.7, 0.5],
    ]);
    addTrailLink(state, net, 0, 1);
    addTrailLink(state, net, 0, 2);
    const [short, long] = net.links as [LandLink, LandLink];
    const shared = edgeKeysOf(long.cells).filter((k) => edgeKeysOf(short.cells).includes(k));
    expect(shared.length).toBeGreaterThan(0);

    const committed = new Map<number, number>();
    const result = runPavedStep(state, net, new Map([[0, W], [1, W]]), new Map([[1, 1e12]]), committed, 1e9);
    expect(result.decisions.length).toBe(2);
    expect(result.decisions[0]!.built).toBe(true);
    const second = result.decisions[1]!;
    const firstLook = result.firstLook.find((c) => c.linkId === second.linkId)!;
    // The second candidate's re-search sees the first's paving, so it builds less.
    expect(sum(second.buildCostByPolity.values())).toBeLessThan(sum(firstLook.buildCostByPolity.values()) - 1e-6);
  }, 300_000);
});

describe('paving grows outward from the seats (rework D)', () => {
  const W = 1_000_000;
  /** Three settlements in a row, linked 0–1 and 1–2, with the given tiers. */
  function row(tiers: ReadonlyArray<'capital' | 'provincial' | 'municipal' | 'none'>) {
    const { state, net } = flatWorld([
      [0.15, 0.5],
      [0.45, 0.5],
      [0.75, 0.5],
    ]);
    tiers.forEach((t, i) => (state.settlements[i]!.administrativeTier = t));
    addTrailLink(state, net, 0, 1);
    addTrailLink(state, net, 1, 2);
    return { state, net };
  }

  it('a link between two towns that are not seats and not on a paved road is not paved, however much it carries', () => {
    const { state, net } = row(['none', 'municipal', 'none']);
    const step = runPavedStep(state, net, new Map([[0, W], [1, W]]), new Map([[1, 1e15]]), new Map(), 1e9);
    // Both links would pay: they had first looks, and were never funded.
    expect(step.firstLook.length).toBe(2);
    expect(step.decisions).toEqual([]);
    expect([...net.surfaceOfEdge.values()]).not.toContain('paved-road');
  }, 300_000);

  it('paving chains out from a seat within one pass, whatever the funding order', () => {
    // The far link (1–2) carries more, so it comes first in the funding order, but it touches no seat
    // until the near link (0–1) from the provincial seat is paved.
    const { state, net } = row(['provincial', 'none', 'none']);
    const step = runPavedStep(state, net, new Map([[0, W], [1, 4 * W]]), new Map([[1, 1e15]]), new Map(), 1e9);
    expect(step.decisions.map((d) => [d.linkId, d.built])).toEqual([
      [0, true],
      [1, true],
    ]);
    for (const link of net.links) expect(surfacesOn(net, link.cells).every((sf) => sf === 'paved-road')).toBe(true);
  }, 300_000);
});

describe('no duplicate roads (fix round 1)', () => {
  const W = 1_000_000;
  const pave = (state: WorldState, net: LandNetwork, weights: Map<number, number>) =>
    runPavedStep(state, net, weights, new Map([[1, 1e15]]), new Map(), 1e9);
  const pavedKeys = (net: LandNetwork) => new Set([...net.surfaceOfEdge].filter(([, sf]) => sf === 'paved-road').map(([k]) => k));

  it('rule 1: a link whose ends are already joined by paved road within the detour is not paved; its traffic rides that road', () => {
    // A and C with B a little off the straight line between them: A–B–C is under 75% longer than A–C.
    const { state, net } = flatWorld([
      [0.2, 0.5],
      [0.5, 0.56],
      [0.8, 0.5],
    ]);
    const ab = addTrailLink(state, net, 0, 1);
    const bc = addTrailLink(state, net, 1, 2);
    pave(state, net, new Map([[ab.id, W], [bc.id, W]]));
    expect(surfacesOn(net, ab.cells).every((sf) => sf === 'paved-road')).toBe(true);
    expect(surfacesOn(net, bc.cells).every((sf) => sf === 'paved-road')).toBe(true);
    // A direct trail from A to C that keeps off the road through B.
    const road = new Set([...edgeKeysOf(ab.cells), ...edgeKeysOf(bc.cells)]);
    const direct = findMeshPath(
      state,
      state.settlements[0]!.cellId,
      state.settlements[2]!.cellId,
      net.roadGraph,
      (u, v, i) => (road.has(roadEdgeKey(u, v)) || v === state.settlements[1]!.cellId ? Infinity : halfEdgeMeters(state, i)),
      { minCostPerMeter: 1 },
    )!;
    net.roadGraph.addPath(direct.path);
    for (const k of edgeKeysOf(direct.path)) if (!net.surfaceOfEdge.has(k)) net.surfaceOfEdge.set(k, 'trail');
    const ac: LandLink = { id: net.links.length, fromSettlementId: 0, toSettlementId: 2, cells: direct.path };
    net.links.push(ac);
    // Precondition: the direct link is its own line, not the road through B.
    expect(ac.cells).not.toContain(state.settlements[1]!.cellId);
    expect(endsJoinedByRoad(state, net, ac, 'paved-road')).toBe(true);
    expect(findUpgradeLine(state, net, ac, 'paved-road', 10 * W, 1e9)).toBeNull();
    const before = pavedKeys(net);
    pave(state, net, new Map([[ac.id, 10 * W]]));
    expect(pavedKeys(net)).toEqual(before);
  }, 300_000);

  it('rule 2: a line takes existing road of its tier for a small detour and goes through a town it passes', () => {
    // An existing paved road runs from A to B; C lies just beyond B, a little off the line A–B.
    const { state, net } = flatWorld([
      [0.2, 0.5],
      [0.55, 0.5],
      [0.75, 0.53],
    ]);
    const ab = addTrailLink(state, net, 0, 1);
    pave(state, net, new Map([[ab.id, W]]));
    const roadAB = new Set(edgeKeysOf(ab.cells));
    // A trail from A to C that does not use the road.
    const { mesh } = state;
    const a = state.settlements[0]!.cellId;
    const c = state.settlements[2]!.cellId;
    const trail = findMeshPath(state, a, c, net.roadGraph, (u, v, i) => (roadAB.has(roadEdgeKey(u, v)) ? Infinity : halfEdgeMeters(state, i)), {
      minCostPerMeter: 1,
    })!;
    net.roadGraph.addPath(trail.path);
    for (const k of edgeKeysOf(trail.path)) if (!net.surfaceOfEdge.has(k)) net.surfaceOfEdge.set(k, 'trail');
    const ac: LandLink = { id: net.links.length, fromSettlementId: 0, toSettlementId: 2, cells: trail.path };
    net.links.push(ac);
    expect(mesh.cellCount).toBeGreaterThan(0);
    const line = findUpgradeLine(state, net, ac, 'paved-road', W, 1e9)!;
    expect(line).not.toBeNull();
    const lineKeys = new Set(edgeKeysOf(line.cells));
    // Most of the existing road is reused, and the line goes through B rather than past it.
    const reused = [...roadAB].filter((k) => lineKeys.has(k)).length;
    expect(reused / roadAB.size).toBeGreaterThan(0.8);
    expect(line.cells).toContain(state.settlements[1]!.cellId);
  }, 300_000);

  it('rule 3: trunks are decided first, so a later link sees them and is not duplicated, whatever the link ids', () => {
    const { state, net } = flatWorld([
      [0.2, 0.5],
      [0.5, 0.56],
      [0.8, 0.5],
    ]);
    // The direct link A–C comes first by id and carries less than the two links through B.
    const ac = addTrailLink(state, net, 0, 2);
    const ab = addTrailLink(state, net, 0, 1);
    const bc = addTrailLink(state, net, 1, 2);
    const step = pave(state, net, new Map([[ac.id, W], [ab.id, 3 * W], [bc.id, 3 * W]]));
    expect(step.decisions.filter((d) => d.built).map((d) => d.linkId).sort()).toEqual([ab.id, bc.id].sort());
    expect(surfacesOn(net, ab.cells).every((sf) => sf === 'paved-road')).toBe(true);
    expect(surfacesOn(net, bc.cells).every((sf) => sf === 'paved-road')).toBe(true);
    // Nothing paved apart from the trunk through B.
    const trunk = new Set([...edgeKeysOf(ab.cells), ...edgeKeysOf(bc.cells)]);
    for (const k of pavedKeys(net)) expect(trunk.has(k), k).toBe(true);
  }, 300_000);
});

describe('post roads between bordering capitals (rework E)', () => {
  /** Two capitals of polities 1 (west) and 2 (east) that share a border, joined by one trail link carrying nothing. */
  function capitals(ice = false) {
    const { state, net } = flatWorld(
      [
        [0.3, 0.5],
        [0.7, 0.5],
      ],
      ice ? (fx) => Math.abs(fx - 0.6) < 0.02 : undefined,
    );
    const { minLon, maxLon } = state.meta.bounds;
    for (let c = 0; c < state.mesh.cellCount; c++) {
      if ((state.mesh.cellLon[c]! - minLon) / (maxLon - minLon) > 0.5) state.cells.polityId[c] = 2;
    }
    state.settlements[0]!.administrativeTier = 'capital';
    state.settlements[1]!.administrativeTier = 'capital';
    state.settlements[1]!.polityId = 2;
    const link = addTrailLink(state, net, 0, 1);
    return { state, net, link };
  }

  it('joins two bordering capitals by cart road even when no traffic would pay for it', () => {
    const { state, net, link } = capitals();
    // Precondition: on its traffic (none) the link is never upgraded.
    expect(runCartStep(state, net, new Map([[link.id, 0]]), 1e9).decisions).toEqual([]);
    const pairs = buildPostRoads(state, net, [], new Map(), 1e9);
    expect(pairs).toEqual([{ capitals: [0, 1], status: 'built', builtLinkIds: [link.id], blockedLinkIds: [] }]);
    expect(surfacesOn(net, link.cells).every((sf) => sf === 'unpaved-road')).toBe(true);
    // Run again: already joined, nothing more is built.
    expect(buildPostRoads(state, net, [], new Map(), 1e9)[0]!.status).toBe('road');
  }, 300_000);

  it('leaves a link no cart road can be built on as trail and records the pair as blocked', () => {
    const { state, net, link } = capitals(true);
    expect(link.cells.some((c) => isIce(state, c))).toBe(true);
    const pairs = buildPostRoads(state, net, [], new Map(), 1e9);
    expect(pairs).toEqual([{ capitals: [0, 1], status: 'blocked', builtLinkIds: [], blockedLinkIds: [link.id] }]);
    expect(surfacesOn(net, link.cells).every((sf) => sf === 'trail')).toBe(true);
  }, 300_000);

  it('builds nothing between two capitals that are ports on one lane network', () => {
    const { state, net, link } = capitals();
    const lanes: WaterLane[] = [{ fromSettlementId: 0, toSettlementId: 1, lengthKm: 100, mode: 'sea' }];
    expect(buildPostRoads(state, net, lanes, new Map(), 1e9)[0]!.status).toBe('water');
    expect(surfacesOn(net, link.cells).every((sf) => sf === 'trail')).toBe(true);
  }, 300_000);
});

/**
 * Checks every built decision against an independent recomputation from terrain and the final
 * network: its recorded build cost equals the sum of `buildCost` over the edges it built, charged per
 * polity to the cell each edge enters (to the end settlements' polities on unclaimed land); every
 * built edge is at that tier or better in the final network unless no link that needs it uses it any
 * more; and the recorded benefit covers the recomputed cost.
 */
function expectBuiltDecisionsAccountFor(state: WorldState, r: RoadEconomyResult): number {
  const threshold = riverThresholdFor(state);
  const built = r.decisions.filter((d) => d.built);
  const linkById = new Map(r.net.links.map((l) => [l.id, l]));
  const polityOf = new Map(state.settlements.map((s) => [s.id, s.polityId]));
  for (const d of built) {
    const link = linkById.get(d.linkId)!;
    const ends = [...new Set([polityOf.get(link.fromSettlementId)!, polityOf.get(link.toSettlementId)!].filter((p) => p !== 0))];
    const byPolity = new Map<number, number>();
    for (const [u, v] of d.builtEdges ?? []) {
      const cost = buildCost(state, u, v, halfEdgeOf(state, u, v), d.tier, threshold);
      expect(Number.isFinite(cost), `link ${d.linkId} edge ${u}:${v}`).toBe(true);
      const holder = state.cells.polityId[v]!;
      const payers = holder !== 0 ? [holder] : ends.length > 0 ? ends : [0];
      for (const p of payers) byPolity.set(p, (byPolity.get(p) ?? 0) + cost / payers.length);
      // Built road stays unless every link that needed it has moved off it (fix round 1).
      const final = r.net.surfaceOfEdge.get(roadEdgeKey(u, v));
      if (SURFACE_RANK[final ?? 'trail'] < SURFACE_RANK[d.tier]) {
        const neededBy = r.net.links.filter((l) => {
          const keys = l.cells.slice(1).map((c, k) => roadEdgeKey(l.cells[k]!, c));
          return keys.includes(roadEdgeKey(u, v)) && keys.every((key) => SURFACE_RANK[r.net.surfaceOfEdge.get(key) ?? 'trail'] >= SURFACE_RANK[d.tier]);
        });
        expect(neededBy.map((l) => l.id), `link ${d.linkId} edge ${u}:${v}`).toEqual([]);
      }
    }
    expect([...d.buildCostByPolity.keys()].sort()).toEqual([...byPolity.keys()].sort());
    for (const [polity, cost] of byPolity) {
      expect(d.buildCostByPolity.get(polity)!, `link ${d.linkId} polity ${polity}`).toBeCloseTo(cost, 6);
    }
    const recomputed = sum(byPolity.values());
    expect(d.statusQuoCost - d.newTravelCost, `link ${d.linkId}`).toBeGreaterThanOrEqual(recomputed * (1 - 1e-9) - 1e-6);
  }
  return built.length;
}

describe('land-network road economy', () => {
  it('every built decision is paid for: recorded costs match the terrain and benefit covers them (seed 2026)', () => {
    const { state, result: r } = economyRun(2026);
    expect(expectBuiltDecisionsAccountFor(state, r)).toBeGreaterThan(0);
  }, 600_000);

  it('builds both cart and paved roads on a world rich enough to pave', () => {
    const { state, result: r } = economyRun(1, 'pangea');
    const built = r.decisions.filter((d) => d.built);
    expect(built.some((d) => d.tier === 'unpaved-road')).toBe(true);
    expect(built.some((d) => d.tier === 'paved-road')).toBe(true);
    expectBuiltDecisionsAccountFor(state, r);
    expect([...r.net.surfaceOfEdge.values()]).toContain('paved-road');
  }, 600_000);

  it.each(ECONOMY_WORLDS)('no cart or paved edge is on ice or over its absolute grade limit (seed %i %s)', (seed, template) => {
    const { state, result: r } = economyRun(seed, template);
    const ice = BIOMES.indexOf('ice');
    let roads = 0;
    for (const [key, surface] of r.net.surfaceOfEdge) {
      if (surface === 'trail' || r.net.pinnedEdges.has(key)) continue;
      roads++;
      const [u, v] = key.split(':').map(Number) as [number, number];
      expect(state.cells.biomeId[u] === ice || state.cells.biomeId[v] === ice, key).toBe(false);
      expect(halfEdgeGrade(state, u, v, halfEdgeOf(state, u, v)), key).toBeLessThanOrEqual(MAX_GRADE[surface]);
      expect(halfEdgeGrade(state, v, u, halfEdgeOf(state, v, u)), key).toBeLessThanOrEqual(MAX_GRADE[surface]);
    }
    expect(roads).toBeGreaterThan(0);
  }, 600_000);

  it.each(ECONOMY_WORLDS)('states pave only from FIRST_PAVING_PASS on, on established traffic (seed %i %s)', (seed, template) => {
    const { result: r, snapshots } = economyRun(seed, template);
    expect(FIRST_PAVING_PASS).toBeGreaterThanOrEqual(1);
    for (let p = 0; p < FIRST_PAVING_PASS; p++) {
      expect([...snapshots[p]!.values()].filter((sf) => sf === 'paved-road').length, `pass ${p}`).toBe(0);
    }
    expect([...r.net.surfaceOfEdge.values()]).toContain('paved-road');
  }, 600_000);

  it.each(ECONOMY_WORLDS)('road is kept only where a link needs it: each edge carries the best lowest surface of the links using it (seed %i %s)', (seed, template) => {
    const { result: r, snapshots } = economyRun(seed, template);
    expect(snapshots.length).toBe(ECONOMY_PASSES);
    const need = new Map<string, number>();
    for (const link of r.net.links) {
      const keys = link.cells.slice(1).map((c, k) => roadEdgeKey(link.cells[k]!, c));
      const lowest = Math.min(...keys.map((key) => SURFACE_RANK[r.net.surfaceOfEdge.get(key) ?? 'trail']));
      for (const key of keys) need.set(key, Math.max(need.get(key) ?? 0, lowest));
    }
    let roads = 0;
    for (const [key, surface] of r.net.surfaceOfEdge) {
      if (r.net.pinnedEdges.has(key)) continue;
      if (surface !== 'trail') roads++;
      expect(SURFACE_RANK[surface], key).toBe(need.get(key) ?? 0);
    }
    expect(roads).toBeGreaterThan(0);
  }, 600_000);

  it.each(ECONOMY_WORLDS)('every link still joins its settlements over the road graph (seed %i %s)', (seed, template) => {
    const { state, result: r } = economyRun(seed, template);
    const byId = new Map(state.settlements.map((s) => [s.id, s]));
    for (const link of r.net.links) {
      expect(link.cells[0]).toBe(byId.get(link.fromSettlementId)!.cellId);
      expect(link.cells.at(-1)).toBe(byId.get(link.toSettlementId)!.cellId);
      for (let k = 0; k < link.cells.length - 1; k++) {
        const key = roadEdgeKey(link.cells[k]!, link.cells[k + 1]!);
        expect(r.net.roadGraph.edges.has(key), key).toBe(true);
        expect(r.edgeTraffic.has(key), key).toBe(true);
      }
    }
  }, 600_000);

  it('returns population, prosperity, goods and throughput for every settlement without touching state', () => {
    const { state, result: r, stateHashBefore, stateHashAfter } = economyRun(2026);
    expect(stateHashAfter).toBe(stateHashBefore);
    for (const s of state.settlements) {
      expect(r.population.get(s.id), `population ${s.id}`).toBeGreaterThan(0);
      const p = r.prosperity.get(s.id)!;
      expect(p).toBeGreaterThanOrEqual(0.18);
      expect(p).toBeLessThanOrEqual(0.98);
      expect(r.goods.has(s.id)).toBe(true);
    }
    expect([...r.throughput.values()].some((t) => t > 0)).toBe(true);
    expect(r.laneTraffic.size).toBeGreaterThan(0);
    for (const key of r.laneTraffic.keys()) {
      const [mode, ids] = key.split(':') as [string, string];
      const [lo, hi] = ids.split('-').map(Number) as [number, number];
      expect(['river', 'sea']).toContain(mode);
      expect(lo).toBeLessThanOrEqual(hi);
    }
  }, 600_000);

  it('lays no new trail onto ice or summit cells the trail web did not already cross', () => {
    const state = generateWorld({ worldSeed: 2026, climateBand: 'subarctic', temperatureOffsetC: -5 });
    const threshold = riverThresholdFor(state);
    const net = buildTrailWeb(state, threshold);
    const touches = (key: string): boolean => {
      const [u, v] = key.split(':').map(Number) as [number, number];
      return isIceOrSummit(state, u) || isIceOrSummit(state, v);
    };
    const before = new Set(net.surfaceOfEdge.keys());
    // Precondition: the trail web itself meets ice or summits on this world.
    expect([...before].some(touches)).toBe(true);
    const r = runRoadEconomy(state, net, waterLanesOf(state), threshold);
    expect(r.decisions.some((d) => d.built)).toBe(true);
    for (const [key, surface] of r.net.surfaceOfEdge) {
      if (surface === 'trail' && touches(key)) expect(before.has(key), key).toBe(true);
    }
  }, 600_000);

  it('is deterministic', () => {
    const first = economyRun(2026).result;
    const second = runEconomy(2026, 'continents').result;
    expect(second.decisions).toEqual(first.decisions);
    expect([...second.net.surfaceOfEdge.entries()]).toEqual([...first.net.surfaceOfEdge.entries()]);
    expect(second.net.links).toEqual(first.net.links);
    expect([...second.population.entries()]).toEqual([...first.population.entries()]);
  }, 600_000);
});

// ---------------------------------------------------------------------------
// Whole-world land routes (Task 7)
// ---------------------------------------------------------------------------

/** land-routes.ts is imported lazily so the rest of this file runs while it does not exist. */
const landRoutes = () => import('../src/land-routes.js');

const ROUTE_WORLDS: ReadonlyArray<[number, 'continents' | 'archipelago' | 'shattered']> = [
  [2026, 'continents'],
  [7, 'archipelago'],
  [215935, 'shattered'],
];
const routeWorlds = new Map<string, WorldState>();
function routeWorld(seed: number, template: 'continents' | 'archipelago' | 'shattered'): WorldState {
  const key = `${seed}:${template}`;
  let w = routeWorlds.get(key);
  if (!w) {
    w = generateWorld({ worldSeed: seed, template });
    routeWorlds.set(key, w);
  }
  return w;
}

const pairKey = (a: number, b: number): string => `${Math.min(a, b)}-${Math.max(a, b)}`;

describe('land-network emitted land routes', () => {
  it.each(ROUTE_WORLDS)('all settlements on a multi-settlement landmass are connected by land routes (seed %i %s)', (seed, template) => {
    const w = routeWorld(seed, template);
    const parent = new Map<number, number>();
    const find = (c: number): number => {
      let r = c;
      while ((parent.get(r) ?? r) !== r) r = parent.get(r)!;
      return r;
    };
    const union = (a: number, b: number): void => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
    };
    for (const r of w.routes) {
      if (r.medium !== 'land') continue;
      for (let k = 0; k < r.cellPath.length - 1; k++) union(r.cellPath[k]!, r.cellPath[k + 1]!);
    }
    let multi = 0;
    for (const group of settlementsByLandmass(w)) {
      if (new Set(group.map((s) => s.cellId)).size < 2) continue;
      multi++;
      const root = find(group[0]!.cellId);
      for (const s of group) expect(find(s.cellId), `settlement ${s.id}`).toBe(root);
    }
    expect(multi).toBeGreaterThan(0);
  }, 600_000);

  it.each(ROUTE_WORLDS)('land routes stay on dry land and have a non-null surface (seed %i %s)', (seed, template) => {
    const w = routeWorld(seed, template);
    const land = w.routes.filter((r) => r.medium === 'land');
    expect(land.length).toBeGreaterThan(0);
    for (const r of land) {
      expect(r.surface, `route ${r.id}`).not.toBeNull();
      expect(r.cellPath.length, `route ${r.id}`).toBeGreaterThanOrEqual(2);
      for (const c of r.cellPath) expect(isDryLandCell(w, c), `route ${r.id} cell ${c}`).toBe(true);
    }
  }, 600_000);

  it('several routes may share a settlement pair, and their cell paths chain end to end', () => {
    let sharedPairs = 0;
    let chainedPairs = 0;
    for (const [seed, template] of ROUTE_WORLDS) {
      const w = routeWorld(seed, template);
      const byId = new Map(w.settlements.map((s) => [s.id, s]));
      const settlementCells = new Set(w.settlements.map((s) => s.cellId));
      const land = w.routes.filter((r) => r.medium === 'land');

      // No route ends in mid-air: every end is a settlement or lies on another land route.
      const routesThrough = new Map<number, number>();
      for (const r of land) {
        for (const c of new Set(r.cellPath)) routesThrough.set(c, (routesThrough.get(c) ?? 0) + 1);
      }
      for (const r of land) {
        for (const c of [r.cellPath[0]!, r.cellPath.at(-1)!]) {
          if (settlementCells.has(c)) continue;
          expect(routesThrough.get(c)!, `route ${r.id} end ${c}`).toBeGreaterThanOrEqual(2);
        }
      }

      const groups = new Map<string, typeof land>();
      for (const r of land) {
        const key = pairKey(r.fromSettlementId, r.toSettlementId);
        groups.set(key, [...(groups.get(key) ?? []), r]);
      }
      for (const group of groups.values()) {
        if (group.length < 2) continue;
        sharedPairs++;
        // Walk from one settlement's cell, taking the route that starts where the last one ended.
        const from = byId.get(group[0]!.fromSettlementId)!.cellId;
        const to = byId.get(group[0]!.toSettlementId)!.cellId;
        const left = [...group];
        const surfaces: Array<string | null> = [];
        let at = from;
        while (left.length > 0) {
          const i = left.findIndex((r) => r.cellPath[0] === at || r.cellPath.at(-1) === at);
          if (i < 0) break;
          const r = left.splice(i, 1)[0]!;
          at = r.cellPath[0] === at ? r.cellPath.at(-1)! : r.cellPath[0]!;
          surfaces.push(r.surface);
        }
        if (left.length === 0 && at === to) {
          chainedPairs++;
          for (let k = 1; k < surfaces.length; k++) expect(surfaces[k]).not.toBe(surfaces[k - 1]);
        }
      }
    }
    expect(sharedPairs).toBeGreaterThan(0);
    expect(chainedPairs).toBeGreaterThan(0);
  }, 600_000);

  it.each(ROUTE_WORLDS)('route traffic is finite and within 0..1 (seed %i %s)', (seed, template) => {
    const w = routeWorld(seed, template);
    for (const r of w.routes) {
      for (const v of Object.values(r.traffic)) {
        expect(Number.isFinite(v), `route ${r.id}`).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
  }, 600_000);

  it('a whole world in which no pair trades generates with every traffic value finite and zero, not NaN', async () => {
    // Every settlement pinned at population 0: no market, neighbour, state or goods pair has tonnage.
    const w = generateWorld({ worldSeed: 2026, template: 'continents', settlementCount: 40 });
    for (const s of w.settlements) {
      s.pinned = true;
      s.population = 0;
    }
    const { generateRoutesAndEconomies } = await import('../src/settlement-ontology.js');
    generateRoutesAndEconomies(w);
    const { getRoadEconomy } = await landRoutes();
    const economy = getRoadEconomy(w)!;
    for (const t of [...economy.edgeTraffic.values(), ...economy.laneTraffic.values()]) {
      expect(t).toEqual({ market: 0, goods: 0, state: 0 });
    }
    for (const v of economy.throughput.values()) expect(v).toBe(0);
    const surface = w.routes.filter((r) => r.medium === 'land' || r.medium === 'sea' || r.medium === 'river');
    // Precondition: the world still has land and water routes to carry nothing.
    expect(surface.some((r) => r.medium === 'land')).toBe(true);
    expect(surface.some((r) => r.medium !== 'land')).toBe(true);
    for (const r of w.routes) {
      for (const v of Object.values(r.traffic)) expect(Number.isFinite(v), `route ${r.id}`).toBe(true);
    }
    for (const r of surface) {
      expect(r.traffic.trade, `route ${r.id}`).toBe(0);
      expect(r.traffic.administrative, `route ${r.id}`).toBe(0);
    }
    // No traffic, so nothing was upgraded.
    expect(w.routes.filter((r) => r.medium === 'land' && !r.pinned).every((r) => r.surface === 'trail')).toBe(true);
    for (const s of w.settlements) {
      expect(Number.isFinite(s.economy.prosperity), `settlement ${s.id}`).toBe(true);
      for (const v of Object.values(s.economy.sectors)) expect(Number.isFinite(v), `settlement ${s.id}`).toBe(true);
    }
  }, 600_000);

  it('a world with no trade yields zero traffic, not NaN', async () => {
    const { scaleTraffic } = await landRoutes();
    expect(scaleTraffic(0, 0)).toBe(0);
    expect(scaleTraffic(5, 0)).toBe(0);
    expect(scaleTraffic(0, 10)).toBe(0);
    expect(scaleTraffic(10, 10)).toBe(1);
    expect(scaleTraffic(20, 10)).toBe(1);
    expect(scaleTraffic(3, 10)).toBeCloseTo(Math.log1p(3) / Math.log1p(10), 12);
  });

  it('land and water trade and administrative traffic are log-scaled tonnage against the busiest route of either kind (seed 2026)', async () => {
    const { getRoadEconomy, scaleTraffic } = await landRoutes();
    const w = routeWorld(2026, 'continents');
    const economy = getRoadEconomy(w)!;
    expect(economy).toBeDefined();
    const dist = getRouteSpatialCache(w).halfEdgeDistMeters;
    const land = w.routes.filter((r) => r.medium === 'land' && !r.pinned);
    const tonnage = land.map((r) => {
      let m = 0;
      let market = 0;
      let goods = 0;
      let state = 0;
      for (let k = 0; k < r.cellPath.length - 1; k++) {
        const len = dist[halfEdgeOf(w, r.cellPath[k]!, r.cellPath[k + 1]!)]!;
        const t = economy.edgeTraffic.get(roadEdgeKey(r.cellPath[k]!, r.cellPath[k + 1]!)) ?? { market: 0, goods: 0, state: 0 };
        m += len;
        market += t.market * len;
        goods += t.goods * len;
        state += t.state * len;
      }
      return { market: market / m, goods: goods / m, state: state / m };
    });
    // One scale for the world: the busiest route of either kind, land piece or water lane, by total tonnage.
    const laneTotals = [...economy.laneTraffic.values()].map((t) => t.market + t.goods + t.state);
    const max = Math.max(...tonnage.map((t) => t.market + t.goods + t.state), ...laneTotals);
    expect(max).toBeGreaterThan(0);
    land.forEach((r, i) => {
      const t = tonnage[i]!;
      expect(r.traffic.trade, `route ${r.id}`).toBeCloseTo(scaleTraffic(t.market + t.goods, max), 9);
      expect(r.traffic.administrative, `route ${r.id}`).toBeCloseTo(scaleTraffic(t.state, max), 9);
    });
    expect(new Set(land.map((r) => r.traffic.trade)).size).toBeGreaterThan(3);
    // Sea and river lanes: trade from market + goods, administrative from state, on the same scale.
    const water = w.routes.filter((r) => (r.medium === 'sea' || r.medium === 'river') && !r.pinned);
    expect(water.length).toBeGreaterThan(0);
    for (const r of water) {
      const key = `${r.medium}:${Math.min(r.fromSettlementId, r.toSettlementId)}-${Math.max(r.fromSettlementId, r.toSettlementId)}`;
      const t = economy.laneTraffic.get(key) ?? { market: 0, goods: 0, state: 0 };
      expect(r.traffic.trade, `lane ${r.id}`).toBeCloseTo(scaleTraffic(t.market + t.goods, max), 9);
      expect(r.traffic.administrative, `lane ${r.id}`).toBeCloseTo(scaleTraffic(t.state, max), 9);
    }
    expect(water.some((r) => r.traffic.administrative > 0)).toBe(true);
  }, 600_000);

  it('a pinned paved route and a pinned trail keep their exact cellPath and surface', async () => {
    const w = generateWorld({ worldSeed: 2026, template: 'continents' });
    const road = w.routes.find((r) => r.medium === 'land' && (r.surface === 'paved-road' || r.surface === 'unpaved-road'))!;
    const trail = w.routes.find((r) => r.medium === 'land' && r.surface === 'trail')!;
    expect(road).toBeDefined();
    expect(trail).toBeDefined();
    road.pinned = true;
    trail.pinned = true;
    const before = [road, trail].map((r) => ({
      id: r.id,
      surface: r.surface,
      cellPath: Array.from(r.cellPath),
      coordinates: Array.from(r.coordinates),
    }));
    const { generateRoutesAndEconomies } = await import('../src/settlement-ontology.js');
    generateRoutesAndEconomies(w);
    const pinnedEdges = new Set<string>();
    for (const b of before) {
      const after = w.routes.find((r) => r.id === b.id)!;
      expect(after, `route ${b.id}`).toBeDefined();
      expect(after.pinned).toBe(true);
      expect(after.surface).toBe(b.surface);
      expect(Array.from(after.cellPath)).toEqual(b.cellPath);
      expect(Array.from(after.coordinates)).toEqual(b.coordinates);
      for (let k = 0; k < b.cellPath.length - 1; k++) pinnedEdges.add(roadEdgeKey(b.cellPath[k]!, b.cellPath[k + 1]!));
    }
    // Pinned edges are not emitted a second time by a generated route.
    for (const r of w.routes) {
      if (r.medium !== 'land' || r.pinned) continue;
      for (let k = 0; k < r.cellPath.length - 1; k++) {
        expect(pinnedEdges.has(roadEdgeKey(r.cellPath[k]!, r.cellPath[k + 1]!)), `route ${r.id}`).toBe(false);
      }
    }
  }, 600_000);

  it('a two-settlement world generates', () => {
    const w = generateWorld({ worldSeed: 3, polityCount: 1, settlementCount: 2 });
    expect(w.settlements.length).toBeLessThanOrEqual(2);
    for (const r of w.routes) expect(r.lengthMeters).toBeGreaterThanOrEqual(0);
  }, 600_000);

  it('surface and traffic are identical across two runs', () => {
    const first = routeWorld(7, 'archipelago');
    const second = generateWorld({ worldSeed: 7, template: 'archipelago' });
    const view = (w: WorldState) =>
      w.routes.map((r) => ({
        id: r.id,
        medium: r.medium,
        surface: r.surface,
        from: r.fromSettlementId,
        to: r.toSettlementId,
        cellPath: Array.from(r.cellPath),
        coordinates: Array.from(r.coordinates),
        traffic: r.traffic,
      }));
    expect(view(second)).toEqual(view(first));
    const economy = (w: WorldState) =>
      w.settlements.map((s) => ({ id: s.id, population: s.population, economy: s.economy }));
    expect(economy(second)).toEqual(economy(first));
  }, 600_000);

  it.each(ROUTE_WORLDS)('no land route runs from a settlement to itself (seed %i %s)', (seed, template) => {
    const w = routeWorld(seed, template);
    const land = w.routes.filter((r) => r.medium === 'land');
    expect(land.length).toBeGreaterThan(0);
    for (const r of land) expect(r.fromSettlementId, `route ${r.id}`).not.toBe(r.toSettlementId);
  }, 600_000);

  it.each(ROUTE_WORLDS)('every network edge, abandoned trail included, is on exactly one land route (seed %i %s)', async (seed, template) => {
    const { getRoadEconomy } = await landRoutes();
    const w = routeWorld(seed, template);
    const { net } = getRoadEconomy(w)!;
    const onLink = new Set(linkEdgeKeys(net));
    const count = new Map<string, number>();
    for (const r of w.routes) {
      if (r.medium !== 'land') continue;
      for (let k = 0; k < r.cellPath.length - 1; k++) {
        const key = roadEdgeKey(r.cellPath[k]!, r.cellPath[k + 1]!);
        count.set(key, (count.get(key) ?? 0) + 1);
      }
    }
    for (const key of net.roadGraph.edges) expect(count.get(key), key).toBe(1);
    for (const key of count.keys()) expect(net.roadGraph.edges.has(key), key).toBe(true);
    if (seed === 2026) expect([...net.roadGraph.edges].some((key) => !onLink.has(key))).toBe(true);
  }, 600_000);

  it('roadComponents joins settlements over unpaved and paved routes only, labelled by the smallest settlement id', async () => {
    const { roadComponents } = await landRoutes();
    const w = routeWorld(2026, 'continents');
    const comps = roadComponents(w);
    const roadCells = new Set<number>();
    for (const r of w.routes) {
      if (r.medium !== 'land' || (r.surface !== 'unpaved-road' && r.surface !== 'paved-road')) continue;
      for (const c of r.cellPath) roadCells.add(c);
      const a = w.settlements.find((s) => s.cellId === r.cellPath[0]);
      const b = w.settlements.find((s) => s.cellId === r.cellPath.at(-1));
      if (a && b) expect(comps.get(a.id)).toBe(comps.get(b.id));
    }
    expect(comps.size).toBeGreaterThan(0);
    for (const s of w.settlements) expect(comps.has(s.id), `settlement ${s.id}`).toBe(roadCells.has(s.cellId));
    for (const [id, comp] of comps) {
      expect(comp).toBeLessThanOrEqual(id);
      expect(comps.get(comp)).toBe(comp);
    }
  }, 600_000);

  it('writes production, demand, surplusDeficit and tradeThroughput onto every unpinned settlement (seed 2026)', async () => {
    const { getRoadEconomy } = await landRoutes();
    const w = routeWorld(2026, 'continents');
    const economy = getRoadEconomy(w)!;
    for (const s of w.settlements) {
      const goods = economy.goods.get(s.id)!;
      expect(s.economy.production).toEqual(goods.production);
      expect(s.economy.demand).toEqual(goods.demand);
      expect(s.economy.surplusDeficit).toEqual(goods.surplusDeficit);
      expect(s.economy.tradeThroughput).toBe(economy.throughput.get(s.id) ?? 0);
    }
  }, 600_000);
});

// ---------------------------------------------------------------------------
// Calibration targets (design §8, final fix pass) on six independent worlds
// ---------------------------------------------------------------------------

describe('calibration targets on six independent worlds', () => {
  const WORLDS = CALIBRATION_WORLDS;
  interface WorldStats {
    km: Record<RoadSurface, number>;
    /** Share of trail-web links whose final line is more than half cart road or better, by length. */
    roadLinkShare: number;
    coastalPavedShare: number;
    linkTrafficShare: number;
    railCapitals: number;
    lowlandCapitals: number;
    lowlandCapitalsPaved: number;
    /** Capitals with a cart-buildable edge out of their cell that are on no cart-or-better road. */
    capitalsOffRoadDespiteTerrain: number[];
    prosperity: Record<'capital' | 'town' | 'none', number>;
    skyports: number;
    populationOutOfRange: string[];
    unpinned: number;
    settlements: number;
    townsWithMarket: number;
    towns: number;
    institutionCount: Record<'warehouse' | 'customs-house' | 'manufactory' | 'guildhall', number>;
    gateways: number;
    gatewaysWithCustoms: number;
    largeTownShare: Record<'manufactory' | 'guildhall', number>;
    /** Rework checks: lists of offenders, each expected empty. */
    pavedEndsLoose: string[];
    /** Routes whose ends stay joined, within 25% of the route's length, by other road of its class. */
    redundantPaved: string[];
    redundantCartOrBetter: string[];
    /** Paved link lines that pass next to a settlement on paved road without entering it. */
    pavedSkirting: string[];
    /** Small loops: a road route and the other road of its class between its ends, together shorter than the loop perimeter, with no settlement inside. */
    smallPavedLoops: string[];
    smallCartOrBetterLoops: string[];
    pavedComponentsWithoutSeat: string[];
    linkSurfaceChangesOffJunction: string[];
    roadEdgesOverLimitOrOnIce: string[];
    capitalPairsUnjoined: string[];
  }
  const stats = new Map<string, WorldStats>();
  const median = (xs: number[]): number => {
    const b = [...xs].sort((x, y) => x - y);
    const m = b.length >> 1;
    return b.length % 2 ? b[m]! : (b[m - 1]! + b[m]!) / 2;
  };

  beforeAll(async () => {
    const { getRoadEconomy } = await landRoutes();
    for (const [name, build] of Object.entries(WORLDS)) {
      const state = build();
      const { mesh, cells } = state;
      const threshold = riverThresholdFor(state);
      const dist = getRouteSpatialCache(state).halfEdgeDistMeters;
      const isOcean = (c: number) => cells.waterbodyId[c] === 0 && cells.elevationMeters[c]! < 0;
      const coastal = (c: number) => {
        for (let i = mesh.cellNeighborOffsets[c]!; i < mesh.cellNeighborOffsets[c + 1]!; i++) {
          if (isOcean(mesh.cellNeighborIds[i]!)) return true;
        }
        return false;
      };
      const km: Record<RoadSurface, number> = { trail: 0, 'unpaved-road': 0, 'paved-road': 0 };
      let coastalPavedKm = 0;
      const pavedPolities = new Set<number>();
      const pavedRoutes = state.routes.filter((r) => r.medium === 'land' && r.surface === 'paved-road');
      for (const r of state.routes) {
        if (r.medium !== 'land') continue;
        const len = (r.lengthMeters ?? 0) / 1000;
        km[r.surface ?? 'trail'] += len;
        if (r.surface !== 'paved-road') continue;
        let co = 0;
        for (const c of r.cellPath) {
          if (coastal(c)) co++;
          pavedPolities.add(cells.polityId[c]!);
        }
        if (co / r.cellPath.length > 0.5) coastalPavedKm += len;
      }
      // Paved components (union-find over paved route cells).
      const parent = new Map<number, number>();
      const find = (x: number): number => {
        while (parent.get(x) !== x) x = parent.get(x)!;
        return x;
      };
      for (const r of pavedRoutes) {
        for (const c of r.cellPath) if (!parent.has(c)) parent.set(c, c);
        for (let k = 0; k < r.cellPath.length - 1; k++) parent.set(find(r.cellPath[k]!), find(r.cellPath[k + 1]!));
      }
      const econ = getRoadEconomy(state)!;
      // Trail-web links that carry traffic along their whole length, and links mostly cart or better.
      let carried = 0;
      let roadLinks = 0;
      for (const link of econ.net.links) {
        let all = true;
        let len = 0;
        let roadLen = 0;
        for (let k = 0; k < link.cells.length - 1; k++) {
          const key = roadEdgeKey(link.cells[k]!, link.cells[k + 1]!);
          const t = econ.edgeTraffic.get(key);
          if (!t || !(t.market + t.goods + t.state > 0)) all = false;
          const l = dist[halfEdgeOf(state, link.cells[k]!, link.cells[k + 1]!)]!;
          len += l;
          if ((econ.net.surfaceOfEdge.get(key) ?? 'trail') !== 'trail') roadLen += l;
        }
        if (all) carried++;
        if (roadLen > 0.5 * len) roadLinks++;
      }
      // Capitals in the largest rail network, in a mature railway age: how much rail a world has is
      // capped against its paved road by `railMaturity`, and at the default (mid) maturity a
      // polity's allowance is about one line between two capitals.
      const mature = structuredClone(state);
      mature.meta.params.transportTech.railMaturity = 1;
      rebuildTransportNetworks(mature, 'rail');
      const railParent = new Map<number, number>();
      const rf = (x: number): number => {
        while (railParent.get(x) !== x) x = railParent.get(x)!;
        return x;
      };
      for (const r of mature.routes) {
        if (r.medium !== 'rail') continue;
        for (const id of [r.fromSettlementId, r.toSettlementId]) if (!railParent.has(id)) railParent.set(id, id);
        railParent.set(rf(r.fromSettlementId), rf(r.toSettlementId));
      }
      const capitals = state.settlements.filter((s) => s.administrativeTier === 'capital');
      const capsByNet = new Map<number, number>();
      for (const c of capitals) if (railParent.has(c.id)) capsByNet.set(rf(c.id), (capsByNet.get(rf(c.id)) ?? 0) + 1);
      const lowland = capitals.filter((c) => cells.elevationMeters[c.cellId]! <= 500);
      // Capitals that terrain allows a cart road out of, but that are on none.
      const capitalsOffRoadDespiteTerrain = capitals
        .filter((c) => {
          let buildable = false;
          let best = -1;
          for (let i = mesh.cellNeighborOffsets[c.cellId]!; i < mesh.cellNeighborOffsets[c.cellId + 1]!; i++) {
            const v = mesh.cellNeighborIds[i]!;
            if (Number.isFinite(buildCost(state, c.cellId, v, i, 'unpaved-road', threshold))) buildable = true;
            const surface = econ.net.surfaceOfEdge.get(roadEdgeKey(c.cellId, v));
            if (surface) best = Math.max(best, SURFACE_RANK[surface]);
          }
          return buildable && best < SURFACE_RANK['unpaved-road'];
        })
        .map((c) => c.id);
      const tierMedian = (pick: (t: string) => boolean) =>
        median(state.settlements.filter((s) => pick(s.administrativeTier)).map((s) => s.economy.prosperity));
      const has = (sid: number, kind: string) =>
        state.settlements.find((x) => x.id === sid)!.institutions.some((i) => i.kind === kind);
      const polityOf = new Map(state.settlements.map((x) => [x.id, x.polityId]));
      const landEnd = new Set<number>();
      const waterEnd = new Set<number>();
      const border = new Set<number>();
      for (const r of state.routes) {
        if (r.medium === 'land') {
          landEnd.add(r.fromSettlementId).add(r.toSettlementId);
          if (polityOf.get(r.fromSettlementId) !== polityOf.get(r.toSettlementId)) border.add(r.fromSettlementId).add(r.toSettlementId);
        } else if (r.medium === 'sea' || r.medium === 'river') {
          waterEnd.add(r.fromSettlementId).add(r.toSettlementId);
        }
      }
      const gateways = state.settlements.filter((x) => (landEnd.has(x.id) && waterEnd.has(x.id)) || border.has(x.id));
      const towns = state.settlements.filter((x) => x.administrativeTier !== 'none');
      const count = (kind: string) => state.settlements.filter((x) => has(x.id, kind)).length;
      const largeShare = (kind: string) => {
        const holders = state.settlements.filter((x) => has(x.id, kind));
        const large = holders.filter((x) => x.administrativeTier === 'capital' || x.administrativeTier === 'provincial');
        return holders.length > 0 ? large.length / holders.length : 0;
      };
      // ---- Rework checks ----
      const settlementCells = new Set(state.settlements.map((x) => x.cellId));
      const landRoutes = state.routes.filter((r) => r.medium === 'land');
      // 1. Every paved route end is at a settlement or on another paved route.
      const pavedEndsLoose: string[] = [];
      pavedRoutes.forEach((r) => {
        for (const c of [r.cellPath[0]!, r.cellPath[r.cellPath.length - 1]!]) {
          if (settlementCells.has(c)) continue;
          if (pavedRoutes.some((o) => o !== r && o.cellPath.includes(c))) continue;
          pavedEndsLoose.push(`route ${r.id} end ${c}`);
        }
      });
      // 2. Every paved component holds two settlements and a capital or provincial seat.
      const compSettlements = new Map<number, Settlement[]>();
      for (const x of state.settlements) {
        if (!parent.has(x.cellId)) continue;
        const root = find(x.cellId);
        (compSettlements.get(root) ?? compSettlements.set(root, []).get(root)!).push(x);
      }
      const pavedComponentsWithoutSeat: string[] = [];
      for (const root of new Set([...parent.keys()].map(find))) {
        const xs = compSettlements.get(root) ?? [];
        const seat = xs.some((x) => x.administrativeTier === 'capital' || x.administrativeTier === 'provincial');
        if (xs.length < 2 || !seat) pavedComponentsWithoutSeat.push(`cell ${root}: ${xs.map((x) => `${x.name}(${x.administrativeTier})`).join(', ')}`);
      }
      // 3. Along every link the surface changes only at a settlement or where another link's line passes.
      const linksAtCell = new Map<number, Set<number>>();
      for (const link of econ.net.links) for (const c of link.cells) (linksAtCell.get(c) ?? linksAtCell.set(c, new Set()).get(c)!).add(link.id);
      const linkSurfaceChangesOffJunction: string[] = [];
      for (const link of econ.net.links) {
        const sf = (k: number) => econ.net.surfaceOfEdge.get(roadEdgeKey(link.cells[k]!, link.cells[k + 1]!)) ?? 'trail';
        for (let k = 1; k < link.cells.length - 1; k++) {
          if (sf(k - 1) === sf(k)) continue;
          const c = link.cells[k]!;
          if (settlementCells.has(c) || (linksAtCell.get(c)?.size ?? 0) > 1) continue;
          linkSurfaceChangesOffJunction.push(`link ${link.id} at ${c}: ${sf(k - 1)} -> ${sf(k)}`);
        }
      }
      // 7. No redundant road: removing a route leaves its ends unjoined by road of its class, or joined
      // only by a path more than 25% longer than the route.
      const edgeKm = (u: number, v: number) => dist[halfEdgeOf(state, u, v)]! / 1000;
      const redundant = (pick: (r: (typeof landRoutes)[number]) => boolean): string[] => {
        const chosen = landRoutes.filter(pick);
        const adjOf = new Map<number, Array<{ to: number; km: number; route: number }>>();
        for (const r of chosen) {
          for (let k = 0; k < r.cellPath.length - 1; k++) {
            const u = r.cellPath[k]!;
            const v = r.cellPath[k + 1]!;
            const km = edgeKm(u, v);
            (adjOf.get(u) ?? adjOf.set(u, []).get(u)!).push({ to: v, km, route: r.id });
            (adjOf.get(v) ?? adjOf.set(v, []).get(v)!).push({ to: u, km, route: r.id });
          }
        }
        const out: string[] = [];
        for (const r of chosen) {
          let len = 0;
          for (let k = 0; k < r.cellPath.length - 1; k++) len += edgeKm(r.cellPath[k]!, r.cellPath[k + 1]!);
          const a = r.cellPath[0]!;
          const b = r.cellPath[r.cellPath.length - 1]!;
          if (a === b) continue;
          const limit = 1.25 * len;
          const d = new Map<number, number>([[a, 0]]);
          const heap = new MinHeap();
          heap.push(a, 0);
          let found = Infinity;
          while (heap.size > 0) {
            const { id: c, key } = heap.pop()!;
            if (key > d.get(c)! || key > limit) continue;
            if (c === b) {
              found = key;
              break;
            }
            for (const e of adjOf.get(c) ?? []) {
              if (e.route === r.id) continue;
              const nd = key + e.km;
              if (nd < (d.get(e.to) ?? Infinity) && nd <= limit) {
                d.set(e.to, nd);
                heap.push(e.to, nd);
              }
            }
          }
          if (found <= limit) out.push(`route ${r.id} (${r.surface}, ${Math.round(len)} km) has a ${Math.round(found)} km alternative`);
        }
        return out;
      };
      const redundantPaved = redundant((r) => r.surface === 'paved-road');
      const redundantCartOrBetter = redundant((r) => r.surface !== 'trail');
      // 8. A paved link line that passes next to a settlement on paved road goes through it.
      const pavedCells = new Set<number>();
      for (const r of pavedRoutes) for (const c of r.cellPath) pavedCells.add(c);
      const settlementAt = new Map(state.settlements.map((x) => [x.cellId, x]));
      const pavedSkirting: string[] = [];
      for (const link of econ.net.links) {
        const allPaved = link.cells.slice(1).every((c, k) => econ.net.surfaceOfEdge.get(roadEdgeKey(link.cells[k]!, c)) === 'paved-road');
        if (!allPaved) continue;
        const onLine = new Set(link.cells);
        const ends = new Set([link.cells[0]!, link.cells[link.cells.length - 1]!]);
        for (const c of link.cells) {
          if (ends.has(c)) continue;
          for (let i = mesh.cellNeighborOffsets[c]!; i < mesh.cellNeighborOffsets[c + 1]!; i++) {
            const nb = mesh.cellNeighborIds[i]!;
            const x = settlementAt.get(nb);
            if (x && pavedCells.has(nb) && !onLine.has(nb)) pavedSkirting.push(`link ${link.id} skirts ${x.name} at ${c}`);
          }
        }
      }
      // 9. No small loops (fix round 2): a route and the shortest other road of its class between its
      // ends form a cycle; a cycle shorter than 7 median mesh edges round is two roads a cell or two
      // apart, and is allowed only if a settlement lies strictly inside it.
      const dryEdges: number[] = [];
      for (let u = 0; u < mesh.cellCount; u++) {
        if (!isDryLandCell(state, u)) continue;
        for (let i = mesh.cellNeighborOffsets[u]!; i < mesh.cellNeighborOffsets[u + 1]!; i++) {
          if (isDryLandCell(state, mesh.cellNeighborIds[i]!)) dryEdges.push(dist[i]!);
        }
      }
      dryEdges.sort((x, y) => x - y);
      const perimeter = (7 * dryEdges[dryEdges.length >> 1]!) / 1000;
      const insideCycle = (cycle: readonly number[], lon: number, lat: number): boolean => {
        let inside = false;
        for (let i = 0, j = cycle.length - 1; i < cycle.length; j = i++) {
          const xi = mesh.cellLon[cycle[i]!]!;
          const yi = mesh.cellLat[cycle[i]!]!;
          const xj = mesh.cellLon[cycle[j]!]!;
          const yj = mesh.cellLat[cycle[j]!]!;
          if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
        }
        return inside;
      };
      const smallLoops = (pick: (r: (typeof landRoutes)[number]) => boolean): string[] => {
        const chosen = landRoutes.filter(pick);
        const adjOf = new Map<number, Array<{ to: number; km: number; route: number }>>();
        for (const r of chosen) {
          for (let k = 0; k < r.cellPath.length - 1; k++) {
            const u = r.cellPath[k]!;
            const v = r.cellPath[k + 1]!;
            const km = edgeKm(u, v);
            (adjOf.get(u) ?? adjOf.set(u, []).get(u)!).push({ to: v, km, route: r.id });
            (adjOf.get(v) ?? adjOf.set(v, []).get(v)!).push({ to: u, km, route: r.id });
          }
        }
        const out: string[] = [];
        for (const r of chosen) {
          const path = Array.from(r.cellPath);
          let len = 0;
          for (let k = 0; k < path.length - 1; k++) len += edgeKm(path[k]!, path[k + 1]!);
          const a = path[0]!;
          const b = path[path.length - 1]!;
          if (a === b || len >= perimeter) continue;
          const d = new Map<number, number>([[a, 0]]);
          const prev = new Map<number, number>();
          const heap = new MinHeap();
          heap.push(a, 0);
          let found = Infinity;
          while (heap.size > 0) {
            const { id: c, key } = heap.pop()!;
            if (key > d.get(c)! || key + len >= perimeter) continue;
            if (c === b) {
              found = key;
              break;
            }
            for (const e of adjOf.get(c) ?? []) {
              if (e.route === r.id) continue;
              const nd = key + e.km;
              if (nd < (d.get(e.to) ?? Infinity)) {
                d.set(e.to, nd);
                prev.set(e.to, c);
                heap.push(e.to, nd);
              }
            }
          }
          if (!(found + len < perimeter)) continue;
          const alt = [b];
          while (alt[alt.length - 1] !== a) alt.push(prev.get(alt[alt.length - 1]!)!);
          const cycle = [...path, ...alt.slice(1, -1)];
          const onCycle = new Set(cycle);
          if (state.settlements.some((x) => !onCycle.has(x.cellId) && insideCycle(cycle, x.lon, x.lat))) continue;
          out.push(`route ${r.id} (${r.surface}, ${len.toFixed(1)} km) closes a ${(len + found).toFixed(0)} km loop (limit ${perimeter.toFixed(0)} km)`);
        }
        return out;
      };
      const smallPavedLoops = smallLoops((r) => r.surface === 'paved-road');
      const smallCartOrBetterLoops = smallLoops((r) => r.surface !== 'trail');
      // 4. No paved edge over the paved limit; no road edge touching ice.
      const iceId = BIOMES.indexOf('ice');
      const roadEdgesOverLimitOrOnIce: string[] = [];
      for (const [key, surface] of econ.net.surfaceOfEdge) {
        if (surface === 'trail' || econ.net.pinnedEdges.has(key)) continue;
        const [u, v] = key.split(':').map(Number) as [number, number];
        if (cells.biomeId[u] === iceId || cells.biomeId[v] === iceId) roadEdgesOverLimitOrOnIce.push(`${key} ice`);
        if (surface !== 'paved-road') continue;
        const g = Math.max(halfEdgeGrade(state, u, v, halfEdgeOf(state, u, v)), halfEdgeGrade(state, v, u, halfEdgeOf(state, v, u)));
        if (g > MAX_GRADE['paved-road']) roadEdgesOverLimitOrOnIce.push(`${key} grade ${g}`);
      }
      // 5. Bordering capitals on one landmass: joined by cart road or better, water-linked, or recorded blocked.
      const roadParent = new Map<number, number>();
      const rfind = (x: number): number => {
        while (roadParent.get(x) !== x) x = roadParent.get(x)!;
        return x;
      };
      for (const r of landRoutes) {
        if (r.surface === 'trail') continue;
        for (const c of r.cellPath) if (!roadParent.has(c)) roadParent.set(c, c);
        for (let k = 0; k < r.cellPath.length - 1; k++) roadParent.set(rfind(r.cellPath[k]!), rfind(r.cellPath[k + 1]!));
      }
      const laneParent = new Map<number, number>();
      const lfind = (x: number): number => {
        while (laneParent.get(x) !== x) x = laneParent.get(x)!;
        return x;
      };
      for (const r of state.routes) {
        if (r.medium !== 'sea' && r.medium !== 'river') continue;
        for (const id of [r.fromSettlementId, r.toSettlementId]) if (!laneParent.has(id)) laneParent.set(id, id);
        laneParent.set(lfind(r.fromSettlementId), lfind(r.toSettlementId));
      }
      const landComp = computeDryLandComponents(state);
      const capitalOfPolity = new Map<number, Settlement>();
      for (const x of [...state.settlements].sort((p, q) => p.id - q.id)) {
        if (x.administrativeTier === 'capital' && !capitalOfPolity.has(x.polityId)) capitalOfPolity.set(x.polityId, x);
      }
      const borderKeys = new Set<string>();
      for (let u = 0; u < mesh.cellCount; u++) {
        const pu = cells.polityId[u]!;
        if (pu === 0) continue;
        for (let i = mesh.cellNeighborOffsets[u]!; i < mesh.cellNeighborOffsets[u + 1]!; i++) {
          const pv = cells.polityId[mesh.cellNeighborIds[i]!]!;
          if (pv !== 0 && pv > pu) borderKeys.add(`${pu}:${pv}`);
        }
      }
      const blocked = new Set(econ.postRoads.filter((p) => p.status === 'blocked').map((p) => p.capitals.join(':')));
      const capitalPairsUnjoined: string[] = [];
      for (const key of [...borderKeys].sort()) {
        const [pa, pb] = key.split(':').map(Number) as [number, number];
        const a = capitalOfPolity.get(pa);
        const b = capitalOfPolity.get(pb);
        if (!a || !b || landComp[a.cellId]! < 0 || landComp[a.cellId] !== landComp[b.cellId]) continue;
        const byRoad = roadParent.has(a.cellId) && roadParent.has(b.cellId) && rfind(a.cellId) === rfind(b.cellId);
        const byWater = laneParent.has(a.id) && laneParent.has(b.id) && lfind(a.id) === lfind(b.id);
        const pairKey = `${Math.min(a.id, b.id)}:${Math.max(a.id, b.id)}`;
        if (!byRoad && !byWater && !blocked.has(pairKey)) capitalPairsUnjoined.push(`${a.name}-${b.name}`);
      }
      const unpinned = state.settlements.filter((x) => !x.pinned);
      stats.set(name, {
        km,
        roadLinkShare: roadLinks / econ.net.links.length,
        coastalPavedShare: km['paved-road'] > 0 ? coastalPavedKm / km['paved-road'] : 0,
        linkTrafficShare: carried / econ.net.links.length,
        railCapitals: Math.max(0, ...capsByNet.values()),
        lowlandCapitals: lowland.length,
        lowlandCapitalsPaved: lowland.filter((c) => pavedPolities.has(c.polityId)).length,
        capitalsOffRoadDespiteTerrain,
        prosperity: {
          capital: tierMedian((t) => t === 'capital'),
          town: tierMedian((t) => t === 'provincial' || t === 'municipal'),
          none: tierMedian((t) => t === 'none'),
        },
        skyports: count('skyport'),
        populationOutOfRange: unpinned
          .filter((x) => {
            const [lo, hi] = BASE_POPULATION_RANGE[x.administrativeTier];
            return x.population < lo - 1 || x.population > hi * (1 + TRADE_GROWTH_CAP) + 1;
          })
          .map((x) => `${x.id}:${x.administrativeTier}:${x.population}`),
        unpinned: unpinned.length,
        settlements: state.settlements.length,
        townsWithMarket: towns.filter((x) => has(x.id, 'market')).length,
        towns: towns.length,
        institutionCount: {
          warehouse: count('warehouse'),
          'customs-house': count('customs-house'),
          manufactory: count('manufactory'),
          guildhall: count('guildhall'),
        },
        gateways: gateways.length,
        gatewaysWithCustoms: gateways.filter((x) => has(x.id, 'customs-house')).length,
        largeTownShare: { manufactory: largeShare('manufactory'), guildhall: largeShare('guildhall') },
        pavedEndsLoose,
        redundantPaved,
        redundantCartOrBetter,
        pavedSkirting,
        smallPavedLoops,
        smallCartOrBetterLoops,
        pavedComponentsWithoutSeat,
        linkSurfaceChangesOffJunction,
        roadEdgesOverLimitOrOnIce,
        capitalPairsUnjoined,
      });
    }
  }, 1_800_000);

  const worldsWhere = (pred: (s: WorldStats) => boolean): number => [...stats.values()].filter(pred).length;
  const total = (s: WorldStats) => s.km.trail + s.km['unpaved-road'] + s.km['paved-road'];

  it('trails are the largest network in every world; trails > cart roads > paved roads in at least five of six', () => {
    expect(stats.size).toBe(6);
    for (const [name, s] of stats) {
      expect(s.km['unpaved-road'], name).toBeGreaterThan(0);
      expect(s.km['paved-road'], name).toBeGreaterThan(0);
      expect(s.km.trail, name).toBeGreaterThan(Math.max(s.km['unpaved-road'], s.km['paved-road']));
      // Cart roads are a real regional network, not a handful of stretches.
      expect(s.km['unpaved-road'] / total(s), name).toBeGreaterThanOrEqual(0.1);
    }
    expect(worldsWhere((s) => s.km.trail > s.km['unpaved-road'] && s.km['unpaved-road'] > s.km['paved-road'])).toBeGreaterThanOrEqual(5);
  });

  it('cart roads are selective: in at least five of six worlds at most 60% of links are mostly cart road or better', () => {
    expect(worldsWhere((s) => s.roadLinkShare <= 0.6)).toBeGreaterThanOrEqual(5);
  });

  it('most polities with a lowland capital have some paved road', () => {
    const low = [...stats.values()].reduce((t, s) => t + s.lowlandCapitals, 0);
    const lowPaved = [...stats.values()].reduce((t, s) => t + s.lowlandCapitalsPaved, 0);
    expect(low).toBeGreaterThan(0);
    expect(lowPaved / low).toBeGreaterThan(0.75);
  });

  it('every capital that terrain allows a cart road out of is on a cart road or better', () => {
    for (const [name, s] of stats) expect(s.capitalsOffRoadDespiteTerrain, name).toEqual([]);
  });

  it('paved roads on mostly coastal cells are a minority of paved length in every world', () => {
    for (const [name, s] of stats) expect(s.coastalPavedShare, name).toBeLessThan(0.5);
  });

  it('every paved route ends at a settlement or where another paved route passes (rework 1)', () => {
    for (const [name, s] of stats) expect(s.pavedEndsLoose, name).toEqual([]);
  });

  it('no paved route is redundant: without it its ends are unjoined by paved road or only by a path over 25% longer (fix 1)', () => {
    for (const [name, s] of stats) expect(s.redundantPaved, name).toEqual([]);
  });

  it('no cart-or-better route is redundant in the same sense (fix 1)', () => {
    for (const [name, s] of stats) expect(s.redundantCartOrBetter, name).toEqual([]);
  });

  it('no small paved loop: no paved route and the other paved road between its ends make a loop under 7 median edges round with no settlement inside (fix 2)', () => {
    for (const [name, s] of stats) expect(s.smallPavedLoops, name).toEqual([]);
  });

  it('no small cart-or-better loop in the same sense (fix 2)', () => {
    for (const [name, s] of stats) expect(s.smallCartOrBetterLoops, name).toEqual([]);
  });

  it('a paved line passing next to a settlement on paved road goes through it (fix 1)', () => {
    for (const [name, s] of stats) expect(s.pavedSkirting, name).toEqual([]);
  });

  it('every paved component holds at least two settlements and a capital or provincial seat (rework 2)', () => {
    for (const [name, s] of stats) expect(s.pavedComponentsWithoutSeat, name).toEqual([]);
  });

  it('along every link the surface changes only at a settlement or where another link joins (rework 3)', () => {
    for (const [name, s] of stats) expect(s.linkSurfaceChangesOffJunction, name).toEqual([]);
  });

  it('no paved edge is over the absolute paved limit and no road edge touches ice (rework 4)', () => {
    for (const [name, s] of stats) expect(s.roadEdgesOverLimitOrOnIce, name).toEqual([]);
  });

  it('bordering capitals on one landmass are joined by cart road or better, by water, or recorded as blocked (rework 5)', () => {
    for (const [name, s] of stats) expect(s.capitalPairsUnjoined, name).toEqual([]);
  });

  it('paved road is 10-30% of land route length in at least five of six worlds (rework 6)', () => {
    expect(worldsWhere((s) => s.km['paved-road'] / total(s) >= 0.1 && s.km['paved-road'] / total(s) <= 0.3)).toBeGreaterThanOrEqual(5);
  });

  it('at least four in five trail-web links carry traffic in every world', () => {
    for (const [name, s] of stats) expect(s.linkTrafficShare, name).toBeGreaterThanOrEqual(0.8);
  });

  it('in a mature railway age most worlds have a rail network joining several capitals', () => {
    expect(worldsWhere((s) => s.railCapitals >= 3)).toBeGreaterThanOrEqual(4);
  });

  it('prosperity: capitals clearly highest, towns in the middle, villages below towns, within broad bands', () => {
    for (const [name, s] of stats) {
      expect(s.prosperity.capital, name).toBeGreaterThan(s.prosperity.town + 0.1);
      expect(s.prosperity.none, name).toBeLessThan(s.prosperity.town);
      expect(s.prosperity.capital, name).toBeGreaterThanOrEqual(0.6);
      expect(s.prosperity.capital, name).toBeLessThanOrEqual(0.98);
      expect(s.prosperity.town, name).toBeGreaterThanOrEqual(0.35);
      expect(s.prosperity.town, name).toBeLessThanOrEqual(0.75);
      expect(s.prosperity.none, name).toBeGreaterThanOrEqual(0.25);
    }
  });

  it('most worlds have a few skyports', () => {
    expect(worldsWhere((s) => s.skyports >= 2)).toBeGreaterThanOrEqual(5);
  });

  it('every unpinned population lies inside its tier range times the maximum trade growth', () => {
    for (const [name, s] of stats) {
      expect(s.unpinned, name).toBeGreaterThan(0);
      expect(s.populationOutOfRange, name).toEqual([]);
    }
  });

  it('institutions: markets in most towns; warehouses, customs houses, manufactories and guildhalls a minority', () => {
    for (const [name, s] of stats) {
      expect(s.towns, name).toBeGreaterThan(0);
      expect(s.townsWithMarket / s.towns, name).toBeGreaterThanOrEqual(0.75);
      for (const kind of ['warehouse', 'customs-house', 'manufactory', 'guildhall'] as const) {
        expect(s.institutionCount[kind], `${name} ${kind}`).toBeGreaterThan(0);
        expect(s.institutionCount[kind] / s.settlements, `${name} ${kind}`).toBeLessThan(0.5);
      }
      expect(s.largeTownShare.manufactory, `${name} manufactory`).toBeGreaterThanOrEqual(0.75);
      expect(s.largeTownShare.guildhall, `${name} guildhall`).toBeGreaterThanOrEqual(0.75);
      if (s.gateways > 0) expect(s.gatewaysWithCustoms, name).toBeGreaterThan(0);
    }
    expect(worldsWhere((s) => s.gateways > 0)).toBeGreaterThanOrEqual(5);
  });
});
