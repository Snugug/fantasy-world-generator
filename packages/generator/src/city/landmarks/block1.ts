import { type Pt, rotateTranslate } from '../geom-helpers.js';
import { onStationFootprint } from '../station-layout.js';
import type { PlaceCityLandmarksPartsBaseRadiusM } from './base-radius-m.js';
import type { PlaceCityLandmarksPartsArgs } from './place-city-landmarks-parts-args.js';
import { scaleSizeMeters } from './street-segment-index.js';
import type { InstitutionScale } from '@fantasy-maps/core';

/** Part of `placeCityLandmarksParts`: the block at Set-up. */
export function placeCityLandmarksPartsBlock1(given: PlaceCityLandmarksPartsArgs, baseRadiusMPart: PlaceCityLandmarksPartsBaseRadiusM) {
  const { i } = given;
  const { angle, center, clearOfStreets, ctx, item, lmSpec, lmStyle, occupancy, pos, s } = baseRadiusMPart;
  // A harbor quay, boathouse, or naval yard belongs strictly on the waterfront (never inland in the
  // middle of town). Sample berths right along the real shoreline (waterward of the 16 m promenade
  // road) following shoreArc so curved coasts and riverbanks stay hugging the water's edge.
  if (ctx.harborWaterfront) {
    const wf = ctx.harborWaterfront;
    const arc = wf.shoreArc;
    const sampleShoreBerths = (): Array<{ p: Pt; ang: number; nx: number; ny: number }> => {
      const out: Array<{ p: Pt; ang: number; nx: number; ny: number }> = [];
      const orient = (rawAng: number, nx: number, ny: number): number => {
        const wDir = rotateTranslate([[0, 1]], rawAng, 0, 0)[0]!;
        return wDir[0] * nx + wDir[1] * ny < 0 ? rawAng + Math.PI : rawAng;
      };
      // 1. Primary berths along the tangent at anchorPoint (closest to harbor center first)
      const tx0 = -wf.waterNormal[1];
      const ty0 = wf.waterNormal[0];
      const ang0 = orient(wf.tangentAngleRad, wf.waterNormal[0], wf.waterNormal[1]);
      const step = Math.min(60, Math.max(22, s * 1.1));
      const offsets = [0, 0.5, -0.5, 1, -1, 1.5, -1.5, 2, -2, 3, -3];
      for (const k of offsets) {
        const off = k * step;
        out.push({
          p: [wf.anchorPoint[0] + tx0 * off, wf.anchorPoint[1] + ty0 * off],
          ang: ang0,
          nx: wf.waterNormal[0],
          ny: wf.waterNormal[1],
        });
      }
      // 2. Follow the actual curved shoreline segments of shoreArc
      for (let ai = 0; ai + 1 < arc.length; ai++) {
        const a = arc[ai]!;
        const b = arc[ai + 1]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const segL = Math.hypot(dx, dy);
        if (segL < 8) continue;
        let nx = -dy / segL;
        let ny = dx / segL;
        if (nx * wf.waterNormal[0] + ny * wf.waterNormal[1] < 0) {
          nx = -nx;
          ny = -ny;
        }
        const segAng = orient(Math.atan2(-nx, ny), nx, ny);
        const steps = Math.max(1, Math.min(6, Math.ceil(segL / 35)));
        for (let k = 0; k <= steps; k++) {
          const t = k / steps;
          out.push({
            p: [a[0] + dx * t, a[1] + dy * t],
            ang: segAng,
            nx,
            ny,
          });
        }
      }
      return out;
    };
    const berths = sampleShoreBerths();
    const SMALLER_HARBOR: Record<InstitutionScale, InstitutionScale | null> = {
      monumental: 'major',
      major: 'standard',
      standard: 'minor',
      minor: null,
    };
    let found = false;
    const nudges = wf.isOcean ? [1, 3, -1, 5, -3] : [0, 2, -2, 4];
    for (let sc: InstitutionScale | null = item.scale; sc && !found; sc = SMALLER_HARBOR[sc]) {
      const scSize = scaleSizeMeters(sc, lmSpec.tileAnchor.footprintScaleMultiplier);
      for (const nudge of nudges) {
        for (const b of berths) {
          const px = b.p[0] + b.nx * nudge;
          const py = b.p[1] + b.ny * nudge;
          // Keep ocean harbor quays clear of river mouths and rail station footprints
          if (wf.isOcean && ctx.localRiverRuns.length > 0 && ctx.isInRiver(px, py, 14)) continue;
          if (onStationFootprint(ctx.station, px, py, scSize * 0.65)) continue;
          if (occupancy.overlaps(px, py, scSize * 0.45, 2)) continue;
          if (!clearOfStreets(item.kind, sc, px, py, b.ang, lmStyle, lmSpec)) continue;
          // Verify berth actually sits on the water's edge (waterward side near water, landward side dry)
          if (!ctx.isDry(px - b.nx * 6, py - b.ny * 6, 0)) continue;
          if (!ctx.isInWater(px + b.nx * 18, py + b.ny * 18, 0)) continue;
          pos.now = [px, py];
          angle.now = b.ang;
          item.scale = sc;
          found = true;
          break;
        }
        if (found) break;
      }
    }
  } else if (ctx.shorelinePoints.length > 0) {
    const sp = ctx.shorelinePoints[i % ctx.shorelinePoints.length]!;
    const wx = Math.cos(ctx.waterBearingRad ?? Math.atan2(sp[1] - center[1], sp[0] - center[0]));
    const wy = Math.sin(ctx.waterBearingRad ?? Math.atan2(sp[1] - center[1], sp[0] - center[0]));
    const candAng = Math.atan2(-wx, wy);
    if (clearOfStreets(item.kind, item.scale, sp[0], sp[1], candAng, lmStyle, lmSpec)) {
      pos.now = sp;
      angle.now = candAng;
    }
  }
  // Never place a harbor quay or naval yard inland away from water.
  if (!pos.now) return 'return' as const;
  return undefined;
}
