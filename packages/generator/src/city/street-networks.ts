import {
  encodeMeterPolyline,
  type CityLandmarkFeature,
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
import type { CityStyleProfile } from './style-profiles.js';

export interface RailStationAnchor {
  pos: Pt;
  angleRad: number;
  isThrough: boolean;
  mode: 'terminus' | 'through' | 'central';
  sideNormal: Pt;
}

export interface StreetNetworkResult {
  streets: CityStreetSegment[];
  rawLines: Array<{ tier: CityStreetTier; pts: Pt[]; widthM: number }>;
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
  const { center, baseRadiusM, styleSpec, scaleBand, primaryAxisRad, contourAngleRad } = ctx;
  const rawLines: Array<{ tier: CityStreetTier; pts: Pt[]; widthM: number }> = [];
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
  const railHubPos = ctx.transitHubs.railHubMeters;
  const stationBlockR = ctx.railStationMode === 'central' ? 76 : 38;
  const stationBlockRSq = stationBlockR * stationBlockR;
  const stationCoreCenter: Pt | null =
    railHubPos && ctx.railStationMode === 'central'
      ? [railHubPos[0] + ctx.railSideNormal[0] * 24, railHubPos[1] + ctx.railSideNormal[1] * 24]
      : null;
  const stationCoreRSq = 44 * 44;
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
      if (railHubPos) {
        const dx = x - railHubPos[0];
        const dy = y - railHubPos[1];
        if (dx * dx + dy * dy <= stationBlockRSq) return true;
      }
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
    if (tier === 'arterial' && !allowStation && stationCoreCenter) {
      const dx = x - stationCoreCenter[0];
      const dy = y - stationCoreCenter[1];
      if (dx * dx + dy * dy <= stationCoreRSq) return true;
    }
    return false;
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
        (railBlockSegs.length > 0 || railHubPos !== null || teleportHubPos !== null || skyportHubPos !== null)) ||
      (tier === 'arterial' && !allowStation && stationCoreCenter !== null);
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
          segNearRail = true;
        }
        if (!segNearRail && railHubPos) {
          const stPad = tier === 'arterial' ? 48 : stationBlockR + 4;
          const stRef = tier === 'arterial' && stationCoreCenter ? stationCoreCenter : railHubPos;
          if (
            sMaxX >= stRef[0] - stPad &&
            sMinX <= stRef[0] + stPad &&
            sMaxY >= stRef[1] - stPad &&
            sMinY <= stRef[1] + stPad
          ) {
            segNearRail = true;
          }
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
          // End cleanly at both receiving road centerlines (0m overshoot -> zero stub poking through)
          addLine('arterial', [bestPair.a, bestPair.b], profile.arterialWidthM * 0.92, true, false, true);
          if (rawLines.length > before) linkedAny = true;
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

  // 7. Distinct Rail Quarter siding tracks + Station Boulevard linking railHubMeters cleanly to main roads
  let railAnchor: RailStationAnchor | null = null;
  if (ctx.transitHubs.railHubMeters) {
    const anchorPos: Pt = [ctx.transitHubs.railHubMeters[0], ctx.transitHubs.railHubMeters[1]];
    const railAng = ctx.railHubAngleRad;
    const isThrough = ctx.transitHubs.railIsThrough;
    const mode: 'terminus' | 'through' | 'central' =
      ctx.railStationMode === 'central' ? 'central' : isThrough ? 'through' : 'terminus';
    const [snx, sny] = ctx.railSideNormal;
    railAnchor = { pos: anchorPos, angleRad: railAng, isThrough, mode, sideNormal: [snx, sny] };

    const ux = Math.cos(railAng);
    const uy = Math.sin(railAng);
    // Multi-line central hubs get a wide 5-track Grand Central yard; through stations get 2 sidings;
    // terminus stations get sidings only along the arriving track.
    const trackOffsets = mode === 'central' ? [-16, -8, 0, 8, 16] : [-5.5, 5.5];
    const lenBack = mode === 'central' ? -140 : isThrough ? -95 : 0;
    const lenFwd = mode === 'central' ? 140 : isThrough ? 95 : 110;
    for (const off of trackOffsets) {
      rawLines.push({
        tier: 'rail-spur',
        pts: [
          [anchorPos[0] + snx * off + ux * lenBack, anchorPos[1] + sny * off + uy * lenBack],
          [anchorPos[0] + snx * off + ux * lenFwd, anchorPos[1] + sny * off + uy * lenFwd],
        ],
        widthM: mode === 'central' ? 4.8 : 4.5,
      });
    }
    const forecourtDist = mode === 'central' ? 46 : 22;
    const forecourt: Pt = [anchorPos[0] + snx * forecourtDist, anchorPos[1] + sny * forecourtDist];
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

  // Filter out tiny fragments & encode
  const streets: CityStreetSegment[] = [];
  let idSeq = 1;
  let encodedRawCount = 0;
  const encodeNewRawLines = (): void => {
    while (encodedRawCount < rawLines.length) {
      const item = rawLines[encodedRawCount++]!;
      if (item.pts.length < 2) continue;
      if (polylineLength(item.pts) < 4) continue;
      const minZoom =
        item.tier === 'arterial' || item.tier === 'causeway' || item.tier === 'bridge'
          ? 7
          : item.tier === 'rail-spur'
            ? 9
            : item.tier === 'secondary' || item.tier === 'canopy-walk' || item.tier === 'subterranean'
              ? 10
              : 12;
      streets.push({
        id: idSeq++,
        tier: item.tier,
        coords: encodeMeterPolyline(item.pts),
        widthMeters: item.widthM,
        minZoom,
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
    for (let i = 0; i < landmarks.length; i++) {
      const lm = landmarks[i]!;
      const isTransit = TRANSIT_KINDS.has(lm.kind);
      const isMajorCivic =
        (lm.scale === 'monumental' || lm.scale === 'major') &&
        lm.kind !== 'park' &&
        lm.kind !== 'garden';
      if (!isTransit && !isMajorCivic) continue;
      const [minX, minY, maxX, maxY] = lm.boundsMeters;
      const rimR = Math.max(12, Math.min(32, ((maxX - minX) + (maxY - minY)) * 0.22));
      // Start slightly inside the landmark footprint so its masonry plinth cleanly caps the spur
      // with zero grass gap between the building and the paved road.
      const edgeOff = isTransit ? 0 : Math.min(10, rimR * 0.35);
      connectPointToMainRoadNetwork(lm.centroid, 'arterial', spurWidth, {
        allowStation: true,
        edgeOffsetM: edgeOff,
        skipDistM: Math.max(12, rimR * 0.85),
      });
    }
    ensureMainRoadConnectivity();
    flushNewBridges();
    encodeNewRawLines();
  };

  return { streets, rawLines, gatePoints: uniqueGates, railAnchor, connectKeyLandmarks };
}
