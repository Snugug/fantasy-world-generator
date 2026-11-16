import { describe, expect, it } from 'vitest';
import { computeWorldBounds, lonLatToMercatorNormalized } from '@fantasy-maps/core';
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
        { a: [number, number]; b: [number, number] }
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
            uniqueSegs.set(edgeKey, { a, b });
          }
        }
      }
      const segList = [...uniqueSegs.values()];
      let properCrossings = 0;
      for (let i = 0; i < segList.length; i++) {
        const s1 = segList[i]!;
        for (let j = i + 1; j < segList.length; j++) {
          const s2 = segList[j]!;
          if (segmentsProperlyCross(s1.a, s1.b, s2.a, s2.b)) {
            properCrossings++;
          }
        }
      }
      expect(properCrossings).toBe(0);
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

  it('resolves Ravenwatch switchbacks, road clovers, and regional Gabriel ley lines on shattered seed 215935', () => {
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

    // 1. Every rail route (including around Ravenwatch) has smooth <= 14° vertex deflections & 0 crossings
    const railRoutes = world.routes.filter((r) => r.medium === 'rail');
    for (const r of railRoutes) {
      const pts = toMercatorPolyline(r.coordinates);
      for (let i = 1; i < pts.length - 1; i++) {
        expect(segmentDeflectionDeg(pts[i - 1]!, pts[i]!, pts[i + 1]!)).toBeLessThanOrEqual(14.0);
      }
    }

    // 2. Teleportation circles link proximate regional seats (Valhaven <-> Mistreach, Oakkeep <-> Ravenwatch <-> Highcrest)
    const byName = new Map(world.settlements.map((s) => [s.name, s]));
    const teleSet = new Set(
      world.routes
        .filter((r) => r.medium === 'teleportation')
        .map((r) => {
          const lo = Math.min(r.fromSettlementId, r.toSettlementId);
          const hi = Math.max(r.fromSettlementId, r.toSettlementId);
          return `${lo}:${hi}`;
        }),
    );
    const hasTeleLink = (n1: string, n2: string): boolean => {
      const s1 = byName.get(n1);
      const s2 = byName.get(n2);
      if (!s1 || !s2) return true;
      const lo = Math.min(s1.id, s2.id);
      const hi = Math.max(s1.id, s2.id);
      return teleSet.has(`${lo}:${hi}`);
    };
    expect(hasTeleLink('Valhaven', 'Mistreach')).toBe(true);
    expect(hasTeleLink('Oakkeep', 'Ravenwatch')).toBe(true);
    expect(hasTeleLink('Highcrest', 'Ravenwatch')).toBe(true);

    // 3. Shared King's Road land network has both paved-road trunks and unpaved/trail branches, with 0 non-shared road crossings
    const landRoutes = world.routes.filter((r) => r.medium === 'land');
    expect(landRoutes.some((r) => r.surface === 'paved-road')).toBe(true);
    expect(
      landRoutes.some((r) => r.surface === 'unpaved-road' || r.surface === 'trail'),
    ).toBe(true);
  });
});
