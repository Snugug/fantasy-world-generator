import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  computeWorldBounds,
  DEFAULT_TRANSPORT_TECH,
  haversineMeters,
  lonLatToMercatorNormalized,
  type Route,
  type TransportTechParams,
  type WorldState,
} from '@fantasy-maps/core';
import { generateWorld, halfEdgeMetricsFor, rebuildTransportNetworks } from '../src/index.js';
import { groundProfileOfPiece } from '../src/rail-ground.js';
import { stage1GradePenalty } from '../src/rail-economics.js';
import { elevationPenaltyOf } from '../src/rail.js';
import { getSharedVoronoiEdge } from '../src/voronoi-geom.js';
import { roadComponents } from '../src/land-routes.js';
import { BULK_EXPORTER_SHARE, bulkExporterIds } from '../src/bulk-exporters.js';
import { SKYPORT_POPULATION_SCALE, computeCityMetrics, restoreStationFeeders, type TransportNetwork } from '../src/transport-networks.js';
import { computeDryLandComponents } from '../src/road-graph.js';
import { MinHeap } from '../src/min-heap.js';
import { stepsTooSteepAsDrawn, stepsTunnelledOverCap, twinHalfEdge } from '../src/rail/drawn-steps.js';
import { forgetGround } from '../src/terrain-ground.js';
import { hashWorldState } from './helpers/hash-world.js';
import { OWNER_WORLD, railWorld, SMALL_RAIL_WORLD_OPTIONS, smallRailWorld } from './helpers/rail-worlds.js';
import { cachedWorld } from './helpers/world-cache.js';

/**
 * Rail as drawn, the transport settings, and how a step of line is priced. Expected values are the
 * rules', not the code's: the design (§10.7 and §10.11: a transport setting adds or removes only its
 * own routes and institutions; a rebuild equals a fresh generation), the notes for later tracks in
 * TODO.md (a skyport needs a rail station, or a shared road when rail is off), and the free-alignment
 * design of 2026-11-20 (grade and climb are read on the ground the map draws). A wrong
 * implementation must fail these, not have them rewritten to match it.
 *
 * Through-running at stations, crossings and gradients are held on the rail worlds in
 * rail-through-running.test.ts; that a world is the same on every run is held in
 * golden-determinism.test.ts.
 */

function toMercatorPolyline(coords: Float32Array): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < coords.length - 1; i += 2) {
    pts.push(lonLatToMercatorNormalized(coords[i]!, coords[i + 1]!));
  }
  return pts;
}

function segmentDeflectionDeg(
  a: [number, number],
  b: [number, number],
  c: [number, number],
): number {
  const v1x = b[0] - a[0];
  const v1y = b[1] - a[1];
  const v2x = c[0] - b[0];
  const v2y = c[1] - b[1];
  const l1 = Math.hypot(v1x, v1y);
  const l2 = Math.hypot(v2x, v2y);
  if (l1 < 1e-9 || l2 < 1e-9) return 0;
  const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
  return (Math.acos(cos) * 180) / Math.PI;
}

/** The sharpest turn at any point along any drawn rail line of `world`, degrees, with where it is. */
function sharpestTurn(world: WorldState): { deg: number; where: string } {
  let worst = { deg: 0, where: 'no rail' };
  for (const r of world.routes) {
    if (r.medium !== 'rail') continue;
    const pts = toMercatorPolyline(r.coordinates);
    for (let i = 1; i < pts.length - 1; i++) {
      const deg = segmentDeflectionDeg(pts[i - 1]!, pts[i]!, pts[i + 1]!);
      if (deg > worst.deg) worst = { deg, where: `route ${r.id} (${r.fromSettlementId}->${r.toSettlementId}) point ${i} of ${pts.length - 1}` };
    }
  }
  return worst;
}

/** The most a drawn rail line may turn at one of its points, degrees (the planner draws to 12). */
const MAX_TURN_AT_A_POINT_DEG = 14;

let wideShattered: WorldState | null = null;
/** A shattered world 12,000 km wide, turned half round, with 8 polities and 80 settlements. */
const shattered12000km = (): WorldState =>
  (wideShattered ??= cachedWorld('shattered-12000km-6000cells', () =>
    generateWorld({
      worldSeed: 215935,
      template: 'shattered',
      aspectPreset: '16:9',
      formatId: '16:9',
      orientation: 'landscape',
      rotationQuarterTurns: 2,
      mapWidthKm: 12000,
      climateBand: 'temperate',
      temperatureOffsetC: 0,
      bounds: computeWorldBounds({ aspect: '16:9', mapWidthKm: 12000, climateBand: 'temperate' }),
      targetCellCount: 6000,
      polityCount: 8,
      settlementCount: 80,
    }),
  ));

