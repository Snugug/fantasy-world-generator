import { type Pt, ringBbox } from '../geom-helpers.js';
import type { BuildCitySiteContextArgs } from './build-city-site-context-args.js';
import type { HarborWaterfront, LocalRailCorridor, LocalRiverRun, LocalRoadCorridor, MeterRingWithBbox } from './get-world-water-index.js';
import type { CitySiteContextIsInRiver } from './is-in-river.js';

/**
 * Part of `buildCitySiteContext`: `scanShoreRings`, `harborWaterfront`, `envMinX`, `envMinY`, `envMaxX`, `envMaxY` and what goes with them.
 */
export function citySiteContextScanShoreRings(args: BuildCitySiteContextArgs, isInRiverPart: CitySiteContextIsInRiver) {
  const { settlement, state } = args;
  const {
    baseRadiusM, bestShore, envelope, fullBoxDryLand, hasHarbor, isInOceanOrLake, isInRiver, isOnBoxEdge, lakeRings, landmassRings,
    localRiverRuns, maxExtentM, shoreSearchRSq,
  } = isInRiverPart;
  const scanShoreRings = (rings: MeterRingWithBbox[], isOcean: boolean, riverMouthClearM: number): void => {
    for (const item of rings) {
      const ring = item.ring;
      const n = ring.length;
      for (let i = 0; i < n; i++) {
        const a = ring[i]!;
        const b = ring[(i + 1) % n]!;
        if (isOnBoxEdge(a, b)) continue;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const l2 = dx * dx + dy * dy;
        if (l2 < 1e-4) continue;
        const uClosest = Math.max(0, Math.min(1, (-a[0] * dx - a[1] * dy) / l2));
        const nearX = a[0] + uClosest * dx;
        const nearY = a[1] + uClosest * dy;
        if (nearX * nearX + nearY * nearY > shoreSearchRSq * 1.44) continue;

        if (riverMouthClearM <= 0 || localRiverRuns.length === 0) {
          const dSq = nearX * nearX + nearY * nearY;
          if (dSq <= shoreSearchRSq && (!bestShore.now || dSq < bestShore.now.distSq)) {
            bestShore.now = { ring, edgeIdx: i, anchor: [nearX, nearY], distSq: dSq, isOcean };
          }
          continue;
        }
        // Sample along shoreline edge so long coastal segments flanking a river mouth are found cleanly
        const edgeLen = Math.sqrt(l2);
        const samples = Math.max(2, Math.min(20, Math.ceil(edgeLen / 55)));
        for (let s = 0; s <= samples; s++) {
          const t = s / samples;
          const cxPt = a[0] + t * dx;
          const cyPt = a[1] + t * dy;
          const dSq = cxPt * cxPt + cyPt * cyPt;
          if (dSq > shoreSearchRSq) continue;
          if (bestShore.now && dSq >= bestShore.now.distSq) continue;
          if (isInRiver(cxPt, cyPt, riverMouthClearM)) continue;
          bestShore.now = { ring, edgeIdx: i, anchor: [cxPt, cyPt], distSq: dSq, isOcean };
        }
      }
    }
  };
  if (!fullBoxDryLand) {
    // Keep ocean/lake port docks & breakwaters clear of river mouths (relaxing only if no open coast exists)
    const mouthClears = localRiverRuns.length > 0 ? [220, 120, 48, 0] : [0];
    for (const clearM of mouthClears) {
      scanShoreRings(landmassRings, true, clearM);
      scanShoreRings(lakeRings, false, clearM);
      if (bestShore.now !== null) break;
    }
  }
  const harborWaterfront: { now: HarborWaterfront | null } = { now: null };
  if (bestShore.now !== null) {
    const foundShore: {
      ring: Pt[];
      edgeIdx: number;
      anchor: Pt;
      distSq: number;
      isOcean: boolean;
    } = bestShore.now;
    const { ring, edgeIdx, anchor, isOcean } = foundShore;
    const n = ring.length;
    const maxArcR = Math.max(480, baseRadiusM.now * 0.85);
    const backPts: Pt[] = [];
    for (let step = 0; step >= -5; step--) {
      const idx = (edgeIdx + step + n) % n;
      const p = ring[idx]!;
      const prev = ring[(idx - 1 + n) % n]!;
      if (Math.hypot(p[0] - anchor[0], p[1] - anchor[1]) > maxArcR) break;
      if (localRiverRuns.length > 0 && isInRiver(p[0], p[1], 18)) break;
      backPts.push([p[0], p[1]]);
      if (isOnBoxEdge(prev, p) && backPts.length >= 1) break;
    }
    backPts.reverse();
    const fwdPts: Pt[] = [];
    for (let step = 1; step <= 6; step++) {
      const idx = (edgeIdx + step + n) % n;
      const p = ring[idx]!;
      const next = ring[(idx + 1) % n]!;
      if (Math.hypot(p[0] - anchor[0], p[1] - anchor[1]) > maxArcR) break;
      if (localRiverRuns.length > 0 && isInRiver(p[0], p[1], 18)) break;
      fwdPts.push([p[0], p[1]]);
      if (step < 6 && isOnBoxEdge(p, next) && fwdPts.length >= 1) break;
    }
    const arc: Pt[] = [...backPts, ...fwdPts];
    const edgeA = ring[edgeIdx]!;
    const edgeB = ring[(edgeIdx + 1) % n]!;
    const edx = edgeB[0] - edgeA[0];
    const edy = edgeB[1] - edgeA[1];
    const elen = Math.hypot(edx, edy) || 1;
    let nx = -edy / elen;
    let ny = edx / elen;
    // Verify normal points from dry land directly into ocean/lake water
    const testPos = isInOceanOrLake(anchor[0] + nx * 18, anchor[1] + ny * 18);
    const testNeg = isInOceanOrLake(anchor[0] - nx * 18, anchor[1] - ny * 18);
    if (!testPos && testNeg) {
      nx = -nx;
      ny = -ny;
    } else if (testPos === testNeg) {
      const farPos = isInOceanOrLake(anchor[0] + nx * 48, anchor[1] + ny * 48);
      const farNeg = isInOceanOrLake(anchor[0] - nx * 48, anchor[1] - ny * 48);
      if (!farPos && farNeg) {
        nx = -nx;
        ny = -ny;
      }
    }
    // Pull anchor 4m inland from raw coast polygon edge so docks straddle shoreline naturally
    const cleanAnchor: Pt = isInOceanOrLake(anchor[0] - nx * 6, anchor[1] - ny * 6)
      ? [anchor[0], anchor[1]]
      : [anchor[0] - nx * 4, anchor[1] - ny * 4];
    harborWaterfront.now = {
      isOcean,
      shoreArc: arc.length >= 2 ? arc : [edgeA, edgeB],
      anchorPoint: cleanAnchor,
      waterNormal: [nx, ny],
      tangentAngleRad: Math.atan2(-nx, ny),
    };

    // Harbor settlements extend their urban perimeter cleanly out to the oceanfront!
    const anchorDist = Math.hypot(anchor[0], anchor[1]);
    if (hasHarbor && anchorDist > 80 && !isInOceanOrLake(0, 0)) {
      const aUx = anchor[0] / anchorDist;
      const aUy = anchor[1] / anchorDist;
      const targetReach = Math.min(7_000, anchorDist + 140);
      envelope.now = envelope.now.map(([vx, vy]) => {
        const vr = Math.hypot(vx, vy) || 1;
        const dot = (vx / vr) * aUx + (vy / vr) * aUy;
        if (dot <= 0.28 || vr >= targetReach) return [vx, vy];
        const blend = (dot - 0.28) / 0.72;
        const newR = vr + (targetReach - vr) * blend;
        return [(vx / vr) * newR, (vy / vr) * newR];
      });
      let sR = 0;
      let mR = 0;
      for (const [x, y] of envelope.now) {
        const r = Math.hypot(x, y);
        sR += r;
        if (r > mR) mR = r;
      }
      baseRadiusM.now = Math.min(7_000, Math.max(120, sR / envelope.now.length));
      maxExtentM.now = Math.min(7_400, Math.max(baseRadiusM.now * 1.35, mR * 1.15));
    }
  } else if (
    (hasHarbor || settlement.physicalForm.terrainFeatures.includes('river-crossing')) &&
    localRiverRuns.length > 0
  ) {
    // River port / wharf along nearest navigable river bank
    let bestRiv: { run: LocalRiverRun; pt: Pt; ux: number; uy: number; dSq: number } | null = null;
    for (const run of localRiverRuns) {
      for (let i = 0; i < run.pts.length - 1; i++) {
        const a = run.pts[i]!;
        const b = run.pts[i + 1]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const l2 = dx * dx + dy * dy;
        if (l2 < 1e-4) continue;
        const u = Math.max(0, Math.min(1, (-a[0] * dx - a[1] * dy) / l2));
        const px = a[0] + u * dx;
        const py = a[1] + u * dy;
        const dSq = px * px + py * py;
        if (!bestRiv || dSq < bestRiv.dSq) {
          const l = Math.sqrt(l2);
          bestRiv = { run, pt: [px, py], ux: dx / l, uy: dy / l, dSq };
        }
      }
    }
    if (bestRiv) {
      const { run, pt, ux, uy } = bestRiv;
      // Pick the riverbank closest to settlement center (fallback: left normal)
      let dryNx = -uy;
      let dryNy = ux;
      if (pt[0] * dryNx + pt[1] * dryNy > 0) {
        dryNx = -dryNx;
        dryNy = -dryNy;
      }
      const bankX = pt[0] + dryNx * run.halfWidthM;
      const bankY = pt[1] + dryNy * run.halfWidthM;
      const waterNx = -dryNx;
      const waterNy = -dryNy;
      harborWaterfront.now = {
        isOcean: false,
        shoreArc: [
          [bankX - ux * 80, bankY - uy * 80],
          [bankX, bankY],
          [bankX + ux * 80, bankY + uy * 80],
        ],
        anchorPoint: [bankX, bankY],
        waterNormal: [waterNx, waterNy],
        tangentAngleRad: Math.atan2(-waterNx, waterNy),
      };
    }
  }
  const [envMinX, envMinY, envMaxX, envMaxY] = ringBbox(envelope.now);
  // Extract incoming regional land roads, rail corridors, airship & teleportation bearings
  const incomingRoads: LocalRoadCorridor[] = [];
  const railCorridors: LocalRailCorridor[] = [];
  const landBearings: number[] = [];
  const railBearings: number[] = [];
  const waterBearings: number[] = [];
  const airshipBearings: number[] = [];
  const teleportBearings: number[] = [];
  const probeDist = Math.min(baseRadiusM.now * 0.4, 250);
  const hasRailEndpoint = { now: false };
  const allRoutesForCity = state.ruralRoutes?.length
    ? [...state.routes, ...state.ruralRoutes]
    : state.routes;
  return {
    airshipBearings, allRoutesForCity, envMaxX, envMaxY, envMinX, envMinY, harborWaterfront, hasRailEndpoint, incomingRoads,
    landBearings, probeDist, railBearings, railCorridors, teleportBearings, waterBearings,
  };
}

export type CitySiteContextScanShoreRings = ReturnType<typeof citySiteContextScanShoreRings>;
