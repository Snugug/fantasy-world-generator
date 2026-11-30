import { distPointToSegmentSq, pointInPoly, polygonCentroid, type Pt } from '../geom-helpers.js';
import type { StationLayout } from '../station-layout.js';
import type { BuildCitySiteContextArgs } from './build-city-site-context-args.js';
import type { RoadGateEntry } from './get-world-water-index.js';
import type { CitySiteContextIsInRiver } from './is-in-river.js';
import type { CitySiteContextScanShoreRings } from './scan-shore-rings.js';
import type { CitySiteContextWaterBearingRad } from './water-bearing-rad.js';

/**
 * Part of `buildCitySiteContext`: `envSafeRSq`, `isInsideEnvelope`, `streetAxisStyle`, `streetAxisSpec`, `primaryAxisRad`, `isRectGridStyle` and what goes with them.
 */
export function citySiteContextPushGateEntry(
  args: BuildCitySiteContextArgs, isInRiverPart: CitySiteContextIsInRiver, scanShoreRingsPart: CitySiteContextScanShoreRings,
  waterBearingRadPart: CitySiteContextWaterBearingRad,
) {
  const { settlement, state } = args;
  const {
    baseRadiusM, contourAngleRad, envelope, isInOceanOrLake, isInRiver, isInWater, localRiverRuns, mPerDegLat, mPerDegLon, palimpsest,
  } = isInRiverPart;
  const {
    envMaxX, envMaxY, envMinX, envMinY, harborWaterfront, incomingRoads, landBearings, railBearings, railCorridors,
  } = scanShoreRingsPart;
  const { center, dryEnvelope, railStationMode, waterBearingRad } = waterBearingRadPart;
  if (isInOceanOrLake(0, 0)) {
    const dc = polygonCentroid(dryEnvelope.now);
    if (!isInWater(dc[0], dc[1])) {
      center.now = dc;
    } else if (waterBearingRad !== null) {
      const landAngle = waterBearingRad + Math.PI;
      for (const d of [0.18, 0.35, 0.55, 0.75]) {
        const cx = Math.cos(landAngle) * baseRadiusM.now * d;
        const cy = Math.sin(landAngle) * baseRadiusM.now * d;
        if (!isInWater(cx, cy)) {
          center.now = [cx, cy];
          break;
        }
      }
    }
  } else if (isInRiver(0, 0, 24)) {
    // Shift civic center cleanly onto solid dry riverbank so the central plaza & intersections never sit in the river
    let bestSegA: Pt | null = null;
    let bestSegB: Pt | null = null;
    let bestHalfW = 24;
    let bestDSq = Infinity;
    for (const run of localRiverRuns) {
      for (let i = 0; i < run.pts.length - 1; i++) {
        const a = run.pts[i]!;
        const b = run.pts[i + 1]!;
        const dSq = distPointToSegmentSq(0, 0, a[0], a[1], b[0], b[1]);
        if (dSq < bestDSq) {
          bestDSq = dSq;
          bestSegA = a;
          bestSegB = b;
          bestHalfW = run.halfWidthM;
        }
      }
    }
    if (bestSegA && bestSegB) {
      const dx = bestSegB[0] - bestSegA[0];
      const dy = bestSegB[1] - bestSegA[1];
      const l = Math.hypot(dx, dy) || 1;
      const shift = bestHalfW + Math.max(70, Math.min(145, baseRadiusM.now * 0.08));
      const c1: Pt = [(-dy / l) * shift, (dx / l) * shift];
      const c2: Pt = [(dy / l) * shift, (-dx / l) * shift];
      if (!isInWater(c1[0], c1[1], 20)) center.now = c1;
      else if (!isInWater(c2[0], c2[1], 20)) center.now = c2;
      else if (!isInWater(c1[0], c1[1], 8)) center.now = c1;
      else if (!isInWater(c2[0], c2[1], 8)) center.now = c2;
    }
  }
  // O(1) inscribed-circle fast-path for `isInsideEnvelope` centered on finalized `center`
  let envSafeRSq = 0;
  if (envelope.now.length >= 3 && pointInPoly(center.now[0], center.now[1], envelope.now)) {
    let minD2 = Infinity;
    for (let i = 0, n = envelope.now.length, j = n - 1; i < n; j = i++) {
      const a = envelope.now[j]!;
      const b = envelope.now[i]!;
      const d2 = distPointToSegmentSq(center.now[0], center.now[1], a[0], a[1], b[0], b[1]);
      if (d2 < minD2) minD2 = d2;
    }
    envSafeRSq = minD2 * 0.98;
  }
  const isInsideEnvelope = (x: number, y: number): boolean => {
    const dx = x - center.now[0];
    const dy = y - center.now[1];
    if (dx * dx + dy * dy <= envSafeRSq) return true;
    return x >= envMinX && x <= envMaxX && y >= envMinY && y <= envMaxY && pointInPoly(x, y, envelope.now);
  };
  const streetAxisStyle = palimpsest.streetStyle();
  const streetAxisSpec = palimpsest.streetStyleSpec();
  const primaryAxisRad = { now: contourAngleRad };
  if (streetAxisSpec.tileAnchor.snapAxesToIncomingRoutes && landBearings.length > 0) {
    primaryAxisRad.now = landBearings[0]!;
  } else if (
    streetAxisStyle === 'east-asian' ||
    streetAxisStyle === 'mississippian' ||
    streetAxisStyle === 'central-mexican'
  ) {
    primaryAxisRad.now = 0; // cardinal / astronomical axis
  } else if (
    harborWaterfront.now &&
    (streetAxisStyle === 'norse-scandinavian' || streetAxisStyle === 'polynesian')
  ) {
    primaryAxisRad.now =
      Math.atan2(harborWaterfront.now.waterNormal[1], harborWaterfront.now.waterNormal[0]) + Math.PI * 0.5;
  } else if (
    waterBearingRad !== null &&
    (streetAxisStyle === 'norse-scandinavian' || streetAxisStyle === 'polynesian')
  ) {
    primaryAxisRad.now = waterBearingRad + Math.PI * 0.5;
  }
  // Exact circle-crossing gate entries right at the city wall / outer ring
  const isRectGridStyle =
    streetAxisSpec.streetPattern === 'orthogonal-grid' ||
    streetAxisSpec.streetPattern === 'cardinal-ward-grid';
  const handOffFrac = isRectGridStyle ? 0.85 : 0.78;
  const roadHandOffRadiusM = Math.max(120, Math.min(baseRadiusM.now * handOffFrac, baseRadiusM.now - 16));
  const roadGateEntries: RoadGateEntry[] = [];
  const pushGateEntry = (entry: RoadGateEntry): void => {
    if (
      roadGateEntries.some(
        (g) => Math.hypot(g.pos[0] - entry.pos[0], g.pos[1] - entry.pos[1]) < Math.max(28, roadHandOffRadiusM * 0.08),
      )
    ) {
      return;
    }
    roadGateEntries.push(entry);
  };
  for (const road of incomingRoads) {
    let foundOnCircle = false;
    const pts = road.pts;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const A = dx * dx + dy * dy;
      if (A < 1e-8) continue;
      const B = 2 * (a[0] * dx + a[1] * dy);
      const C = a[0] * a[0] + a[1] * a[1] - roadHandOffRadiusM * roadHandOffRadiusM;
      const disc = B * B - 4 * A * C;
      if (disc < 0) continue;
      const sqrtD = Math.sqrt(disc);
      for (const t of [(-B - sqrtD) / (2 * A), (-B + sqrtD) / (2 * A)]) {
        if (t >= -1e-6 && t <= 1 + 1e-6) {
          const tc = Math.max(0, Math.min(1, t));
          const gx = a[0] + tc * dx;
          const gy = a[1] + tc * dy;
          foundOnCircle = true;
          pushGateEntry({
            routeId: road.routeId,
            pos: [gx, gy],
            angleRad: Math.atan2(gy, gx),
            widthM: road.widthM,
            surface: road.surface,
          });
        }
      }
    }
    if (!foundOnCircle) {
      const gx = Math.cos(road.entryAngleRad) * roadHandOffRadiusM;
      const gy = Math.sin(road.entryAngleRad) * roadHandOffRadiusM;
      pushGateEntry({
        routeId: road.routeId,
        pos: [gx, gy],
        angleRad: road.entryAngleRad,
        widthM: road.widthM,
        surface: road.surface,
      });
    }
  }
  // Compute distinct, dry, non-singularity physical transit hubs (harbor, rail, skyport, teleportation)
  const usedHubPositions: Pt[] = [];
  const harborHubMeters: { now: Pt | null } = { now: null };
  const harborDeflectRadiusM = { now: 0 };
  if (harborWaterfront.now) {
    const approachDist = harborWaterfront.now.isOcean ? 62 : 16;
    const hx = harborWaterfront.now.anchorPoint[0] + harborWaterfront.now.waterNormal[0] * approachDist;
    const hy = harborWaterfront.now.anchorPoint[1] + harborWaterfront.now.waterNormal[1] * approachDist;
    harborHubMeters.now = [hx, hy];
    harborDeflectRadiusM.now = Math.min(9_200, Math.max(baseRadiusM.now * 1.30, Math.hypot(hx, hy) * 2.45));
    usedHubPositions.push([harborWaterfront.now.anchorPoint[0], harborWaterfront.now.anchorPoint[1]]);
  }
  const isInsideDry = (x: number, y: number): boolean =>
    dryEnvelope.now.length >= 3 ? pointInPoly(x, y, dryEnvelope.now) : isInsideEnvelope(x, y);
  const avgAngle = (angles: ReadonlyArray<number>, fallback: number): number => {
    if (angles.length === 0) return fallback;
    let sx = 0;
    let sy = 0;
    for (const a of angles) {
      sx += Math.cos(a);
      sy += Math.sin(a);
    }
    return Math.hypot(sx, sy) > 1e-4 ? Math.atan2(sy, sx) : angles[0]!;
  };
  // The station's rail node: where its stretches of track end (the first rail route naming it, as
  // tiles/src/city-tile.ts finds it). The overworld line is bent about it onto the hub, so the hub
  // sits near it where it can.
  const railNode: { now: Pt | null } = { now: null };
  for (const route of state.routes) {
    if (route.medium !== 'rail') continue;
    const c = route.coordinates;
    if (c.length < 4) continue;
    let lon: number | null = null;
    let lat: number | null = null;
    if (route.fromSettlementId === settlement.id) {
      lon = c[0]!;
      lat = c[1]!;
    } else if (route.toSettlementId === settlement.id) {
      lon = c[c.length - 2]!;
      lat = c[c.length - 1]!;
    }
    if (lon === null || lat === null) continue;
    railNode.now = [(lon - settlement.lon) * mPerDegLon, (lat - settlement.lat) * mPerDegLat];
    break;
  }
  const railHubMeters: { now: Pt | null } = { now: null };
  const railHubAngleRad = { now: railCorridors[0]?.tangentAngleRad ?? railBearings[0] ?? primaryAxisRad.now + Math.PI * 0.25 };
  const railSideNormal: { now: Pt } = { now: [-Math.sin(railHubAngleRad.now), Math.cos(railHubAngleRad.now)] };
  const railDeflectRadiusM = { now: 0 };
  const stationLayout: { now: StationLayout | null } = { now: null };
  const hasRailHub = railStationMode.now !== 'none';
  const railIsThrough = railStationMode.now === 'through' || railStationMode.now === 'central';
  const isCentralStation = railStationMode.now === 'central';
  return {
    avgAngle, harborDeflectRadiusM, harborHubMeters, hasRailHub, isCentralStation, isInsideDry, isInsideEnvelope, primaryAxisRad,
    railDeflectRadiusM, railHubAngleRad, railHubMeters, railIsThrough, railNode, railSideNormal, roadGateEntries, roadHandOffRadiusM,
    stationLayout, usedHubPositions,
  };
}

export type CitySiteContextPushGateEntry = ReturnType<typeof citySiteContextPushGateEntry>;
