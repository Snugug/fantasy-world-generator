import {
  encodeMeterPolyline,
  type CityLandmarkFeature,
  type CityRailCrossing,
  type CityStreetSegment,
  type CityStreetTier,
  type Prng,
} from '@fantasy-maps/core';
import {
  distPointToSegmentSq,
  pointInPoly,
  polylineLength,
  segmentIntersection,
  type Pt,
} from './geom-helpers.js';
import type { CitySiteContext } from './site-context.js';
import { LANDMARK_STREET_MARGIN_M, landmarkPartRing, railStationBuilding, transitPrecinctRadiusM } from './landmarks.js';
import { onStationFootprint, onStationPlatform, onStationStreetBlock, segmentNearStation, STATION_TRACK_DRAW_WIDTH_M } from './station-layout.js';
import type { CityStyleProfile } from './style-profiles.js';

/** Width of a railway bridge's parapet and the deck beside the track, each side, metres. E. */
const RAIL_BRIDGE_PARAPET_M = 1.5;

export interface RailStationAnchor {
  pos: Pt;
  angleRad: number;
  isThrough: boolean;
  mode: 'terminus' | 'through' | 'central';
  sideNormal: Pt;
}

/** A street line as laid out, in local metres. */
export interface RawStreetLine {
  tier: CityStreetTier;
  pts: Pt[];
  widthM: number;
  freight?: boolean;
  /** Drawn over a railway the street crosses (core CityStreetSegment.railCrossing); `carries`: the tier of the street it carries. */
  railCrossing?: CityRailCrossing;
  carries?: CityStreetTier;
}

export interface StreetNetworkResult {
  streets: CityStreetSegment[];
  rawLines: RawStreetLine[];
  gatePoints: Array<{ pos: Pt; angleRad: number }>;
  railAnchor: RailStationAnchor | null;
  /** Connects placed key institutions (transit hubs & major/monumental landmarks) to the main paved road network. */
  connectKeyLandmarks?: (landmarks: ReadonlyArray<CityLandmarkFeature>) => void;
}

function angularDist(a: number, b: number): number {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
}