describe('rail: the drawn line', () => {
  // Small worlds with enough rail to measure: a mature railway age (the cap on rail is its paved road).
  it.each([2026, 13, 31])('old-world seed %i, mature railway age: no drawn rail line turns more than 14° at any point', (seed) => {
    const world = generateWorld({
      worldSeed: seed,
      template: 'old-world',
      targetCellCount: 3600,
      polityCount: 6,
      settlementCount: 48,
      transportTech: { railMaturity: 1 },
    });
    // Enough rail for the check to mean something.
    expect(world.routes.filter((r) => r.medium === 'rail').length).toBeGreaterThanOrEqual(4);
    const worst = sharpestTurn(world);
    expect(worst.deg, worst.where).toBeLessThanOrEqual(MAX_TURN_AT_A_POINT_DEG);
  });

  it('shattered world 12,000 km wide: no drawn rail line turns more than 14° at any point', () => {
    const worst = sharpestTurn(shattered12000km());
    expect(worst.deg, worst.where).toBeLessThanOrEqual(MAX_TURN_AT_A_POINT_DEG);
  });

  it('shattered world 12,000 km wide: no rail line runs through two cells in a row above 1,650 m', () => {
    const world = shattered12000km();
    const high: string[] = [];
    for (const r of world.routes) {
      if (r.medium !== 'rail') continue;
      for (let k = 0; k < r.cellPath.length - 1; k++) {
        const elA = world.cells.elevationMeters[r.cellPath[k]!]!;
        const elB = world.cells.elevationMeters[r.cellPath[k + 1]!]!;
        if (elA > 1650 && elB > 1650) high.push(`route ${r.id} cells ${r.cellPath[k]} and ${r.cellPath[k + 1]}`);
      }
    }
    expect(high).toEqual([]);
  });
});

