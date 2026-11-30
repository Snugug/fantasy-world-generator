import { ensureClosedUniqueRing, ensureWinding, polygonCentroid } from '../geom-helpers.js';
import { findWardIdAt } from './build-footprint-geometry.js';
import type { GenerateCityBuildingsArgs } from './generate-city-buildings-args.js';
import type { CityBuildingsTryPlaceBuilding } from './try-place-building.js';
import { encodeMeterRing } from '@fantasy-maps/core';

/**
 * Part of `generateCityBuildings`: `perSegCapPass1`, `goldenAngle`, `avgFootprint`, `maxAttempts`, `envelopeR`, `coreSpan` and what goes with them.
 */
export function cityBuildingsShed(args: GenerateCityBuildingsArgs, tryPlaceBuildingPart: CityBuildingsTryPlaceBuilding) {
  const { ctx, profile, rng, streets } = args;
  const {
    bandSizeMult, baseRadiusM, bldgId, buildings, contourAngleRad, cx, cy, frontageGap, frontageStepMult, frontageTarget, idealTarget,
    isRadialPattern, maxClampedD, maxClampedW, maxCoreFrontageR, maxTarget, minTarget, primaryAxisRad, resolvePlotStyle, scaleBand,
    setback, streetSegs, tryPlaceBuilding, wardEntries,
  } = tryPlaceBuildingPart;
  for (let li = 0; li < streets.rawLines.length; li++) {
    const line = streets.rawLines[li]!;
    if (line.tier === 'subterranean' || line.tier === 'bridge' || line.tier === 'rail-spur' || line.railCrossing) continue;
    const halfLineW = line.widthM * 0.5;
    for (let pi = 0; pi < line.pts.length - 1; pi++) {
      const a = line.pts[pi]!;
      const b = line.pts[pi + 1]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const segLen = Math.hypot(dx, dy);
      if (segLen < 16) continue;
      const mx = (a[0] + b[0]) * 0.5;
      const my = (a[1] + b[1]) * 0.5;
      streetSegs.push({
        ax: a[0],
        ay: a[1],
        ux: dx / segLen,
        uy: dy / segLen,
        segLen,
        segAng: Math.atan2(dy, dx),
        halfLineW,
        midDist: Math.hypot(mx - cx, my - cy),
      });
    }
  }
  streetSegs.sort((s1, s2) => s1.midDist - s2.midDist);
  // Two balanced passes so no single long highway eats the entire frontage budget
  const perSegCapPass1 = scaleBand === 'village' ? 4 : scaleBand === 'town' ? 6 : 10;
  for (let fp = 0; fp < 2 && buildings.length < frontageTarget; fp++) {
    const cap = fp === 0 ? perSegCapPass1 : 40;
    const radLimit = fp === 0 ? maxCoreFrontageR : baseRadiusM * 0.90;
    for (let si = 0; si < streetSegs.length && buildings.length < frontageTarget; si++) {
      const seg = streetSegs[si]!;
      if (seg.midDist > radLimit) break;
      const nx = -seg.uy;
      const ny = seg.ux;
      let dist = fp === 0 ? 10 : 18;
      let placedHere = 0;
      let sideToggle = si;
      const strideMult = fp === 0 && seg.segLen > 180 ? Math.max(1.0, seg.segLen / (cap * 26)) : 1.0;
      while (dist < seg.segLen - 8 && buildings.length < frontageTarget && placedHere < cap) {
        const baseX = seg.ax + seg.ux * dist;
        const baseY = seg.ay + seg.uy * dist;
        const distC = Math.hypot(baseX - cx, baseY - cy);
        if (distC > radLimit) {
          dist += 28 * strideMult;
          continue;
        }
        const coreSizeBoost = distC < baseRadiusM * 0.48 ? 1.12 : 0.94;
        const probeWardId = findWardIdAt(baseX, baseY, wardEntries);
        const probeStyle = resolvePlotStyle(probeWardId, baseX, baseY, bldgId.now);
        const wardSetback = probeStyle.profile.archetype === 'canopy-deck' ? 4.5 : setback;
        const w = Math.min(
          maxClampedW,
          rng.range(probeStyle.profile.bldgMinW, probeStyle.profile.bldgMaxW) *
            bandSizeMult *
            coreSizeBoost,
        );
        const d = Math.min(
          maxClampedD,
          rng.range(probeStyle.profile.bldgMinD, probeStyle.profile.bldgMaxD) *
            bandSizeMult *
            coreSizeBoost,
        );
        const side = sideToggle % 2 === 0 ? 1 : -1;
        sideToggle++;
        for (const sgn of [side, -side]) {
          if (buildings.length >= frontageTarget || placedHere >= cap) break;
          const off = seg.halfLineW + d * 0.5 + wardSetback + rng.range(0, 2.2);
          const px = baseX + nx * off * sgn;
          const py = baseY + ny * off * sgn;
          const finalWardId = findWardIdAt(px, py, wardEntries);
          const finalStyle = resolvePlotStyle(finalWardId, px, py, bldgId.now);
          if (
            tryPlaceBuilding(
              px,
              py,
              w,
              d,
              seg.segAng + rng.range(-0.14, 0.14) * finalStyle.profile.jitter,
              frontageGap,
              0.55,
              finalStyle,
              finalWardId,
            )
          ) {
            placedHere++;
          }
        }
        dist += (w * frontageStepMult + rng.range(2, 6)) * strideMult;
      }
    }
  }
  // Phase B & C: Dense interior block infill focused in the urban core (0.08..0.72R) tapering naturally to the margins
  const goldenAngle = 2.399963229728653;
 // ~137.508 deg
  const avgFootprint = (profile.bldgMinW + profile.bldgMaxW + profile.bldgMinD + profile.bldgMaxD) * 0.25 * bandSizeMult;
  const maxAttempts = Math.min(1800, Math.max((idealTarget - buildings.length) * 3, 280));
  const envelopeR = Math.max(baseRadiusM * 0.86, avgFootprint * 5);
  const coreSpan = Math.min(envelopeR * 0.88, Math.max(220, baseRadiusM * 0.72));
  for (let pass = 0; pass < 2 && buildings.length < idealTarget; pass++) {
    if (pass === 1 && buildings.length >= minTarget) break;
    const spacingMult = pass === 0 ? 1.0 : 0.72;
    const gap = (scaleBand === 'village' ? 3.2 : scaleBand === 'town' ? 2.0 : 1.3) * spacingMult;
    const passAttempts = pass === 0 ? maxAttempts : Math.min(3600, maxTarget * 3);

    for (let k = 0; k < passAttempts && buildings.length < maxTarget; k++) {
      if (pass === 0 && buildings.length >= idealTarget) break;
      if (pass === 1 && buildings.length >= minTarget + 25) break;

      const inInnerCore = pass === 0 && k < passAttempts * 0.78;
      const activeR = inInnerCore ? coreSpan : envelopeR;

      let px: number;
      let py: number;
      let angleRad: number;

      if (isRadialPattern || pass === 1 || k % 3 === 0) {
        const minR = Math.min(activeR * 0.18, Math.max(24, baseRadiusM * 0.08));
        const rawT = (k + 0.5) / passAttempts;
        const frac = inInnerCore ? Math.pow(rawT, 0.66) : Math.sqrt(rawT);
        const r = minR + frac * (activeR - minR);
        const theta = k * goldenAngle + rng.range(-0.18, 0.18) * profile.jitter;
        px = cx + Math.cos(theta) * r;
        py = cy + Math.sin(theta) * r;
        angleRad =
          profile.archetype === 'flora-pod' || profile.archetype === 'clockwork-gear'
            ? theta
            : primaryAxisRad + rng.range(-0.35, 0.35) * profile.jitter;
      } else {
        const step = Math.max(12, avgFootprint * (1.12 * spacingMult));
        const gridHalf = Math.max(2, Math.floor(activeR / step));
        const gx = rng.int(-gridHalf, gridHalf);
        const gy = rng.int(-gridHalf, gridHalf);
        const baseAng =
          profile.archetype === 'terraced-roomblock' || profile.archetype === 'turf-smial'
            ? contourAngleRad
            : primaryAxisRad;
        const jx = rng.range(-step * 0.22, step * 0.22) * profile.jitter;
        const jy = rng.range(-step * 0.22, step * 0.22) * profile.jitter;
        const lx = gx * step + jx;
        const ly = gy * step + jy;
        const cosA = Math.cos(baseAng);
        const sinA = Math.sin(baseAng);
        px = cx + lx * cosA - ly * sinA;
        py = cy + lx * sinA + ly * cosA;
        angleRad = baseAng + (rng.next() < 0.5 ? 0 : Math.PI * 0.5) + rng.range(-0.2, 0.2) * profile.jitter;
      }

      const sizeMult = (pass === 0 ? (inInnerCore ? 1.04 : 0.88) : 0.78) * bandSizeMult;
      const candWardId = findWardIdAt(px, py, wardEntries);
      const candStyle = resolvePlotStyle(candWardId, px, py, bldgId.now);
      const w = Math.min(
        maxClampedW,
        rng.range(candStyle.profile.bldgMinW, candStyle.profile.bldgMaxW) * sizeMult,
      );
      const d = Math.min(
        maxClampedD,
        rng.range(candStyle.profile.bldgMinD, candStyle.profile.bldgMaxD) * sizeMult,
      );
      tryPlaceBuilding(
        px,
        py,
        w,
        d,
        angleRad,
        gap,
        pass === 0 ? 0.62 : 0.42,
        candStyle,
        candWardId,
      );
    }
  }
  // The goods shed straddles its siding (station-layout.ts), so it is placed here, not by the
  // clearance rules above.
  const shed = ctx.station?.goodsShed;
  if (shed) {
    const ring = ensureClosedUniqueRing(ensureWinding(shed, true), 4);
    if (ring) {
      const c = polygonCentroid(ring);
      buildings.push({
        id: bldgId.now++,
        wardId: findWardIdAt(c[0], c[1], wardEntries),
        kind: 'warehouse',
        ring: encodeMeterRing(ring),
        roofTone: 2,
        heightClass: 2,
        minZoom: 10,
        styleIndex: ctx.styleIndex,
      });
    }
  }
}

export type CityBuildingsShed = ReturnType<typeof cityBuildingsShed>;