export function generateStreetNetwork(
  ctx: CitySiteContext,
  profile: CityStyleProfile,
  rng: Prng,
): StreetNetworkResult {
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
  let dryInnerRSq = 0;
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
    dryInnerRSq = minD2 * 0.98;
  }

  const emittedBridges: Array<{ tier: 'bridge'; pts: Pt[]; widthM: number; mid: Pt }> = [];

  // Eminent-domain railway right-of-way & station precinct mask:
  // Secondary streets & alleys terminate cleanly at the vegetated rail embankment instead of slicing
  // through the tracks/station every block, while major arterials still provide grade-separated crossings.
  const railBlockSegs: Array<[number, number, number, number, number, number, number, number]> = [];
  let railBMinX = Infinity;
  let railBMinY = Infinity;
  let railBMaxX = -Infinity;
  let railBMaxY = -Infinity;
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
        if (minX < railBMinX) railBMinX = minX;
        if (minY < railBMinY) railBMinY = minY;
        if (maxX > railBMaxX) railBMaxX = maxX;
        if (maxY > railBMaxY) railBMaxY = maxY;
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
        x >= railBMinX - railCorridorHalfW &&
        x <= railBMaxX + railCorridorHalfW &&
        y >= railBMinY - railCorridorHalfW &&
        y <= railBMaxY + railCorridorHalfW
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

  /**
   * Clips a polyline strictly to dry land (ALL styles, including naga-amphibious!) and emits
   * exact bank-snapped bridges ONLY when an actual dry road crosses a river cleanly from dry
   * bank A to dry bank B inside the city. Zero floating or misaligned bridges!
   */
  const addLine = (
    tier: CityStreetTier,
    pts: Pt[],
    widthM: number,
    checkDry = true,
    clipToCity = true,
    allowStation = false,
  ): void => {
    if (pts.length < 2) return;
    const checkWater = checkDry && tier !== 'bridge' && tier !== 'canopy-walk' && tier !== 'subterranean';
    const checkRail =
      ((tier === 'secondary' || tier === 'alley') &&
        (railBlockSegs.length > 0 || teleportHubPos !== null || skyportHubPos !== null));
    const allowBridge =
      checkWater &&
      ctx.localRiverRuns.length > 0 &&
      (tier === 'arterial' || tier === 'secondary' || tier === 'causeway');

    const insideEnv = (x: number, y: number): boolean => {
      if (!clipToCity || ctx.dryEnvelope.length < 3) return true;
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= dryInnerRSq) return true;
      return pointInPoly(x, y, ctx.dryEnvelope);
    };

    const hasWaterHazard = checkWater && (ctx.hasOceanOrLakeWater || ctx.localRiverRuns.length > 0);
    if (!hasWaterHazard && !clipToCity && !checkRail) {
      rawLines.push({ tier, pts, widthM });
      return;
    }

    const bisect = (okPt: Pt, badPt: Pt, pred: (x: number, y: number) => boolean): Pt => {
      let ax = okPt[0];
      let ay = okPt[1];
      let bx = badPt[0];
      let by = badPt[1];
      for (let it = 0; it < 6; it++) {
        const mx = (ax + bx) * 0.5;
        const my = (ay + by) * 0.5;
        if (pred(mx, my)) {
          ax = mx;
          ay = my;
        } else {
          bx = mx;
          by = my;
        }
      }
      return [ax, ay];
    };

    const isPointOk = (x: number, y: number, segWaterFree: boolean, segRailFree: boolean): boolean => {
      if (!insideEnv(x, y)) return false;
      if (!segRailFree && isInRailEminentDomain(x, y, tier, allowStation)) return false;
      if (segWaterFree) return true;
      // Quantize to 0.25m Int16 grid so shoreline endpoints never round across the ocean edge
      const qx = Math.round(x * 4) / 4;
      const qy = Math.round(y * 4) / 4;
      return ctx.isDry(x, y, 0.5) && (!ctx.hasOceanOrLakeWater || !ctx.isInOceanOrLake(qx, qy));
    };

    let run: Pt[] = [];
    let wasOk = false;
    let prevPt: Pt = pts[0]!;
    let prevSegWaterFree = false;
    let prevSegRailFree = true;

    // Pending river crossing tracked directly along this road's dry Bank-A -> River -> Bank-B sequence
    let crossing: { pIn: Pt; bankALen: number } | null = null;
    let activeBankBBridge: { pIn: Pt; pOut: Pt; bankALen: number } | null = null;

    const finalizeRun = (): void => {
      if (run.length >= 2) {
        const len = polylineLength(run);
        if (len >= 5) {
          rawLines.push({ tier, pts: run, widthM });
          if (activeBankBBridge && len >= 6 && activeBankBBridge.bankALen >= 6) {
            const { pIn, pOut } = activeBankBBridge;
            const bdx = pOut[0] - pIn[0];
            const bdy = pOut[1] - pIn[1];
            const span = Math.hypot(bdx, bdy);
            if (span >= 8 && span <= 300) {
              const mid: Pt = [(pIn[0] + pOut[0]) * 0.5, (pIn[1] + pOut[1]) * 0.5];
              const ux = bdx / span;
              const uy = bdy / span;
              const abut = 4.5;
              const b0: Pt = [pIn[0] - ux * abut, pIn[1] - uy * abut];
              const b1: Pt = [pOut[0] + ux * abut, pOut[1] + uy * abut];

              // Bridges MUST NEVER X-cross over each other over water!
              const minSpacing = tier === 'arterial' || tier === 'causeway' ? 18 : 20;
              const conflict = emittedBridges.find((br) => {
                const e0 = br.pts[0]!;
                const e1 = br.pts[1]!;
                if (Math.hypot(br.mid[0] - mid[0], br.mid[1] - mid[1]) < minSpacing) return true;
                if (segmentIntersection(b0[0], b0[1], b1[0], b1[1], e0[0], e0[1], e1[0], e1[1]) !== null) {
                  return true;
                }
                const endClearSq = 12 * 12;
                if (
                  distPointToSegmentSq(b0[0], b0[1], e0[0], e0[1], e1[0], e1[1]) < endClearSq ||
                  distPointToSegmentSq(b1[0], b1[1], e0[0], e0[1], e1[0], e1[1]) < endClearSq ||
                  distPointToSegmentSq(e0[0], e0[1], b0[0], b0[1], b1[0], b1[1]) < endClearSq ||
                  distPointToSegmentSq(e1[0], e1[1], b0[0], b0[1], b1[0], b1[1]) < endClearSq
                ) {
                  return true;
                }
                return false;
              });

              if (!conflict) {
                const bridgeW =
                  tier === 'arterial' || tier === 'causeway'
                    ? Math.max(12, widthM * 1.32)
                    : Math.max(8.5, widthM * 1.25);
                emittedBridges.push({
                  tier: 'bridge',
                  mid,
                  pts: [b0, b1],
                  widthM: bridgeW,
                });
              } else {
                // Funnel both riverbank approaches cleanly into the shared bridgehead abutments
                const e0 = conflict.pts[0]!;
                const e1 = conflict.pts[1]!;
                const dIn0 = Math.hypot(pIn[0] - e0[0], pIn[1] - e0[1]);
                const dIn1 = Math.hypot(pIn[0] - e1[0], pIn[1] - e1[1]);
                const nearIn = dIn0 <= dIn1 ? e0 : e1;
                const nearOut = dIn0 <= dIn1 ? e1 : e0;
                const dA = Math.hypot(pIn[0] - nearIn[0], pIn[1] - nearIn[1]);
                const dB = Math.hypot(pOut[0] - nearOut[0], pOut[1] - nearOut[1]);
                if (dA >= 4 && dA <= 85 && ctx.isDry((pIn[0] + nearIn[0]) * 0.5, (pIn[1] + nearIn[1]) * 0.5, 0)) {
                  rawLines.push({ tier, pts: [pIn, nearIn], widthM });
                }
                if (dB >= 4 && dB <= 85 && ctx.isDry((pOut[0] + nearOut[0]) * 0.5, (pOut[1] + nearOut[1]) * 0.5, 0)) {
                  rawLines.push({ tier, pts: [pOut, nearOut], widthM });
                }
              }
            }
          }
        }
      }
      run = [];
      activeBankBBridge = null;
    };

    for (let seg = 0; seg < pts.length - 1; seg++) {
      const a = pts[seg]!;
      const b = pts[seg + 1]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-4) continue;

      const sMinX = a[0] < b[0] ? a[0] : b[0];
      const sMaxX = a[0] > b[0] ? a[0] : b[0];
      const sMinY = a[1] < b[1] ? a[1] : b[1];
      const sMaxY = a[1] > b[1] ? a[1] : b[1];

      let segNearRiver = false;
      if (checkWater && ctx.localRiverRuns.length > 0) {
        for (let ri = 0; ri < ctx.localRiverRuns.length; ri++) {
          const rRun = ctx.localRiverRuns[ri]!;
          const pad = rRun.halfWidthM + 2;
          if (
            sMaxX >= rRun.bbox[0] - pad &&
            sMinX <= rRun.bbox[2] + pad &&
            sMaxY >= rRun.bbox[1] - pad &&
            sMinY <= rRun.bbox[3] + pad
          ) {
            segNearRiver = true;
            break;
          }
        }
      }

      let segNearRail = false;
      if (checkRail) {
        if (
          railBlockSegs.length > 0 &&
          tier === 'alley' &&
          sMaxX >= railBMinX - railCorridorHalfW &&
          sMinX <= railBMaxX + railCorridorHalfW &&
          sMaxY >= railBMinY - railCorridorHalfW &&
          sMinY <= railBMaxY + railCorridorHalfW
        ) {
          // An alley crossing the line (at 30° or more to every piece of it within the corridor)
          // crosses it like any street (a bridge or level crossing, below); one running along it is
          // kept off the embankment.
          segNearRail = !alleyCrossesRail(a, b);
        }
        if (!segNearRail && !allowStation && (tier === 'secondary' || tier === 'alley')) {
          if (
            teleportHubPos &&
            sMaxX >= teleportHubPos[0] - 38 &&
            sMinX <= teleportHubPos[0] + 38 &&
            sMaxY >= teleportHubPos[1] - 38 &&
            sMinY <= teleportHubPos[1] + 38
          ) {
            segNearRail = true;
          } else if (
            skyportHubPos &&
            sMaxX >= skyportHubPos[0] - 40 &&
            sMinX <= skyportHubPos[0] + 40 &&
            sMaxY >= skyportHubPos[1] - 40 &&
            sMinY <= skyportHubPos[1] + 40
          ) {
            segNearRail = true;
          }
        }
      }

      const segWaterFree = !checkWater || (!ctx.hasOceanOrLakeWater && !segNearRiver);
      const segRailFree = !segNearRail;
      const bothInInnerDry =
        segWaterFree &&
        segRailFree &&
        (!clipToCity ||
          (dryInnerRSq > 0 &&
            (a[0] - cx) * (a[0] - cx) + (a[1] - cy) * (a[1] - cy) <= dryInnerRSq &&
            (b[0] - cx) * (b[0] - cx) + (b[1] - cy) * (b[1] - cy) <= dryInnerRSq));

      const stepDist = bothInInnerDry
        ? Math.max(len, 1)
        : segNearRiver || segNearRail
          ? 14
          : segWaterFree
            ? Math.max(64, len / 10)
            : 22;
      const steps = bothInInnerDry ? 1 : Math.max(1, Math.ceil(len / stepDist));

      for (let s = seg === 0 ? 0 : 1; s <= steps; s++) {
        const t = s / steps;
        const px = a[0] + (b[0] - a[0]) * t;
        const py = a[1] + (b[1] - a[1]) * t;
        const curPt: Pt = [px, py];
        const inEnv = insideEnv(px, py);
        const inOcean = !segWaterFree && ctx.hasOceanOrLakeWater && ctx.isInOceanOrLake(px, py);
        const inRiver = !segWaterFree && !inOcean && segNearRiver && ctx.isInRiver(px, py, 0.5);
        const inRail = segNearRail && isInRailEminentDomain(px, py, tier, allowStation);
        const ok = inEnv && !inOcean && !inRiver && !inRail;

        if (seg === 0 && s === 0) {
          if (ok) {
            run.push(curPt);
            wasOk = true;
          }
          prevPt = curPt;
          prevSegWaterFree = segWaterFree;
          prevSegRailFree = segRailFree;
          continue;
        }

        if (ok) {
          if (!wasOk) {
            // Re-entered dry/clear land: bisect exact entry point
            const pEntry = bisect(curPt, prevPt, (x, y) =>
              isPointOk(x, y, segWaterFree && prevSegWaterFree, segRailFree && prevSegRailFree),
            );
            if (crossing && allowBridge && !inOcean && !inRail && inEnv) {
              activeBankBBridge = { pIn: crossing.pIn, pOut: pEntry, bankALen: crossing.bankALen };
            }
            crossing = null;
            run = [pEntry];
            if (Math.hypot(px - pEntry[0], py - pEntry[1]) >= 0.5) {
              run.push(curPt);
            }
          } else if (s === steps) {
            const tail = run[run.length - 1]!;
            if (Math.hypot(px - tail[0], py - tail[1]) >= 0.5) run.push(curPt);
          }
          wasOk = true;
        } else {
          if (wasOk) {
            // Exited dry/clear land: bisect exact exit point
            const pExit = bisect(prevPt, curPt, (x, y) =>
              isPointOk(x, y, segWaterFree && prevSegWaterFree, segRailFree && prevSegRailFree),
            );
            const tail = run[run.length - 1]!;
            if (Math.hypot(pExit[0] - tail[0], pExit[1] - tail[1]) >= 0.5) {
              run.push(pExit);
            }
            const bankALen = polylineLength(run);
            finalizeRun();
            if (allowBridge && inEnv && inRiver && !inOcean && bankALen >= 6) {
              crossing = { pIn: pExit, bankALen };
            } else {
              crossing = null;
            }
          } else if (crossing && (!inEnv || inOcean || !inRiver)) {
            // Left river into ocean or outside city -> abort bridge
            crossing = null;
          }
          wasOk = false;
        }

        prevPt = curPt;
        prevSegWaterFree = segWaterFree;
        prevSegRailFree = segRailFree;
      }
    }

    if (wasOk) {
      const tail = run[run.length - 1]!;
      if (Math.hypot(prevPt[0] - tail[0], prevPt[1] - tail[1]) >= 0.5) run.push(prevPt);
      finalizeRun();
    }
  };

  // Track major radial arterial/causeway rays so transit hubs merge onto nearby avenues instead of
  // creating irrational split/parallel double-arterials 12m apart.
  const radialArterialRays: Array<{ angleRad: number; maxR: number }> = [];

  const addSpoke = (
    angle: number,
    rStart: number,
    rEnd: number,
    tier: CityStreetTier,
    w: number,
    curveAmt = 0,
    clipToCity = true,
  ): void => {
    if (rEnd <= rStart + 8) return;
    let effStart = rStart;
    // If innerRingR dips inside a river, step slightly inward toward dry center so the spoke
    // begins on dry ground and emits a flush bank-to-bank bridge as it crosses the river!
    if (
      ctx.localRiverRuns.length > 0 &&
      (tier === 'arterial' || tier === 'secondary' || tier === 'causeway')
    ) {
      const sx0 = cx + Math.cos(angle) * effStart;
      const sy0 = cy + Math.sin(angle) * effStart;
      if (ctx.isInRiver(sx0, sy0, 0.5) && !ctx.isInOceanOrLake(sx0, sy0)) {
        for (const frac of [0.75, 0.55, 0.35, 0.15]) {
          const candR = Math.max(12, rStart * frac);
          const tx = cx + Math.cos(angle) * candR;
          const ty = cy + Math.sin(angle) * candR;
          if (ctx.isDry(tx, ty, 2)) {
            effStart = candR;
            break;
          }
        }
      }
    }
    const steps = curveAmt === 0 ? 2 : 6;
    const pts: Pt[] = [];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const r = effStart + (rEnd - effStart) * t;
      const a = angle + Math.sin(t * Math.PI) * curveAmt;
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    addLine(tier, pts, w, true, clipToCity);
    if (tier === 'arterial' || tier === 'causeway') {
      radialArterialRays.push({ angleRad: angle, maxR: rEnd });
    }
  };

  // Exact ray-polygon distance from `center` to a polygon along `angle`.
  const rayPolyRadiusAtAngle = (poly: ReadonlyArray<Pt>, angle: number): number => {
    if (poly.length < 3) return baseRadiusM;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    let bestT = Infinity;
    for (let i = 0, n = poly.length, j = n - 1; i < n; j = i++) {
      const a = poly[j]!;
      const b = poly[i]!;
      const ex = b[0] - a[0];
      const ey = b[1] - a[1];
      const denom = dx * ey - dy * ex;
      if (Math.abs(denom) < 1e-9) continue;
      const rx = a[0] - cx;
      const ry = a[1] - cy;
      const t = (rx * ey - ry * ex) / denom;
      const u = (rx * dy - ry * dx) / denom;
      if (t > 1e-4 && u >= -1e-6 && u <= 1 + 1e-6 && t < bestT) {
        bestT = t;
      }
    }
    return Number.isFinite(bestT) ? bestT : baseRadiusM;
  };

  // Compute the true unstretched urban core radius from `ctx.envelope` (ignoring harbor tail
  // stretching, which inflates mean `baseRadiusM` on ports like Kenas while leaving N/W/E smaller).
  // Using a uniform circular radius keeps geometric ring boulevards clean, unpinched circles on
  // dry land while still clipping naturally at genuine ocean/lake shorelines.
  const coreOuterRingR = (() => {
    const env = ctx.envelope;
    if (env.length < 3) return outerRingR;
    const samples: number[] = new Array(env.length);
    for (let i = 0; i < env.length; i++) {
      const p = env[i]!;
      samples[i] = Math.hypot(p[0] - cx, p[1] - cy);
    }
    samples.sort((a, b) => a - b);
    const p25 = samples[Math.floor(samples.length * 0.25)] ?? baseRadiusM;
    const minEnv = samples[0] ?? p25;
    // Stay cleanly inside the unstretched town envelope without ever shrinking below innerRingR
    const capped = Math.min(outerRingR, p25 * 0.88, minEnv * 0.96);
    return Math.max(innerRingR + 24, capped);
  })();

  const addArcRing = (
    radius: number,
    segs: number,
    tier: CityStreetTier,
    w: number,
    wobble = 0,
  ): void => {
    // Scale radii proportionally when harbor-lobe stretching inflated outerRingR above coreOuterRingR
    const effRadius = outerRingR > 1 ? radius * Math.min(1, coreOuterRingR / outerRingR) : radius;
    const pts: Pt[] = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const rr = effRadius * (1 + (wobble > 0 ? Math.sin(a * 3 + effRadius * 0.02) * wobble : 0));
      pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
    }
    // Use clipToCity=false so dry land never tears holes in a circular ring road, while
    // checkDry=true still clips cleanly at genuine ocean/lake shorelines and bridges rivers.
    addLine(tier, pts, w, true, false);
  };

  const addArcSegment = (
    radius: number,
    a0: number,
    a1: number,
    tier: CityStreetTier,
    w: number,
  ): void => {
    let diff = a1 - a0;
    while (diff < 0) diff += Math.PI * 2;
    if (diff < 0.08 || diff > Math.PI * 1.5) return;
    const effRadius = outerRingR > 1 ? radius * Math.min(1, coreOuterRingR / outerRingR) : radius;
    const steps = Math.max(2, Math.ceil((diff * effRadius) / 60));
    const pts: Pt[] = [];
    for (let s = 0; s <= steps; s++) {
      const a = a0 + (diff * s) / steps;
      pts.push([cx + Math.cos(a) * effRadius, cy + Math.sin(a) * effRadius]);
    }
    addLine(tier, pts, w, true, false);
  };

  const pattern = ctx.palimpsest.streetStyleSpec().streetPattern;
  const cosA = Math.cos(primaryAxisRad);
  const sinA = Math.sin(primaryAxisRad);
  const rotPt = (lx: number, ly: number): Pt => [cx + lx * cosA - ly * sinA, cy + lx * sinA + ly * cosA];
  const toLocalGrid = (p: Pt): Pt => {
    const dx = p[0] - cx;
    const dy = p[1] - cy;
    return [dx * cosA + dy * sinA, -dx * sinA + dy * cosA];
  };
  const isOrthoGrid = pattern === 'orthogonal-grid' || pattern === 'cardinal-ward-grid';
  const isRectGrid = isOrthoGrid && profile.wallShape === 'rect';
  const fitRectExtent = (desired: number, axisAngle: number): number => {
    const dPos = rayPolyRadiusAtAngle(ctx.envelope, axisAngle) - 16;
    const dNeg = rayPolyRadiusAtAngle(ctx.envelope, axisAngle + Math.PI) - 16;
    // Also respect coreOuterRingR so harbor-lobe stretching never inflates a rectangular grid
    // past the unstretched dry town core.
    return Math.max(innerRingR + 24, Math.min(desired, coreOuterRingR * 0.92, dPos, dNeg));
  };
  const rectHalfW = isRectGrid ? fitRectExtent(baseRadiusM * 0.72, primaryAxisRad) : baseRadiusM * 0.72;
  const rectHalfH = isRectGrid ? fitRectExtent(baseRadiusM * 0.64, primaryAxisRad + Math.PI * 0.5) : baseRadiusM * 0.64;
  const coreSpan = Math.min(baseRadiusM, scaleBand === 'metropolis' ? 680 : scaleBand === 'city' ? 540 : 420);

  const isMainRoadTier = (tier: CityStreetTier): boolean =>
    tier === 'arterial' || tier === 'causeway' || tier === 'bridge';

  const segmentCrossesOceanOrLake = (a: Pt, b: Pt): boolean => {
    if (!ctx.hasOceanOrLakeWater) return false;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(2, Math.min(18, Math.ceil(len / 28)));
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      if (ctx.isInOceanOrLake(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)) return true;
    }
    return false;
  };

  const segmentCrossesRiver = (a: Pt, b: Pt): boolean => {
    if (ctx.localRiverRuns.length === 0) return false;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(2, Math.min(14, Math.ceil(len / 32)));
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      if (ctx.isInRiver(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, 0.5)) return true;
    }
    return false;
  };

  let emittedBridgeCount = 0;
  const flushNewBridges = (): void => {
    while (emittedBridgeCount < emittedBridges.length) {
      const br = emittedBridges[emittedBridgeCount++]!;
      rawLines.push({ tier: 'bridge', pts: br.pts, widthM: br.widthM });
    }
  };

  let cachedMainCompRawLen = -1;
  let cachedMainCompBridgeLen = -1;
  let cachedMainCompResult: {
    indices: number[];
    components: number[][];
    primaryComponent: number[];
  } | null = null;

  /**
   * Computes connected components of all actually-emitted main paved roads (arterial, causeway,
   * and bridge) so every hub, gate, and major institution joins the true primary arterial network.
   * Cached by `(rawLines.length, emittedBridges.length)` to avoid repeated O(N^2) work.
   */
  const computeMainRoadComponents = (): {
    indices: number[];
    components: number[][];
    primaryComponent: number[];
  } => {
    flushNewBridges();
    if (
      cachedMainCompResult &&
      cachedMainCompRawLen === rawLines.length &&
      cachedMainCompBridgeLen === emittedBridges.length
    ) {
      return cachedMainCompResult;
    }
    const indices: number[] = [];
    for (let i = 0; i < rawLines.length; i++) {
      if (isMainRoadTier(rawLines[i]!.tier) && rawLines[i]!.pts.length >= 2) {
        indices.push(i);
      }
    }
    const n = indices.length;
    if (n === 0) return { indices: [], components: [], primaryComponent: [] };

    const bboxes: Array<[number, number, number, number]> = new Array(n);
    for (let i = 0; i < n; i++) {
      const pts = rawLines[indices[i]!]!.pts;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let k = 0; k < pts.length; k++) {
        const p = pts[k]!;
        if (p[0] < minX) minX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] > maxY) maxY = p[1];
      }
      bboxes[i] = [minX, minY, maxX, maxY];
    }

    const parent = Array.from({ length: n }, (_, i) => i);
    const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x]!)));
    const unite = (a: number, b: number) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    };

    const touchTol = 11;
    const touchTolSq = touchTol * touchTol;
    const linesTouch = (ptsA: Pt[], ptsB: Pt[]): boolean => {
      // Check vertex-to-segment proximity
      for (let i = 0; i < ptsA.length; i++) {
        const p = ptsA[i]!;
        for (let j = 0; j < ptsB.length - 1; j++) {
          const b0 = ptsB[j]!;
          const b1 = ptsB[j + 1]!;
          if (distPointToSegmentSq(p[0], p[1], b0[0], b0[1], b1[0], b1[1]) <= touchTolSq) return true;
        }
      }
      for (let i = 0; i < ptsB.length; i++) {
        const p = ptsB[i]!;
        for (let j = 0; j < ptsA.length - 1; j++) {
          const a0 = ptsA[j]!;
          const a1 = ptsA[j + 1]!;
          if (distPointToSegmentSq(p[0], p[1], a0[0], a0[1], a1[0], a1[1]) <= touchTolSq) return true;
        }
      }
      // Check true segment intersections (e.g. Cardo crossing Decumanus mid-segment) with fast bbox reject
      for (let i = 0; i < ptsA.length - 1; i++) {
        const a0 = ptsA[i]!;
        const a1 = ptsA[i + 1]!;
        const aMinX = a0[0] < a1[0] ? a0[0] : a1[0];
        const aMaxX = a0[0] > a1[0] ? a0[0] : a1[0];
        const aMinY = a0[1] < a1[1] ? a0[1] : a1[1];
        const aMaxY = a0[1] > a1[1] ? a0[1] : a1[1];
        for (let j = 0; j < ptsB.length - 1; j++) {
          const b0 = ptsB[j]!;
          const b1 = ptsB[j + 1]!;
          if (
            (b0[0] < aMinX && b1[0] < aMinX) ||
            (b0[0] > aMaxX && b1[0] > aMaxX) ||
            (b0[1] < aMinY && b1[1] < aMinY) ||
            (b0[1] > aMaxY && b1[1] > aMaxY)
          ) {
            continue;
          }
          if (segmentIntersection(a0[0], a0[1], a1[0], a1[1], b0[0], b0[1], b1[0], b1[1]) !== null) {
            return true;
          }
        }
      }
      return false;
    };

    for (let i = 0; i < n; i++) {
      const bi = bboxes[i]!;
      const ptsA = rawLines[indices[i]!]!.pts;
      for (let j = i + 1; j < n; j++) {
        if (find(i) === find(j)) continue;
        const bj = bboxes[j]!;
        if (
          bi[2] + touchTol < bj[0] ||
          bi[0] - touchTol > bj[2] ||
          bi[3] + touchTol < bj[1] ||
          bi[1] - touchTol > bj[3]
        ) {
          continue;
        }
        if (linesTouch(ptsA, rawLines[indices[j]!]!.pts)) {
          unite(i, j);
        }
      }
    }

    const byRoot = new Map<number, { idxs: number[]; totalLen: number }>();
    for (let i = 0; i < n; i++) {
      const r = find(i);
      let entry = byRoot.get(r);
      if (!entry) {
        entry = { idxs: [], totalLen: 0 };
        byRoot.set(r, entry);
      }
      const rawIdx = indices[i]!;
      entry.idxs.push(rawIdx);
      entry.totalLen += polylineLength(rawLines[rawIdx]!.pts);
    }

    const sorted = [...byRoot.values()].sort((a, b) => b.totalLen - a.totalLen);
    cachedMainCompRawLen = rawLines.length;
    cachedMainCompBridgeLen = emittedBridges.length;
    cachedMainCompResult = {
      indices,
      components: sorted.map((c) => c.idxs),
      primaryComponent: sorted[0]?.idxs ?? [],
    };
    return cachedMainCompResult;
  };

  /**
   * Connects a hub, external gate, or major institution cleanly onto the actually-emitted primary
   * paved arterial network:
   *  1. Prefers collinear/near-axis continuation of an existing open arterial endpoint (eliminating
   *     parallel side-by-side double avenues like Kenas's harbor approach).
   *  2. Otherwise joins with a flush T-junction strictly onto an emitted arterial/causeway segment
   *     (NEVER an unpaved secondary street or an assumed-but-clipped grid axis), avoiding ocean water
   *     and extending slightly past the centerline so two-pass rendering welds seamlessly.
   */
  const connectPointToMainRoadNetwork = (
    hubPt: Pt,
    tier: CityStreetTier,
    w: number,
    options: {
      allowStation?: boolean;
      edgeOffsetM?: number;
      skipDistM?: number;
      prependPts?: Pt[];
      allowSecondaryFallback?: boolean;
    } = {},
  ): boolean => {
    const allowStation = options.allowStation ?? true;
    const edgeOffsetM = options.edgeOffsetM ?? 0;
    const skipDistM = options.skipDistM ?? edgeOffsetM + 10;
    const { primaryComponent } = computeMainRoadComponents();

    const targetIdxs = primaryComponent.filter((idx) => {
      const t = rawLines[idx]!.tier;
      return t === 'arterial' || t === 'causeway';
    });

    const emitPath = (pathPts: Pt[]): boolean => {
      const fullPts = options.prependPts ? [...options.prependPts, ...pathPts] : pathPts;
      if (fullPts.length < 2) return false;
      const before = rawLines.length;
      addLine(tier, fullPts, w, true, false, allowStation);
      return rawLines.length > before;
    };

    if (targetIdxs.length > 0) {
      // 1. Find closest point & best scored T-junction on the primary arterial network
      let rawMinDist = Infinity;
      let bestJoin: { pt: Pt; dist: number; score: number; crossesOcean: boolean } | null = null;
      for (let ti = 0; ti < targetIdxs.length; ti++) {
        const line = rawLines[targetIdxs[ti]!]!;
        const pts = line.pts;
        for (let pi = 0; pi < pts.length - 1; pi++) {
          const a = pts[pi]!;
          const b = pts[pi + 1]!;
          const sdx = b[0] - a[0];
          const sdy = b[1] - a[1];
          const l2 = sdx * sdx + sdy * sdy;
          if (l2 < 1e-4) continue;
          const u = Math.max(0, Math.min(1, ((hubPt[0] - a[0]) * sdx + (hubPt[1] - a[1]) * sdy) / l2));
          const jx = a[0] + u * sdx;
          const jy = a[1] + u * sdy;
          const d = Math.hypot(jx - hubPt[0], jy - hubPt[1]);
          if (d < rawMinDist) rawMinDist = d;
          if (d < 1.5) continue;
          // Branch-and-bound: all penalties are non-negative, so skip water checks if d already loses
          if (bestJoin && d >= bestJoin.score) continue;
          // Discourage acute near-parallel grazing merges into the middle of a segment
          let parallelPenalty = 0;
          if (u > 0.05 && u < 0.95) {
            const segLen = Math.sqrt(l2);
            const dot = Math.abs(((jx - hubPt[0]) * sdx + (jy - hubPt[1]) * sdy) / (d * segLen));
            if (dot > 0.85) parallelPenalty = (dot - 0.85) * 900;
          }
          if (bestJoin && d + parallelPenalty >= bestJoin.score) continue;
          const crossesOcean = segmentCrossesOceanOrLake(hubPt, [jx, jy]);
          if (bestJoin && d + parallelPenalty + (crossesOcean ? 12_000 : 0) >= bestJoin.score) continue;
          const crossesRiv = !crossesOcean && segmentCrossesRiver(hubPt, [jx, jy]);
          const score = d + (crossesOcean ? 12_000 : 0) + (crossesRiv ? 210 : 0) + parallelPenalty;
          if (!bestJoin || score < bestJoin.score) {
            bestJoin = { pt: [jx, jy], dist: d, score, crossesOcean };
          }
        }
      }

      if (rawMinDist <= skipDistM && !options.prependPts) {
        return true; // Already directly adjacent to a main paved road
      }

      // 2. Check for collinear / near-axis continuation of an existing open arterial endpoint
      //    (prevents parallel double-roads beside an existing main avenue, e.g., Kenas harbor!)
      let bestExt: { ep: Pt; dir: Pt; dist: number; score: number } | null = null;
      for (let ti = 0; ti < targetIdxs.length; ti++) {
        const pts = rawLines[targetIdxs[ti]!]!.pts;
        if (pts.length < 2) continue;
        // Skip closed loops (perimeter/inner rings)
        const first = pts[0]!;
        const last = pts[pts.length - 1]!;
        if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 14) continue;

        const endpoints: Array<{ ep: Pt; prev: Pt }> = [
          { ep: first, prev: pts[1]! },
          { ep: last, prev: pts[pts.length - 2]! },
        ];
        for (const { ep, prev } of endpoints) {
          const edx = ep[0] - prev[0];
          const edy = ep[1] - prev[1];
          const eLen = Math.hypot(edx, edy);
          if (eLen < 6) continue;
          const ux = edx / eLen;
          const uy = edy / eLen;
          const vx = hubPt[0] - ep[0];
          const vy = hubPt[1] - ep[1];
          const fwd = vx * ux + vy * uy;
          if (fwd <= 10) continue;
          const lat = Math.abs(vx * -uy + vy * ux);
          const distEp = Math.hypot(vx, vy);
          // Near-axis forward continuation: lateral offset small relative to road spacing & forward run
          if (lat > Math.max(58, distEp * 0.28) || fwd < lat * 0.85) continue;
          if (distEp > rawMinDist + 95) continue;
          const baseScore = distEp + lat * 1.35;
          if (bestExt && baseScore >= bestExt.score) continue;
          if (segmentCrossesOceanOrLake(ep, hubPt)) continue;
          const crossesRiv = segmentCrossesRiver(ep, hubPt);
          const score = baseScore + (crossesRiv ? 190 : 0);
          if (!bestExt || score < bestExt.score) {
            bestExt = { ep, dir: [ux, uy], dist: distEp, score };
          }
        }
      }

      if (bestExt && (!bestJoin || bestExt.score <= bestJoin.score + 85)) {
        const vx = hubPt[0] - bestExt.ep[0];
        const vy = hubPt[1] - bestExt.ep[1];
        const dist = Math.hypot(vx, vy);
        const ux = vx / dist;
        const uy = vy / dist;
        // Overlap 2m back along the continued road's own centerline (collinear, never crossing out)
        const startOnRoad: Pt = [bestExt.ep[0] - bestExt.dir[0] * 2, bestExt.ep[1] - bestExt.dir[1] * 2];
        const endAtHub: Pt =
          edgeOffsetM > 0 && dist > edgeOffsetM + 4
            ? [hubPt[0] - ux * edgeOffsetM, hubPt[1] - uy * edgeOffsetM]
            : hubPt;
        if (options.prependPts) {
          return emitPath([endAtHub, bestExt.ep, startOnRoad]);
        }
        return emitPath([startOnRoad, bestExt.ep, endAtHub]);
      }

      // 3. Emit flush T-junction terminating EXACTLY at the receiving road's centerline (0m overshoot,
      //    so two-pass rendering welds seamlessly with ZERO stub poking out the far side!)
      if (bestJoin && (!bestJoin.crossesOcean || bestJoin.dist < 60)) {
        const dux = (bestJoin.pt[0] - hubPt[0]) / bestJoin.dist;
        const duy = (bestJoin.pt[1] - hubPt[1]) / bestJoin.dist;
        const startPt: Pt =
          edgeOffsetM > 0 && bestJoin.dist > edgeOffsetM + 4
            ? [hubPt[0] + dux * edgeOffsetM, hubPt[1] + duy * edgeOffsetM]
            : hubPt;
        return emitPath([startPt, bestJoin.pt]);
      }
    }

    // Fallback when no dry arterial exists yet (e.g., purely radial fallback)
    const dx = hubPt[0] - cx;
    const dy = hubPt[1] - cy;
    const dist = Math.hypot(dx, dy);
    if (dist < Math.max(20, edgeOffsetM + 8)) return false;
    const ux = dx / dist;
    const uy = dy / dist;
    const startPt: Pt =
      edgeOffsetM > 0
        ? [hubPt[0] - ux * edgeOffsetM, hubPt[1] - uy * edgeOffsetM]
        : hubPt;
    const ringPt: Pt = [cx + ux * Math.min(innerRingR, dist * 0.5), cy + uy * Math.min(innerRingR, dist * 0.5)];
    if (segmentCrossesOceanOrLake(startPt, ringPt)) return false;
    return emitPath([startPt, ringPt]);
  };

  /**
   * Exact station-footprint hit check for a road segment: uses `segmentNearStation` as a fast
   * broad-phase reject, then verifies actual contact with `onStationFootprint(..., true)` so a
   * long diagonal freight branch cannot turn the rotated station bounding box into a city-wide
   * false-positive exclusion zone.
   */
  const segmentHitsStation = (a: Pt, b: Pt, r: number): boolean => {
    if (!station || !segmentNearStation(station, a[0], a[1], b[0], b[1], r)) return false;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(1, Math.ceil(len / 3));
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      if (onStationFootprint(station, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, r, true)) return true;
    }
    return false;
  };

  /**
   * Ensures all emitted arterial/causeway/bridge pieces form a single connected main road network
   * whenever a dry or river-bridgeable link exists between disconnected components.
   */
  const ensureMainRoadConnectivity = (): void => {
    for (let iter = 0; iter < 6; iter++) {
      const { components } = computeMainRoadComponents();
      if (components.length <= 1) break;
      const primary = components[0]!;
      let linkedAny = false;

      for (let ci = 1; ci < components.length; ci++) {
        const comp = components[ci]!;
        let bestPair: { a: Pt; b: Pt; dist: number; crossesRiv: boolean } | null = null;
        for (const smallIdx of comp) {
          const ptsS = rawLines[smallIdx]!.pts;
          // Sample endpoints and midpoint of each piece in the isolated component
          const sampleS: Pt[] =
            ptsS.length >= 3
              ? [ptsS[0]!, ptsS[ptsS.length >> 1]!, ptsS[ptsS.length - 1]!]
              : [ptsS[0]!, ptsS[ptsS.length - 1]!];
          for (const ps of sampleS) {
            for (const mainIdx of primary) {
              const ptsM = rawLines[mainIdx]!.pts;
              for (let j = 0; j < ptsM.length - 1; j++) {
                const m0 = ptsM[j]!;
                const m1 = ptsM[j + 1]!;
                const sdx = m1[0] - m0[0];
                const sdy = m1[1] - m0[1];
                const l2 = sdx * sdx + sdy * sdy;
                if (l2 < 1e-4) continue;
                const u = Math.max(0, Math.min(1, ((ps[0] - m0[0]) * sdx + (ps[1] - m0[1]) * sdy) / l2));
                const jx = m0[0] + u * sdx;
                const jy = m0[1] + u * sdy;
                const d = Math.hypot(jx - ps[0], jy - ps[1]);
                if (d > baseRadiusM * 0.95) continue;
                const prevScore = bestPair ? bestPair.dist + (bestPair.crossesRiv ? 160 : 0) : Infinity;
                if (d >= prevScore) continue;
                if (segmentCrossesOceanOrLake(ps, [jx, jy])) continue;
                // Not over the station: its approach is laid from the forecourt (section 7), and
                // streets meet the railway only where the crossing pass draws a bridge or level
                // crossing over a street it finds there, never one laid along the tracks.
                if (segmentHitsStation(ps, [jx, jy], profile.arterialWidthM * 0.46 + 2)) continue;
                const crossesRiv = segmentCrossesRiver(ps, [jx, jy]);
                const effScore = d + (crossesRiv ? 160 : 0);
                if (effScore < prevScore) {
                  bestPair = { a: ps, b: [jx, jy], dist: d, crossesRiv };
                }
              }
            }
          }
        }
        if (bestPair && bestPair.dist > 4) {
          const before = rawLines.length;
          const beforeBr = emittedBridges.length;
          // End cleanly at both receiving road centerlines (0m overshoot -> zero stub poking through)
          addLine('arterial', [bestPair.a, bestPair.b], profile.arterialWidthM * 0.92, true, false, true);
          if (rawLines.length > before || emittedBridges.length > beforeBr) {
            linkedAny = true;
          } else if (bestPair.crossesRiv && bestPair.dist >= 8 && bestPair.dist <= 420) {
            // Endpoints sit directly on opposite river banks (leaving < 6 m dry bank on one side for
            // addLine's bank-length threshold): emit a bank-to-bank bridge directly.
            const bdx = bestPair.b[0] - bestPair.a[0];
            const bdy = bestPair.b[1] - bestPair.a[1];
            const span = Math.hypot(bdx, bdy);
            const ux = bdx / span;
            const uy = bdy / span;
            const abut = 4.5;
            const b0: Pt = [bestPair.a[0] - ux * abut, bestPair.a[1] - uy * abut];
            const b1: Pt = [bestPair.b[0] + ux * abut, bestPair.b[1] + uy * abut];
            const mid: Pt = [(bestPair.a[0] + bestPair.b[0]) * 0.5, (bestPair.a[1] + bestPair.b[1]) * 0.5];
            const conflict = emittedBridges.some((br) => {
              const e0 = br.pts[0]!;
              const e1 = br.pts[1]!;
              return Math.hypot(br.mid[0] - mid[0], br.mid[1] - mid[1]) < 18 || segmentIntersection(b0[0], b0[1], b1[0], b1[1], e0[0], e0[1], e1[0], e1[1]) !== null;
            });
            if (!conflict) {
              emittedBridges.push({ tier: 'bridge', pts: [b0, b1], widthM: profile.arterialWidthM * 0.92, mid });
              linkedAny = true;
            }
          }
        } else if (!bestPair && station) {
          // If the rail station sits directly between an isolated external-gate component and the
          // primary road network, route a clean 2-segment bypass around the nearer clear throat end.
          const throatWaypoints: Pt[] = [];
          const halfPad = profile.arterialWidthM * 0.46 + 4;
          for (const [sign, endM] of [
            [-1, station.throatEndsM.a],
            [1, station.throatEndsM.b],
          ] as const) {
            const reach = Math.max(40, endM) + 28;
            for (const latOff of [0, 26, -26, 48, -48]) {
              const wx = station.hub[0] + station.u[0] * sign * reach + station.l[0] * latOff;
              const wy = station.hub[1] + station.u[1] * sign * reach + station.l[1] * latOff;
              if (!ctx.isDry(wx, wy, 2)) continue;
              if (onStationFootprint(station, wx, wy, halfPad)) continue;
              throatWaypoints.push([wx, wy]);
            }
          }
          let bestBypass: { a: Pt; wp: Pt; b: Pt; score: number } | null = null;
          for (const smallIdx of comp) {
            const ptsS = rawLines[smallIdx]!.pts;
            const sampleS: Pt[] = [ptsS[0]!, ptsS[ptsS.length - 1]!];
            for (const ps of sampleS) {
              for (const wp of throatWaypoints) {
                const d1 = Math.hypot(wp[0] - ps[0], wp[1] - ps[1]);
                if (d1 > baseRadiusM * 0.9 || (bestBypass && d1 >= bestBypass.score)) continue;
                if (segmentCrossesOceanOrLake(ps, wp)) continue;
                if (segmentHitsStation(ps, wp, halfPad)) continue;
                const r1 = segmentCrossesRiver(ps, wp) ? 160 : 0;
                for (const mainIdx of primary) {
                  const ptsM = rawLines[mainIdx]!.pts;
                  for (let j = 0; j < ptsM.length - 1; j++) {
                    const m0 = ptsM[j]!;
                    const m1 = ptsM[j + 1]!;
                    const sdx = m1[0] - m0[0];
                    const sdy = m1[1] - m0[1];
                    const l2 = sdx * sdx + sdy * sdy;
                    if (l2 < 1e-4) continue;
                    const u = Math.max(0, Math.min(1, ((wp[0] - m0[0]) * sdx + (wp[1] - m0[1]) * sdy) / l2));
                    const jx = m0[0] + u * sdx;
                    const jy = m0[1] + u * sdy;
                    const d2 = Math.hypot(jx - wp[0], jy - wp[1]);
                    const score = d1 + d2 + r1 + (segmentCrossesRiver(wp, [jx, jy]) ? 160 : 0);
                    if (bestBypass && score >= bestBypass.score) continue;
                    if (segmentCrossesOceanOrLake(wp, [jx, jy])) continue;
                    if (segmentHitsStation(wp, [jx, jy], halfPad)) continue;
                    bestBypass = { a: ps, wp, b: [jx, jy], score };
                  }
                }
              }
            }
          }
          if (bestBypass) {
            const before = rawLines.length;
            const beforeBr = emittedBridges.length;
            addLine('arterial', [bestBypass.a, bestBypass.wp, bestBypass.b], profile.arterialWidthM * 0.92, true, false, true);
            if (rawLines.length > before || emittedBridges.length > beforeBr) linkedAny = true;
          }
        }
      }
      if (!linkedAny) break;
    }
  };

  // Collect real gate angles & transit hub angles so radial patterns never lay duplicate spokes right beside hubs
  const realGateAngles: number[] = ctx.roadGateEntries.map((g) => g.angleRad);
  const transitHubAngles: number[] = [];
  for (const hPt of [
    ctx.transitHubs.teleportHubMeters,
    ctx.transitHubs.skyportHubMeters,
    ctx.transitHubs.railHubMeters,
    ctx.harborWaterfront?.anchorPoint ?? null,
  ]) {
    if (!hPt) continue;
    const hd = Math.hypot(hPt[0] - cx, hPt[1] - cy);
    if (hd > innerRingR + 18) transitHubAngles.push(Math.atan2(hPt[1] - cy, hPt[0] - cx));
  }

  // Assign real external highway gates & harbor approaches onto the 4 cardinal cross arms of
  // geometric grid / axial cities so internal main avenues adapt naturally to external roads
  // instead of looking stamped on at a fixed rotation with offset stubs.
  const matchExternalApproachesToAxes = (
    maxSnapRad: number,
    minHarborDistM: number,
  ): {
    nomAngles: [number, number, number, number];
    armTargets: [number | null, number | null, number | null, number | null];
    extraGateAngles: number[];
  } => {
    const nomAngles: [number, number, number, number] = [
      primaryAxisRad,
      primaryAxisRad + Math.PI * 0.5,
      primaryAxisRad + Math.PI,
      primaryAxisRad - Math.PI * 0.5,
    ];
    const armTargets: [number | null, number | null, number | null, number | null] = [
      null,
      null,
      null,
      null,
    ];

    interface ExtApproach {
      angleRad: number;
      kind: 'gate' | 'harbor';
    }
    const gates: ExtApproach[] = ctx.roadGateEntries.map((g) => ({
      angleRad: Math.atan2(g.pos[1] - cy, g.pos[0] - cx),
      kind: 'gate',
    }));
    // Sort gates by closest alignment to any nominal arm so naturally-aligned gates claim their exact arm first
    gates.sort((a, b) => {
      const da = Math.min(...nomAngles.map((na) => angularDist(a.angleRad, na)));
      const db = Math.min(...nomAngles.map((na) => angularDist(b.angleRad, na)));
      return da - db;
    });

    const extraGateAngles: number[] = [];
    const pickArm = (angleRad: number): number => {
      let bestK = -1;
      let bestScore = Infinity;
      for (let k = 0; k < 4; k++) {
        if (armTargets[k] !== null) continue;
        const d = angularDist(angleRad, nomAngles[k]!);
        if (d > maxSnapRad) continue;
        // When two arms are nearly tied (e.g., harbor at ~45 deg between SW and SE), prefer the
        // cross axis (arms 1 & 3) so the primary straight through-axis (arms 0 & 2) remains unbroken.
        const crossBonus = k === 1 || k === 3 ? -0.14 : 0;
        const score = d + crossBonus;
        if (score < bestScore) {
          bestScore = score;
          bestK = k;
        }
      }
      return bestK;
    };

    for (const g of gates) {
      const k = pickArm(g.angleRad);
      if (k >= 0) {
        armTargets[k] = g.angleRad;
      } else {
        extraGateAngles.push(g.angleRad);
      }
    }

    if (ctx.harborWaterfront) {
      const { anchorPoint, waterNormal } = ctx.harborWaterfront;
      const px = anchorPoint[0] - waterNormal[0] * 16;
      const py = anchorPoint[1] - waterNormal[1] * 16;
      if (Math.hypot(px - cx, py - cy) >= minHarborDistM) {
        const hAng = Math.atan2(py - cy, px - cx);
        const k = pickArm(hAng);
        if (k >= 0) {
          armTargets[k] = hAng;
        }
      }
    }

    return { nomAngles, armTargets, extraGateAngles };
  };

  // Sample a smooth C1 cubic Bézier leaving `p0` along `startAng` and arriving collinearly at `p3` along `endAng`.
  const sampleAdaptiveCurve = (
    p0: Pt,
    startAng: number,
    p3: Pt,
    endAng: number,
    segs = 14,
  ): Pt[] => {
    const chordLen = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]);
    if (chordLen < 4 || angularDist(startAng, endAng) < 0.012) {
      return [p0, p3];
    }
    const h0 = chordLen * 0.40;
    const h3 = chordLen * 0.34;
    const p1: Pt = [p0[0] + Math.cos(startAng) * h0, p0[1] + Math.sin(startAng) * h0];
    const p2: Pt = [p3[0] - Math.cos(endAng) * h3, p3[1] - Math.sin(endAng) * h3];
    const pts: Pt[] = new Array(segs + 1);
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const u = 1 - t;
      const b0 = u * u * u;
      const b1 = 3 * u * u * t;
      const b2 = 3 * u * t * t;
      const b3 = t * t * t;
      pts[i] = [
        b0 * p0[0] + b1 * p1[0] + b2 * p2[0] + b3 * p3[0],
        b0 * p0[1] + b1 * p1[1] + b2 * p2[1] + b3 * p3[1],
      ];
    }
    return pts;
  };

  const rayToRectPerim = (angleRad: number): Pt => {
    const lx = Math.cos(angleRad - primaryAxisRad);
    const ly = Math.sin(angleRad - primaryAxisRad);
    const tx = Math.abs(lx) > 1e-6 ? rectHalfW / Math.abs(lx) : Infinity;
    const ty = Math.abs(ly) > 1e-6 ? rectHalfH / Math.abs(ly) : Infinity;
    const t = Math.min(tx, ty);
    return rotPt(lx * t, ly * t);
  };

  if (isOrthoGrid) {
    const step = profile.blockSizeM;
    const innerSq = Math.min(innerRingR, isRectGrid ? Math.min(rectHalfW, rectHalfH) * 0.45 : outerRingR * 0.45);
    if (isRectGrid) {
      // Rectangular Perimeter Boulevard hugging cleanly inside rectangular city walls
      // (clipToCity=false so dry-land corners are never chopped into disconnected fragments!)
      addLine(
        'arterial',
        [
          rotPt(-rectHalfW, -rectHalfH),
          rotPt(rectHalfW, -rectHalfH),
          rotPt(rectHalfW, rectHalfH),
          rotPt(-rectHalfW, rectHalfH),
          rotPt(-rectHalfW, -rectHalfH),
        ],
        profile.arterialWidthM,
        true,
        false,
      );
      // Inner Civic Square Boulevard around dry central plaza
      addLine(
        'arterial',
        [
          rotPt(-innerSq, -innerSq),
          rotPt(innerSq, -innerSq),
          rotPt(innerSq, innerSq),
          rotPt(-innerSq, innerSq),
          rotPt(-innerSq, -innerSq),
        ],
        profile.arterialWidthM * 0.9,
        true,
        false,
      );
      // Inner orthogonal cross inside civic square + adaptive outer cardinal avenues aligning to real gates/harbor
      addLine('arterial', [rotPt(-innerSq, 0), rotPt(innerSq, 0)], profile.arterialWidthM, true, false);
      addLine('arterial', [rotPt(0, -innerSq), rotPt(0, innerSq)], profile.arterialWidthM, true, false);
      const { nomAngles, armTargets, extraGateAngles } = matchExternalApproachesToAxes(
        0.78,
        Math.min(rectHalfW, rectHalfH) * 0.72,
      );
      const innerStarts: [Pt, Pt, Pt, Pt] = [
        rotPt(innerSq, 0),
        rotPt(0, innerSq),
        rotPt(-innerSq, 0),
        rotPt(0, -innerSq),
      ];
      for (let k = 0; k < 4; k++) {
        const nomA = nomAngles[k]!;
        const targetA = armTargets[k] ?? nomA;
        const p3 = rayToRectPerim(targetA);
        const pts = sampleAdaptiveCurve(innerStarts[k]!, nomA, p3, targetA, 12);
        addLine('arterial', pts, profile.arterialWidthM, true, false);
        gatePoints.push({ pos: p3, angleRad: targetA });
      }
      for (const extraA of extraGateAngles) {
        const p3 = rayToRectPerim(extraA);
        const lx = Math.cos(extraA - primaryAxisRad);
        const ly = Math.sin(extraA - primaryAxisRad);
        const tIn = Math.min(
          Math.abs(lx) > 1e-6 ? innerSq / Math.abs(lx) : Infinity,
          Math.abs(ly) > 1e-6 ? innerSq / Math.abs(ly) : Infinity,
        );
        const pIn = rotPt(lx * tIn, ly * tIn);
        addLine('arterial', [pIn, p3], profile.arterialWidthM * 0.94, true, false);
        gatePoints.push({ pos: p3, angleRad: extraA });
      }

      const nX = Math.max(1, Math.min(9, Math.floor((rectHalfW * 0.94) / step)));
      const nY = Math.max(1, Math.min(9, Math.floor((rectHalfH * 0.94) / step)));
      for (let k = -nX; k <= nX; k++) {
        if (k === 0) continue;
        const off = k * step;
        const isMajor = Math.abs(k) % 2 === 0;
        const tier: CityStreetTier = isMajor ? 'secondary' : allowAlley ? 'alley' : 'secondary';
        const w = isMajor ? profile.secondaryWidthM : profile.alleyWidthM;
        addLine(tier, [rotPt(off, -rectHalfH), rotPt(off, rectHalfH)], w, true, false);
      }
      for (let k = -nY; k <= nY; k++) {
        if (k === 0) continue;
        const off = k * step;
        const isMajor = Math.abs(k) % 2 === 0;
        const tier: CityStreetTier = isMajor ? 'secondary' : allowAlley ? 'alley' : 'secondary';
        const w = isMajor ? profile.secondaryWidthM : profile.alleyWidthM;
        addLine(tier, [rotPt(-rectHalfW, off), rotPt(rectHalfW, off)], w, true, false);
      }
    } else {
      const halfSpan = coreOuterRingR;
      // Smooth circular Perimeter Boulevard sized to the unstretched town core
      // (never squeezed inward like a belt, never faceted at z16+, and never shredded on dry land!)
      addArcRing(outerRingR, isVillage ? 32 : 56, 'arterial', profile.arterialWidthM, 0);

      // Adaptive Cardo & Decumanus: keep the orthogonal Roman cross through the central Forum while
      // curving each arm seamlessly to meet real incoming external roads & harbor approaches on the
      // ring road (with 0m offset and exact collinear tangent handoff!).
      const { nomAngles, armTargets, extraGateAngles } = matchExternalApproachesToAxes(
        0.84,
        halfSpan * 0.72,
      );
      const buildArmPts = (k: number): { pts: Pt[]; endPt: Pt; targetA: number } => {
        const nomA = nomAngles[k]!;
        const targetA = armTargets[k] ?? nomA;
        const endPt: Pt = [cx + Math.cos(targetA) * halfSpan, cy + Math.sin(targetA) * halfSpan];
        return { pts: sampleAdaptiveCurve([cx, cy], nomA, endPt, targetA, 14), endPt, targetA };
      };
      // Pair opposite arms (0↔2 primary axis, 1↔3 cross axis) into C1-continuous through-boulevards
      // across the central Forum so there is never a cap seam at (cx, cy).
      for (const [kA, kB] of [
        [0, 2],
        [1, 3],
      ] as const) {
        const a = buildArmPts(kA);
        const b = buildArmPts(kB);
        const isBothStraight = a.pts.length === 2 && b.pts.length === 2;
        const combined: Pt[] = isBothStraight
          ? [a.endPt, b.endPt]
          : [...a.pts.slice().reverse(), ...b.pts.slice(1)];
        addLine('arterial', combined, profile.arterialWidthM, true, false);
        gatePoints.push({ pos: a.endPt, angleRad: a.targetA }, { pos: b.endPt, angleRad: b.targetA });
      }
      // Extra external highway gates not claimed by the 4 main arms converge cleanly into the central Forum
      for (const extraA of extraGateAngles) {
        const endPt: Pt = [cx + Math.cos(extraA) * halfSpan, cy + Math.sin(extraA) * halfSpan];
        addLine('arterial', [[cx, cy], endPt], profile.arterialWidthM * 0.94, true, false);
        gatePoints.push({ pos: endPt, angleRad: extraA });
      }

      const nLines = Math.max(1, Math.min(9, Math.floor((halfSpan * 0.94) / step)));
      for (let k = -nLines; k <= nLines; k++) {
        if (k === 0) continue;
        const off = k * step;
        const chord = Math.sqrt(Math.max(0, halfSpan * halfSpan - off * off));
        if (chord < step * 0.65) continue;
        const isMajor = Math.abs(k) % 2 === 0;
        const tier: CityStreetTier = isMajor ? 'secondary' : allowAlley ? 'alley' : 'secondary';
        const w = isMajor ? profile.secondaryWidthM : profile.alleyWidthM;
        addLine(tier, [rotPt(off, -chord), rotPt(off, chord)], w, true, false);
        addLine(tier, [rotPt(-chord, off), rotPt(chord, off)], w, true, false);
      }
    }
  } else if (pattern === 'radial-burgage' || pattern === 'cul-de-sac-tree') {
    // 1. Inner Ring Boulevard encircling the civic core — all gate avenues & radial streets feed here!
    addArcRing(innerRingR, isVillage ? 18 : 28, 'arterial', profile.arterialWidthM, 0.02);

    // 2. Concentric neighborhood ring boulevards strictly inside outer wall
    const outerFracs = isVillage ? [0.58] : scaleBand === 'town' ? [0.46, 0.72] : [0.42, 0.60, 0.76];
    const ringRadii = [innerRingR, ...outerFracs.map((f) => baseRadiusM * f)];
    for (let r = 1; r < ringRadii.length; r++) {
      addArcRing(ringRadii[r]!, isVillage ? 20 : 32, 'secondary', profile.secondaryWidthM, 0.025);
    }

    // 3. Connected radial neighborhood streets filling gaps between real Gate Avenues (innerRing -> outerRing)
    const spokeAngles: number[] = [...realGateAngles];
    const targetSpokes = isVillage ? 5 : scaleBand === 'town' ? 8 : scaleBand === 'city' ? 10 : 12;
    for (let i = 0; spokeAngles.length < targetSpokes && i < targetSpokes * 3; i++) {
      const cand = primaryAxisRad + (i / targetSpokes) * Math.PI * 2;
      if (
        !spokeAngles.some((a) => angularDist(a, cand) < 0.42) &&
        !transitHubAngles.some((a) => angularDist(a, cand) < 0.28)
      ) {
        spokeAngles.push(cand);
        const curve = pattern === 'cul-de-sac-tree' ? rng.range(-0.06, 0.06) : rng.range(-0.04, 0.04);
        addSpoke(cand, innerRingR, outerRingR, 'secondary', profile.secondaryWidthM, curve, true);
      }
    }
    spokeAngles.sort((a, b) => a - b);

    // 4. Connected sub-block lanes spanning strictly from ring to ring or spoke to spoke (ZERO floating sticks!)
    if (allowAlley && spokeAngles.length >= 3) {
      for (let i = 0; i < spokeAngles.length; i++) {
        const a0 = spokeAngles[i]!;
        const a1 = spokeAngles[(i + 1) % spokeAngles.length]!;
        let gap = a1 - a0;
        if (gap <= 0) gap += Math.PI * 2;
        if (gap > 0.36) {
          const midA = a0 + gap * 0.5;
          const rStart = ringRadii[0]!;
          const rEnd = ringRadii[ringRadii.length - 1]!;
          addSpoke(midA, rStart, rEnd, 'alley', profile.alleyWidthM * 1.1, 0, true);
        }
        // Mid-ring cross-block arc connectors cleanly terminating at spoke a0 and spoke a1
        for (let r = 0; r < ringRadii.length - 1; r++) {
          const midR = (ringRadii[r]! + ringRadii[r + 1]!) * 0.5;
          if (gap * midR > profile.blockSizeM * 0.75) {
            addArcSegment(midR, a0, a1, 'alley', profile.alleyWidthM);
          }
        }
      }
    }
  } else if (pattern === 'processional-axial' || pattern === 'mandala-concentric') {
    const innerSq = innerRingR;
    const sqRing = (rad: number, tier: CityStreetTier, w: number) => {
      addLine(tier, [rotPt(-rad, -rad), rotPt(rad, -rad), rotPt(rad, rad), rotPt(-rad, rad), rotPt(-rad, -rad)], w);
    };
    sqRing(innerSq, 'arterial', profile.arterialWidthM);
    const { nomAngles, armTargets } = matchExternalApproachesToAxes(0.72, coreOuterRingR * 0.72);
    for (let k = 0; k < 4; k++) {
      const a = armTargets[k] ?? nomAngles[k]!;
      addSpoke(a, innerSq, outerRingR, 'arterial', profile.arterialWidthM, 0, true);
      gatePoints.push({ pos: [cx + Math.cos(a) * outerRingR, cy + Math.sin(a) * outerRingR], angleRad: a });
    }
    let maxSq = innerSq;
    for (let r = 1; r <= ringCount; r++) {
      const rad = baseRadiusM * (0.32 + (r / (ringCount + 0.35)) * 0.46);
      maxSq = rad;
      sqRing(rad, 'secondary', profile.secondaryWidthM);
    }
    if (allowAlley) {
      const step = profile.blockSizeM;
      const nLines = Math.max(1, Math.min(6, Math.floor((maxSq * 0.9) / step)));
      for (let k = -nLines; k <= nLines; k++) {
        if (k === 0) continue;
        const off = k * step;
        if (Math.abs(off) >= maxSq * 0.92) continue;
        addLine('alley', [rotPt(off, -maxSq), rotPt(off, maxSq)], profile.alleyWidthM);
        addLine('alley', [rotPt(-maxSq, off), rotPt(maxSq, off)], profile.alleyWidthM);
      }
    }
  } else if (pattern === 'polycentric-causeway') {
    addArcRing(innerRingR, 20, 'causeway', profile.arterialWidthM, 0.02);
    const hubCount = isVillage ? 3 : scaleBand === 'town' ? 4 : 6;
    const hubs: Pt[] = [];
    for (let i = 0; i < hubCount; i++) {
      const a = primaryAxisRad + (i / hubCount) * Math.PI * 2 + rng.range(-0.16, 0.16);
      const d = baseRadiusM * rng.range(0.46, 0.72);
      const hp: Pt = [cx + Math.cos(a) * d, cy + Math.sin(a) * d];
      hubs.push(hp);
      addSpoke(a, innerRingR, d, 'causeway', profile.arterialWidthM, 0, true);
    }
    for (let i = 0; i < hubs.length; i++) {
      const next = (i + 1) % hubs.length;
      addLine('secondary', [hubs[i]!, hubs[next]!], profile.secondaryWidthM);
    }
  } else if (pattern === 'shoreline-ribbon') {
    const shoreAngle = ctx.waterBearingRad !== null ? ctx.waterBearingRad + Math.PI * 0.5 : primaryAxisRad;
    const span = baseRadiusM * 0.80;
    const ux = Math.cos(shoreAngle);
    const uy = Math.sin(shoreAngle);
    const nx = -uy;
    const ny = ux;
    addArcRing(innerRingR, 20, 'arterial', profile.arterialWidthM, 0.02);
    const ribbons = isVillage ? 2 : ringCount + 1;
    for (let r = 0; r < ribbons; r++) {
      const offset = (r - 0.3) * profile.blockSizeM * 0.9;
      const pts: Pt[] = [];
      for (let s = -4; s <= 4; s++) {
        const along = (s / 4) * span * Math.max(0.5, 1 - Math.abs(offset) / (baseRadiusM * 1.4));
        const arcBend = Math.sin((s / 4) * Math.PI) * 14;
        pts.push([cx + ux * along + nx * (offset + arcBend), cy + uy * along + ny * (offset + arcBend)]);
      }
      addLine(r === 0 ? 'arterial' : 'secondary', pts, r === 0 ? profile.arterialWidthM : profile.secondaryWidthM);
    }
    const maxOff = (ribbons - 1.3) * profile.blockSizeM * 0.9;
    const minOff = -0.3 * profile.blockSizeM * 0.9;
    for (let s = -3; s <= 3; s++) {
      const along = (s / 3.5) * span * 0.72;
      addLine(
        allowAlley ? 'alley' : 'secondary',
        [
          [cx + ux * along + nx * minOff, cy + uy * along + ny * minOff],
          [cx + ux * along + nx * maxOff, cy + uy * along + ny * maxOff],
        ],
        profile.secondaryWidthM,
      );
    }
  } else if (pattern === 'seasonal-ring-camp') {
    addArcRing(innerRingR, 20, 'arterial', profile.arterialWidthM, 0.015);
    const rings = isVillage ? 1 : scaleBand === 'town' ? 2 : 3;
    for (let r = 1; r <= rings; r++) {
      addArcRing(baseRadiusM * (0.34 + r * 0.14), 24, 'secondary', profile.secondaryWidthM, 0.015);
    }
    addSpoke(primaryAxisRad, innerRingR, outerRingR, 'arterial', profile.arterialWidthM);
    addSpoke(primaryAxisRad + Math.PI, innerRingR, outerRingR, 'arterial', profile.arterialWidthM);
  } else if (pattern === 'terraced-contour') {
    const cCos = Math.cos(contourAngleRad);
    const cSin = Math.sin(contourAngleRad);
    const bandCnt = isVillage ? 2 : scaleBand === 'town' ? 3 : 5;
    addArcRing(innerRingR, 20, 'arterial', profile.arterialWidthM, 0.02);
    for (let b = -bandCnt; b <= bandCnt; b++) {
      const off = b * profile.blockSizeM * 0.9;
      const chord = Math.sqrt(Math.max(0, outerRingR * outerRingR - off * off));
      if (chord < 32) continue;
      const pts: Pt[] = [];
      for (let s = -3; s <= 3; s++) {
        const t = s / 3;
        const along = t * chord;
        const curve = Math.sin(t * Math.PI * 0.8) * 14;
        pts.push([cx + along * cCos - (off + curve) * cSin, cy + along * cSin + (off + curve) * cCos]);
      }
      addLine(b === 0 ? 'arterial' : 'secondary', pts, b === 0 ? profile.arterialWidthM : profile.secondaryWidthM);
    }
    addSpoke(contourAngleRad + Math.PI * 0.5, innerRingR, outerRingR, 'arterial', profile.arterialWidthM);
    addSpoke(contourAngleRad - Math.PI * 0.5, innerRingR, outerRingR, 'arterial', profile.arterialWidthM);
  } else if (pattern === 'subterranean-arterial') {
    addArcRing(innerRingR, 16, 'arterial', profile.arterialWidthM, 0);
    const gateDir = ctx.landBearings[0] ?? ctx.uphillAngleRad + Math.PI;
    addSpoke(gateDir, innerRingR, outerRingR, 'arterial', profile.arterialWidthM);
    const delveDir = ctx.uphillAngleRad;
    for (const ang of [delveDir, delveDir + Math.PI * 0.38, delveDir - Math.PI * 0.38]) {
      addLine('subterranean', [center, [cx + Math.cos(ang) * outerRingR, cy + Math.sin(ang) * outerRingR]], profile.arterialWidthM * 0.9, false);
    }
    addArcRing(baseRadiusM * 0.45, 8, 'subterranean', profile.secondaryWidthM, 0);
  } else if (pattern === 'arboreal-canopy-web') {
    const spokes = isVillage ? 5 : 8;
    const innerR = Math.min(85, baseRadiusM * 0.14);
    addArcRing(innerR, 18, 'canopy-walk', profile.secondaryWidthM, 0.04);
    // When paved regional highways enter a Sylvan Canopy city, provide a ground-level arterial
    // ring encircling the core so every gate road & transit hub connects continuously!
    if (ctx.roadGateEntries.length > 0 || ctx.transitHubs.railHubMeters || ctx.transitHubs.teleportHubMeters) {
      addArcRing(innerRingR, 24, 'arterial', profile.arterialWidthM, 0.02);
    }
    for (let i = 0; i < spokes; i++) {
      const a = primaryAxisRad + (i / spokes) * Math.PI * 2;
      addSpoke(a, innerR, outerRingR, 'canopy-walk', profile.secondaryWidthM, 0.10);
    }
    const maxLoops = Math.min(4, ringCount + 1);
    for (let r = 1; r <= maxLoops; r++) {
      const rad = Math.min(outerRingR, coreSpan * (0.28 + (r / (maxLoops + 0.2)) * 0.72));
      addArcRing(rad, 22, 'canopy-walk', profile.secondaryWidthM * 0.9, 0.05);
    }
  } else if (pattern === 'crag-bridge-network') {
    // Octagonal Jade-Peak Inner Ring Boulevard so gate avenues & hub connectors never pinch into a center singularity
    addArcRing(innerRingR, 8, 'arterial', profile.arterialWidthM, 0);
    const peaks = isVillage ? 4 : 7;
    const nodes: Pt[] = [];
    for (let i = 0; i < peaks; i++) {
      const a = primaryAxisRad + (i / peaks) * Math.PI * 2;
      const d = baseRadiusM * (0.42 + (i % 2) * 0.26);
      const startPt: Pt = [cx + Math.cos(a) * innerRingR, cy + Math.sin(a) * innerRingR];
      const np: Pt = [cx + Math.cos(a) * d, cy + Math.sin(a) * d];
      nodes.push(np);
      addLine('bridge', [startPt, np], profile.secondaryWidthM, false);
    }
    for (let i = 0; i < nodes.length; i++) {
      const next = (i + 1) % nodes.length;
      addLine('bridge', [nodes[i]!, nodes[next]!], profile.alleyWidthM * 1.3, false);
    }
  } else if (pattern === 'amphibious-canal-rings') {
    // Dry coastal / riverine lotus rings strictly clipped to dry land (ZERO lines in ocean or river!)
    addArcRing(innerRingR, 28, 'causeway', profile.arterialWidthM, 0.02);
    const outerFracs = isVillage ? [0.56] : [0.42, 0.58, 0.74];
    const ringRadii = [innerRingR, ...outerFracs.map((f) => baseRadiusM * f)];
    for (let r = 1; r < ringRadii.length; r++) {
      addArcRing(ringRadii[r]!, 30, 'secondary', profile.secondaryWidthM, 0.025);
    }
    const spokeAngles: number[] = [...realGateAngles];
    const targetSpokes = isVillage ? 6 : 8;
    for (let i = 0; spokeAngles.length < targetSpokes && i < targetSpokes * 3; i++) {
      const cand = primaryAxisRad + (i / targetSpokes) * Math.PI * 2;
      if (
        !spokeAngles.some((a) => angularDist(a, cand) < 0.45) &&
        !transitHubAngles.some((a) => angularDist(a, cand) < 0.28)
      ) {
        spokeAngles.push(cand);
        addSpoke(
          cand,
          innerRingR,
          outerRingR,
          i % 2 === 0 ? 'causeway' : 'secondary',
          i % 2 === 0 ? profile.arterialWidthM : profile.secondaryWidthM,
          0,
          true,
        );
      }
    }
    for (const ha of transitHubAngles) {
      if (!spokeAngles.some((a) => angularDist(a, ha) < 0.25)) spokeAngles.push(ha);
    }
    spokeAngles.sort((a, b) => a - b);
    if (allowAlley && spokeAngles.length >= 3) {
      const alleyStartR = ringRadii.length >= 2 ? ringRadii[1]! : ringRadii[0]!;
      const alleyEndR = ringRadii[ringRadii.length - 1]!;
      for (let i = 0; i < spokeAngles.length; i++) {
        const a0 = spokeAngles[i]!;
        const a1 = spokeAngles[(i + 1) % spokeAngles.length]!;
        let gap = a1 - a0;
        if (gap <= 0) gap += Math.PI * 2;
        if (gap > 0.42) {
          addSpoke(a0 + gap * 0.5, alleyStartR, alleyEndR, 'alley', profile.alleyWidthM);
        }
      }
    }
  } else if (pattern === 'cellular-hive-voronoi') {
    addArcRing(innerRingR, 6, 'arterial', profile.arterialWidthM, 0);
    const spokes = 6;
    for (let i = 0; i < spokes; i++) {
      const a = (i / spokes) * Math.PI * 2 + primaryAxisRad;
      addSpoke(a, innerRingR, outerRingR, 'arterial', profile.arterialWidthM);
      addSpoke(a + Math.PI / 6, innerRingR, outerRingR * 0.9, 'subterranean', profile.secondaryWidthM, 0);
    }
    for (let r = 1; r <= ringCount; r++) {
      addArcRing(baseRadiusM * (0.34 + (r / (ringCount + 0.35)) * 0.42), 6, 'secondary', profile.secondaryWidthM, 0);
    }
  } else if (pattern === 'phyllotactic-vein-spiral') {
    addArcRing(innerRingR, 22, 'arterial', profile.arterialWidthM, 0.02);
    const arms = isVillage ? 5 : 8;
    for (let i = 0; i < arms; i++) {
      const baseA = primaryAxisRad + (i / arms) * Math.PI * 2;
      const pts: Pt[] = [];
      for (let s = 0; s <= 6; s++) {
        const t = s / 6;
        const a = baseA + t * 0.65;
        const r = innerRingR + (outerRingR - innerRingR) * t;
        pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
      }
      addLine(i % 2 === 0 ? 'arterial' : 'secondary', pts, i % 2 === 0 ? profile.arterialWidthM : profile.secondaryWidthM);
    }
    for (let r = 1; r <= ringCount; r++) {
      addArcRing(baseRadiusM * (0.34 + (r / (ringCount + 0.4)) * 0.42), 24, 'secondary', profile.secondaryWidthM * 0.85, 0.03);
    }
  } else if (pattern === 'geometric-gear-lattice') {
    addArcRing(innerRingR, 24, 'arterial', profile.arterialWidthM, 0);
    const spokes = 8;
    for (let i = 0; i < spokes; i++) {
      const a = primaryAxisRad + (i / spokes) * Math.PI * 2;
      addSpoke(a, innerRingR, outerRingR, i % 2 === 0 ? 'arterial' : 'secondary', i % 2 === 0 ? profile.arterialWidthM : profile.secondaryWidthM);
    }
    for (let r = 1; r <= ringCount; r++) {
      const rad = baseRadiusM * (0.34 + (r / (ringCount + 0.3)) * 0.42);
      addArcRing(rad, 24, 'secondary', profile.secondaryWidthM, 0);
      addArcRing(rad * 0.84, 16, 'subterranean', profile.alleyWidthM, 0);
    }
  }

  // Subsurface extras for styles with subterranean flavor if not already emitted
  if (profile.subsurfaceFlavor === 'kiva' || profile.subsurfaceFlavor === 'burrow') {
    addSpoke(contourAngleRad + Math.PI * 0.25, 0, baseRadiusM * 0.55, 'subterranean', profile.alleyWidthM);
  }

  // 5. Real Regional Highway Gate Avenues: hand off seamlessly from exact roadHandOffRadiusM circle
  // directly into an ACTUALLY-EMITTED main paved arterial road (never stopping short at a clipped ring!)
  for (const gate of ctx.roadGateEntries) {
    const ux = Math.cos(gate.angleRad);
    const uy = Math.sin(gate.angleRad);
    // Overlap 18m outward across the macro roadHandOffRadiusM clip boundary for a 0.0 px seamless handoff
    const outerOverlapPt: Pt = [gate.pos[0] + ux * 18, gate.pos[1] + uy * 18];
    const w = Math.max(profile.arterialWidthM, gate.widthM);

    // Cast inward along the gate ray toward `center` to find the first real emitted arterial/causeway
    // (for ortho grids this lands flush on the dry-fitted perimeter boulevard; for radial/organic it
    // connects cleanly into the outer/inner arterial boulevard without ever terminating in empty space).
    const { primaryComponent } = computeMainRoadComponents();
    const inwardEnd: Pt = [cx, cy];
    let bestRayHit: { pt: Pt; t: number } | null = null;
    for (let ti = 0; ti < primaryComponent.length; ti++) {
      const line = rawLines[primaryComponent[ti]!]!;
      if (line.tier !== 'arterial' && line.tier !== 'causeway') continue;
      for (let pi = 0; pi < line.pts.length - 1; pi++) {
        const a = line.pts[pi]!;
        const b = line.pts[pi + 1]!;
        const hit = segmentIntersection(
          gate.pos[0],
          gate.pos[1],
          inwardEnd[0],
          inwardEnd[1],
          a[0],
          a[1],
          b[0],
          b[1],
        );
        if (!hit) continue;
        if (hit.t >= 0 && hit.t <= 1 && (!bestRayHit || hit.t < bestRayHit.t)) {
          bestRayHit = { pt: [hit.x, hit.y], t: hit.t };
        }
      }
    }

    if (bestRayHit && !segmentCrossesOceanOrLake(gate.pos, bestRayHit.pt)) {
      // Terminate EXACTLY on the receiving ring/arterial centerline (0m overshoot -> zero interior stub!)
      addLine('arterial', [outerOverlapPt, gate.pos, bestRayHit.pt], w, true, false, true);
      radialArterialRays.push({
        angleRad: gate.angleRad,
        maxR: Math.hypot(gate.pos[0] - cx, gate.pos[1] - cy),
      });
    } else {
      // No direct inward ray intersection (e.g. coastal/asymmetric envelope): join nearest main arterial
      connectPointToMainRoadNetwork(gate.pos, 'arterial', w, {
        allowStation: true,
        edgeOffsetM: 0,
        skipDistM: 0,
        prependPts: [outerOverlapPt],
      });
    }
    gatePoints.push({ pos: gate.pos, angleRad: gate.angleRad });
  }

  // 6. Harbor waterfront promenade hugging the real shoreline & linking cleanly to main paved network
  if (ctx.harborWaterfront) {
    const { shoreArc, anchorPoint, waterNormal } = ctx.harborWaterfront;
    const promAnchor: Pt = [anchorPoint[0] - waterNormal[0] * 16, anchorPoint[1] - waterNormal[1] * 16];
    // Connect harbor approach BEFORE adding the promenade so it joins the city's main arterial
    // component (preferring collinear continuation of an existing main avenue!) rather than snapping
    // to the harbor promenade itself!
    connectPointToMainRoadNetwork(promAnchor, 'arterial', profile.arterialWidthM, {
      allowStation: true,
      edgeOffsetM: 0,
      skipDistM: 12,
    });
    const promPts: Pt[] = shoreArc.map(([px, py]) => [
      px - waterNormal[0] * 16,
      py - waterNormal[1] * 16,
    ]);
    addLine('arterial', promPts, profile.arterialWidthM, true, false, true);
  }

  // 7. The station's tracks (laid out from its trains, station-layout.ts), its yard roads, and the
  // station approach from the forecourt in front of the building to the inner ring.
  let railAnchor: RailStationAnchor | null = null;
  const yardRoadLines = new Set<{ tier: CityStreetTier; pts: Pt[]; widthM: number }>();
  if (ctx.transitHubs.railHubMeters && station) {
    const anchorPos: Pt = [ctx.transitHubs.railHubMeters[0], ctx.transitHubs.railHubMeters[1]];
    const isThrough = ctx.transitHubs.railIsThrough;
    const mode: 'terminus' | 'through' | 'central' =
      ctx.railStationMode === 'central' ? 'central' : isThrough ? 'through' : 'terminus';
    const sideNormal: Pt = [station.l[0] * station.townSide, station.l[1] * station.townSide];
    railAnchor = { pos: anchorPos, angleRad: station.axisRad, isThrough, mode, sideNormal };

    const freight = new Set(station.freightTracks);
    station.tracks.forEach((t, i) => {
      rawLines.push({ tier: 'rail-spur', pts: t.pts, widthM: STATION_TRACK_DRAW_WIDTH_M, freight: freight.has(i) || undefined });
    });
    for (const r of station.yardRoads) {
      const line = { tier: 'secondary' as CityStreetTier, pts: r, widthM: 6 };
      rawLines.push(line);
      yardRoadLines.add(line);
    }
    // Forecourt: in front of the station building (landmarks.ts places the building on the same site).
    const forecourt = railStationBuilding(ctx)?.forecourt ?? anchorPos;
    connectPointToMainRoadNetwork(
      forecourt,
      'arterial',
      mode === 'central' ? profile.arterialWidthM * 1.25 : profile.arterialWidthM,
      { allowStation: true, edgeOffsetM: 0, skipDistM: 12 },
    );
  }

  // 8. Dedicated Skyport & Teleportation Precinct entrance avenues: since `city-streets` draws
  // underneath `city-buildings` (landmarks), starting right inside the precinct rim guarantees
  // a 0.0px flush entrance directly out of the masonry circle onto the primary paved road network!
  if (ctx.transitHubs.skyportHubMeters) {
    connectPointToMainRoadNetwork(ctx.transitHubs.skyportHubMeters, 'arterial', profile.arterialWidthM * 0.92, {
      allowStation: true,
      edgeOffsetM: 0,
      skipDistM: 12,
    });
  }
  if (ctx.transitHubs.teleportHubMeters) {
    connectPointToMainRoadNetwork(ctx.transitHubs.teleportHubMeters, 'arterial', profile.arterialWidthM * 0.92, {
      allowStation: true,
      edgeOffsetM: 0,
      skipDistM: 12,
    });
  }

  // 8b. Ensure all arterial / causeway pieces form a single connected main road network wherever dry
  // or river-bridgeable paths exist.
  ensureMainRoadConnectivity();

  // 9. Flush any final bank-snapped bridges collected from dry-river-dry road crossings
  flushNewBridges();

  // Deduplicate nearby gate points
  const uniqueGates: Array<{ pos: Pt; angleRad: number }> = [];
  for (const g of gatePoints) {
    if (!uniqueGates.some((u) => Math.hypot(u.pos[0] - g.pos[0], u.pos[1] - g.pos[1]) < 40)) {
      uniqueGates.push(g);
    }
  }

  // Streets and the railway (owner 2026-11-25). A town street that meets railway track crosses it,
  // anywhere except through the station building and its forecourt: over a road bridge where the
  // line is double track or the street crosses platforms (Victorian towns carried their streets over
  // a station and its throats on bridges, often right over the platform ends; the Railway Clauses
  // Act 1845 s.46 wanted a public road carried over or under the railway, and a level crossing on a
  // busy double line in town blocked both), on the level over a single running line at a
  // single-track end (a branch of a few trains a day; Victorian branches crossed streets on the
  // level). So no street is cut by plain track, throats or platforms, and none is led round the
  // station. A street meeting the line at under `minCrossingAngleRad` (E: a skew bridge of more than
  // 60° was rarely built) does not cross there: it runs along the line, and is cut where it would
  // touch it, as is a street meeting the building or forecourt. Its cut ends are then joined: on
  // another street or the forecourt front already; to the station approach within a block; trimmed
  // back to its last junction when the tail beyond is shorter than a block; or linked to the nearest
  // street within a block a clear way off. A piece shorter than a block that still ends on nothing
  // is dropped. Every crossing is drawn over the track (tiles: a bridge deck with parapets, or the
  // road with the rails through it) by its own overlay line (`railCrossing`).
  const minCrossingAngleRad = (30 * Math.PI) / 180;
  type RawLine = (typeof rawLines)[number];
  const crossings: RawLine[] = [];
  /** Each crossing's deck (and its rails) with the two points of the street it joins, to drop it with a street that goes. */
  const crossingEnds: Array<{ lines: RawLine[]; from: Pt; to: Pt }> = [];
  /**
   * A crossing of a street over the railway, from `from` to `to` along the street (both clear of the
   * track), drawn over it: a bridge deck a little wider than the street, or the street's own surface
   * with the rails (`rails`, each a point on the track and its direction) laid through it.
   */
  const addCrossing = (from: Pt, to: Pt, carried: RawLine, bridge: boolean, rails: Array<{ at: Pt; dir: Pt }>): void => {
    const span = Math.hypot(to[0] - from[0], to[1] - from[1]);
    if (span < 1e-6) return;
    const ux = (to[0] - from[0]) / span;
    const uy = (to[1] - from[1]) / span;
    // A bridge a metre wider each side than the street (its parapets) and running 3 m onto the
    // ground each end (its abutments), less where that would reach the station building or forecourt
    // (no landmark stands on a street: landmarks.ts).
    let width = bridge ? carried.widthM + 2 : carried.widthM;
    const blocked = (p: Pt, half: number): boolean => station !== null && onStationStreetBlock(station, p[0], p[1], half);
    let abutFrom = bridge ? 3 : 0.5;
    let abutTo = abutFrom;
    while (abutFrom > 0 && blocked([from[0] - ux * abutFrom, from[1] - uy * abutFrom], width / 2 + 0.5)) abutFrom -= 0.5;
    while (abutTo > 0 && blocked([to[0] + ux * abutTo, to[1] + uy * abutTo], width / 2 + 0.5)) abutTo -= 0.5;
    if (bridge && (blocked(from, width / 2 + 0.5) || blocked(to, width / 2 + 0.5))) width = carried.widthM;
    const made = crossings.length;
    crossings.push({
      tier: carried.tier,
      pts: [
        [from[0] - ux * abutFrom, from[1] - uy * abutFrom],
        [to[0] + ux * abutTo, to[1] + uy * abutTo],
      ],
      widthM: width,
      railCrossing: bridge ? 'bridge' : 'level',
      carries: carried.tier,
    });
    crossingEnds.push({ lines: crossings.slice(made), from, to });
    if (bridge) return;
    for (const r of rails) {
      const h = carried.widthM / 2 + 0.6;
      crossings.push({
        tier: carried.tier,
        pts: [
          [r.at[0] - r.dir[0] * h, r.at[1] - r.dir[1] * h],
          [r.at[0] + r.dir[0] * h, r.at[1] + r.dir[1] * h],
        ],
        widthM: STATION_TRACK_DRAW_WIDTH_M,
        railCrossing: 'rails',
        carries: carried.tier,
      });
      crossingEnds[crossingEnds.length - 1]!.lines.push(crossings[crossings.length - 1]!);
    }
  };
  if (station) {
    const sb = station.bbox;
    const blockM = profile.blockSizeM;
    /** Longest street crossing of the station (its whole width at the skew allowed), a sanity bound. E. */
    const maxStationCrossingM = 240;
    const out: RawLine[] = [];
    const pieces: Array<{ line: RawLine; cutStart: boolean; cutEnd: boolean }> = [];
    const isMainLine = (l: RawLine): boolean => l.tier === 'arterial' || l.tier === 'causeway';
    const alongOf = (p: Pt): number => (p[0] - station.hub[0]) * station.u[0] + (p[1] - station.hub[1]) * station.u[1];
    const acrossOf = (p: Pt): number => (p[0] - station.hub[0]) * station.l[0] + (p[1] - station.hub[1]) * station.l[1];
    const toWorld = (s: number, y: number): Pt => [
      station.hub[0] + s * station.u[0] + y * station.l[0],
      station.hub[1] + s * station.u[1] + y * station.l[1],
    ];
    const near = (a: Pt, b: Pt, pad: number): boolean =>
      Math.max(a[0], b[0]) >= sb[0] - pad &&
      Math.min(a[0], b[0]) <= sb[2] + pad &&
      Math.max(a[1], b[1]) >= sb[1] - pad &&
      Math.min(a[1], b[1]) <= sb[3] + pad &&
      segmentNearStation(station, a[0], a[1], b[0], b[1], pad + 2);
    const freightTracks = new Set(station.freightTracks);
    /** The station's tracks (not the freight branch, which streets cross on the level anyway) crossed between two points of a street. */
    const railsBetween = (p: Pt, q: Pt): Array<{ at: Pt; dir: Pt }> => {
      const hits: Array<{ at: Pt; dir: Pt }> = [];
      station.tracks.forEach((t, ti) => {
        if (freightTracks.has(ti)) return;
        for (let i = 0; i + 1 < t.pts.length; i++) {
          const a = t.pts[i]!;
          const b = t.pts[i + 1]!;
          const hit = segmentIntersection(p[0], p[1], q[0], q[1], a[0], a[1], b[0], b[1]);
          if (!hit) continue;
          const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
          hits.push({ at: [hit.x, hit.y], dir: [(b[0] - a[0]) / len, (b[1] - a[1]) / len] });
        }
      });
      return hits;
    };

    // Building + forecourt bounds in station local (s, y) coordinates, for routing arterials smoothly around them.
    let bS0 = Infinity;
    let bS1 = -Infinity;
    let bY0 = Infinity;
    let bY1 = -Infinity;
    if (station.building) {
      for (const p of [...station.building.ring, ...station.building.forecourt]) {
        const s = alongOf(p);
        const y = acrossOf(p);
        if (s < bS0) bS0 = s;
        if (s > bS1) bS1 = s;
        if (y < bY0) bY0 = y;
        if (y > bY1) bY1 = y;
      }
    }

    type ValidBypass = {
      pts: Pt[];
      crossings: Array<{ from: Pt; to: Pt; bridge: boolean; rails: Array<{ at: Pt; dir: Pt }> }>;
      score: number;
    };
    const validateMainBypass = (candPts: Pt[], pad: number): ValidBypass | null => {
      // Collapse consecutive duplicate points
      const clean: Pt[] = [candPts[0]!];
      for (let i = 1; i < candPts.length; i++) {
        const p = candPts[i]!;
        const last = clean[clean.length - 1]!;
        if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.5) clean.push(p);
      }
      if (clean.length < 2) return null;
      const foundCrossings: ValidBypass['crossings'] = [];
      let gap: { from: Pt; platform: boolean } | null = null;
      let prevClear: Pt | null = null;
      const checkPt = (p: Pt): boolean => {
        if (!ctx.isDry(p[0], p[1], 0.5)) return false;
        if (onStationStreetBlock(station, p[0], p[1], pad)) return false;
        const onFp = onStationFootprint(station, p[0], p[1], pad, true);
        if (!onFp) {
          if (gap) {
            const span = Math.hypot(p[0] - gap.from[0], p[1] - gap.from[1]);
            const along =
              span > 1e-9
                ? Math.abs(((p[0] - gap.from[0]) * station.u[0] + (p[1] - gap.from[1]) * station.u[1]) / span)
                : 1;
            if (span > maxStationCrossingM || along > Math.cos(minCrossingAngleRad)) return false;
            const mid: Pt = [(gap.from[0] + p[0]) / 2, (gap.from[1] + p[1]) / 2];
            const end = station.terminus || alongOf(mid) < 0 ? 'a' : 'b';
            foundCrossings.push({
              from: gap.from,
              to: p,
              bridge: gap.platform || station.doubleTrackAt[end],
              rails: railsBetween(gap.from, p),
            });
            gap = null;
          }
          prevClear = p;
        } else {
          if (!gap) {
            if (!prevClear) return false;
            gap = { from: prevClear, platform: false };
          }
          if (!gap.platform) gap.platform = onStationPlatform(station, p[0], p[1], pad - 1.5);
        }
        return true;
      };
      if (!checkPt(clean[0]!)) return null;
      for (let i = 1; i < clean.length; i++) {
        // Never bend a street while inside the station footprint: every crossing must be a straight
        // bridge or level crossing lying directly on its street segment.
        if (gap !== null) return null;
        const a = clean[i - 1]!;
        const b = clean[i]!;
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const steps = Math.max(1, Math.ceil(len / 1.5));
        for (let k = 1; k <= steps; k++) {
          const t = k / steps;
          if (!checkPt([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])) return null;
        }
      }
      if (gap !== null) return null;
      const len = polylineLength(clean);
      return { pts: clean, crossings: foundCrossings, score: len + foundCrossings.length * 35 };
    };

    /**
     * Fallback diversion for the rare constrained site where a main road still cannot cross the station
     * straight: sweeps gently around the station (1-2 waypoints) or across on a perpendicular overbridge,
     * never emitting tight multi-corner zig-zags glued to the building walls.
     */
    const routeMainBypass = (from: Pt, to: Pt, pad: number): ValidBypass | null => {
      const s0 = alongOf(from);
      const y0 = acrossOf(from);
      const s1 = alongOf(to);
      const y1 = acrossOf(to);
      const [sMin, sMax, yMin, yMax] = station.localBox;
      let best: ValidBypass | null = null;

      for (const extraM of [8, 16, 26]) {
        const m = pad + extraM;
        const sLo = sMin - m;
        const sHi = sMax + m;
        const yLo = yMin - m;
        const yHi = yMax + m;
        const ySides: number[] = [yHi, yLo];
        const cands: Array<{ pts: Pt[]; len: number }> = [];
        const addCand = (pts: Pt[]): void => {
          for (let i = 1; i + 1 < pts.length; i++) {
            const p = pts[i]!;
            if (!ctx.isDry(p[0], p[1], 0.5) || onStationStreetBlock(station, p[0], p[1], pad)) return;
          }
          // Penalize extra bends so clean 1-waypoint sweeps beat multi-bend routes
          const bendPenalty = Math.max(0, pts.length - 3) * 18;
          cands.push({ pts, len: polylineLength(pts) + bendPenalty });
        };

        if (station.building && Number.isFinite(bS0)) {
          const yFront = station.townSide > 0 ? bY1 + m : bY0 - m;
          const yBack = station.townSide > 0 ? bY0 - m : bY1 + m;
          const bLo = bS0 - m;
          const bHi = bS1 + m;
          ySides.push(yFront, yBack);
          addCand([from, toWorld((s0 + s1) * 0.5, yFront), to]);
          addCand([from, toWorld(bLo, yFront), to]);
          addCand([from, toWorld(bHi, yFront), to]);
          addCand([from, toWorld(s0, yFront), toWorld(s1, yFront), to]);
        }

        // Gentle 1- or 2-waypoint sweep around the station flank or buffer/throat end
        for (const ySide of ySides) {
          addCand([from, toWorld((s0 + s1) * 0.5, ySide), to]);
          addCand([from, toWorld(s0, ySide), toWorld(s1, ySide), to]);
          for (const sEnd of [sHi, sLo]) {
            addCand([from, toWorld(sEnd, ySide), to]);
            addCand([from, toWorld(s0, ySide), toWorld(sEnd, ySide), to]);
            addCand([from, toWorld(sEnd, ySide), toWorld(s1, ySide), to]);
          }
        }
        for (const sEnd of [sHi, sLo]) {
          addCand([from, toWorld(sEnd, (y0 + y1) * 0.5), to]);
          addCand([from, toWorld(sEnd, y0), toWorld(sEnd, y1), to]);
        }

        // Clean perpendicular overbridge across the tracks (when `from` and `to` lie on opposite sides)
        const yA = y0 >= 0 ? yHi : yLo;
        const yB = y1 >= 0 ? yHi : yLo;
        if (yA !== yB) {
          const sCrosses: number[] = [(s0 + s1) * 0.5, s0, s1, 0, sMin + 16, sMax - 16];
          if (station.building && Number.isFinite(bS0)) {
            sCrosses.push(bS0 - m - 4, bS1 + m + 4);
          }
          for (let k = 1; k <= 5; k++) sCrosses.push(sMin + ((sMax - sMin) * k) / 6);
          for (const sC of sCrosses) {
            addCand([from, toWorld(sC, yA), toWorld(sC, yB), to]);
          }
        }

        cands.sort((a, b) => a.len - b.len);
        for (const c of cands) {
          if (best && c.len >= best.score) break;
          const res = validateMainBypass(c.pts, pad);
          if (res && (!best || res.score < best.score)) best = res;
        }
        if (best) break;
      }
      return best;
    };

    const cutLine = (item: RawLine): void => {
      if (item.tier === 'rail-spur' || yardRoadLines.has(item)) {
        out.push(item);
        return;
      }
      const pad = item.widthM * 0.5 + 1.5;
      let touches = false;
      for (let i = 0; i + 1 < item.pts.length && !touches; i++) touches = near(item.pts[i]!, item.pts[i + 1]!, pad);
      if (!touches) {
        out.push(item);
        return;
      }
      const isOk = (p: Pt): boolean => !onStationFootprint(station, p[0], p[1], pad, true);

      // Rotate closed loops (perimeter/inner ring boulevards) so their seam vertex lies clear of the
      // station; otherwise a seam inside the station turns an interior crossing into two open ends.
      let srcPts = item.pts;
      if (srcPts.length >= 4 && Math.hypot(srcPts[0]![0] - srcPts[srcPts.length - 1]![0], srcPts[0]![1] - srcPts[srcPts.length - 1]![1]) < 1 && !isOk(srcPts[0]!)) {
        const ring = srcPts.slice(0, -1);
        const okIdx = ring.findIndex(isOk);
        if (okIdx > 0) srcPts = [...ring.slice(okIdx), ...ring.slice(0, okIdx), ring[okIdx]!];
      }

      const simplifyRun = (pts: Pt[]): Pt[] => {
        if (pts.length <= 2) return pts;
        const kept: Pt[] = [pts[0]!];
        for (let i = 1; i + 1 < pts.length; i++) {
          const o = kept[kept.length - 1]!;
          const p = pts[i]!;
          const q = pts[i + 1]!;
          const cross = (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
          if (Math.abs(cross) > 1e-3 * Math.hypot(q[0] - o[0], q[1] - o[1])) kept.push(p);
        }
        kept.push(pts[pts.length - 1]!);
        return kept;
      };

      // For main roads (arterial / causeway), sample once and merge closely-spaced station gaps so
      // a road clipping both the tracks and the station building/forecourt (e.g. Kenas) gets ONE
      // smooth bypass instead of being shattered into stubs.
      if (isMainLine(item)) {
        const samples: Pt[] = [srcPts[0]!];
        for (let i = 1; i < srcPts.length; i++) {
          const a = srcPts[i - 1]!;
          const b = srcPts[i]!;
          if (!near(a, b, pad)) {
            samples.push(b);
            continue;
          }
          const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const steps = Math.max(1, Math.ceil(len / 1.5));
          for (let k = 1; k <= steps; k++) {
            const t = k / steps;
            samples.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
          }
        }
        const okFlags = samples.map(isOk);
        interface GapSpan {
          s: number; // first bad index
          e: number; // last bad index
          blocked: boolean;
          platform: boolean;
          canStraight: boolean;
        }
        const evalGap = (s: number, e: number): GapSpan => {
          let blocked = false;
          let platform = false;
          for (let k = s; k <= e; k++) {
            const p = samples[k]!;
            if (!blocked && onStationStreetBlock(station, p[0], p[1], pad)) blocked = true;
            if (!platform && onStationPlatform(station, p[0], p[1], pad - 1.5)) platform = true;
          }
          let canStraight = false;
          if (!blocked && s > 0 && e + 1 < samples.length) {
            const from = samples[s - 1]!;
            const to = samples[e + 1]!;
            const span = Math.hypot(to[0] - from[0], to[1] - from[1]);
            const along =
              span > 1e-9
                ? Math.abs(((to[0] - from[0]) * station.u[0] + (to[1] - from[1]) * station.u[1]) / span)
                : 1;
            canStraight = span <= maxStationCrossingM && along <= Math.cos(minCrossingAngleRad);
          }
          return { s, e, blocked, platform, canStraight };
        };
        const rawGaps: GapSpan[] = [];
        for (let i = 0; i < samples.length; ) {
          if (okFlags[i]) {
            i++;
            continue;
          }
          let j = i;
          while (j + 1 < samples.length && !okFlags[j + 1]) j++;
          rawGaps.push(evalGap(i, j));
          i = j + 1;
        }
        // Merge consecutive gaps separated by a trapped clear pocket (< 55 m) whenever either gap cannot cross straight
        const mergedGaps: GapSpan[] = [];
        for (const g of rawGaps) {
          const prevG = mergedGaps[mergedGaps.length - 1];
          if (prevG && (!prevG.canStraight || !g.canStraight)) {
            let pocketLen = 0;
            for (let k = prevG.e + 1; k + 1 < g.s; k++) {
              pocketLen += Math.hypot(samples[k + 1]![0] - samples[k]![0], samples[k + 1]![1] - samples[k]![1]);
            }
            if (pocketLen < 55) {
              mergedGaps[mergedGaps.length - 1] = evalGap(prevG.s, g.e);
              continue;
            }
          }
          mergedGaps.push(g);
        }

        let run: Pt[] = [];
        let runCutStart = false;
        const pushPt = (p: Pt): void => {
          const last = run[run.length - 1];
          if (!last || Math.abs(last[0] - p[0]) + Math.abs(last[1] - p[1]) > 1e-6) run.push(p);
        };
        const finish = (cutEnd: boolean): void => {
          run = simplifyRun(run);
          if (run.length >= 2 && polylineLength(run) >= 5) {
            const line: RawLine = { tier: item.tier, pts: run, widthM: item.widthM };
            out.push(line);
            if (runCutStart || cutEnd) pieces.push({ line, cutStart: runCutStart, cutEnd });
          }
          run = [];
          runCutStart = false;
        };

        let cursor = 0;
        for (let gi = 0; gi < mergedGaps.length; gi++) {
          const g = mergedGaps[gi]!;
          if (g.s === 0) {
            runCutStart = true;
            cursor = g.e + 1;
            continue;
          }
          if (g.e + 1 >= samples.length) {
            for (let k = cursor; k < g.s; k++) pushPt(samples[k]!);
            finish(true);
            cursor = g.e + 1;
            continue;
          }
          if (g.canStraight) {
            for (let k = cursor; k < g.s; k++) pushPt(samples[k]!);
            const from = samples[g.s - 1]!;
            const to = samples[g.e + 1]!;
            const mid: Pt = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
            const end = station.terminus || alongOf(mid) < 0 ? 'a' : 'b';
            addCrossing(from, to, item, g.platform || station.doubleTrackAt[end], railsBetween(from, to));
            cursor = g.e + 1;
            continue;
          }
          // Pull anchor points back up to 45 m along the road so any unavoidable realignment sweeps
          // smoothly instead of kinking sharply at the station fence.
          const pullM = 45;
          let fromIdx = g.s - 1;
          let walkedBack = 0;
          while (fromIdx > cursor && walkedBack < pullM) {
            const d = Math.hypot(
              samples[fromIdx]![0] - samples[fromIdx - 1]![0],
              samples[fromIdx]![1] - samples[fromIdx - 1]![1],
            );
            if (walkedBack + d > pullM && fromIdx < g.s - 1) break;
            walkedBack += d;
            fromIdx--;
          }
          const nextLimit = gi + 1 < mergedGaps.length ? mergedGaps[gi + 1]!.s - 1 : samples.length - 1;
          let toIdx = g.e + 1;
          let walkedFwd = 0;
          while (toIdx < nextLimit && walkedFwd < pullM) {
            const d = Math.hypot(
              samples[toIdx + 1]![0] - samples[toIdx]![0],
              samples[toIdx + 1]![1] - samples[toIdx]![1],
            );
            if (walkedFwd + d > pullM && toIdx > g.e + 1) break;
            walkedFwd += d;
            toIdx++;
          }
          const bypass =
            routeMainBypass(samples[fromIdx]!, samples[toIdx]!, pad) ??
            (fromIdx !== g.s - 1 || toIdx !== g.e + 1 ? routeMainBypass(samples[g.s - 1]!, samples[g.e + 1]!, pad) : null);
          if (bypass) {
            const usePulled = bypass.pts[0] === samples[fromIdx]!;
            const startPush = usePulled ? fromIdx : g.s - 1;
            const endResume = usePulled ? toIdx : g.e + 1;
            for (let k = cursor; k <= startPush; k++) pushPt(samples[k]!);
            for (let k = 1; k + 1 < bypass.pts.length; k++) pushPt(bypass.pts[k]!);
            for (const cr of bypass.crossings) addCrossing(cr.from, cr.to, item, cr.bridge, cr.rails);
            cursor = endResume;
          } else {
            for (let k = cursor; k < g.s; k++) pushPt(samples[k]!);
            finish(true);
            runCutStart = true;
            cursor = g.e + 1;
          }
        }
        for (let k = cursor; k < samples.length; k++) pushPt(samples[k]!);
        finish(false);
        return;
      }

      let run: Pt[] = [];
      let runCutStart = false;
      const pushPt = (p: Pt): void => {
        const last = run[run.length - 1];
        if (!last || Math.abs(last[0] - p[0]) + Math.abs(last[1] - p[1]) > 1e-6) run.push(p);
      };
      const finish = (cutEnd: boolean): void => {
        run = simplifyRun(run);
        if (run.length >= 2 && polylineLength(run) >= 5) {
          const line: RawLine = { tier: item.tier, pts: run, widthM: item.widthM };
          out.push(line);
          if (runCutStart || cutEnd) pieces.push({ line, cutStart: runCutStart, cutEnd });
        }
        run = [];
        runCutStart = false;
      };
      // The gap the street is in, from its last clear point: whether it met the building or forecourt, and a platform or shed.
      let gap: { from: Pt; blocked: boolean; platform: boolean } | null = null;
      let prev: Pt = srcPts[0]!;
      const visit = (p: Pt): void => {
        if (isOk(p)) {
          if (gap) {
            const span = Math.hypot(p[0] - gap.from[0], p[1] - gap.from[1]);
            const along = span > 1e-9 ? Math.abs(((p[0] - gap.from[0]) * station.u[0] + (p[1] - gap.from[1]) * station.u[1]) / span) : 1;
            if (!gap.blocked && run.length > 0 && span <= maxStationCrossingM && along <= Math.cos(minCrossingAngleRad)) {
              // Across the tracks: the street goes on, over a bridge or on the level.
              const mid: Pt = [(gap.from[0] + p[0]) / 2, (gap.from[1] + p[1]) / 2];
              const end = station.terminus || alongOf(mid) < 0 ? 'a' : 'b';
              addCrossing(gap.from, p, item, gap.platform || station.doubleTrackAt[end], railsBetween(gap.from, p));
            } else {
              finish(true);
              runCutStart = true;
            }
            gap = null;
          }
          pushPt(p);
        } else {
          if (!gap) {
            if (run.length === 0) runCutStart = true;
            gap = { from: run[run.length - 1] ?? prev, blocked: false, platform: false };
          }
          if (!gap.blocked) gap.blocked = onStationStreetBlock(station, p[0], p[1], pad);
          if (!gap.platform) gap.platform = onStationPlatform(station, p[0], p[1], pad - 1.5);
        }
        prev = p;
      };
      visit(srcPts[0]!);
      for (let i = 1; i < srcPts.length; i++) {
        const a = srcPts[i - 1]!;
        const b = srcPts[i]!;
        if (!gap && !near(a, b, pad)) {
          // Wholly clear of the station: straight on (a is already in the run).
          pushPt(b);
          prev = b;
          continue;
        }
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const steps = Math.max(1, Math.ceil(len / 1.5));
        for (let k = 1; k <= steps; k++) {
          const t = k / steps;
          visit([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        }
      }
      finish(gap !== null);
    };
    for (const item of rawLines) cutLine(item);
    // Cut ends: to the station approach, or to the nearest street, within a block; else drop short pieces.
    const approach = station.building?.approach ?? null;
    const clearWay = (a: Pt, b: Pt, pad: number): boolean => {
      if (onStationFootprint(station, b[0], b[1], 0.5, true)) return false;
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 3));
      for (let k = 1; k < n; k++) {
        const x = a[0] + ((b[0] - a[0]) * k) / n;
        const y = a[1] + ((b[1] - a[1]) * k) / n;
        if (onStationFootprint(station, x, y, pad, true)) return false;
        if (!ctx.isDry(x, y, 0.5)) return false;
      }
      return true;
    };
    const dropped = new Set<RawLine>();
    const links: RawLine[] = [];
    // Streets under 4 m are dropped below: nothing joins to them.
    const targets = out.filter((l) => l.tier !== 'rail-spur' && !yardRoadLines.has(l) && polylineLength(l.pts) >= 4);
    /** Distance from e to the nearest street other than `self`, and the point there. */
    const nearestOn = (e: Pt, self: RawLine, maxD = blockM, mainOnly = false): Array<[number, Pt]> => {
      const candidates: Array<[number, Pt]> = [];
      const pool = mainOnly ? [...targets, ...links] : [...targets, ...links, ...yardRoadLines];
      for (const l of pool) {
        if (l === self || dropped.has(l)) continue;
        if (mainOnly && !isMainRoadTier(l.tier)) continue;
        for (let i = 0; i + 1 < l.pts.length; i++) {
          const a = l.pts[i]!;
          const b = l.pts[i + 1]!;
          const dx = b[0] - a[0];
          const dy = b[1] - a[1];
          const l2 = dx * dx + dy * dy;
          const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((e[0] - a[0]) * dx + (e[1] - a[1]) * dy) / l2)) : 0;
          const q: Pt = [a[0] + dx * t, a[1] + dy * t];
          const d = Math.hypot(q[0] - e[0], q[1] - e[1]);
          if (d <= maxD) candidates.push([d, q]);
        }
      }
      return candidates.sort((p, q) => p[0] - q[0]);
    };
    // Every street ending at the station counts, whether this pass cut it or an earlier one stopped it
    // short (the eminent-domain clip, a spoke laid up to the station).
    const listed = new Map(pieces.map((pc) => [pc.line, pc]));
    for (const l of targets) {
      if (l.tier === 'bridge' || l.pts.length < 2) continue;
      const pad = l.widthM * 0.5 + 1.5;
      const e0 = l.pts[0]!;
      const e1 = l.pts[l.pts.length - 1]!;
      if (Math.hypot(e0[0] - e1[0], e0[1] - e1[1]) < 4) continue; // closed loop
      const c0 = onStationFootprint(station, e0[0], e0[1], pad + 10, true);
      const c1 = onStationFootprint(station, e1[0], e1[1], pad + 10, true);
      const pc = listed.get(l);
      if (pc) {
        pc.cutStart ||= c0;
        pc.cutEnd ||= c1;
      } else if (c0 || c1) pieces.push({ line: l, cutStart: c0, cutEnd: c1 });
    }
    /** A street ending on the forecourt's front (the station approach) ends at the station, joined to it. */
    const fc = station.building?.forecourt ?? null;
    const atForecourt = (e: Pt, pad: number): boolean => {
      if (!fc) return false;
      for (let i = 0; i < fc.length; i++) {
        const a = fc[i]!;
        const b = fc[(i + 1) % fc.length]!;
        if (distPointToSegmentSq(e[0], e[1], a[0], a[1], b[0], b[1]) <= (pad + 3) ** 2) return true;
      }
      return false;
    };
    const approachJoined = approach !== null && (nearestOn(approach, { tier: 'arterial', pts: [], widthM: 0 })[0]?.[0] ?? Infinity) < 3;
    /** Where a cut end joins the network: already on a street, the station approach, or the nearest street a clear way off. */
    /**
     * The piece from its `atStart` end back to the first place another street meets it (crosses it,
     * or ends on it), more than 3 m in: the tail beyond that junction and the piece without it.
     */
    const tailToJunction = (line: RawLine, atStart: boolean, maxLen = blockM): { len: number; rest: Pt[] } | null => {
      const mainOnly = isMainLine(line);
      const linePad = line.widthM * 0.5;
      const pts = atStart ? line.pts : [...line.pts].reverse();
      let walked = 0;
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i]!;
        const b = pts[i + 1]!;
        const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
        let best = Infinity;
        let bestPt: Pt | null = null;
        for (const l of [...targets, ...links]) {
          if (l === line || dropped.has(l)) continue;
          if (mainOnly ? !isMainRoadTier(l.tier) : l.tier === 'bridge') continue;
          for (let k = 0; k + 1 < l.pts.length; k++) {
            const c = l.pts[k]!;
            const d = l.pts[k + 1]!;
            const hit = segmentIntersection(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1]);
            const hits: Pt[] = hit ? [[hit.x, hit.y]] : [];
            for (const e of [c, d]) if (distPointToSegmentSq(e[0], e[1], a[0], a[1], b[0], b[1]) < 9) hits.push(e);
            for (const h of hits) {
              if (onStationFootprint(station, h[0], h[1], linePad, true)) continue;
              const t = Math.hypot(h[0] - a[0], h[1] - a[1]);
              if (walked + t > 3 && t < best) {
                best = t;
                bestPt = h;
              }
            }
          }
        }
        if (bestPt && best <= segLen + 3) {
          const rest: Pt[] = [bestPt, ...pts.slice(i + 1)];
          if (rest.length > 2 && Math.hypot(rest[1]![0] - bestPt[0], rest[1]![1] - bestPt[1]) < 1e-6) rest.splice(1, 1);
          return { len: walked + best, rest: atStart ? rest : rest.reverse() };
        }
        walked += segLen;
        if (walked > maxLen) return null;
      }
      return null;
    };
    type Join = 'joined' | { link: Pt } | { bypass: ValidBypass } | { trim: Pt[] } | null;
    /**
     * How a cut end joins the network: it is on a street or the forecourt's front already; a link to
     * the station approach within a block; trimmed back to the last junction (the street turns off
     * there) when the tail beyond it is shorter than a block; a link to the nearest street within a
     * block a clear way off; or not at all.
     */
    const joinOf = (pc: (typeof pieces)[number], atStart: boolean): Join => {
      const mainOnly = isMainLine(pc.line);
      const e = atStart ? pc.line.pts[0]! : pc.line.pts[pc.line.pts.length - 1]!;
      const pad = pc.line.widthM * 0.5 + 1.5;
      if (atForecourt(e, pad)) return 'joined';
      const cands = nearestOn(e, pc.line, blockM, mainOnly);
      if (cands.length > 0 && cands[0]![0] < 3) return 'joined';
      if (approachJoined && Math.hypot(approach![0] - e[0], approach![1] - e[1]) <= blockM && clearWay(e, approach!, pad)) return { link: approach! };
      const q = cands.find(([, p]) => clearWay(e, p, pad))?.[1];
      if (mainOnly) {
        if (q) return { link: q };
        // Try routing the arterial smoothly around or squarely over the station to a nearby arterial
        const wideCands = nearestOn(e, pc.line, baseRadiusM * 0.85, true);
        for (const [, p] of wideCands.slice(0, 12)) {
          const bp = routeMainBypass(e, p, pad);
          if (bp) return { bypass: bp };
        }
        const tail = tailToJunction(pc.line, atStart);
        if (tail && tail.len < blockM && tail.rest.length >= 2) return { trim: tail.rest };
        return null;
      }
      const tail = tailToJunction(pc.line, atStart);
      if (tail && tail.len < blockM && tail.rest.length >= 2) return { trim: tail.rest };
      return q ? { link: q } : null;
    };
    const cutEnds = (pc: (typeof pieces)[number]): boolean[] => [...(pc.cutStart ? [true] : []), ...(pc.cutEnd ? [false] : [])];
    // First the short pieces no end of which can be joined go, then the rest are joined to what is left
    // (again until none goes: a piece may have been joined only to one that went).
    for (let changed = true, round = 0; changed && round < 4; round++) {
      changed = false;
      for (const pc of pieces) {
        if (dropped.has(pc.line) || isMainLine(pc.line) || polylineLength(pc.line.pts) >= blockM) continue;
        if (cutEnds(pc).some((atStart) => joinOf(pc, atStart) === null)) {
          dropped.add(pc.line);
          changed = true;
        }
      }
    }
    for (let pass = 0; pass < 3; pass++) {
      let passChanged = false;
      for (const pc of pieces) {
        if (dropped.has(pc.line)) continue;
        for (const atStart of cutEnds(pc)) {
          const j = joinOf(pc, atStart);
          if (j === 'joined') continue;
          passChanged = true;
          if (j === null) {
            // No way on within a block: the street ends at its last junction short of the station (its
            // tail would dangle at the fence); a piece meeting no other street at all goes.
            const tail = tailToJunction(pc.line, atStart, Infinity);
            if (tail && tail.rest.length >= 2 && polylineLength(tail.rest) >= 4) pc.line.pts = tail.rest;
            else dropped.add(pc.line);
            if (dropped.has(pc.line)) break;
            continue;
          }
          if ('trim' in j) {
            // A tail trimmed to nothing (the junction at its far end) goes whole.
            if (polylineLength(j.trim) < 4) dropped.add(pc.line);
            else pc.line.pts = j.trim;
            if (dropped.has(pc.line)) break;
            continue;
          }
          if ('bypass' in j) {
            const linkLine: RawLine = { tier: pc.line.tier, pts: j.bypass.pts, widthM: pc.line.widthM };
            links.push(linkLine);
            for (const cr of j.bypass.crossings) addCrossing(cr.from, cr.to, linkLine, cr.bridge, cr.rails);
            continue;
          }
          const e = atStart ? pc.line.pts[0]! : pc.line.pts[pc.line.pts.length - 1]!;
          const q = j.link;
          // Run a metre into the street joined, so a short link is kept (streets under 4 m are dropped below).
          const d = Math.hypot(q[0] - e[0], q[1] - e[1]);
          const over: Pt = d > 1e-6 ? [q[0] + ((q[0] - e[0]) / d) * 1, q[1] + ((q[1] - e[1]) / d) * 1] : q;
          links.push({ tier: pc.line.tier, pts: [e, d < 4 ? over : q], widthM: pc.line.widthM });
        }
      }
      if (!passChanged) break;
    }
    // Trimming one street back to a junction can leave another short street ending where it was:
    // drop any piece shorter than a block left with an end on nothing (until none goes), BEFORE
    // checking whether goods-yard cart roads already meet a surviving street.
    for (const l of links) pieces.push({ line: l, cutStart: true, cutEnd: true });
    for (let changed = true, round = 0; changed && round < 4; round++) {
      changed = false;
      for (const pc of pieces) {
        if (dropped.has(pc.line) || polylineLength(pc.line.pts) >= blockM) continue;
        const loose = cutEnds(pc).some((atStart) => {
          const e = atStart ? pc.line.pts[0]! : pc.line.pts[pc.line.pts.length - 1]!;
          if (atForecourt(e, pc.line.widthM * 0.5 + 1.5)) return false;
          const c = nearestOn(e, pc.line);
          return !(c.length > 0 && c[0]![0] < 3);
        });
        if (loose) {
          dropped.add(pc.line);
          changed = true;
        }
      }
    }
    // The goods yard's cart roads are entered from the street (a Victorian goods yard had its cart
    // gate on the nearest street): each is joined, from an end or from along its side, to the
    // nearest street within two blocks by a way that stays dry, keeps off the building, forecourt
    // and platforms and clear of the running and platform tracks (crossing the yard's own sidings on
    // the level, as yard roads did); where there is none, to the nearest street wherever it is, across
    // the running lines if need be, which it crosses like any street (a bridge on double track, on the
    // level on single).
    const mainTracks = station.tracks
      .filter((t, ti) => !freightTracks.has(ti) && t.role !== 'siding' && t.role !== 'headshunt' && t.role !== 'goods-lead')
      .map((t) => t.pts);
    const yardWay = (a: Pt, b: Pt, half: number, acrossMain: boolean): boolean => {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-9) return false;
      for (const t of mainTracks) {
        for (let i = 0; i + 1 < t.length; i++) {
          const p = t[i]!;
          const q = t[i + 1]!;
          if (!segmentIntersection(a[0], a[1], b[0], b[1], p[0], p[1], q[0], q[1])) continue;
          if (!acrossMain) return false;
          const tl = Math.hypot(q[0] - p[0], q[1] - p[1]);
          const sin = Math.abs((b[0] - a[0]) * (q[1] - p[1]) - (b[1] - a[1]) * (q[0] - p[0])) / (len * Math.max(tl, 1e-9));
          if (sin < Math.sin(minCrossingAngleRad)) return false;
        }
      }
      const n = Math.max(1, Math.ceil(len / 1.5));
      const clear = (2 + half + 0.5) ** 2;
      for (let k = 0; k <= n; k++) {
        const x = a[0] + ((b[0] - a[0]) * k) / n;
        const y = a[1] + ((b[1] - a[1]) * k) / n;
        if (onStationStreetBlock(station, x, y, half) || onStationPlatform(station, x, y, half)) return false;
        if (!ctx.isDry(x, y, 0.5)) return false;
        if (acrossMain) continue;
        for (const t of mainTracks) {
          for (let i = 0; i + 1 < t.length; i++) if (distPointToSegmentSq(x, y, t[i]![0], t[i]![1], t[i + 1]![0], t[i + 1]![1]) < clear) return false;
        }
      }
      return true;
    };
    for (const yr of yardRoadLines) {
      // From its ends, or from along it (a gate in the yard's side).
      const starts: Pt[] = [yr.pts[0]!, yr.pts[yr.pts.length - 1]!];
      for (let i = 0; i + 1 < yr.pts.length; i++) {
        const a = yr.pts[i]!;
        const b = yr.pts[i + 1]!;
        const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 10));
        for (let k = 1; k < n; k++) starts.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
      }
      const findEntrance = (maxD: number, acrossMain: boolean): { e: Pt; q: Pt; d: number } | null => {
        let best: { e: Pt; q: Pt; d: number } | null = null;
        for (const e of starts) {
          for (const l of [...targets, ...links]) {
            if (dropped.has(l) || yardRoadLines.has(l) || l.tier === 'bridge') continue;
            for (let i = 0; i + 1 < l.pts.length; i++) {
              const a = l.pts[i]!;
              const b = l.pts[i + 1]!;
              const dx = b[0] - a[0];
              const dy = b[1] - a[1];
              const l2 = dx * dx + dy * dy;
              const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((e[0] - a[0]) * dx + (e[1] - a[1]) * dy) / l2)) : 0;
              const q: Pt = [a[0] + dx * t, a[1] + dy * t];
              const d = Math.hypot(q[0] - e[0], q[1] - e[1]);
              // A street already meets the cart road.
              if (d < 3) return { e, q, d: 0 };
              if (d <= maxD && (!best || d < best.d) && yardWay(e, q, yr.widthM / 2, acrossMain)) best = { e, q, d };
            }
          }
        }
        return best;
      };
      const best = findEntrance(2 * blockM, false) ?? findEntrance(Infinity, true);
      if (!best || best.d === 0) continue;
      const over: Pt = [best.q[0] + ((best.q[0] - best.e[0]) / best.d) * 1, best.q[1] + ((best.q[1] - best.e[1]) / best.d) * 1];
      const link: RawLine = { tier: yr.tier, pts: [best.e, best.d < 4 ? over : best.q], widthM: yr.widthM };
      links.push(link);
      // Over the tracks it crosses: a bridge where it crosses a running line at a double-track end,
      // else on the level.
      const ux = (best.q[0] - best.e[0]) / best.d;
      const uy = (best.q[1] - best.e[1]) / best.d;
      const rails = railsBetween(best.e, best.q);
      const onMain = (r: { at: Pt }): boolean =>
        mainTracks.some((t) => {
          for (let i = 0; i + 1 < t.length; i++) if (distPointToSegmentSq(r.at[0], r.at[1], t[i]![0], t[i]![1], t[i + 1]![0], t[i + 1]![1]) < 0.01) return true;
          return false;
        });
      const bridge = rails.some((r) => onMain(r) && station.doubleTrackAt[station.terminus || alongOf(r.at) < 0 ? 'a' : 'b']);
      // From where the road first comes onto a track's ground to where it leaves the last.
      const reachSq = (2 + yr.widthM / 2 + 0.5) ** 2;
      let t0 = Infinity;
      let t1 = -Infinity;
      for (let t = 0; t <= best.d; t += 0.5) {
        const x = best.e[0] + ux * t;
        const y = best.e[1] + uy * t;
        const onTrack = station.tracks.some((tr, ti) => {
          if (freightTracks.has(ti)) return false;
          for (let i = 0; i + 1 < tr.pts.length; i++) if (distPointToSegmentSq(x, y, tr.pts[i]![0], tr.pts[i]![1], tr.pts[i + 1]![0], tr.pts[i + 1]![1]) < reachSq) return true;
          return false;
        });
        if (onTrack) {
          t0 = Math.min(t0, t);
          t1 = Math.max(t1, t);
        }
      }
      if (t1 < t0) continue;
      t0 = Math.max(0, t0 - 0.5);
      t1 = Math.min(best.d, t1 + 0.5);
      // A bridge too where the road passes over a running line at a double-track end without
      // cutting a rail of it (over the line's end, beside the last rail it crosses).
      let overDouble = bridge;
      for (let t = t0; t <= t1 && !overDouble; t += 0.5) {
        const x = best.e[0] + ux * t;
        const y = best.e[1] + uy * t;
        if (!station.doubleTrackAt[station.terminus || alongOf([x, y]) < 0 ? 'a' : 'b']) continue;
        overDouble = mainTracks.some((tr) => {
          for (let i = 0; i + 1 < tr.length; i++) if (distPointToSegmentSq(x, y, tr[i]![0], tr[i]![1], tr[i + 1]![0], tr[i + 1]![1]) < 4) return true;
          return false;
        });
      }
      addCrossing([best.e[0] + ux * t0, best.e[1] + uy * t0], [best.e[0] + ux * t1, best.e[1] + uy * t1], link, overDouble, rails);
    }
    rawLines.length = 0;
    for (const l of out) if (!dropped.has(l)) rawLines.push(l);
    for (const l of links) if (!dropped.has(l)) rawLines.push(l);
    // A crossing whose street no longer runs beneath it (dropped, or trimmed back) goes with it.
    const segsNear: Array<[number, number, number, number]> = [];
    const padB = 40;
    for (const l of rawLines) {
      if (l.tier === 'rail-spur') continue;
      for (let i = 0; i + 1 < l.pts.length; i++) {
        const a = l.pts[i]!;
        const b = l.pts[i + 1]!;
        if (Math.max(a[0], b[0]) < sb[0] - padB || Math.min(a[0], b[0]) > sb[2] + padB) continue;
        if (Math.max(a[1], b[1]) < sb[1] - padB || Math.min(a[1], b[1]) > sb[3] + padB) continue;
        segsNear.push([a[0], a[1], b[0], b[1]]);
      }
    }
    const onStreet = (p: Pt): boolean => segsNear.some((g) => distPointToSegmentSq(p[0], p[1], g[0], g[1], g[2], g[3]) < 1);
    const gone = new Set<RawLine>();
    for (const c of crossingEnds) if (!onStreet([(c.from[0] + c.to[0]) / 2, (c.from[1] + c.to[1]) / 2])) for (const l of c.lines) gone.add(l);
    if (gone.size > 0) {
      const keep = crossings.filter((l) => !gone.has(l));
      crossings.length = 0;
      crossings.push(...keep);
    }
    // Reconnect any external-gate or main arterial severed from the primary network by station
    // cutting, before landmarks are placed so landmarks naturally clear the reconnected avenue.
    ensureMainRoadConnectivity();
    flushNewBridges();
  }

  // The running line through the town beyond the station (as drawn: site-context mirrors tiles' bend
  // onto the station axis): every street crossing it crosses on a bridge where that end of the
  // station is double track (a town with no station plan: double, the main line), on the level where
  // it is single. A station's freight branch (a goods line of a few trains, often a street tramway:
  // Weymouth) is crossed on the level. Streets underground or on the river bridges cross nothing.
  const branchLines = station ? station.tracks.filter((t) => t.role === 'goods-branch').map((t) => t.pts) : [];
  if (ctx.deflectedRailCorridors.length > 0 || branchLines.length > 0) {
    const cell = 64;
    const buckets = new Map<number, number[]>();
    /** x0, y0, x1, y1, and 1 for the freight branch. */
    const segs: Array<[number, number, number, number, number]> = [];
    const key = (gx: number, gy: number): number => (gx + 4096) * 8192 + (gy + 4096);
    for (const [lines, branch] of [[ctx.deflectedRailCorridors, 0], [branchLines, 1]] as const) for (const corr of lines) {
      for (let i = 0; i + 1 < corr.length; i++) {
        const a = corr[i]!;
        const b = corr[i + 1]!;
        const idx = segs.length;
        segs.push([a[0], a[1], b[0], b[1], branch]);
        for (let gx = Math.floor(Math.min(a[0], b[0]) / cell); gx <= Math.floor(Math.max(a[0], b[0]) / cell); gx++) {
          for (let gy = Math.floor(Math.min(a[1], b[1]) / cell); gy <= Math.floor(Math.max(a[1], b[1]) / cell); gy++) {
            const k = key(gx, gy);
            let list = buckets.get(k);
            if (!list) buckets.set(k, (list = []));
            list.push(idx);
          }
        }
      }
    }
    const doubleAt = (p: Pt): boolean => {
      if (!station) return true;
      const along = (p[0] - station.hub[0]) * station.u[0] + (p[1] - station.hub[1]) * station.u[1];
      return station.doubleTrackAt[station.terminus || along < 0 ? 'a' : 'b'];
    };
    for (const item of rawLines) {
      if (item.tier === 'rail-spur' || item.tier === 'bridge' || item.tier === 'canopy-walk' || item.tier === 'subterranean') continue;
      if (yardRoadLines.has(item)) continue;
      for (let i = 0; i + 1 < item.pts.length; i++) {
        const p = item.pts[i]!;
        const q = item.pts[i + 1]!;
        const seen = new Set<number>();
        for (let gx = Math.floor(Math.min(p[0], q[0]) / cell); gx <= Math.floor(Math.max(p[0], q[0]) / cell); gx++) {
          for (let gy = Math.floor(Math.min(p[1], q[1]) / cell); gy <= Math.floor(Math.max(p[1], q[1]) / cell); gy++) {
            for (const si of buckets.get(key(gx, gy)) ?? []) {
              if (seen.has(si)) continue;
              seen.add(si);
              const s = segs[si]!;
              const hit = segmentIntersection(p[0], p[1], q[0], q[1], s[0], s[1], s[2], s[3]);
              if (!hit) continue;
              const at: Pt = [hit.x, hit.y];
              // The station's own crossings were laid above.
              if (station && onStationFootprint(station, at[0], at[1], 1, true)) continue;
              const branch = s[4] === 1;
              const rl = Math.hypot(s[2] - s[0], s[3] - s[1]);
              const sl = Math.hypot(q[0] - p[0], q[1] - p[1]);
              if (rl < 1e-9 || sl < 1e-9) continue;
              const dir: Pt = [(s[2] - s[0]) / rl, (s[3] - s[1]) / rl];
              const ux = (q[0] - p[0]) / sl;
              const uy = (q[1] - p[1]) / sl;
              const sin = Math.max(Math.sin(minCrossingAngleRad), Math.abs(ux * dir[1] - uy * dir[0]));
              const double = !branch && doubleAt(at);
              // The line's ground on the map: two tracks 3.4 m apart or one, and the service stripes
              // beside it (none along a freight branch).
              const half = ((double ? 3.05 : 1.35) + (branch ? 1 : 6)) / sin;
              addCrossing([at[0] - ux * half, at[1] - uy * half], [at[0] + ux * half, at[1] + uy * half], item, double, [{ at, dir }]);
            }
          }
        }
      }
    }
  }
  rawLines.push(...crossings);

  // A skyport's or teleportation circle's precinct is kept clear of streets (a landmark never stands
  // on one): every street is cut where it would come onto the precinct (its edge plus a footway,
  // landmarks.ts LANDMARK_STREET_MARGIN_M); a street ending there is the way in.
  for (const [hub, kind] of [
    [ctx.transitHubs.skyportHubMeters, 'skyport'],
    [ctx.transitHubs.teleportHubMeters, 'teleportation-circle'],
  ] as const) {
    if (!hub) continue;
    const r0 = transitPrecinctRadiusM(ctx, kind);
    if (r0 === null) continue;
    const kept: RawLine[] = [];
    for (const item of rawLines) {
      if (item.tier === 'rail-spur' || item.tier === 'subterranean') {
        kept.push(item);
        continue;
      }
      const r = r0 + item.widthM / 2 + LANDMARK_STREET_MARGIN_M + 0.25;
      const inside = (p: Pt): boolean => Math.hypot(p[0] - hub[0], p[1] - hub[1]) < r;
      let touches = false;
      for (let i = 0; i + 1 < item.pts.length && !touches; i++) {
        touches = distPointToSegmentSq(hub[0], hub[1], item.pts[i]![0], item.pts[i]![1], item.pts[i + 1]![0], item.pts[i + 1]![1]) < r * r;
      }
      if (!touches) {
        kept.push(item);
        continue;
      }
      // Split at the circle: each segment's parts outside it.
      let run: Pt[] = [];
      const flush = (): void => {
        if (run.length >= 2) kept.push({ ...item, pts: run });
        run = [];
      };
      for (let i = 0; i + 1 < item.pts.length; i++) {
        const a = item.pts[i]!;
        const b = item.pts[i + 1]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const A = dx * dx + dy * dy;
        const B = 2 * ((a[0] - hub[0]) * dx + (a[1] - hub[1]) * dy);
        const C = (a[0] - hub[0]) ** 2 + (a[1] - hub[1]) ** 2 - r * r;
        const disc = B * B - 4 * A * C;
        if (A < 1e-12) continue;
        if (disc <= 0) {
          if (!inside(a)) {
            if (run.length === 0) run.push(a);
            run.push(b);
          }
          continue;
        }
        const t0 = (-B - Math.sqrt(disc)) / (2 * A);
        const t1 = (-B + Math.sqrt(disc)) / (2 * A);
        const at = (t: number): Pt => [a[0] + dx * t, a[1] + dy * t];
        if (t0 > 0 && t0 < 1) {
          if (run.length === 0) run.push(a);
          run.push(at(t0));
          flush();
        } else if (t0 >= 1) {
          if (run.length === 0) run.push(a);
          run.push(b);
          continue;
        } else if (t1 <= 0) {
          if (run.length === 0) run.push(a);
          run.push(b);
          continue;
        } else flush();
        if (t1 < 1) run.push(at(Math.max(0, t1)), b);
      }
      flush();
    }
    rawLines.length = 0;
    rawLines.push(...kept);
  }

  // Filter out tiny fragments & encode
  const minZoomOf = (tier: CityStreetTier, _freight: boolean): number =>
    tier === 'arterial' || tier === 'causeway' || tier === 'bridge' || tier === 'rail-spur'
      ? 7
      : 10;
  const streets: CityStreetSegment[] = [];
  let idSeq = 1;
  // A freight branch's river bridge (station-layout.ts, rule 9d of core rail-stations.ts): its deck,
  // the track's width and a parapet each side, first so it is drawn beneath the track it carries.
  for (const t of station?.tracks ?? []) {
    for (const span of t.bridges ?? []) {
      if (span.length < 2 || polylineLength(span) < 1) continue;
      streets.push({
        id: idSeq++,
        tier: 'rail-spur',
        coords: encodeMeterPolyline(span),
        widthMeters: STATION_TRACK_DRAW_WIDTH_M + 2 * RAIL_BRIDGE_PARAPET_M,
        minZoom: minZoomOf('rail-spur', true),
        freight: true,
        railBridge: true,
      });
    }
  }
  // Lines are encoded as they are laid: streets joining key landmarks are added after the first pass.
  let encodedRawCount = 0;
  const encodeNewRawLines = (): void => {
    while (encodedRawCount < rawLines.length) {
      const item = rawLines[encodedRawCount++]!;
      if (item.pts.length < 2) continue;
      // A crossing's rails are as long as the street is wide.
      if (polylineLength(item.pts) < (item.railCrossing === 'rails' ? 1 : 4)) continue;
      streets.push({
        id: idSeq++,
        tier: item.tier,
        coords: encodeMeterPolyline(item.pts),
        widthMeters: item.widthM,
        minZoom: minZoomOf(item.carries ?? item.tier, item.freight === true),
        ...(item.freight ? { freight: true } : {}),
        ...(item.railCrossing ? { railCrossing: item.railCrossing } : {}),
      });
    }
  };
  encodeNewRawLines();

  const TRANSIT_KINDS = new Set([
    'teleportation-circle',
    'skyport',
    'rail-station',
    'harbor',
    'naval-yard',
  ]);

  const connectKeyLandmarks = (landmarks: ReadonlyArray<CityLandmarkFeature>): void => {
    const spurWidth = Math.max(8.5, profile.arterialWidthM * 0.85);
    // Each landmark's outline (landmarks.ts parts), for keeping roads at its edge.
    const outlines = landmarks.map((lm) => lm.parts.filter((pt) => pt.role !== 'subterranean').map(landmarkPartRing));
    // Each landmark's outline box: a point farther from the box than a reach is farther from the
    // landmark too, so the exact distance is worked out only near it.
    const boxes = outlines.map((rings) => {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const ring of rings) {
        for (const [x, y] of ring) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
      return [minX, minY, maxX, maxY] as const;
    });
    /** Distance from a point to a landmark's outline box (a lower bound on distToLandmark). */
    const distToBox = (li: number, p: Pt): number => {
      const [minX, minY, maxX, maxY] = boxes[li]!;
      const dx = Math.max(minX - p[0], 0, p[0] - maxX);
      const dy = Math.max(minY - p[1], 0, p[1] - maxY);
      return Math.hypot(dx, dy);
    };
    /** Whether a point lies within `reach` of a landmark's nearest part. */
    const withinOfLandmark = (li: number, p: Pt, reach: number): boolean => distToBox(li, p) < reach && distToLandmark(li, p) < reach;
    /** Distance from a point to a landmark's nearest part (0 inside one). */
    const distToLandmark = (li: number, p: Pt): number => {
      let best = Infinity;
      for (const ring of outlines[li]!) {
        if (ring.length >= 3 && pointInPoly(p[0], p[1], ring)) return 0;
        for (let k = 0; k < ring.length; k++) {
          const q = ring[k]!;
          const r = ring[(k + 1) % ring.length]!;
          best = Math.min(best, Math.sqrt(distPointToSegmentSq(p[0], p[1], q[0], q[1], r[0], r[1])));
        }
      }
      return best;
    };
    /** Points every 2 m along a polyline. */
    const samples = (pts: readonly Pt[]): Pt[] => {
      const out: Pt[] = [];
      for (let k = 0; k + 1 < pts.length; k++) {
        const q = pts[k]!;
        const r = pts[k + 1]!;
        const n = Math.max(1, Math.ceil(Math.hypot(r[0] - q[0], r[1] - q[1]) / 2));
        for (let m = 0; m < n; m++) out.push([q[0] + ((r[0] - q[0]) * m) / n, q[1] + ((r[1] - q[1]) * m) / n]);
      }
      if (pts.length) out.push(pts[pts.length - 1]!);
      return out;
    };
    const mainRoadNear = (li: number, reach: number): boolean => {
      for (const line of rawLines) {
        if (line.tier !== 'arterial' && line.tier !== 'causeway') continue;
        const r = reach + line.widthM / 2;
        const [minX, minY, maxX, maxY] = boxes[li]!;
        const pts = line.pts;
        for (let k = 0; k + 1 < pts.length; k++) {
          const q = pts[k]!;
          const w = pts[k + 1]!;
          // A segment whose box is farther than r from the landmark's box has no sample within r.
          if (Math.min(q[0], w[0]) > maxX + r || Math.max(q[0], w[0]) < minX - r || Math.min(q[1], w[1]) > maxY + r || Math.max(q[1], w[1]) < minY - r) continue;
          for (const p of samples([q, w])) if (distToBox(li, p) <= r && distToLandmark(li, p) <= r) return true;
        }
      }
      return false;
    };
    // Clear of a landmark's parts: a road's half width and its footway (landmarks.ts LANDMARK_STREET_MARGIN_M).
    const pad = spurWidth / 2 + LANDMARK_STREET_MARGIN_M + 0.5;
    flushNewBridges();
    const startLen = rawLines.length;
    for (let i = 0; i < landmarks.length; i++) {
      const lm = landmarks[i]!;
      // The station has its own approach from its forecourt (section 7).
      if (lm.kind === 'rail-station') continue;
      const isTransit = TRANSIT_KINDS.has(lm.kind);
      const isMajorCivic =
        (lm.scale === 'monumental' || lm.scale === 'major') &&
        lm.kind !== 'park' &&
        lm.kind !== 'garden';
      if (!isTransit && !isMajorCivic) continue;
      // Already on a main road: its edge within 20 m of one (owner 2026-11-26: roads end at a
      // landmark's edge, never run into it).
      if (mainRoadNear(i, 20)) continue;
      const [minX, minY, maxX, maxY] = lm.boundsMeters;
      const rimR = Math.max(12, Math.min(32, ((maxX - minX) + (maxY - minY)) * 0.22));
      const before = rawLines.length;
      connectPointToMainRoadNetwork(lm.centroid, 'arterial', spurWidth, {
        allowStation: true,
        edgeOffsetM: 0,
        skipDistM: Math.max(12, rimR * 0.85),
      });
      for (let k = before; k < rawLines.length; k++) {
        const pts = rawLines[k]!.pts;
        // Cut the road where it leaves its landmark's padded outline: it runs up to the edge.
        const inside = (p: Pt): boolean => distToLandmark(i, p) < pad;
        let j = 0;
        while (j < pts.length && inside(pts[j]!)) j++;
        if (j >= pts.length) {
          pts.length = 0;
          continue;
        }
        if (j > 0) {
          const a = pts[j - 1]!;
          const b = pts[j]!;
          let lo = 0;
          let hi = 1;
          for (let it = 0; it < 24; it++) {
            const mid = (lo + hi) / 2;
            if (inside([a[0] + (b[0] - a[0]) * mid, a[1] + (b[1] - a[1]) * mid])) lo = mid;
            else hi = mid;
          }
          pts.splice(0, j, [a[0] + (b[0] - a[0]) * hi, a[1] + (b[1] - a[1]) * hi]);
        }
      }
    }
    ensureMainRoadConnectivity();
    flushNewBridges();
    // No road laid here runs through a landmark or within its footway (landmarks.ts
    // LANDMARK_STREET_MARGIN_M): one that would is not built. A spur already ends at its own
    // landmark's edge.
    const crossesLandmark = (line: { pts: Pt[]; widthM: number }): boolean => {
      const reach = line.widthM / 2 + LANDMARK_STREET_MARGIN_M + 0.25;
      return samples(line.pts).some((p) => landmarks.some((lm, o) => lm.kind !== 'plaza' && withinOfLandmark(o, p, reach)));
    };
    // Nor over the railway: streets cross it only where the crossing pass above draws a bridge or
    // level crossing, and that pass has run.
    const crossesStation = (line: { pts: Pt[]; widthM: number }): boolean => {
      if (!station) return false;
      for (let m = 0; m + 1 < line.pts.length; m++) {
        const a = line.pts[m]!;
        const b = line.pts[m + 1]!;
        if (segmentHitsStation(a, b, line.widthM / 2)) return true;
      }
      return false;
    };
    for (let k = startLen; k < rawLines.length; k++) {
      const line = rawLines[k]!;
      if (line.tier !== 'bridge' && line.pts.length >= 2 && (crossesLandmark(line) || crossesStation(line))) line.pts.length = 0;
    }
    // A bridge laid for a road that is not built goes with it.
    const touchesRoad = (p: Pt, self: number): boolean =>
      rawLines.some((other, o) => {
        if (o === self || other.pts.length < 2 || other.tier === 'bridge') return false;
        for (let m = 0; m + 1 < other.pts.length; m++) {
          const q = other.pts[m]!;
          const r = other.pts[m + 1]!;
          if (distPointToSegmentSq(p[0], p[1], q[0], q[1], r[0], r[1]) < 9) return true;
        }
        return false;
      });
    for (let k = startLen; k < rawLines.length; k++) {
      const line = rawLines[k]!;
      if (line.tier !== 'bridge' || line.pts.length < 2) continue;
      if (crossesLandmark(line) || crossesStation(line) || !touchesRoad(line.pts[0]!, k) || !touchesRoad(line.pts[line.pts.length - 1]!, k)) line.pts.length = 0;
    }
    encodeNewRawLines();
  };

  return { streets, rawLines, gatePoints: uniqueGates, railAnchor, connectKeyLandmarks };
}