// Not rail. These have long been checked on this world in this file; they belong with the
// world-generation and land-network tests. Where the 85%, the three times and the two come from is
// not written down anywhere.
describe('the other networks on the shattered world 12,000 km wide', () => {
  it('teleportation circles join every capital straight to every other circle, and carry no trade', () => {
    const world = shattered12000km();
    const capitals = world.settlements.filter((s) => s.administrativeTier === 'capital');
    const teleRoutes = world.routes.filter((r) => r.medium === 'teleportation');
    const teleNodes = new Set<number>();
    const teleDegree = new Map<number, number>();
    for (const r of teleRoutes) {
      expect(r.traffic.trade).toBe(0);
      teleNodes.add(r.fromSettlementId);
      teleNodes.add(r.toSettlementId);
      teleDegree.set(r.fromSettlementId, (teleDegree.get(r.fromSettlementId) ?? 0) + 1);
      teleDegree.set(r.toSettlementId, (teleDegree.get(r.toSettlementId) ?? 0) + 1);
    }
    for (const cap of capitals) {
      expect(teleNodes.has(cap.id)).toBe(true);
      expect(teleDegree.get(cap.id)).toBe(teleNodes.size - 1);
    }
    expect(teleRoutes.length).toBe((teleNodes.size * (teleNodes.size - 1)) / 2);
  });

  it('airships fly only between capitals and provincial seats', () => {
    const world = shattered12000km();
    const settlementById = new Map(world.settlements.map((s) => [s.id, s]));
    const airRoutes = world.routes.filter((r) => r.medium === 'airship');
    for (const r of airRoutes) {
      const sa = settlementById.get(r.fromSettlementId)!;
      const sb = settlementById.get(r.toSettlementId)!;
      expect(['capital', 'provincial']).toContain(sa.administrativeTier);
      expect(['capital', 'provincial']).toContain(sb.administrativeTier);
    }
  });

  it('sea and river lanes reach at least 85% of the settlements that border the sea', () => {
    const world = shattered12000km();
    const coastalSettlements = world.settlements.filter((s) => {
      const start = world.mesh.cellNeighborOffsets[s.cellId]!;
      const end = world.mesh.cellNeighborOffsets[s.cellId + 1]!;
      for (let i = start; i < end; i++) {
        if (world.cells.waterbodyId[world.mesh.cellNeighborIds[i]!] === 0) return true;
      }
      return false;
    });
    expect(coastalSettlements.length).toBeGreaterThanOrEqual(12);
    const maritimeLinked = new Set<number>();
    for (const r of world.routes) {
      if (r.medium === 'sea' || r.medium === 'river') {
        maritimeLinked.add(r.fromSettlementId);
        maritimeLinked.add(r.toSettlementId);
      }
    }
    const connectedPortCount = coastalSettlements.filter((s) => maritimeLinked.has(s.id)).length;
    expect(connectedPortCount / coastalSettlements.length).toBeGreaterThanOrEqual(0.85);
  });

  // Measured when the limit was set: 32 pairs, the worst 2.38 times, 95 in 100 within 1.94 times.
  it('by road, no two inland lowland settlements within 600 km of each other are more than three times as far apart as in a straight line', () => {
    const world = shattered12000km();
    const landRoutes = world.routes.filter((r) => r.medium === 'land');
    const landCellAdj = new Map<number, Array<[number, number]>>();
    for (const r of landRoutes) {
      for (let k = 0; k < r.cellPath.length - 1; k++) {
        const u = r.cellPath[k]!;
        const v = r.cellPath[k + 1]!;
        const d = haversineMeters(
          world.mesh.cellLon[u]!,
          world.mesh.cellLat[u]!,
          world.mesh.cellLon[v]!,
          world.mesh.cellLat[v]!,
          world.meta.planetRadiusMeters,
        );
        let lu = landCellAdj.get(u);
        if (!lu) {
          lu = [];
          landCellAdj.set(u, lu);
        }
        lu.push([v, d]);
        let lv = landCellAdj.get(v);
        if (!lv) {
          lv = [];
          landCellAdj.set(v, lv);
        }
        lv.push([u, d]);
      }
    }
    const isInlandLowland = (c: number): boolean => {
      if (world.cells.elevationMeters[c]! > 600) return false;
      const s = world.mesh.cellNeighborOffsets[c]!;
      const e = world.mesh.cellNeighborOffsets[c + 1]!;
      for (let k = s; k < e; k++) {
        if (world.cells.waterbodyId[world.mesh.cellNeighborIds[k]!]! === 0) return false;
      }
      return true;
    };
    let excessiveOpenDetours = 0;
    let checkedPairs = 0;
    for (let i = 0; i < world.settlements.length; i++) {
      const a = world.settlements[i]!;
      if (!isInlandLowland(a.cellId) || !landCellAdj.has(a.cellId)) continue;
      const distMap = new Map<number, number>([[a.cellId, 0]]);
      const q = new MinHeap();
      q.push(a.cellId, 0);
      while (q.size > 0) {
        const { id: u, key: ud } = q.pop()!;
        if (ud > (distMap.get(u) ?? Infinity) || ud > 2_000_000) continue;
        for (const [v, wgt] of landCellAdj.get(u) ?? []) {
          const nd = ud + wgt;
          if (nd < (distMap.get(v) ?? Infinity)) {
            distMap.set(v, nd);
            q.push(v, nd);
          }
        }
      }
      for (let j = i + 1; j < world.settlements.length; j++) {
        const b = world.settlements[j]!;
        if (!isInlandLowland(b.cellId)) continue;
        const d = haversineMeters(a.lon, a.lat, b.lon, b.lat, world.meta.planetRadiusMeters);
        if (d > 600_000) continue;
        const rd = distMap.get(b.cellId) ?? Infinity;
        if (rd < Infinity) checkedPairs++;
        if (rd < Infinity && rd / d > 3) {
          excessiveOpenDetours++;
        }
      }
    }
    // The check must see at least 10 pairs to mean anything.
    expect(checkedPairs).toBeGreaterThanOrEqual(10);
    expect(excessiveOpenDetours).toBe(0);
  });

  it('at least two provincial seats lie inland, not all in a ring round the coast', () => {
    const world = shattered12000km();
    const bordersSea = (cell: number): boolean => {
      for (let i = world.mesh.cellNeighborOffsets[cell]!; i < world.mesh.cellNeighborOffsets[cell + 1]!; i++) {
        if (world.cells.waterbodyId[world.mesh.cellNeighborIds[i]!] === 0) return true;
      }
      return false;
    };
    const interiorProvincials = world.settlements.filter((s) => s.administrativeTier === 'provincial' && !bordersSea(s.cellId));
    expect(interiorProvincials.length).toBeGreaterThanOrEqual(2);
  });
});

