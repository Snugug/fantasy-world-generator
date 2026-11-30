import { distPointToSegmentSq, pointInPoly, type Pt, segmentIntersection } from '../geom-helpers.js';
import type { GenerateStreetNetworkArgs } from './generate-street-network-args.js';
import type { RawStreetLine } from './raw-street-line.js';
import type { CityStreetTier } from '@fantasy-maps/core';

/**
 * Part of `generateStreetNetwork`: `center`, `baseRadiusM`, `scaleBand`, `primaryAxisRad`, `contourAngleRad`, `styleSpec` and what goes with them.
 */
export function streetNetworkIsInRailEminentDomain(args: GenerateStreetNetworkArgs) {
  const { ctx } = args;
  const { center, baseRadiusM, scaleBand, primaryAxisRad, contourAngleRad } = ctx;
  const styleSpec = ctx.palimpsest.streetStyleSpec();
  const rawLines: RawStreetLine[] = [];
  const gatePoints: Array<{ pos: Pt; angleRad: number }> = [];
  const [cx, cy] = center;
  const isVillage = scaleBand === 'village';
  const isMetropolis = scaleBand === 'metropolis';
  const ringCount = isVillage ? 1 : scaleBand === 'town' ? 2 : isMetropolis ? 4 : 3;
  const allowAlley = !isVillage;
  const innerRingR = Math.max(60, Math.min(baseRadiusM * (isVillage ? 0.28 : 0.23), 260));
  const outerRingR = baseRadiusM * 0.76;
  // Fast inscribed circle for dryEnvelope interior test
  const dryInnerRSq = { now: 0 };
  if (ctx.dryEnvelope.length >= 3 && pointInPoly(cx, cy, ctx.dryEnvelope)) {
    let minD2 = Infinity;
    for (let i = 0, n = ctx.dryEnvelope.length, j = n - 1; i < n; j = i++) {
      const a = ctx.dryEnvelope[j]!;
      const b = ctx.dryEnvelope[i]!;
      const ddx = b[0] - a[0];
      const ddy = b[1] - a[1];
      const l2 = ddx * ddx + ddy * ddy;
      const u = l2 > 1e-8 ? Math.max(0, Math.min(1, ((cx - a[0]) * ddx + (cy - a[1]) * ddy) / l2)) : 0;
      const d2 = (cx - (a[0] + u * ddx)) ** 2 + (cy - (a[1] + u * ddy)) ** 2;
      if (d2 < minD2) minD2 = d2;
    }
    dryInnerRSq.now = minD2 * 0.98;
  }
  const emittedBridges: Array<{ tier: 'bridge'; pts: Pt[]; widthM: number; mid: Pt }> = [];
  // Eminent-domain railway right-of-way & station precinct mask:
  // Secondary streets & alleys terminate cleanly at the vegetated rail embankment instead of slicing
  // through the tracks/station every block, while major arterials still provide grade-separated crossings.
  const railBlockSegs: Array<[number, number, number, number, number, number, number, number]> = [];
  const railBMinX = { now: Infinity };
  const railBMinY = { now: Infinity };
  const railBMaxX = { now: -Infinity };
  const railBMaxY = { now: -Infinity };
  const railCorridorHalfW = ctx.railStationMode === 'central' ? 20 : 16;
  const railCorridorHalfWSq = railCorridorHalfW * railCorridorHalfW;
  if (ctx.deflectedRailCorridors.length > 0) {
    const bound = baseRadiusM * 1.15;
    for (const corrPts of ctx.deflectedRailCorridors) {
      for (let i = 0; i < corrPts.length - 1; i++) {
        const a = corrPts[i]!;
        const b = corrPts[i + 1]!;
        const minX = a[0] < b[0] ? a[0] : b[0];
        const maxX = a[0] > b[0] ? a[0] : b[0];
        const minY = a[1] < b[1] ? a[1] : b[1];
        const maxY = a[1] > b[1] ? a[1] : b[1];
        if (maxX < -bound || minX > bound || maxY < -bound || minY > bound) continue;
        railBlockSegs.push([a[0], a[1], b[0], b[1], minX, minY, maxX, maxY]);
        if (minX < railBMinX.now) railBMinX.now = minX;
        if (minY < railBMinY.now) railBMinY.now = minY;
        if (maxX > railBMaxX.now) railBMaxX.now = maxX;
        if (maxY > railBMaxY.now) railBMaxY.now = maxY;
      }
    }
  }
  // The station's own footprint (tracks, platforms, throats, goods yard) keeps every street off it:
  // streets are cut against it once laid out (below).
  const station = ctx.station;
  const teleportHubPos = ctx.transitHubs.teleportHubMeters;
  const skyportHubPos = ctx.transitHubs.skyportHubMeters;
  const teleportPrecinctRSq = 34 * 34;
  const skyportPrecinctRSq = 36 * 36;
  const isInRailEminentDomain = (
    x: number,
    y: number,
    tier: CityStreetTier,
    allowStation: boolean,
  ): boolean => {
    if (tier === 'secondary' || tier === 'alley') {
      if (!allowStation && teleportHubPos) {
        const dx = x - teleportHubPos[0];
        const dy = y - teleportHubPos[1];
        if (dx * dx + dy * dy <= teleportPrecinctRSq) return true;
      }
      if (!allowStation && skyportHubPos) {
        const dx = x - skyportHubPos[0];
        const dy = y - skyportHubPos[1];
        if (dx * dx + dy * dy <= skyportPrecinctRSq) return true;
      }
      // Keep minor alleys strictly outside the vegetated rail embankment; allow secondary collector
      // streets/rings to cross outside the station precinct so outer wards never become severed.
      if (
        tier === 'alley' &&
        railBlockSegs.length > 0 &&
        x >= railBMinX.now - railCorridorHalfW &&
        x <= railBMaxX.now + railCorridorHalfW &&
        y >= railBMinY.now - railCorridorHalfW &&
        y <= railBMaxY.now + railCorridorHalfW
      ) {
        for (let i = 0; i < railBlockSegs.length; i++) {
          const s = railBlockSegs[i]!;
          if (
            x < s[4] - railCorridorHalfW ||
            x > s[6] + railCorridorHalfW ||
            y < s[5] - railCorridorHalfW ||
            y > s[7] + railCorridorHalfW
          ) {
            continue;
          }
          if (distPointToSegmentSq(x, y, s[0], s[1], s[2], s[3]) <= railCorridorHalfWSq) {
            return true;
          }
        }
      }
      return false;
    }
    return false;
  };
  /** Whether an alley segment meets every rail piece within the corridor of it at 30° or more (or none). */
  const alleyCrossesRail = (a: Pt, b: Pt): boolean => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-9) return false;
    const ux = (b[0] - a[0]) / len;
    const uy = (b[1] - a[1]) / len;
    const minSin = 0.5;
    const pad = railCorridorHalfW;
    for (const s of railBlockSegs) {
      if (Math.max(a[0], b[0]) < s[4] - pad || Math.min(a[0], b[0]) > s[6] + pad) continue;
      if (Math.max(a[1], b[1]) < s[5] - pad || Math.min(a[1], b[1]) > s[7] + pad) continue;
      // Within the corridor of this piece somewhere along the alley?
      const near =
        segmentIntersection(a[0], a[1], b[0], b[1], s[0], s[1], s[2], s[3]) !== null ||
        distPointToSegmentSq(a[0], a[1], s[0], s[1], s[2], s[3]) <= railCorridorHalfWSq ||
        distPointToSegmentSq(b[0], b[1], s[0], s[1], s[2], s[3]) <= railCorridorHalfWSq ||
        distPointToSegmentSq(s[0], s[1], a[0], a[1], b[0], b[1]) <= railCorridorHalfWSq ||
        distPointToSegmentSq(s[2], s[3], a[0], a[1], b[0], b[1]) <= railCorridorHalfWSq;
      if (!near) continue;
      const rl = Math.hypot(s[2] - s[0], s[3] - s[1]);
      if (rl < 1e-9) continue;
      if (Math.abs(ux * (s[3] - s[1]) - uy * (s[2] - s[0])) / rl < minSin) return false;
    }
    return true;
  };
  return {
    alleyCrossesRail, allowAlley, baseRadiusM, center, contourAngleRad, cx, cy, dryInnerRSq, emittedBridges, gatePoints, innerRingR,
    isInRailEminentDomain, isVillage, outerRingR, primaryAxisRad, railBMaxX, railBMaxY, railBMinX, railBMinY, railBlockSegs,
    railCorridorHalfW, rawLines, ringCount, scaleBand, skyportHubPos, station, teleportHubPos,
  };
}

export type StreetNetworkIsInRailEminentDomain = ReturnType<typeof streetNetworkIsInRailEminentDomain>;
