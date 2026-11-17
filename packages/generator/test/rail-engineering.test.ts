import { describe, expect, it } from 'vitest';
import { computeWorldBounds, haversineMeters, lonLatToMercatorNormalized } from '@fantasy-maps/core';
import {
  computeSettlementCommodityProfiles,
  generateWorld,
  RAILWAY_ENGINEERING_RULES,
} from '../src/index.js';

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

  it('connects all polities sharing a landmass into unified cross-border continental rail networks (including at 80 settlements)', () => {
    for (const [seed, template] of [
      [2026, 'mediterranean'],
      [908626, 'old-world'],
      [2026, 'continents'],
      [77, 'pangea'],
    ] as const) {
      const world = generateWorld({
        worldSeed: seed,
        template,
        targetCellCount: 4000,
        polityCount: 8,
        settlementCount: 80,
      });
      const settlementById = new Map(world.settlements.map((s) => [s.id, s]));
      const railRoutes = world.routes.filter((r) => r.medium === 'rail');
      expect(railRoutes.length).toBeGreaterThanOrEqual(6);

      // Compute dry-land connected components of Voronoi cells
      const n = world.mesh.cellCount;
      const landComp = new Int32Array(n).fill(-1);
      let nextComp = 0;
      for (let c = 0; c < n; c++) {
        if (
          landComp[c] !== -1 ||
          world.cells.elevationMeters[c]! < 0 ||
          world.cells.waterbodyId[c] !== -1
        ) {
          continue;
        }
        const compId = nextComp++;
        const queue = [c];
        landComp[c] = compId;
        for (let q = 0; q < queue.length; q++) {
          const cur = queue[q]!;
          const s = world.mesh.cellNeighborOffsets[cur]!;
          const e = world.mesh.cellNeighborOffsets[cur + 1]!;
          for (let i = s; i < e; i++) {
            const nb = world.mesh.cellNeighborIds[i]!;
            if (
              landComp[nb] === -1 &&
              world.cells.elevationMeters[nb]! >= 0 &&
              world.cells.waterbodyId[nb] === -1
            ) {
              landComp[nb] = compId;
              queue.push(nb);
            }
          }
        }
      }

      // Build polity-to-polity rail adjacency via shared rail network components
      const railCompParent = new Map<number, number>();
      const findRailComp = (sid: number): number => {
        let cur = sid;
        while (railCompParent.has(cur) && railCompParent.get(cur)! !== cur) {
          cur = railCompParent.get(cur)!;
        }
        return cur;
      };
      const unionRailComp = (a: number, b: number): void => {
        const ra = findRailComp(a);
        const rb = findRailComp(b);
        if (ra !== rb) railCompParent.set(ra, rb);
      };
      for (const s of world.settlements) railCompParent.set(s.id, s.id);
      let crossBorderCount = 0;
      for (const r of railRoutes) {
        unionRailComp(r.fromSettlementId, r.toSettlementId);
        const sa = settlementById.get(r.fromSettlementId)!;
        const sb = settlementById.get(r.toSettlementId)!;
        const pols = new Set<number>();
        if (sa.polityId > 0) pols.add(sa.polityId);
        if (sb.polityId > 0) pols.add(sb.polityId);
        for (const cid of r.cellPath) {
          if (world.cells.polityId[cid]! > 0) pols.add(world.cells.polityId[cid]!);
        }
        if (pols.size >= 2) crossBorderCount++;
      }

      expect(crossBorderCount).toBeGreaterThanOrEqual(3);

      // Every landmass component with >= 2 polity capitals must link all its capitals into ONE connected rail network!
      const capitalsByLandmass = new Map<number, number[]>();
      for (const p of world.polities) {
        const cap = settlementById.get(p.capitalSettlementId);
        if (!cap) continue;
        const lc = landComp[cap.cellId]!;
        if (lc < 0) continue;
        const list = capitalsByLandmass.get(lc) ?? [];
        list.push(cap.id);
        capitalsByLandmass.set(lc, list);
      }

      for (const [, capIds] of capitalsByLandmass.entries()) {
        if (capIds.length < 2) continue;
        const root = findRailComp(capIds[0]!);
        for (const cid of capIds) {
          expect(findRailComp(cid)).toBe(root);
        }
      }
    }
  });

  it('maintains smooth curvature with zero angled corners along tracks and through degree-2 stations, and zero mid-span track crossings', () => {
    for (const seed of [2026, 42, 88]) {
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

  it('establishes Capitals as multi-line radial hubs and connects major grain, lumber, and mining producer towns', () => {
    const world = generateWorld({
      worldSeed: 2026,
      template: 'continents',
      targetCellCount: 4500,
      polityCount: 8,
      settlementCount: 65,
    });
    const profiles = computeSettlementCommodityProfiles(world);
    const railRoutes = world.routes.filter((r) => r.medium === 'rail');
    const railDegree = new Map<number, number>();
    const onRailCells = new Set<number>();

    for (const r of railRoutes) {
      railDegree.set(r.fromSettlementId, (railDegree.get(r.fromSettlementId) ?? 0) + 1);
      railDegree.set(r.toSettlementId, (railDegree.get(r.toSettlementId) ?? 0) + 1);
      for (const cid of r.cellPath) onRailCells.add(cid);
    }

    const capitals = world.settlements.filter((s) => s.administrativeTier === 'capital');
    const multiLineCapitals = capitals.filter((c) => (railDegree.get(c.id) ?? 0) >= 2);
    expect(multiLineCapitals.length).toBeGreaterThanOrEqual(Math.min(3, capitals.length));

    const strategicNonCapitals = world.settlements.filter(
      (s) =>
        s.administrativeTier !== 'capital' &&
        profiles.get(s.id)?.isStrategicCommodityTown === true,
    );
    expect(strategicNonCapitals.length).toBeGreaterThanOrEqual(2);
    const connectedStrategic = strategicNonCapitals.filter(
      (s) => (railDegree.get(s.id) ?? 0) >= 1 || onRailCells.has(s.cellId),
    );
    expect(connectedStrategic.length / strategicNonCapitals.length).toBeGreaterThanOrEqual(0.5);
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

    // 3. Organic 5-Tier Transport Hierarchy:
    //    dirt/trail -> paved-road -> railway -> skyway -> teleportation circle
    const pavedCityIds = new Set<number>();
    const landRoutes = world.routes.filter((r) => r.medium === 'land');
    for (const r of landRoutes) {
      if (r.surface === 'paved-road') {
        pavedCityIds.add(r.fromSettlementId);
        pavedCityIds.add(r.toSettlementId);
      }
    }
    expect(pavedCityIds.size).toBeGreaterThanOrEqual(capitals.length);

    // Count physical rail cell-graph degree at every rail-served settlement:
    // Any degree-1 rail terminal MUST have a paved road (unpaved towns can only be degree>=2 waystations!)
    const railCellNeighbors = new Map<number, Set<number>>();
    const railCityIds = new Set<number>();
    for (const r of railRoutes) {
      railCityIds.add(r.fromSettlementId);
      railCityIds.add(r.toSettlementId);
      for (let k = 0; k < r.cellPath.length - 1; k++) {
        const u = r.cellPath[k]!;
        const v = r.cellPath[k + 1]!;
        let su = railCellNeighbors.get(u);
        if (!su) {
          su = new Set<number>();
          railCellNeighbors.set(u, su);
        }
        su.add(v);
        let sv = railCellNeighbors.get(v);
        if (!sv) {
          sv = new Set<number>();
          railCellNeighbors.set(v, sv);
        }
        sv.add(u);
      }
    }
    for (const sid of railCityIds) {
      const s = settlementById.get(sid)!;
      const physDeg = railCellNeighbors.get(s.cellId)?.size ?? 0;
      if (physDeg <= 1) {
        expect(
          pavedCityIds.has(sid),
          `degree-1 rail terminal ${s.name} (${sid}) must have a paved road`,
        ).toBe(true);
      }
    }

    // 4. Airships serve ONLY Major Skyports sitting atop the paved+rail (or island port) hierarchy
    const airRoutes = world.routes.filter((r) => r.medium === 'airship');
    const airDegree = new Map<number, number>();
    for (const r of airRoutes) {
      const sa = settlementById.get(r.fromSettlementId)!;
      const sb = settlementById.get(r.toSettlementId)!;
      expect(['capital', 'provincial']).toContain(sa.administrativeTier);
      expect(['capital', 'provincial']).toContain(sb.administrativeTier);
      airDegree.set(sa.id, (airDegree.get(sa.id) ?? 0) + 1);
      airDegree.set(sb.id, (airDegree.get(sb.id) ?? 0) + 1);
    }
    const maxAirDeg = Math.max(...airDegree.values());
    expect(maxAirDeg).toBeGreaterThanOrEqual(3);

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

    // 6. Coherent 3-tier road network (`paved-road`, `unpaved-road`, `trail`) with zero orphan paved islands
    expect(landRoutes.some((r) => r.surface === 'paved-road')).toBe(true);
    expect(landRoutes.some((r) => r.surface === 'unpaved-road')).toBe(true);
    expect(landRoutes.some((r) => r.surface === 'trail')).toBe(true);

    const pavedAdjCells = new Map<number, number[]>();
    for (const r of landRoutes) {
      if (r.surface !== 'paved-road') continue;
      for (let k = 0; k < r.cellPath.length - 1; k++) {
        const u = r.cellPath[k]!;
        const v = r.cellPath[k + 1]!;
        let au = pavedAdjCells.get(u);
        if (!au) {
          au = [];
          pavedAdjCells.set(u, au);
        }
        au.push(v);
        let av = pavedAdjCells.get(v);
        if (!av) {
          av = [];
          pavedAdjCells.set(v, av);
        }
        av.push(u);
      }
    }
    const capitalCellSet = new Set(capitals.map((c) => c.cellId));
    const seenPaved = new Set<number>();
    for (const startC of pavedAdjCells.keys()) {
      if (seenPaved.has(startC)) continue;
      const queue = [startC];
      seenPaved.add(startC);
      let hasCap = false;
      for (let qi = 0; qi < queue.length; qi++) {
        const cur = queue[qi]!;
        if (capitalCellSet.has(cur)) hasCap = true;
        for (const nb of pavedAdjCells.get(cur) ?? []) {
          if (!seenPaved.has(nb)) {
            seenPaved.add(nb);
            queue.push(nb);
          }
        }
      }
      expect(hasCap).toBe(true);
    }

    // 7. Bounded open-terrain road stretch (no absurd 10x+ detours between close flat inland burgs)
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
        if (d > 200_000) continue;
        const rd = distMap.get(b.cellId) ?? Infinity;
        if (rd < Infinity && rd / d > 4.5) {
          excessiveOpenDetours++;
        }
      }
    }
    expect(excessiveOpenDetours).toBe(0);

    // 8. Interior provincial seats & domestic interior paved arteries (not exclusively a coastal ring)
    const coastalCellSet = new Set(coastalSettlements.map((s) => s.cellId));
    const interiorProvincials = world.settlements.filter(
      (s) => s.administrativeTier === 'provincial' && !coastalCellSet.has(s.cellId),
    );
    expect(interiorProvincials.length).toBeGreaterThanOrEqual(2);

    const pavedRoutes = landRoutes.filter((r) => r.surface === 'paved-road');
    const pavedTouchingInterior = pavedRoutes.filter(
      (r) =>
        !coastalCellSet.has(settlementById.get(r.fromSettlementId)!.cellId) ||
        !coastalCellSet.has(settlementById.get(r.toSettlementId)!.cellId),
    );
    const pavedBothInterior = pavedRoutes.filter(
      (r) =>
        !coastalCellSet.has(settlementById.get(r.fromSettlementId)!.cellId) &&
        !coastalCellSet.has(settlementById.get(r.toSettlementId)!.cellId),
    );
    expect(pavedTouchingInterior.length / Math.max(1, pavedRoutes.length)).toBeGreaterThanOrEqual(
      0.25,
    );
    expect(pavedBothInterior.length).toBeGreaterThanOrEqual(2);

    // 9. Rural trails avoid stepping directly across strict mountain summit cone peaks
    let trailSummitCrossings = 0;
    for (const r of landRoutes) {
      if (r.surface !== 'trail') continue;
      for (let k = 1; k < r.cellPath.length - 1; k++) {
        const cid = r.cellPath[k]!;
        const el = world.cells.elevationMeters[cid]!;
        if (el < 700) continue;
        const st = world.mesh.cellNeighborOffsets[cid]!;
        const en = world.mesh.cellNeighborOffsets[cid + 1]!;
        let higher = 0;
        let maxDrop = 0;
        for (let ni = st; ni < en; ni++) {
          const ne = world.cells.elevationMeters[world.mesh.cellNeighborIds[ni]!]!;
          if (ne > el) higher++;
          maxDrop = Math.max(maxDrop, el - Math.max(0, ne));
        }
        if (higher === 0 && maxDrop >= 80) {
          trailSummitCrossings++;
        }
      }
    }
    expect(trailSummitCrossings).toBe(0);

    // 10. King's Paved Highways stay in valleys and plains (never climbing mountain crests/peaks)
    for (const r of pavedRoutes) {
      const sa = settlementById.get(r.fromSettlementId)!;
      const sb = settlementById.get(r.toSettlementId)!;
      const hasHighlandCapital =
        (sa.administrativeTier === 'capital' && world.cells.elevationMeters[sa.cellId]! > 380) ||
        (sb.administrativeTier === 'capital' && world.cells.elevationMeters[sb.cellId]! > 380);
      if (hasHighlandCapital) continue;
      for (let k = 0; k < r.cellPath.length; k++) {
        const cid = r.cellPath[k]!;
        const el = world.cells.elevationMeters[cid]!;
        expect(el).toBeLessThanOrEqual(440);
        if (k > 0 && k < r.cellPath.length - 1 && el >= 500) {
          const st = world.mesh.cellNeighborOffsets[cid]!;
          const en = world.mesh.cellNeighborOffsets[cid + 1]!;
          let higher = 0;
          let sum = 0;
          let cnt = 0;
          let minDry = Infinity;
          for (let ni = st; ni < en; ni++) {
            const nb = world.mesh.cellNeighborIds[ni]!;
            const ne = world.cells.elevationMeters[nb]!;
            if (ne > el) higher++;
            if (ne >= 0 && world.cells.waterbodyId[nb] === -1) {
              sum += ne;
              cnt++;
              if (ne < minDry) minDry = ne;
            }
          }
          const meanNb = cnt > 0 ? sum / cnt : 0;
          const maxDrop = el - (Number.isFinite(minDry) ? minDry : 0);
          const isPeakOrRidge =
            (higher === 0 && maxDrop >= 65) ||
            (higher === 1 && (el > meanNb + 55 || maxDrop >= 110));
          expect(isPeakOrRidge).toBe(false);
        }
      }
    }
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