/** Hash of every field of `routes`, in order (typed arrays by value). */
function hashRoutes(routes: readonly Route[]): string {
  const h = createHash('sha256');
  for (const r of routes) {
    h.update(
      JSON.stringify(r, (_k, v: unknown) =>
        ArrayBuffer.isView(v) ? Array.from(v as unknown as ArrayLike<number>) : v,
      ),
    );
  }
  return h.digest('hex');
}

const isUpstream = (r: Route): boolean =>
  r.medium === 'land' || r.medium === 'sea' || r.medium === 'river';

/**
 * A world's routes with the station feeders undone: the roads as they were before rail (rail
 * round 5 fix 1: a station's traffic may make a trail to a neighbouring settlement a cart road).
 * Checks that every feeder is a road out of a station town.
 */
function routesWithoutFeeders(world: WorldState): Route[] {
  // The feeders are the land routes after the first rail, airship or teleportation route; each has a station at one end.
  const stations = endpointsOf(world, 'rail');
  const firstNetwork = world.routes.findIndex((r) => !isUpstream(r));
  for (const r of firstNetwork < 0 ? [] : world.routes.slice(firstNetwork)) {
    if (r.medium === 'land') expect(stations.has(r.fromSettlementId) || stations.has(r.toSettlementId), `feeder ${r.id}`).toBe(true);
  }
  const routes = structuredClone(world.routes);
  restoreStationFeeders(routes);
  return routes;
}

function endpointsOf(world: WorldState, medium: Route['medium']): Set<number> {
  const out = new Set<number>();
  for (const r of world.routes) {
    if (r.medium !== medium) continue;
    out.add(r.fromSettlementId);
    out.add(r.toSettlementId);
  }
  return out;
}

function settlementsWith(world: WorldState, kind: string): number[] {
  return world.settlements
    .filter((s) => s.institutions.some((i) => i.kind === kind))
    .map((s) => s.id);
}

/** Seed 2026 with every setting at its default: the calibration world `continents-2026`. */
const continents = (): WorldState => railWorld('continents-2026');

/**
 * Small rail world (seed 2026) after transport settings are changed and the networks from `from`
 * on are rebuilt (design §10.7: changing a setting rebuilds the networks it touches).
 */
function afterChange(tech: Partial<TransportTechParams>, from: TransportNetwork): WorldState {
  const w = structuredClone(smallRailWorld());
  Object.assign(w.meta.params.transportTech, tech);
  rebuildTransportNetworks(w, from);
  return w;
}

const switchedOff = new Map<TransportNetwork, WorldState>();
/** Small rail world (seed 2026) with one of the three networks switched off and rebuilt. */
function without(network: TransportNetwork): WorldState {
  let w = switchedOff.get(network);
  if (!w) switchedOff.set(network, (w = afterChange({ [network]: false }, network)));
  return w;
}

