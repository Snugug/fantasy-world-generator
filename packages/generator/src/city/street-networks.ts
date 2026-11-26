import {
  encodeMeterPolyline,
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
import { LANDMARK_STREET_MARGIN_M, railStationBuilding, transitPrecinctRadiusM } from './landmarks.js';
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
}

function angularDist(a: number, b: number): number {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
}

export function generateStreetNetwork(
  ctx: CitySiteContext,
  profile: CityStyleProfile,
  rng: Prng,
): StreetNetworkResult {
  const { center, baseRadiusM, styleSpec, scaleBand, primaryAxisRad, contourAngleRad } = ctx;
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

    if (!checkWater && !clipToCity && !checkRail) {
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
        dryInnerRSq > 0 &&
        (a[0] - cx) * (a[0] - cx) + (a[1] - cy) * (a[1] - cy) <= dryInnerRSq &&
        (b[0] - cx) * (b[0] - cx) + (b[1] - cy) * (b[1] - cy) <= dryInnerRSq;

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

  const addArcRing = (
    radius: number,
    segs: number,
    tier: CityStreetTier,
    w: number,
    wobble = 0,
  ): void => {
    const pts: Pt[] = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const rr = radius * (1 + (wobble > 0 ? Math.sin(a * 3 + radius * 0.02) * wobble : 0));
      pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
    }
    addLine(tier, pts, w, true, true);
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
    const steps = Math.max(2, Math.ceil((diff * radius) / 60));
    const pts: Pt[] = [];
    for (let s = 0; s <= steps; s++) {
      const a = a0 + (diff * s) / steps;
      pts.push([cx + Math.cos(a) * radius, cy + Math.sin(a) * radius]);
    }
    addLine(tier, pts, w, true, true);
  };

  const pattern = styleSpec.streetPattern;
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
  const rectHalfW = baseRadiusM * 0.72;
  const rectHalfH = baseRadiusM * 0.64;
  const coreSpan = Math.min(baseRadiusM, scaleBand === 'metropolis' ? 680 : scaleBand === 'city' ? 540 : 420);

  // Connect any distinct physical transit hub cleanly onto the city's street hierarchy (zero center singularity,
  // zero diagonal slashes, zero floating disconnected stubs, and zero duplicate parallel arterials!)
  const connectHubToInnerRing = (
    hubPt: Pt,
    tier: CityStreetTier,
    w: number,
    allowStation = false,
    edgeOffsetM = 0,
  ): void => {
    if (isOrthoGrid || pattern === 'processional-axial' || pattern === 'mandala-concentric') {
      const [lx, ly] = toLocalGrid(hubPt);
      const maxX = isRectGrid ? rectHalfW : outerRingR * 0.92;
      const maxY = isRectGrid ? rectHalfH : outerRingR * 0.92;
      const clampedX = Math.max(-maxX, Math.min(maxX, lx));
      const clampedY = Math.max(-maxY, Math.min(maxY, ly));
      // Join orthogonally onto the nearer Cardo (x=0) or Decumanus (y=0) main boulevard
      const targetLocal: Pt = Math.abs(clampedX) <= Math.abs(clampedY) ? [0, clampedY] : [clampedX, 0];
      if (Math.hypot(lx - targetLocal[0], ly - targetLocal[1]) < Math.max(14, edgeOffsetM + 6)) return;
      const cornerPt = rotPt(clampedX, clampedY);
      const targetPt = rotPt(targetLocal[0], targetLocal[1]);
      const rawPts: Pt[] = Math.hypot(lx - clampedX, ly - clampedY) > 6 ? [hubPt, cornerPt, targetPt] : [hubPt, targetPt];
      if (edgeOffsetM > 0 && rawPts.length >= 2) {
        const sdx = rawPts[1]![0] - rawPts[0]![0];
        const sdy = rawPts[1]![1] - rawPts[0]![1];
        const sLen = Math.hypot(sdx, sdy);
        if (sLen > edgeOffsetM + 4) {
          rawPts[0] = [rawPts[0]![0] + (sdx / sLen) * edgeOffsetM, rawPts[0]![1] + (sdy / sLen) * edgeOffsetM];
        }
      }
      addLine(tier, rawPts, w, true, false, allowStation);
      return;
    }

    // Query ALL actually-emitted arterial / causeway / secondary road segments to snap a flush T-junction
    // directly onto a real road centerline (preferring major arterials on the same side of any river!)
    let bestJoin: { pt: Pt; dist: number; score: number } | null = null;
    for (let li = 0; li < rawLines.length; li++) {
      const line = rawLines[li]!;
      if (line.tier !== 'arterial' && line.tier !== 'causeway' && line.tier !== 'secondary') continue;
      const tierPenalty = line.tier === 'secondary' ? 95 : 0;
      for (let pi = 0; pi < line.pts.length - 1; pi++) {
        const a = line.pts[pi]!;
        const b = line.pts[pi + 1]!;
        const sdx = b[0] - a[0];
        const sdy = b[1] - a[1];
        const l2 = sdx * sdx + sdy * sdy;
        if (l2 < 1e-4) continue;
        const u = Math.max(0, Math.min(1, ((hubPt[0] - a[0]) * sdx + (hubPt[1] - a[1]) * sdy) / l2));
        const jx = a[0] + u * sdx;
        const jy = a[1] + u * sdy;
        const d = Math.hypot(jx - hubPt[0], jy - hubPt[1]);
        if (d < 2) continue;
        const midX = (hubPt[0] + jx) * 0.5;
        const midY = (hubPt[1] + jy) * 0.5;
        const riverPenalty = ctx.isInWater(midX, midY, 1) ? 220 : 0;
        const score = d + tierPenalty + riverPenalty;
        if (!bestJoin || score < bestJoin.score) {
          bestJoin = { pt: [jx, jy], dist: d, score };
        }
      }
    }

    if (bestJoin) {
      if (bestJoin.dist <= edgeOffsetM + 10) return; // hub already opens directly onto an existing road
      const dux = (bestJoin.pt[0] - hubPt[0]) / bestJoin.dist;
      const duy = (bestJoin.pt[1] - hubPt[1]) / bestJoin.dist;
      const startPt: Pt =
        edgeOffsetM > 0
          ? [hubPt[0] + dux * edgeOffsetM, hubPt[1] + duy * edgeOffsetM]
          : hubPt;
      // Extend 4m past the receiving road's centerline so the T-junction merges 0.0px flush with zero gap
      const endPt: Pt = [bestJoin.pt[0] + dux * 4, bestJoin.pt[1] + duy * 4];
      addLine(tier, [startPt, endPt], w, true, false, true);
      return;
    }

    const dx = hubPt[0] - cx;
    const dy = hubPt[1] - cy;
    const dist = Math.hypot(dx, dy);
    if (dist < innerRingR + 18) return;
    const ux = dx / dist;
    const uy = dy / dist;
    const startPt: Pt =
      edgeOffsetM > 0
        ? [hubPt[0] - ux * edgeOffsetM, hubPt[1] - uy * edgeOffsetM]
        : hubPt;
    const ringPt: Pt = [cx + ux * innerRingR, cy + uy * innerRingR];
    addLine(tier, [ringPt, startPt], w, true, false, true);
    radialArterialRays.push({ angleRad: Math.atan2(dy, dx), maxR: dist });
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

  if (isOrthoGrid) {
    const step = profile.blockSizeM;
    const innerSq = Math.min(innerRingR, isRectGrid ? Math.min(rectHalfW, rectHalfH) * 0.45 : outerRingR * 0.45);
    if (isRectGrid) {
      // Rectangular Perimeter Boulevard hugging cleanly inside rectangular city walls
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
      );
      // Cardo & Decumanus main boulevards terminating cleanly on the Rectangular Perimeter Boulevard
      addLine('arterial', [rotPt(-rectHalfW, 0), rotPt(rectHalfW, 0)], profile.arterialWidthM);
      addLine('arterial', [rotPt(0, -rectHalfH), rotPt(0, rectHalfH)], profile.arterialWidthM);
      gatePoints.push(
        { pos: rotPt(rectHalfW, 0), angleRad: primaryAxisRad },
        { pos: rotPt(-rectHalfW, 0), angleRad: primaryAxisRad + Math.PI },
        { pos: rotPt(0, rectHalfH), angleRad: primaryAxisRad + Math.PI * 0.5 },
        { pos: rotPt(0, -rectHalfH), angleRad: primaryAxisRad - Math.PI * 0.5 },
      );

      const nX = Math.max(1, Math.min(9, Math.floor((rectHalfW * 0.94) / step)));
      const nY = Math.max(1, Math.min(9, Math.floor((rectHalfH * 0.94) / step)));
      for (let k = -nX; k <= nX; k++) {
        if (k === 0) continue;
        const off = k * step;
        const isMajor = Math.abs(k) % 2 === 0;
        const tier: CityStreetTier = isMajor ? 'secondary' : allowAlley ? 'alley' : 'secondary';
        const w = isMajor ? profile.secondaryWidthM : profile.alleyWidthM;
        addLine(tier, [rotPt(off, -rectHalfH), rotPt(off, rectHalfH)], w);
      }
      for (let k = -nY; k <= nY; k++) {
        if (k === 0) continue;
        const off = k * step;
        const isMajor = Math.abs(k) % 2 === 0;
        const tier: CityStreetTier = isMajor ? 'secondary' : allowAlley ? 'alley' : 'secondary';
        const w = isMajor ? profile.secondaryWidthM : profile.alleyWidthM;
        addLine(tier, [rotPt(-rectHalfW, off), rotPt(rectHalfW, off)], w);
      }
    } else {
      const halfSpan = outerRingR;
      // Circular Perimeter Boulevard cleanly enclosing circular-walled orthogonal grids (e.g. Mississippian)
      addArcRing(halfSpan, 32, 'arterial', profile.arterialWidthM, 0);
      addLine('arterial', [rotPt(-halfSpan, 0), rotPt(halfSpan, 0)], profile.arterialWidthM);
      addLine('arterial', [rotPt(0, -halfSpan), rotPt(0, halfSpan)], profile.arterialWidthM);
      for (const a of [primaryAxisRad, primaryAxisRad + Math.PI * 0.5, primaryAxisRad + Math.PI, primaryAxisRad - Math.PI * 0.5]) {
        gatePoints.push({ pos: [cx + Math.cos(a) * halfSpan, cy + Math.sin(a) * halfSpan], angleRad: a });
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
        addLine(tier, [rotPt(off, -chord), rotPt(off, chord)], w);
        addLine(tier, [rotPt(-chord, off), rotPt(chord, off)], w);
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
    const axisAngles = [primaryAxisRad, primaryAxisRad + Math.PI * 0.5, primaryAxisRad + Math.PI, primaryAxisRad - Math.PI * 0.5];
    for (const a of axisAngles) {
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
  // into the Perimeter Boulevard (for orthogonal grids) or Inner Ring Boulevard (NEVER into a center singularity!)
  for (const gate of ctx.roadGateEntries) {
    const ux = Math.cos(gate.angleRad);
    const uy = Math.sin(gate.angleRad);
    // Overlap 18m outward across the macro roadHandOffRadiusM clip boundary for a 0.0 px seamless handoff
    const outerOverlapPt: Pt = [gate.pos[0] + ux * 18, gate.pos[1] + uy * 18];
    const w = Math.max(profile.arterialWidthM, gate.widthM);
    if (isRectGrid) {
      // Join cleanly onto the nearest face of the Rectangular Perimeter Boulevard (zero diagonal slash!)
      const [glx, gly] = toLocalGrid(gate.pos);
      let px = Math.max(-rectHalfW, Math.min(rectHalfW, glx));
      let py = Math.max(-rectHalfH, Math.min(rectHalfH, gly));
      if (Math.abs(glx) <= rectHalfW && Math.abs(gly) <= rectHalfH) {
        // Gate sits inside rectangle bounds: snap to nearest perimeter edge
        if (rectHalfW - Math.abs(glx) < rectHalfH - Math.abs(gly)) {
          px = glx >= 0 ? rectHalfW : -rectHalfW;
        } else {
          py = gly >= 0 ? rectHalfH : -rectHalfH;
        }
      }
      const perimPt = rotPt(px, py);
      addLine('arterial', [outerOverlapPt, gate.pos, perimPt], w, true, false);
    } else {
      const targetRingR = isOrthoGrid
        ? Math.min(outerRingR, Math.hypot(gate.pos[0] - cx, gate.pos[1] - cy))
        : innerRingR;
      const innerRingPt: Pt = [cx + ux * targetRingR, cy + uy * targetRingR];
      // Use clipToCity=false so elliptical dryEnvelope never creates a gap before roadHandOffRadiusM
      addLine('arterial', [outerOverlapPt, gate.pos, innerRingPt], w, true, false);
      radialArterialRays.push({
        angleRad: gate.angleRad,
        maxR: Math.hypot(gate.pos[0] - cx, gate.pos[1] - cy),
      });
    }
    gatePoints.push({ pos: gate.pos, angleRad: gate.angleRad });
  }

  // 6. Harbor waterfront promenade hugging the real shoreline & linking cleanly to Inner Ring
  if (ctx.harborWaterfront) {
    const { shoreArc, anchorPoint, waterNormal } = ctx.harborWaterfront;
    const promPts: Pt[] = shoreArc.map(([px, py]) => [
      px - waterNormal[0] * 16,
      py - waterNormal[1] * 16,
    ]);
    addLine('arterial', promPts, profile.arterialWidthM, true, true);
    connectHubToInnerRing(
      [anchorPoint[0] - waterNormal[0] * 16, anchorPoint[1] - waterNormal[1] * 16],
      'arterial',
      profile.arterialWidthM,
    );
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
    connectHubToInnerRing(
      forecourt,
      'arterial',
      mode === 'central' ? profile.arterialWidthM * 1.25 : profile.arterialWidthM,
      true,
    );
  }

  // 8. Dedicated Skyport & Teleportation Precinct entrance spurs (starting at precinct rim, flush into nearest road)
  if (ctx.transitHubs.skyportHubMeters) {
    connectHubToInnerRing(ctx.transitHubs.skyportHubMeters, 'arterial', profile.arterialWidthM * 0.9, true, 26);
  }
  if (ctx.transitHubs.teleportHubMeters) {
    connectHubToInnerRing(ctx.transitHubs.teleportHubMeters, 'arterial', profile.arterialWidthM * 0.9, true, 52);
  }

  // 9. Emit exact bank-snapped bridges collected directly from dry-river-dry road crossings
  for (const br of emittedBridges) {
    rawLines.push({ tier: 'bridge', pts: br.pts, widthM: br.widthM });
  }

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
    const alongOf = (p: Pt): number => (p[0] - station.hub[0]) * station.u[0] + (p[1] - station.hub[1]) * station.u[1];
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
      let run: Pt[] = [];
      let runCutStart = false;
      const pushPt = (p: Pt): void => {
        const last = run[run.length - 1];
        if (!last || Math.abs(last[0] - p[0]) + Math.abs(last[1] - p[1]) > 1e-6) run.push(p);
      };
      const finish = (cutEnd: boolean): void => {
        // The 1.5 m samples along a straight segment are collinear: keep only the points that shape the run.
        if (run.length > 2) {
          const kept: Pt[] = [run[0]!];
          for (let i = 1; i + 1 < run.length; i++) {
            const o = kept[kept.length - 1]!;
            const p = run[i]!;
            const q = run[i + 1]!;
            const cross = (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
            if (Math.abs(cross) > 1e-3 * Math.hypot(q[0] - o[0], q[1] - o[1])) kept.push(p);
          }
          kept.push(run[run.length - 1]!);
          run = kept;
        }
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
      let prev: Pt = item.pts[0]!;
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
      visit(item.pts[0]!);
      for (let i = 1; i < item.pts.length; i++) {
        const a = item.pts[i - 1]!;
        const b = item.pts[i]!;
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
    const nearestOn = (e: Pt, self: RawLine): Array<[number, Pt]> => {
      const candidates: Array<[number, Pt]> = [];
      for (const l of [...targets, ...links, ...yardRoadLines]) {
        if (l === self || dropped.has(l)) continue;
        for (let i = 0; i + 1 < l.pts.length; i++) {
          const a = l.pts[i]!;
          const b = l.pts[i + 1]!;
          const dx = b[0] - a[0];
          const dy = b[1] - a[1];
          const l2 = dx * dx + dy * dy;
          const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((e[0] - a[0]) * dx + (e[1] - a[1]) * dy) / l2)) : 0;
          const q: Pt = [a[0] + dx * t, a[1] + dy * t];
          const d = Math.hypot(q[0] - e[0], q[1] - e[1]);
          if (d <= blockM) candidates.push([d, q]);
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
      const pts = atStart ? line.pts : [...line.pts].reverse();
      let walked = 0;
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i]!;
        const b = pts[i + 1]!;
        const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
        let best = Infinity;
        let bestPt: Pt | null = null;
        for (const l of [...targets, ...links]) {
          if (l === line || dropped.has(l) || l.tier === 'bridge') continue;
          for (let k = 0; k + 1 < l.pts.length; k++) {
            const c = l.pts[k]!;
            const d = l.pts[k + 1]!;
            const hit = segmentIntersection(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1]);
            const hits: Pt[] = hit ? [[hit.x, hit.y]] : [];
            for (const e of [c, d]) if (distPointToSegmentSq(e[0], e[1], a[0], a[1], b[0], b[1]) < 9) hits.push(e);
            for (const h of hits) {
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
    type Join = 'joined' | { link: Pt } | { trim: Pt[] } | null;
    /**
     * How a cut end joins the network: it is on a street or the forecourt's front already; a link to
     * the station approach within a block; trimmed back to the last junction (the street turns off
     * there) when the tail beyond it is shorter than a block; a link to the nearest street within a
     * block a clear way off; or not at all.
     */
    const joinOf = (pc: (typeof pieces)[number], atStart: boolean): Join => {
      const e = atStart ? pc.line.pts[0]! : pc.line.pts[pc.line.pts.length - 1]!;
      const pad = pc.line.widthM * 0.5 + 1.5;
      if (atForecourt(e, pad)) return 'joined';
      const cands = nearestOn(e, pc.line);
      if (cands.length > 0 && cands[0]![0] < 3) return 'joined';
      if (approachJoined && Math.hypot(approach![0] - e[0], approach![1] - e[1]) <= blockM && clearWay(e, approach!, pad)) return { link: approach! };
      const tail = tailToJunction(pc.line, atStart);
      if (tail && tail.len < blockM && tail.rest.length >= 2) return { trim: tail.rest };
      const q = cands.find(([, p]) => clearWay(e, p, pad))?.[1];
      return q ? { link: q } : null;
    };
    const cutEnds = (pc: (typeof pieces)[number]): boolean[] => [...(pc.cutStart ? [true] : []), ...(pc.cutEnd ? [false] : [])];
    // First the short pieces no end of which can be joined go, then the rest are joined to what is left
    // (again until none goes: a piece may have been joined only to one that went).
    for (let changed = true, round = 0; changed && round < 4; round++) {
      changed = false;
      for (const pc of pieces) {
        if (dropped.has(pc.line) || polylineLength(pc.line.pts) >= blockM) continue;
        if (cutEnds(pc).some((atStart) => joinOf(pc, atStart) === null)) {
          dropped.add(pc.line);
          changed = true;
        }
      }
    }
    for (const pc of pieces) {
      if (dropped.has(pc.line)) continue;
      for (const atStart of cutEnds(pc)) {
        const j = joinOf(pc, atStart);
        if (j === 'joined') continue;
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
        const e = atStart ? pc.line.pts[0]! : pc.line.pts[pc.line.pts.length - 1]!;
        const q = j.link;
        // Run a metre into the street joined, so a short link is kept (streets under 4 m are dropped below).
        const d = Math.hypot(q[0] - e[0], q[1] - e[1]);
        const over: Pt = d > 1e-6 ? [q[0] + ((q[0] - e[0]) / d) * 1, q[1] + ((q[1] - e[1]) / d) * 1] : q;
        links.push({ tier: pc.line.tier, pts: [e, d < 4 ? over : q], widthM: pc.line.widthM });
      }
    }
    // Trimming one street back to a junction can leave another short street ending where it was:
    // drop any piece shorter than a block left with an end on nothing (until none goes).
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
      addCrossing([best.e[0] + ux * t0, best.e[1] + uy * t0], [best.e[0] + ux * t1, best.e[1] + uy * t1], link, bridge, rails);
    }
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
  const minZoomOf = (tier: CityStreetTier, freight: boolean): number =>
    tier === 'arterial' || tier === 'causeway' || tier === 'bridge'
      ? 7
      : tier === 'rail-spur'
        ? freight
          ? 7 // a freight branch and its depot are drawn at every city zoom
          : 9
        : tier === 'secondary' || tier === 'canopy-walk' || tier === 'subterranean'
          ? 10
          : 12;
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
  for (const item of rawLines) {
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

  return { streets, rawLines, gatePoints: uniqueGates, railAnchor };
}
