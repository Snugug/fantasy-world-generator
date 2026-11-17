import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  computeWorldBounds,
  DEFAULT_TRANSPORT_TECH,
  haversineMeters,
  lonLatToMercatorNormalized,
  type Route,
  type WorldState,
} from '@fantasy-maps/core';
import {
  generateWorld,
  RAILWAY_ENGINEERING_RULES,
  rebuildTransportNetworks,
} from '../src/index.js';
import { roadComponents } from '../src/land-routes.js';
import { BULK_EXPORTER_SHARE, bulkExporterIds } from '../src/bulk-exporters.js';
import {
  SKYPORT_POPULATION_SCALE,
  computeCityMetrics,
  sharesRoadComponentWithAnother,
} from '../src/transport-networks.js';
import { computeDryLandComponents } from '../src/road-graph.js';
import { hashWorldState } from './helpers/hash-world.js';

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

function segmentsProperlyCross(
  a0: [number, number],
  a1: [number, number],
  b0: [number, number],
  b1: [number, number],
): boolean {
  const eps = 1e-7;
  if (
    Math.hypot(a0[0] - b0[0], a0[1] - b0[1]) < eps ||
    Math.hypot(a0[0] - b1[0], a0[1] - b1[1]) < eps ||
    Math.hypot(a1[0] - b0[0], a1[1] - b0[1]) < eps ||
    Math.hypot(a1[0] - b1[0], a1[1] - b1[1]) < eps
  ) {
    return false;
  }
  const cross = (
    ox: number,
    oy: number,
    px: number,
    py: number,
    qx: number,
    qy: number,
  ): number => (px - ox) * (qy - oy) - (py - oy) * (qx - ox);

  const d1 = cross(a0[0], a0[1], a1[0], a1[1], b0[0], b0[1]);
  const d2 = cross(a0[0], a0[1], a1[0], a1[1], b1[0], b1[1]);
  const d3 = cross(b0[0], b0[1], b1[0], b1[1], a0[0], a0[1]);
  const d4 = cross(b0[0], b0[1], b1[0], b1[1], a1[0], a1[1]);
  return ((d1 > 1e-12 && d2 < -1e-12) || (d1 < -1e-12 && d2 > 1e-12)) &&
    ((d3 > 1e-12 && d4 < -1e-12) || (d3 < -1e-12 && d4 > 1e-12));
}