describe('Transport technology: rail-gated skyports, toggles and rebuild', () => {
  it('every skyport settlement is a rail endpoint when rail is on', () => {
    const w = continents();
    const skyports = settlementsWith(w, 'skyport');
    expect(skyports.length).toBeGreaterThan(0);
    const railEnds = endpointsOf(w, 'rail');
    for (const id of skyports) expect(railEnds.has(id), `skyport ${id}`).toBe(true);
    for (const id of endpointsOf(w, 'airship')) expect(railEnds.has(id), `airship end ${id}`).toBe(true);
  }, 120_000);

  it('with rail off and airships on, every skyport settlement shares a road component with another settlement', () => {
    const w = without('rail');
    const skyports = settlementsWith(w, 'skyport');
    expect(skyports.length).toBeGreaterThan(0);
    const comp = roadComponents(w);
    const size = new Map<number, number>();
    for (const c of comp.values()) size.set(c, (size.get(c) ?? 0) + 1);
    for (const id of [...skyports, ...endpointsOf(w, 'airship')]) {
      expect(comp.has(id), `settlement ${id}`).toBe(true);
      expect(size.get(comp.get(id)!)!, `settlement ${id}`).toBeGreaterThanOrEqual(2);
    }
  }, 120_000);

  it('skyport ranking uses each settlement\'s real population, not a constant per tier', () => {
    const w = continents();
    const ordered = [...w.settlements].sort((a, b) => a.id - b.id);
    const metrics = computeCityMetrics(w, ordered, computeDryLandComponents(w));
    for (const s of ordered) {
      expect(metrics.get(s.id)!.estPop, `settlement ${s.id}`).toBeCloseTo(s.population * SKYPORT_POPULATION_SCALE, 6);
    }
    // Within one tier the estimate varies with population.
    const provincial = ordered.filter((s) => s.administrativeTier === 'provincial');
    expect(new Set(provincial.map((s) => metrics.get(s.id)!.estPop)).size).toBeGreaterThan(1);
  }, 120_000);

  it('rail commodity spurs go to the top share of positive bulk exporters per landmass, ties to the lower id', () => {
    const w = continents();
    const landComp = computeDryLandComponents(w);
    const counts = new Map<number, number>();
    for (const s of w.settlements) if (landComp[s.cellId]! >= 0) counts.set(landComp[s.cellId]!, (counts.get(landComp[s.cellId]!) ?? 0) + 1);
    const [landmass, n] = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]!;
    const quota = Math.max(1, Math.floor(n * BULK_EXPORTER_SHARE));
    const onLand = w.settlements.filter((s) => landComp[s.cellId] === landmass).sort((a, b) => a.id - b.id);
    // Precondition: room for quota - 1 clear exporters, a tied pair and a deficit-only settlement.
    expect(quota).toBeGreaterThanOrEqual(2);
    expect(onLand.length).toBeGreaterThanOrEqual(quota + 3);
    // Every settlement starts with a bulk deficit (not an exporter).
    const state: WorldState = {
      ...w,
      settlements: w.settlements.map((s) => ({ ...s, economy: { ...s.economy, surplusDeficit: { grain: -5 } } })),
    };
    const byId = new Map(state.settlements.map((s) => [s.id, s]));
    const set = (id: number, sd: Record<string, number>) => (byId.get(id)!.economy.surplusDeficit = sd);
    const clear = onLand.slice(0, quota - 1);
    // The first clear exporter has 1000 t of positive bulk goods and a larger timber deficit: only
    // positive surpluses count, so it still ranks first.
    set(clear[0]!.id, { grain: 900, ore: 100, timber: -2_000 });
    clear.slice(1).forEach((s, k) => set(s.id, { ore: 500 + k }));
    // Two tied at 300 t compete for the last place: the lower id wins.
    const [tieLow, tieHigh, deficitOnly] = [onLand[quota + 1]!, onLand[quota]!, onLand[quota + 2]!].sort((a, b) => a.id - b.id);
    set(tieLow!.id, { stone: 300 });
    set(tieHigh!.id, { timber: 300 });
    set(deficitOnly!.id, { grain: -50, ore: 0 });
    const out = [...bulkExporterIds(state, landComp)].sort((a, b) => a - b);
    expect(out).toEqual([...clear.map((s) => s.id), tieLow!.id].sort((a, b) => a - b));
    expect(out).not.toContain(tieHigh!.id);
    expect(out).not.toContain(deficitOnly!.id);
  }, 120_000);

  it.each([
    ['rail', 'rail-station'],
    ['airship', 'skyport'],
    ['teleportation', 'teleportation-circle'],
  ] as const)('switching %s off leaves no route of that kind and no %s', (network, institution) => {
    const on = continents();
    expect(on.routes.some((r) => r.medium === network)).toBe(true);
    expect(on.settlements.some((s) => s.institutions.some((i) => i.kind === institution))).toBe(true);
    const w = without(network);
    expect(w.routes.some((r) => r.medium === network)).toBe(false);
    expect(w.settlements.some((s) => s.institutions.some((i) => i.kind === institution))).toBe(false);
  }, 120_000);

  it('with all three off the world still has land, sea and river routes, and nothing of the three', () => {
    const w = afterChange({ rail: false, airship: false, teleportation: false }, 'rail');
    for (const m of ['land', 'sea', 'river'] as const) {
      expect(w.routes.some((r) => r.medium === m), m).toBe(true);
    }
    for (const m of ['rail', 'airship', 'teleportation'] as const) {
      expect(w.routes.some((r) => r.medium === m), m).toBe(false);
    }
    for (const kind of ['rail-station', 'skyport', 'teleportation-circle']) {
      expect(settlementsWith(w, kind), kind).toEqual([]);
    }
  }, 120_000);

  it('rebuilding with rail switched off gives the world a fresh generation without rail gives, and leaves roads untouched', () => {
    const on = smallRailWorld();
    expect(on.routes.some((r) => r.medium === 'rail')).toBe(true);
    const fresh = generateWorld({
      ...SMALL_RAIL_WORLD_OPTIONS,
      transportTech: { ...DEFAULT_TRANSPORT_TECH, rail: false },
    });
    expect(hashWorldState(without('rail'))).toBe(hashWorldState(fresh));
    expect(hashRoutes(without('rail').routes.filter(isUpstream))).toBe(hashRoutes(routesWithoutFeeders(on).filter(isUpstream)));
  }, 120_000);

  it('rebuilding with airships switched off gives the world a fresh generation without airships gives, and leaves rail untouched', () => {
    const rail = smallRailWorld().routes.filter((r) => r.medium === 'rail');
    expect(rail.length).toBeGreaterThan(0);
    expect(smallRailWorld().routes.some((r) => r.medium === 'airship')).toBe(true);
    const off = structuredClone(smallRailWorld());
    off.meta.params.transportTech.airship = false;
    rebuildTransportNetworks(off, 'airship');
    expect(off.routes.some((r) => r.medium === 'teleportation')).toBe(true);
    const fresh = generateWorld({
      ...SMALL_RAIL_WORLD_OPTIONS,
      transportTech: { ...DEFAULT_TRANSPORT_TECH, airship: false },
    });
    expect(hashWorldState(off)).toBe(hashWorldState(fresh));
    expect(hashRoutes(off.routes.filter((r) => r.medium === 'rail'))).toBe(hashRoutes(rail));
  }, 120_000);

  it('rebuilding from rail with unchanged toggles reproduces the same world', () => {
    const w = structuredClone(smallRailWorld());
    expect(w.routes.some((r) => r.medium === 'rail')).toBe(true);
    const before = hashWorldState(w);
    rebuildTransportNetworks(w, 'rail');
    expect(hashWorldState(w)).toBe(before);
  }, 120_000);

  it('a pinned rail route survives its toggle being switched off and keeps its stations', () => {
    const w = structuredClone(smallRailWorld());
    const pinned = w.routes.find((r) => r.medium === 'rail');
    expect(pinned).toBeDefined();
    pinned!.pinned = true;
    w.meta.params.transportTech.rail = false;
    rebuildTransportNetworks(w, 'rail');
    const rail = w.routes.filter((r) => r.medium === 'rail');
    expect(rail.map((r) => r.id)).toEqual([pinned!.id]);
    expect(new Set(settlementsWith(w, 'rail-station'))).toEqual(
      new Set([pinned!.fromSettlementId, pinned!.toSettlementId]),
    );
  }, 120_000);
});

