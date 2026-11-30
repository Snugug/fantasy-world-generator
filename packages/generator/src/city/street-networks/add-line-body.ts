import { distPointToSegmentSq, pointInPoly, polylineLength, type Pt, segmentIntersection } from '../geom-helpers.js';
import type { GenerateStreetNetworkArgs } from './generate-street-network-args.js';
import type { StreetNetworkIsInRailEminentDomain } from './is-in-rail-eminent-domain.js';
import type { CityStreetTier } from '@fantasy-maps/core';

/** Part of `generateStreetNetwork`: the body of `addLine` */
export function streetNetworkAddLineBody(
  args: GenerateStreetNetworkArgs, isInRailEminentDomainPart: StreetNetworkIsInRailEminentDomain, tier: CityStreetTier, pts: Pt[],
  widthM: number, checkDry: boolean, clipToCity: boolean, allowStation: boolean,
): void {
  const { ctx } = args;
  const {
    alleyCrossesRail, cx, cy, dryInnerRSq, emittedBridges, isInRailEminentDomain, railBMaxX, railBMaxY, railBMinX, railBMinY,
    railBlockSegs, railCorridorHalfW, rawLines, skyportHubPos, teleportHubPos,
  } = isInRailEminentDomainPart;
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
    if (dx * dx + dy * dy <= dryInnerRSq.now) return true;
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
        sMaxX >= railBMinX.now - railCorridorHalfW &&
        sMinX <= railBMaxX.now + railCorridorHalfW &&
        sMaxY >= railBMinY.now - railCorridorHalfW &&
        sMinY <= railBMaxY.now + railCorridorHalfW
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
        (dryInnerRSq.now > 0 &&
          (a[0] - cx) * (a[0] - cx) + (a[1] - cy) * (a[1] - cy) <= dryInnerRSq.now &&
          (b[0] - cx) * (b[0] - cx) + (b[1] - cy) * (b[1] - cy) <= dryInnerRSq.now));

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
}
