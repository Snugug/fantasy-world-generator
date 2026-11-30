import { type Pt, regularPoly } from '../geom-helpers.js';
import type { GenerateWallsAndWaterArgs } from './generate-walls-and-water-args.js';
import type { WallsAndWaterIsNearRoadOrRailCorridor } from './is-near-road-or-rail-corridor.js';
import type { WallsAndWaterPushWaterArea } from './push-water-area.js';
import { encodeMeterPolyline } from '@fantasy-maps/core';

/** Part of `generateWallsAndWater`: Set-up. */
export function wallsAndWaterStep3(
  args: GenerateWallsAndWaterArgs, isNearRoadOrRailCorridorPart: WallsAndWaterIsNearRoadOrRailCorridor,
  pushWaterAreaPart: WallsAndWaterPushWaterArea,
) {
  const { ctx } = args;
  const {
    baseRadiusM, cx, cy, isNearRoadOrRailCorridor, primaryAxisRad, style, waterAreas, waterFeatures, waterLineId, waterLines,
  } = isNearRoadOrRailCorridorPart;
  const { pushWaterArea } = pushWaterAreaPart;
  // Naga Amphibious: integrated stepped lotus water-gardens strictly on dry riverbanks inside the city core
  if (style === 'naga-amphibious') {
    const riv = ctx.localRiverRuns[0];
    if (riv && riv.pts.length >= 2) {
      // Find the point on the real river run closest to city center
      let bestPt: Pt = riv.pts[0]!;
      let bestUx = 1;
      let bestUy = 0;
      let bestDistSq = Infinity;
      for (let i = 0; i < riv.pts.length - 1; i++) {
        const a = riv.pts[i]!;
        const b = riv.pts[i + 1]!;
        const rdx = b[0] - a[0];
        const rdy = b[1] - a[1];
        const l2 = rdx * rdx + rdy * rdy;
        if (l2 < 1e-4) continue;
        const u = Math.max(0, Math.min(1, ((cx - a[0]) * rdx + (cy - a[1]) * rdy) / l2));
        const px = a[0] + u * rdx;
        const py = a[1] + u * rdy;
        const dSq = (px - cx) * (px - cx) + (py - cy) * (py - cy);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestPt = [px, py];
          const rl = Math.sqrt(l2);
          bestUx = rdx / rl;
          bestUy = rdy / rl;
        }
      }
      const nx = -bestUy;
      const ny = bestUx;
      const bankOff = riv.halfWidthM + 48;
      const basinR = Math.max(24, Math.min(48, baseRadiusM * 0.048));
      for (const side of [-1, 1]) {
        for (const extraAlong of [75, 145, -135]) {
          const bx = bestPt[0] + nx * (bankOff + 14) * side + bestUx * (side * extraAlong);
          const by = bestPt[1] + ny * (bankOff + 14) * side + bestUy * (side * extraAlong);
          const dCenter = Math.hypot(bx - cx, by - cy);
          if (
            dCenter > 105 &&
            dCenter < baseRadiusM * 0.62 &&
            ctx.isDry(bx, by, basinR + 6) &&
            !isNearRoadOrRailCorridor(bx, by, basinR + 14) &&
            ctx.isInsideEnvelope(bx, by)
          ) {
            pushWaterArea('tidal-pool', regularPoly(8, basinR, Math.atan2(bestUy, bestUx), bx, by), 10);
            const cStart: Pt = [bx - nx * (bankOff * 0.85) * side, by - ny * (bankOff * 0.85) * side];
            if (!ctx.isInOceanOrLake(cStart[0], cStart[1]) && !ctx.isInOceanOrLake(bx, by)) {
              waterLines.push({
                id: waterLineId.now++,
                kind: 'canal',
                coords: encodeMeterPolyline([cStart, [bx, by]]),
                widthMeters: 8,
                minZoom: 11,
              });
            }
            break;
          }
        }
      }
    }
    if (waterAreas.length === 0) {
      const poolAng = ctx.waterBearingRad ?? primaryAxisRad + 0.6;
      const px = cx + Math.cos(poolAng) * Math.min(200, baseRadiusM * 0.30);
      const py = cy + Math.sin(poolAng) * Math.min(200, baseRadiusM * 0.30);
      if (ctx.isDry(px, py, 24)) {
        pushWaterArea('tidal-pool', regularPoly(8, Math.max(26, Math.min(52, baseRadiusM * 0.06)), poolAng, px, py), 10);
      }
    }
  }
  // Aqueduct line when site has aqueduct water feature (approaches uphill cleanly inside the built city)
  if (waterFeatures.includes('aqueduct')) {
    const aqAng = ctx.uphillAngleRad;
    waterLines.push({
      id: waterLineId.now++,
      kind: 'aqueduct',
      coords: encodeMeterPolyline([
        [cx + Math.cos(aqAng) * Math.max(95, baseRadiusM * 0.22), cy + Math.sin(aqAng) * Math.max(95, baseRadiusM * 0.22)],
        [cx + Math.cos(aqAng) * baseRadiusM * 0.70, cy + Math.sin(aqAng) * baseRadiusM * 0.70],
      ]),
      widthMeters: 4.5,
      minZoom: 12,
    });
  }
}

export type WallsAndWaterStep3 = ReturnType<typeof wallsAndWaterStep3>;
