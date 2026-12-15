import { describe, expect, it } from 'vitest';
import {
  computeGroundField,
  getRiverPeakWidthMeters,
  haversineMeters,
  smoothGroundElevation,
  type River,
  type WorldState,
} from '@fantasy-maps/core';
import { generateWorld, synthesizeSettlementGeometry } from '../src/index.js';

function segmentTurnStats(river: River, planetRadiusM: number) {
  const n = river.coordinates.length >> 1;
  let reversalFolds = 0;
  let totalLen = 0;
  const curvatures: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    totalLen += haversineMeters(
      river.coordinates[i * 2]!,
      river.coordinates[i * 2 + 1]!,
      river.coordinates[(i + 1) * 2]!,
      river.coordinates[(i + 1) * 2 + 1]!,
      planetRadiusM,
    );
  }
  const mPerDegLat = (planetRadiusM * Math.PI) / 180;
  for (let i = 1; i < n - 1; i++) {
    const lat = river.coordinates[i * 2 + 1]!;
    const mLon = mPerDegLat * Math.max(0.15, Math.cos((lat * Math.PI) / 180));
    const ax = (river.coordinates[i * 2]! - river.coordinates[(i - 1) * 2]!) * mLon;
    const ay = (river.coordinates[i * 2 + 1]! - river.coordinates[(i - 1) * 2 + 1]!) * mPerDegLat;
    const bx = (river.coordinates[(i + 1) * 2]! - river.coordinates[i * 2]!) * mLon;
    const by = (river.coordinates[(i + 1) * 2 + 1]! - river.coordinates[i * 2 + 1]!) * mPerDegLat;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la < 1 || lb < 1) continue;
    const dot = (ax * bx + ay * by) / (la * lb);
    if (dot <= -0.82) reversalFolds++;
    const cross = (ax * by - ay * bx) / (la * lb);
    const ang = Math.atan2(cross, dot);
    curvatures.push(ang / (0.5 * (la + lb)));
  }
  return { reversalFolds, totalLen, curvatures };
}