describe('Rail steps are priced on the ground they cross', () => {
  // The ground is the field the map draws (groundElevationAt). Constants are the spec's economics.
  const EARTHWORKS_METERS = 30;
  const RULING_GRADIENT = 0.03;
  const TUNNEL_GRADE = 0.8 * RULING_GRADIENT;

  /** Half-edge indices of the steps (cell to next cell) the owner world's rail routes take. */
  function stepsOfRoutes(world: WorldState): number[] {
    const { mesh } = world;
    const out = new Set<number>();
    for (const r of world.routes) {
      if (r.medium !== 'rail' || !r.cellPath) continue;
      for (let i = 1; i < r.cellPath.length; i++) {
        const u = r.cellPath[i - 1]!;
        const v = r.cellPath[i]!;
        for (let k = mesh.cellNeighborOffsets[u]!; k < mesh.cellNeighborOffsets[u + 1]!; k++) {
          if (mesh.cellNeighborIds[k] === v) out.add(k);
        }
      }
    }
    return [...out].sort((a, b) => a - b);
  }

  const opts = { earthworksMeters: EARTHWORKS_METERS, tunnelGrade: TUNNEL_GRADE };
  /**
   * The ways a step may cross from cell u into cell v (free alignment: the line is laid through the
   * cells, not their centres): the straight piece between the centres, and the piece from u's centre
   * through a point of the shared edge (22%, 50% or 78% along it) on to v's centre.
   */
  function waysOf(world: WorldState, he: number, u: number) {
    const { mesh } = world;
    const v = mesh.cellNeighborIds[he]!;
    const [lu, au, lv, av] = [mesh.cellLon[u]!, mesh.cellLat[u]!, mesh.cellLon[v]!, mesh.cellLat[v]!];
    const direct = groundProfileOfPiece(world, lu, au, lv, av, opts);
    const ways = [direct];
    const edge = getSharedVoronoiEdge(mesh, Math.min(u, v), Math.max(u, v));
    if (edge) {
      for (const t of [0.22, 0.5, 0.78]) {
        const gx = edge.v0[0] + (edge.v1[0] - edge.v0[0]) * t;
        const gy = edge.v0[1] + (edge.v1[1] - edge.v0[1]) * t;
        const p = groundProfileOfPiece(world, lu, au, gx, gy, opts);
        const q = groundProfileOfPiece(world, gx, gy, lv, av, opts);
        ways.push({
          lengthMeters: p.lengthMeters + q.lengthMeters,
          climbMeters: p.climbMeters + q.climbMeters,
          sustainedGrade: Math.max(p.sustainedGrade, q.sustainedGrade),
          highestMeters: Math.max(p.highestMeters, q.highestMeters),
          tunnelMeters: p.tunnelMeters + q.tunnelMeters,
        });
      }
    }
    return { direct, ways };
  }
  /** What a way costs on the ground: open line at its grade and height, plus the climb charge (75 m of level line a metre). */
  const costOf = (p: { lengthMeters: number; climbMeters: number; sustainedGrade: number; highestMeters: number }): number =>
    p.lengthMeters * elevationPenaltyOf(p.highestMeters) * stage1GradePenalty(Math.min(p.sustainedGrade, RULING_GRADIENT), 0.0125) + p.climbMeters * 75;

  it("a step's climb charge is the ground's rise and fall along the way it crosses, not the difference of its ends", () => {
    const world = railWorld(OWNER_WORLD, 0.5);
    const metrics = halfEdgeMetricsFor(world);
    // Steps over water or bridged are not priced by the dry-land metrics.
    const steps = stepsOfRoutes(world).filter((he) => metrics.validDry[he] !== 0);
    expect(steps.length).toBeGreaterThan(50);
    let differsFromEnds = 0;
    for (const he of steps) {
      const u = metrics.origin[he]!;
      const { direct, ways } = waysOf(world, he, u);
      // The step is priced on one of its ways across the edge, on the ground along it…
      const way = ways.find((w) => Math.abs(w.climbMeters - metrics.climbMeters[he]!) < 0.05 && Math.abs(w.highestMeters - metrics.highestMeters[he]!) < 0.05 && Math.abs(Math.fround(w.sustainedGrade) - metrics.rawSlope[he]!) < 1e-6);
      expect(way, `step ${he}`).toBeDefined();
      expect(metrics.tunnelMeters[he]).toBeCloseTo(way!.tunnelMeters, 2);
      // …never a dearer one than the straight piece, nor one steep where the straight piece is not.
      const steepDirect = direct.sustainedGrade > RULING_GRADIENT;
      if (!steepDirect) expect(way!.sustainedGrade <= RULING_GRADIENT, `step ${he}`).toBe(true);
      if (!steepDirect) expect(costOf(way!)).toBeLessThanOrEqual(costOf(direct) + 1e-6);
      const v = world.mesh.cellNeighborIds[he]!;
      const ends = Math.abs(world.cells.elevationMeters[v]! - world.cells.elevationMeters[u]!);
      if (Math.abs(way!.climbMeters - ends) > 5) differsFromEnds++;
    }
    // The property is not vacuous: on real ground the two measures part company on some steps.
    expect(differsFromEnds).toBeGreaterThan(0);
  });

  it('a step is steep where the ground grade of the way it crosses, not its centres, is over the ruling gradient', () => {
    const world = railWorld(OWNER_WORLD, 0.5);
    const metrics = halfEdgeMetricsFor(world);
    let checked = 0;
    for (let he = 0; he < metrics.validDry.length; he += 7) {
      if (metrics.validDry[he] === 0) continue; // a step the planner may not take is not profiled
      const u = metrics.origin[he]!;
      const { direct, ways } = waysOf(world, he, u);
      const way = ways.find((w) => Math.abs(Math.fround(w.sustainedGrade) - metrics.rawSlope[he]!) < 1e-6 && Math.abs(w.climbMeters - metrics.climbMeters[he]!) < 0.05);
      expect(way, `step ${he}`).toBeDefined();
      expect(metrics.steep[he] === 1).toBe(Math.fround(way!.sustainedGrade) > RULING_GRADIENT);
      // Steep only where every way across is (a way within the ruling gradient is taken where there is one).
      if (metrics.steep[he] === 1) expect(direct.sustainedGrade > RULING_GRADIENT).toBe(true);
      checked++;
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it('stepsTunnelledOverCap and stepsTooSteepAsDrawn identify steep steps and expand rings when immediate steps are barred', () => {
    const base = structuredClone(smallRailWorld());
    const rail = base.routes.find((r) => r.medium === 'rail' && r.cellPath.length >= 4)!;
    expect(rail).toBeDefined();
    const [c0, c1, c2, c3] = [rail.cellPath[0]!, rail.cellPath[1]!, rail.cellPath[2]!, rail.cellPath[3]!];
    for (const c of [c0, c1, c2, c3]) {
      base.cells.waterbodyId[c] = -1;
    }
    base.cells.elevationMeters[c0] = 50;
    base.cells.elevationMeters[c1] = 100;
    base.cells.elevationMeters[c2] = 2800;
    base.cells.elevationMeters[c3] = 2850;
    forgetGround(base);

    let he12 = -1;
    for (let k = base.mesh.cellNeighborOffsets[c1]!; k < base.mesh.cellNeighborOffsets[c1 + 1]!; k++) {
      if (base.mesh.cellNeighborIds[k] === c2) he12 = k;
    }
    expect(he12).toBeGreaterThanOrEqual(0);
    const twin21 = twinHalfEdge(base, he12);
    expect(twin21).toBeGreaterThanOrEqual(0);
    expect(twinHalfEdge(base, twin21)).toBe(he12);

    const coords = new Float32Array([
      base.mesh.cellLon[c0]!, base.mesh.cellLat[c0]!,
      base.mesh.cellLon[c1]!, base.mesh.cellLat[c1]!,
      base.mesh.cellLon[c2]!, base.mesh.cellLat[c2]!,
      base.mesh.cellLon[c3]!, base.mesh.cellLat[c3]!,
    ]);
    const path = new Uint32Array([c0, c1, c2, c3]);
    const openRoute: Route = { ...rail, cellPath: path, coordinates: coords, tunnelSpans: [] };
    const steepOut = stepsTooSteepAsDrawn(base, [openRoute]);
    expect(steepOut.length).toBe(1);

    const tunnelRoute: Route = { ...rail, cellPath: path, coordinates: coords, tunnelSpans: [[0, 3]] };
    const pairProfiles = new Map();
    const overCap = stepsTunnelledOverCap(
      base,
      [tunnelRoute],
      { ...DEFAULT_TRANSPORT_TECH, railMaturity: 0, railTunnels: true },
      new Set(),
      pairProfiles,
    );
    expect(overCap).toEqual([he12]);

    // When the immediate steep step (and neighboring step) are already barred, ring expansion finds the outer step.
    let he01 = -1;
    let he23 = -1;
    for (let k = base.mesh.cellNeighborOffsets[c0]!; k < base.mesh.cellNeighborOffsets[c0 + 1]!; k++) {
      if (base.mesh.cellNeighborIds[k] === c1) he01 = k;
    }
    for (let k = base.mesh.cellNeighborOffsets[c2]!; k < base.mesh.cellNeighborOffsets[c2 + 1]!; k++) {
      if (base.mesh.cellNeighborIds[k] === c3) he23 = k;
    }
    const ringExpanded = stepsTunnelledOverCap(
      base,
      [tunnelRoute],
      { ...DEFAULT_TRANSPORT_TECH, railMaturity: 0, railTunnels: true },
      new Set([he12, he01, he23]),
      pairProfiles,
    );
    expect(ringExpanded).toEqual([]);
    const oneRing = stepsTunnelledOverCap(
      base,
      [tunnelRoute],
      { ...DEFAULT_TRANSPORT_TECH, railMaturity: 0, railTunnels: true },
      new Set([he12, he23]),
      pairProfiles,
    );
    expect(oneRing).toEqual([he01]);
  });
});