describe('Civil-Engineered Railway Network & Track Alignment', () => {
  it('codifies explicit railway engineering parameters with zero political border penalty', () => {
    expect(RAILWAY_ENGINEERING_RULES).toBeDefined();
    expect(RAILWAY_ENGINEERING_RULES.rulingGradient).toBeGreaterThan(0.01);
    expect(RAILWAY_ENGINEERING_RULES.rulingGradient).toBeLessThanOrEqual(0.03);
    expect(RAILWAY_ENGINEERING_RULES.politicalBorderPenalty).toBe(1.0);
    expect(RAILWAY_ENGINEERING_RULES.sharedTrackCostMultiplier).toBeLessThanOrEqual(0.15);
    expect(RAILWAY_ENGINEERING_RULES.parallelCorridorPenalty).toBeGreaterThanOrEqual(3.0);
    expect(RAILWAY_ENGINEERING_RULES.minCapitalDivergenceDeg).toBeLessThanOrEqual(40);
    expect(RAILWAY_ENGINEERING_RULES.maxJunctionTurnoutDeflectionDeg).toBeLessThanOrEqual(82);
    expect(RAILWAY_ENGINEERING_RULES.maxRunningDeflectionDeg).toBeLessThanOrEqual(100);
    expect(RAILWAY_ENGINEERING_RULES.maxRenderedVertexDeflectionDeg).toBeLessThanOrEqual(14);
  });

  it('maintains smooth curvature with zero angled corners along tracks and through degree-2 stations, and zero mid-span track crossings', () => {
    // Seeds whose road network carries rail under the road-component rule (§6.9).
    for (const seed of [2026, 13, 31]) {
      const world = generateWorld({
        worldSeed: seed,
        template: 'old-world',
        targetCellCount: 3600,
        polityCount: 6,
        settlementCount: 48,
      });
      const railRoutes = world.routes.filter((r) => r.medium === 'rail');
      expect(railRoutes.length).toBeGreaterThanOrEqual(4);

      // 1. Every interior vertex along every rail polyline has gentle curvature (zero angled corners)
      for (const r of railRoutes) {
        const pts = toMercatorPolyline(r.coordinates);
        expect(pts.length).toBeGreaterThanOrEqual(6);
        for (let i = 1; i < pts.length - 1; i++) {
          const defl = segmentDeflectionDeg(pts[i - 1]!, pts[i]!, pts[i + 1]!);
          expect(defl).toBeLessThanOrEqual(14);
        }
      }

      // 2. Station track geometry:
      //    - If two routes share the exact same physical branch into `sid` (physical degree 1), they must overlap bit-exactly (~180°).
      //    - If `sid` has 2 distinct physical tracks (physical degree 2 through-station), they must pass smoothly through `sid` (<= 18°).
      const incidentBySettlement = new Map<number, typeof railRoutes>();
      for (const r of railRoutes) {
        const listA = incidentBySettlement.get(r.fromSettlementId) ?? [];
        listA.push(r);
        incidentBySettlement.set(r.fromSettlementId, listA);
        const listB = incidentBySettlement.get(r.toSettlementId) ?? [];
        listB.push(r);
        incidentBySettlement.set(r.toSettlementId, listB);
      }

      for (const [sid, inc] of incidentBySettlement.entries()) {
        const distinctNeighbors: Array<[number, number]> = [];
        let stationPt: [number, number] | null = null;
        for (const r of inc) {
          const poly = toMercatorPolyline(r.coordinates);
          const dep = r.fromSettlementId === sid ? poly : [...poly].reverse();
          stationPt = dep[0]!;
          const nb = dep[1]!;
          if (!distinctNeighbors.some((p) => Math.hypot(p[0] - nb[0], p[1] - nb[1]) < 1e-6)) {
            distinctNeighbors.push(nb);
          }
        }
        if (stationPt && distinctNeighbors.length === 2) {
          // Arriving from distinctNeighbors[0] -> stationPt -> departing to distinctNeighbors[1]
          const throughDefl = segmentDeflectionDeg(
            distinctNeighbors[0]!,
            stationPt,
            distinctNeighbors[1]!,
          );
          expect(
            throughDefl,
            `seed=${seed} sid=${sid} inc=${inc.map((r) => `${r.id}:${r.fromSettlementId}->${r.toSettlementId}`).join(',')}`,
          ).toBeLessThanOrEqual(18);
        }
      }

      // 3. Zero non-shared mid-span crossings across the entire rendered rail network
      const uniqueSegs = new Map<
        string,
        { a: [number, number]; b: [number, number]; info: string }
      >();
      const qKey = (p: [number, number]): string =>
        `${Math.round(p[0] * 1e6)}:${Math.round(p[1] * 1e6)}`;
      for (const r of railRoutes) {
        const pts = toMercatorPolyline(r.coordinates);
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i]!;
          const b = pts[i + 1]!;
          if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-8) continue;
          const ka = qKey(a);
          const kb = qKey(b);
          const edgeKey = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
          if (!uniqueSegs.has(edgeKey)) {
            uniqueSegs.set(edgeKey, {
              a,
              b,
              info: `r${r.id}(${r.fromSettlementId}->${r.toSettlementId})[${i}/${pts.length - 1}]`,
            });
          }
        }
      }
      const segList = [...uniqueSegs.values()];
      const crossingDetails: string[] = [];
      for (let i = 0; i < segList.length; i++) {
        const s1 = segList[i]!;
        for (let j = i + 1; j < segList.length; j++) {
          const s2 = segList[j]!;
          if (segmentsProperlyCross(s1.a, s1.b, s2.a, s2.b)) {
            crossingDetails.push(
              `seed=${seed} ${s1.info} (${s1.a[0].toFixed(6)},${s1.a[1].toFixed(6)}->${s1.b[0].toFixed(6)},${s1.b[1].toFixed(6)}) X ${s2.info} (${s2.a[0].toFixed(6)},${s2.a[1].toFixed(6)}->${s2.b[0].toFixed(6)},${s2.b[1].toFixed(6)})`,
            );
          }
        }
      }
      expect(crossingDetails).toEqual([]);
    }
  });

  it('builds smooth rails, shared King’s Roads, comprehensive sea/estuary lanes, point-to-point gravity skyways, and zero-hop K_n teleportation meshes', () => {
    const bounds = computeWorldBounds({
      aspect: '16:9',
      mapWidthKm: 12000,
      climateBand: 'temperate',
    });
    const world = generateWorld({
      worldSeed: 215935,
      template: 'shattered',
      aspectPreset: '16:9',
      formatId: '16:9',
      orientation: 'landscape',
      rotationQuarterTurns: 2,
      mapWidthKm: 12000,
      climateBand: 'temperate',
      temperatureOffsetC: 0,
      bounds,
      polityCount: 8,
      settlementCount: 80,
    });
    const settlementById = new Map(world.settlements.map((s) => [s.id, s]));

    // 1. Every rail route has smooth <= 14° vertex deflections & detours around steep mountain ranges
    //    (never running consecutive cells > 1650m through high alpine massifs!)
    const railRoutes = world.routes.filter((r) => r.medium === 'rail');
    for (const r of railRoutes) {
      const pts = toMercatorPolyline(r.coordinates);
      for (let i = 1; i < pts.length - 1; i++) {
        expect(
          segmentDeflectionDeg(pts[i - 1]!, pts[i]!, pts[i + 1]!),
          `r${r.id}(${r.fromSettlementId}->${r.toSettlementId})[${i}/${pts.length - 1}]`,
        ).toBeLessThanOrEqual(14.0);
      }
      for (let k = 0; k < r.cellPath.length - 1; k++) {
        const elA = world.cells.elevationMeters[r.cellPath[k]!]!;
        const elB = world.cells.elevationMeters[r.cellPath[k + 1]!]!;
        expect(elA > 1650 && elB > 1650).toBe(false);
      }
    }

    // 2. Teleportation circles: EVERY polity capital has a Teleportation Circle connecting it directly
    //    to all other capitals in a zero-hop complete graph (K_n) with 0 bulk trade traffic!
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

    // 4. Whatever airship routes exist serve only capital or provincial skyports (§6.9 allows none)
    const airRoutes = world.routes.filter((r) => r.medium === 'airship');
    for (const r of airRoutes) {
      const sa = settlementById.get(r.fromSettlementId)!;
      const sb = settlementById.get(r.toSettlementId)!;
      expect(['capital', 'provincial']).toContain(sa.administrativeTier);
      expect(['capital', 'provincial']).toContain(sb.administrativeTier);
    }

    // 5. Sea & river-estuary routes connect nearly all ocean-bordering harbor settlements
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

    // 6. Three-tier road network (`paved-road`, `unpaved-road`, `trail`)
    const landRoutes = world.routes.filter((r) => r.medium === 'land');
    expect(landRoutes.some((r) => r.surface === 'paved-road')).toBe(true);
    expect(landRoutes.some((r) => r.surface === 'unpaved-road')).toBe(true);
    expect(landRoutes.some((r) => r.surface === 'trail')).toBe(true);

    // 7. Bounded open-terrain road stretch: no absurd detour over the land network between inland
    //    lowland settlements within 600 km of each other. Measured at Task 10: 32 pairs, max 2.38x,
    //    p95 1.94x; the limit is 3x, and the check must see at least 10 pairs to mean anything.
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
      const q: Array<[number, number]> = [[a.cellId, 0]];
      while (q.length > 0) {
        let bi = 0;
        for (let k = 1; k < q.length; k++) if (q[k]![1] < q[bi]![1]) bi = k;
        const [u, ud] = q[bi]!;
        q[bi] = q[q.length - 1]!;
        q.pop();
        if (ud > (distMap.get(u) ?? Infinity) || ud > 2_000_000) continue;
        for (const [v, wgt] of landCellAdj.get(u) ?? []) {
          const nd = ud + wgt;
          if (nd < (distMap.get(v) ?? Infinity)) {
            distMap.set(v, nd);
            q.push([v, nd]);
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
    expect(checkedPairs).toBeGreaterThanOrEqual(10);
    expect(excessiveOpenDetours).toBe(0);

    // 8. Interior provincial seats exist (not exclusively a coastal ring)
    const coastalCellSet = new Set(coastalSettlements.map((s) => s.cellId));
    const interiorProvincials = world.settlements.filter(
      (s) => s.administrativeTier === 'provincial' && !coastalCellSet.has(s.cellId),
    );
    expect(interiorProvincials.length).toBeGreaterThanOrEqual(2);
  });

  it('produces 100% bit-identical deterministic road, sea, rail, skyway, and teleportation routes across runs', () => {
    const cfg = {
      worldSeed: 215935,
      template: 'shattered' as const,
      targetCellCount: 4000,
      polityCount: 8,
      settlementCount: 65,
    };
    const a = generateWorld(cfg);
    const b = generateWorld(cfg);
    expect(a.routes.length).toBe(b.routes.length);
    for (let i = 0; i < a.routes.length; i++) {
      const ra = a.routes[i]!;
      const rb = b.routes[i]!;
      expect(ra.id).toBe(rb.id);
      expect(ra.medium).toBe(rb.medium);
      expect(ra.surface).toBe(rb.surface);
      expect(ra.fromSettlementId).toBe(rb.fromSettlementId);
      expect(ra.toSettlementId).toBe(rb.toSettlementId);
      expect(Array.from(ra.cellPath)).toEqual(Array.from(rb.cellPath));
      expect(Array.from(ra.coordinates)).toEqual(Array.from(rb.coordinates));
    }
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

let defaultWorld: WorldState | null = null;
const world2026 = (): WorldState => (defaultWorld ??= generateWorld({ worldSeed: 2026 }));

describe('Transport technology: road-component rail, rail-gated skyports, toggles and rebuild', () => {
  it('every rail route joins settlements in one road component', () => {
    const w = world2026();
    const rail = w.routes.filter((r) => r.medium === 'rail');
    expect(rail.length).toBeGreaterThan(0);
    const comp = roadComponents(w);
    for (const r of rail) {
      const a = comp.get(r.fromSettlementId);
      const b = comp.get(r.toSettlementId);
      expect(a, `rail ${r.id} from ${r.fromSettlementId} is on no road component`).toBeDefined();
      expect(b, `rail ${r.id} to ${r.toSettlementId} is on no road component`).toBeDefined();
      expect(a, `rail ${r.id} ${r.fromSettlementId}->${r.toSettlementId}`).toBe(b);
    }
  }, 120_000);

  it('every skyport settlement is a rail endpoint when rail is on', () => {
    const w = world2026();
    const skyports = settlementsWith(w, 'skyport');
    expect(skyports.length).toBeGreaterThan(0);
    const railEnds = endpointsOf(w, 'rail');
    for (const id of skyports) expect(railEnds.has(id), `skyport ${id}`).toBe(true);
    for (const id of endpointsOf(w, 'airship')) expect(railEnds.has(id), `airship end ${id}`).toBe(true);
  }, 120_000);

  it('with rail off and airships on, every skyport settlement shares a road component with another settlement', () => {
    const w = generateWorld({
      worldSeed: 2026,
      transportTech: { ...DEFAULT_TRANSPORT_TECH, rail: false },
    });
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

  it('the rail-off skyport rule needs a road component holding at least two settlements', () => {
    // 1 and 2 share component 1; 3 is alone on its component; 4 is on no road at all.
    const eligible = sharesRoadComponentWithAnother(new Map([[1, 1], [2, 1], [3, 3]]));
    expect([1, 2, 3, 4].map(eligible)).toEqual([true, true, false, false]);
  });

  it('skyport ranking uses each settlement\'s real population, not a constant per tier', () => {
    const w = world2026();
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
    const w = world2026();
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

  it.each(['rail', 'airship', 'teleportation'] as const)(
    '%s off yields no routes or institutions of that kind',
    (k) => {
      const inst = { rail: 'rail-station', airship: 'skyport', teleportation: 'teleportation-circle' }[k];
      const on = world2026();
      expect(on.routes.some((r) => r.medium === k)).toBe(true);
      expect(on.settlements.some((s) => s.institutions.some((i) => i.kind === inst))).toBe(true);
      const w = generateWorld({ worldSeed: 2026, transportTech: { ...DEFAULT_TRANSPORT_TECH, [k]: false } });
      expect(w.routes.some((r) => r.medium === k)).toBe(false);
      expect(w.settlements.some((s) => s.institutions.some((i) => i.kind === inst))).toBe(false);
    },
    120_000,
  );

  it('all three off still generates land, sea and river routes', () => {
    const w = generateWorld({
      worldSeed: 2026,
      transportTech: { rail: false, airship: false, teleportation: false },
    });
    for (const m of ['land', 'sea', 'river'] as const) {
      expect(w.routes.some((r) => r.medium === m), m).toBe(true);
    }
    for (const m of ['rail', 'airship', 'teleportation'] as const) {
      expect(w.routes.some((r) => r.medium === m), m).toBe(false);
    }
    for (const kind of ['rail-station', 'skyport', 'teleportation-circle']) {
      expect(settlementsWith(w, kind), kind).toEqual([]);
    }
    const on = world2026();
    expect(hashRoutes(w.routes.filter(isUpstream))).toBe(hashRoutes(on.routes.filter(isUpstream)));
  }, 120_000);

  it('rebuilding from rail matches a fresh generation and leaves roads untouched', () => {
    const on = generateWorld({ worldSeed: 2026 });
    expect(on.routes.some((r) => r.medium === 'rail')).toBe(true);
    const landBefore = hashRoutes(on.routes.filter(isUpstream));
    on.meta.params.transportTech.rail = false;
    rebuildTransportNetworks(on, 'rail');
    const fresh = generateWorld({
      worldSeed: 2026,
      transportTech: { ...DEFAULT_TRANSPORT_TECH, rail: false },
    });
    expect(hashWorldState(on)).toBe(hashWorldState(fresh));
    expect(hashRoutes(on.routes.filter(isUpstream))).toBe(landBefore);
  }, 120_000);

  it('rebuilding from airship leaves rail routes untouched', () => {
    const on = generateWorld({ worldSeed: 2026 });
    const rail = on.routes.filter((r) => r.medium === 'rail');
    expect(rail.length).toBeGreaterThan(0);
    const railBefore = hashRoutes(rail);
    on.meta.params.transportTech.airship = false;
    rebuildTransportNetworks(on, 'airship');
    expect(on.routes.some((r) => r.medium === 'airship')).toBe(false);
    expect(on.routes.some((r) => r.medium === 'teleportation')).toBe(true);
    const fresh = generateWorld({
      worldSeed: 2026,
      transportTech: { ...DEFAULT_TRANSPORT_TECH, airship: false },
    });
    expect(hashWorldState(on)).toBe(hashWorldState(fresh));
    expect(hashRoutes(on.routes.filter((r) => r.medium === 'rail'))).toBe(railBefore);
  }, 120_000);

  it('rebuilding from rail with unchanged toggles reproduces the same world', () => {
    const w = generateWorld({ worldSeed: 2026 });
    const before = hashWorldState(w);
    rebuildTransportNetworks(w, 'rail');
    expect(hashWorldState(w)).toBe(before);
  }, 120_000);

  it('a pinned rail route survives its toggle being switched off and keeps its stations', () => {
    const w = generateWorld({ worldSeed: 2026 });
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