describe('realistic meandering, branching, deltaic, estuarine, and waterfall rivers', () => {
  const world: WorldState = generateWorld({
    worldSeed: 2026,
    template: 'continents',
    targetCellCount: 16000,
    polityCount: 6,
    settlementCount: 40,
    transportTech: { rail: false, airship: false, teleportation: false },
  });

  it('produces strong hydraulic width contrast and monotonic main-stem discharge', () => {
    expect(world.rivers.length).toBeGreaterThan(20);
    let minHeadwaterW = Infinity;
    let maxTrunkW = 0;

    for (const r of world.rivers) {
      expect(r.widthMetersAtVertex?.length).toBe(r.dischargeAtVertex.length);
      for (let i = 1; i < r.dischargeAtVertex.length; i++) {
        expect(r.dischargeAtVertex[i]!).toBeGreaterThanOrEqual(r.dischargeAtVertex[i - 1]! - 1e-3);
      }
      const w0 = r.widthMetersAtVertex?.[0] ?? 999;
      if (w0 < minHeadwaterW) minHeadwaterW = w0;
      const peakW = getRiverPeakWidthMeters(r, { mapWidthKm: world.meta.params.mapWidthKm });
      if (peakW > maxTrunkW) maxTrunkW = peakW;
    }

    expect(minHeadwaterW).toBeLessThan(35);
    expect(maxTrunkW).toBeGreaterThan(260);
    expect(maxTrunkW / minHeadwaterW).toBeGreaterThan(8);
  });

  it('eliminates reversal folds and creates non-periodic curvature on major rivers', () => {
    let totalFolds = 0;
    let curvedMajorTrunks = 0;
    for (const r of world.rivers) {
      const { reversalFolds, totalLen, curvatures } = segmentTurnStats(r, world.meta.planetRadiusMeters);
      totalFolds += reversalFolds;
      if (totalLen > 120_000 && curvatures.length > 40) {
        const absK = curvatures.map((k) => Math.abs(k));
        const mean = absK.reduce((a, b) => a + b, 0) / absK.length;
        const variance = absK.reduce((a, b) => a + (b - mean) ** 2, 0) / absK.length;
        const cv = mean > 1e-9 ? Math.sqrt(variance) / mean : 0;
        if (cv > 0.35) curvedMajorTrunks++;
      }
    }
    expect(totalFolds).toBe(0);
    expect(curvedMajorTrunks).toBeGreaterThan(0);
  });

  it('creates acute confluences with explicit parentRiverId links and mouthWaterbodyId = -1', () => {
    const byId = new Map(world.rivers.map((r) => [r.id, r]));
    const tribs = world.rivers.filter((r) => r.mouthWaterbodyId === -1 && r.parentRiverId !== undefined);
    expect(tribs.length).toBeGreaterThan(5);

    let acuteCount = 0;
    for (const t of tribs) {
      const parent = byId.get(t.parentRiverId!);
      expect(parent).toBeDefined();
      const tn = t.coordinates.length >> 1;
      const pIdx = t.confluenceVertexIndex!;
      const pn = parent!.coordinates.length >> 1;
      expect(pIdx).toBeLessThan(pn);
      // Terminal vertex snaps tightly to parent vertex
      const gap = haversineMeters(
        t.coordinates[(tn - 1) * 2]!,
        t.coordinates[(tn - 1) * 2 + 1]!,
        parent!.coordinates[pIdx * 2]!,
        parent!.coordinates[pIdx * 2 + 1]!,
        world.meta.planetRadiusMeters,
      );
      expect(gap).toBeLessThan(250);

      // Measure confluence approach angle against parent downstream tangent
      const mLat = (world.meta.planetRadiusMeters * Math.PI) / 180;
      const lat = parent!.coordinates[pIdx * 2 + 1]!;
      const mLon = mLat * Math.max(0.15, Math.cos((lat * Math.PI) / 180));
      const pLo = Math.max(0, pIdx - 1);
      const pHi = Math.min(pn - 1, pIdx + 1);
      const ux = (parent!.coordinates[pHi * 2]! - parent!.coordinates[pLo * 2]!) * mLon;
      const uy = (parent!.coordinates[pHi * 2 + 1]! - parent!.coordinates[pLo * 2 + 1]!) * mLat;
      const tPrev = Math.max(0, tn - 3);
      const tx = (t.coordinates[(tn - 1) * 2]! - t.coordinates[tPrev * 2]!) * mLon;
      const ty = (t.coordinates[(tn - 1) * 2 + 1]! - t.coordinates[tPrev * 2 + 1]!) * mLat;
      const ul = Math.hypot(ux, uy);
      const tl = Math.hypot(tx, ty);
      if (ul > 1 && tl > 1) {
        const cosA = Math.max(-1, Math.min(1, (ux * tx + uy * ty) / (ul * tl)));
        const deg = (Math.acos(cosA) * 180) / Math.PI;
        if (deg <= 80) acuteCount++;
      }
    }
    expect(acuteCount / tribs.length).toBeGreaterThan(0.8);
  });

  it('generates diverse geomorphic formations: islands/anabranches/braids, deltas/estuaries, waterfalls, and valid bank polygons', () => {
    let channelCount = 0;
    let polyCount = 0;
    let islandHoleCount = 0;
    const mouthKinds = new Set<string>();
    const channelKinds = new Set<string>();

    for (const r of world.rivers) {
      if (r.mouthKind) mouthKinds.add(r.mouthKind);
      for (const ch of r.channels ?? []) {
        channelCount++;
        channelKinds.add(ch.kind);
      }
      for (const poly of r.waterPolygons ?? []) {
        polyCount++;
        expect(poly.outerRing.length).toBeGreaterThanOrEqual(6);
        expect(poly.outerMouthBlend.length).toBe(poly.outerRing.length >> 1);
        expect(poly.islands.length).toBe(poly.islandKinds.length);
        islandHoleCount += poly.islands.length;
      }
    }

    expect(polyCount).toBeGreaterThan(10);
    expect(channelCount).toBeGreaterThan(3);
    expect(islandHoleCount).toBeGreaterThan(0);
    expect(mouthKinds.size).toBeGreaterThanOrEqual(3);
    expect(channelKinds.size).toBeGreaterThanOrEqual(2);
    expect(world.waterfalls?.length ?? 0).toBeGreaterThan(0);

    // Every waterfall references a real river and has a culturally assigned name
    const riverIds = new Set(world.rivers.map((r) => r.id));
    for (const wf of world.waterfalls ?? []) {
      expect(riverIds.has(wf.riverId)).toBe(true);
      expect(wf.dropMeters).toBeGreaterThanOrEqual(11);
      expect(wf.name.length).toBeGreaterThan(3);
    }
  });

  it('synthesizes river settlements cleanly with curving banks and river trade routes', () => {
    const riverRoutes = world.routes.filter((r) => r.medium === 'river');
    expect(riverRoutes.length).toBeGreaterThan(0);

    // No river trade route should cross through a blocking waterfall
    const blockingWfs = (world.waterfalls ?? []).filter((w) => w.blocksNavigation);
    for (const route of riverRoutes) {
      const n = route.coordinates.length >> 1;
      for (const wf of blockingWfs) {
        let minDist = Infinity;
        for (let i = 1; i < n - 1; i++) {
          const d = haversineMeters(
            route.coordinates[i * 2]!,
            route.coordinates[i * 2 + 1]!,
            wf.lon,
            wf.lat,
            world.meta.planetRadiusMeters,
          );
          if (d < minDist) minDist = d;
        }
        // A route can stop near a fall-line settlement, so we check that no interior
        // sequence passes from upstream of the waterfall to downstream of it on the same river.
        if (minDist < 4000) {
          const river = world.rivers.find((r) => r.id === wf.riverId);
          if (river) {
            const rvCount = river.coordinates.length >> 1;
            const upIdx = Math.max(0, wf.vertexIndex - 3);
            const dnIdx = Math.min(rvCount - 1, wf.vertexIndex + 3);
            let nearUp = false;
            let nearDn = false;
            for (let i = 0; i < n; i++) {
              const lon = route.coordinates[i * 2]!;
              const lat = route.coordinates[i * 2 + 1]!;
              if (
                haversineMeters(lon, lat, river.coordinates[upIdx * 2]!, river.coordinates[upIdx * 2 + 1]!, world.meta.planetRadiusMeters) < 3500
              ) {
                nearUp = true;
              }
              if (
                haversineMeters(lon, lat, river.coordinates[dnIdx * 2]!, river.coordinates[dnIdx * 2 + 1]!, world.meta.planetRadiusMeters) < 3500
              ) {
                nearDn = true;
              }
            }
            expect(nearUp && nearDn).toBe(false);
          }
        }
      }
    }

    // Synthesize first 3 settlements to ensure city site context handles new RiverWaterPolygons
    for (const s of world.settlements.slice(0, 3)) {
      const geom = synthesizeSettlementGeometry(world, s);
      expect(geom.buildings.length).toBeGreaterThan(0);
    }
  });

  it('maintains zero reversal folds and valid rivers across pangea, archipelago, and shattered templates', () => {
    for (const template of ['pangea', 'archipelago', 'shattered'] as const) {
      const w = generateWorld({
        worldSeed: 1337,
        template,
        targetCellCount: 6000,
        polityCount: 4,
        settlementCount: 16,
        transportTech: { rail: false, airship: false, teleportation: false },
      });
      expect(w.rivers.length).toBeGreaterThan(5);
      let folds = 0;
      for (const r of w.rivers) {
        folds += segmentTurnStats(r, w.meta.planetRadiusMeters).reversalFolds;
      }
      expect(folds).toBe(0);
    }
  });

  it('enforces zero river crossings, bounded lake sizes, off-center springs, and true waterfall drops', () => {
    const segCross = (
      ax: number, ay: number, bx: number, by: number,
      cx: number, cy: number, dx: number, dy: number,
    ) => {
      const ccw = (p1x: number, p1y: number, p2x: number, p2y: number, p3x: number, p3y: number) =>
        (p3y - p1y) * (p2x - p1x) > (p2y - p1y) * (p3x - p1x);
      return ccw(ax, ay, cx, cy, dx, dy) !== ccw(bx, by, cx, cy, dx, dy)
        && ccw(ax, ay, bx, by, cx, cy) !== ccw(ax, ay, bx, by, dx, dy);
    };

    // 1. Zero self-crossings and zero non-endpoint river-river crossings
    let selfCrossings = 0;
    let riverCrossings = 0;
    for (const r of world.rivers) {
      const c = r.coordinates;
      const n = c.length >> 1;
      for (let i = 0; i < n - 1; i++) {
        for (let j = i + 3; j < n - 1; j++) {
          if (segCross(c[i * 2]!, c[i * 2 + 1]!, c[i * 2 + 2]!, c[i * 2 + 3]!, c[j * 2]!, c[j * 2 + 1]!, c[j * 2 + 2]!, c[j * 2 + 3]!)) {
            selfCrossings++;
          }
        }
      }
    }
    for (let a = 0; a < world.rivers.length; a++) {
      const ca = world.rivers[a]!.coordinates;
      const na = ca.length >> 1;
      for (let b = a + 1; b < world.rivers.length; b++) {
        const cb = world.rivers[b]!.coordinates;
        const nb = cb.length >> 1;
        for (let i = 0; i < na - 2; i++) {
          for (let j = 0; j < nb - 2; j++) {
            if (segCross(ca[i * 2]!, ca[i * 2 + 1]!, ca[i * 2 + 2]!, ca[i * 2 + 3]!, cb[j * 2]!, cb[j * 2 + 1]!, cb[j * 2 + 2]!, cb[j * 2 + 3]!)) {
              riverCrossings++;
            }
          }
        }
      }
    }
    expect(selfCrossings).toBe(0);
    expect(riverCrossings).toBe(0);

    // 2. Lakes stay bounded to realistic continental sizes (no 90-120+ cell inland seas)
    for (const wb of world.waterbodies) {
      if (wb.kind === 'ocean') continue;
      let cells = 0;
      for (let c = 0; c < world.mesh.cellCount; c++) {
        if (world.cells.waterbodyId[c] === wb.id) cells++;
      }
      expect(cells).toBeLessThanOrEqual(24);
    }

    // 3. Every waterfall sits on a genuine continuous incised terrain drop (matching its 4-regime kind)
    //    and is ordered upstream -> downstream along its river
    const groundField = computeGroundField(world);
    const nearestCellEuclid = (lon: number, lat: number) => {
      let best = 0;
      let bestD = Infinity;
      for (let c = 0; c < world.mesh.cellCount; c++) {
        const d = (world.mesh.cellLon[c]! - lon) ** 2 + (world.mesh.cellLat[c]! - lat) ** 2;
        if (d < bestD) { bestD = d; best = c; }
      }
      return best;
    };
    const sampleGround = (lon: number, lat: number) =>
      smoothGroundElevation(world, groundField, nearestCellEuclid(lon, lat), lon, lat);
    const lastVertByRiver = new Map<number, number>();
    for (const wf of world.waterfalls ?? []) {
      const rv = world.rivers.find((r) => r.id === wf.riverId)!;
      const n = rv.coordinates.length >> 1;
      const vi = wf.vertexIndex;
      const prevVi = lastVertByRiver.get(wf.riverId);
      if (prevVi !== undefined) {
        expect(vi).toBeGreaterThan(prevVi);
      }
      lastVertByRiver.set(wf.riverId, vi);

      // Strictly downhill locally across the knickpoint crest
      const upIdx = Math.max(0, vi - 2);
      const dnIdx = Math.min(n - 1, vi + 2);
      const localUp = sampleGround(rv.coordinates[upIdx * 2]!, rv.coordinates[upIdx * 2 + 1]!);
      const localDn = sampleGround(rv.coordinates[dnIdx * 2]!, rv.coordinates[dnIdx * 2 + 1]!);
      expect(localUp).toBeGreaterThan(localDn);

      // Continuous incised-profile drop over the ±1600 m knickpoint window meets per-regime physical floors
      let lo = vi;
      let accUp = 0;
      while (lo > 0 && accUp < 1600) {
        accUp += haversineMeters(
          rv.coordinates[(lo - 1) * 2]!,
          rv.coordinates[(lo - 1) * 2 + 1]!,
          rv.coordinates[lo * 2]!,
          rv.coordinates[lo * 2 + 1]!,
          world.meta.planetRadiusMeters,
        );
        lo--;
      }
      let hi = vi;
      let accDn = 0;
      while (hi + 1 < n && accDn < 1600) {
        accDn += haversineMeters(
          rv.coordinates[hi * 2]!,
          rv.coordinates[hi * 2 + 1]!,
          rv.coordinates[(hi + 1) * 2]!,
          rv.coordinates[(hi + 1) * 2 + 1]!,
          world.meta.planetRadiusMeters,
        );
        hi++;
      }
      const contDrop =
        sampleGround(rv.coordinates[lo * 2]!, rv.coordinates[lo * 2 + 1]!) -
        sampleGround(rv.coordinates[hi * 2]!, rv.coordinates[hi * 2 + 1]!);
      const minDropForKind =
        wf.kind === 'plunge' ? 24 : wf.kind === 'cascade' || wf.kind === 'cataract' ? 14 : 8;
      expect(contDrop).toBeGreaterThanOrEqual(minDropForKind);
    }

    // 4. Watermills never sit on headwater spring sources
    for (const site of world.ruralSites ?? []) {
      if (site.kind !== 'watermill') continue;
      for (const r of world.rivers) {
        const dSrc = haversineMeters(site.lon, site.lat, r.coordinates[0]!, r.coordinates[1]!, world.meta.planetRadiusMeters);
        expect(dSrc).toBeGreaterThanOrEqual(1000);
      }
    }
  });
});
