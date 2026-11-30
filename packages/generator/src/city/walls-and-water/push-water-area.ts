import { ensureClosedUniqueRing, ensureWinding, type Pt, rectPoly, regularPoly, rotateTranslate } from '../geom-helpers.js';
import { buildWallCircuitRing } from './build-wall-circuit-ring.js';
import type { GenerateWallsAndWaterArgs } from './generate-walls-and-water-args.js';
import type { WallsAndWaterIsNearRoadOrRailCorridor } from './is-near-road-or-rail-corridor.js';
import { type CityWaterArea, encodeMeterPolyline, encodeMeterRing } from '@fantasy-maps/core';

/** Part of `generateWallsAndWater`: `pushWaterArea`, `hasPortFeature`, `isWetlandOrCanalSite`. */
export function wallsAndWaterPushWaterArea(
  args: GenerateWallsAndWaterArgs, isNearRoadOrRailCorridorPart: WallsAndWaterIsNearRoadOrRailCorridor,
) {
  const { ctx, profile, rng } = args;
  const {
    allowWalls, baseRadiusM, biome, cx, cy, outerWallScale, primaryAxisRad, scaleBand, settlement, style, terrainFeatures, waterAreaId,
    waterAreaRings, waterAreas, waterFeatures, waterLineId, waterLines,
  } = isNearRoadOrRailCorridorPart;
  const pushWaterArea = (kind: CityWaterArea['kind'], ringPts: Pt[], minZoom: number, holePts?: Pt[]): void => {
    const clean = ensureClosedUniqueRing(ringPts, 10);
    if (!clean) return;
    const cleanHole = holePts ? ensureClosedUniqueRing(holePts, 10) : null;
    waterAreaRings.push(cleanHole ? { ring: clean, hole: cleanHole } : { ring: clean });
    const holes = cleanHole ? [encodeMeterRing(ensureWinding(cleanHole, false))] : undefined;
    waterAreas.push({
      id: waterAreaId.now++,
      kind,
      ring: encodeMeterRing(ensureWinding(clean, true)),
      holes,
      minZoom,
    });
  };
  // Moat strictly outside outer wall & avoiding existing rivers/ocean
  if (
    allowWalls &&
    (waterFeatures.includes('moat') || (style === 'southeast-asian' && ctx.localRiverRuns.length === 0)) &&
    ctx.allDry
  ) {
    const outerPts = ensureWinding(buildWallCircuitRing(ctx, profile, outerWallScale.now + 0.055, rng), true);
    const innerPts = ensureWinding(buildWallCircuitRing(ctx, profile, outerWallScale.now + 0.02, rng), false);
    const outerClean = ensureClosedUniqueRing(outerPts, 20);
    const innerClean = ensureClosedUniqueRing(innerPts, 10);
    if (outerClean && innerClean) {
      pushWaterArea('moat', outerClean, 10, innerClean);
    }
  }
  // Harbor waterfront quay, ocean breakwaters, and water-facing piers/river jetties
  const hasPortFeature =
    terrainFeatures.includes('harbor') ||
    settlement.institutions.some((inst) => inst.kind === 'harbor' || inst.kind === 'naval-yard');
  if (ctx.harborWaterfront && hasPortFeature) {
    const { shoreArc, anchorPoint, waterNormal, tangentAngleRad, isOcean } = ctx.harborWaterfront;
    const [nx, ny] = waterNormal;
    if (shoreArc.length >= 2) {
      waterLines.push({
        id: waterLineId.now++,
        kind: 'quay',
        coords: encodeMeterPolyline(shoreArc),
        widthMeters: isOcean ? 12 : 8.5,
        minZoom: 8,
      });
    }
    const tx = -ny;
    const ty = nx;
    const quayLen = isOcean
      ? Math.min(440, Math.max(150, baseRadiusM * 0.36))
      : Math.min(160, Math.max(65, baseRadiusM * 0.18));
    const quayW = isOcean ? 22 : 11;
    const blocksRiverMouth = (x: number, y: number, marginM: number): boolean =>
      isOcean && ctx.localRiverRuns.length > 0 && ctx.isInRiver(x, y, marginM);

    // Emit stone quay apron strictly on dry coast clear of any river mouth
    if (
      !blocksRiverMouth(anchorPoint[0], anchorPoint[1], 16) &&
      !blocksRiverMouth(anchorPoint[0] + tx * (quayLen * 0.25), anchorPoint[1] + ty * (quayLen * 0.25), 12) &&
      !blocksRiverMouth(anchorPoint[0] - tx * (quayLen * 0.25), anchorPoint[1] - ty * (quayLen * 0.25), 12) &&
      !blocksRiverMouth(anchorPoint[0] + tx * (quayLen * 0.48), anchorPoint[1] + ty * (quayLen * 0.48), 10) &&
      !blocksRiverMouth(anchorPoint[0] - tx * (quayLen * 0.48), anchorPoint[1] - ty * (quayLen * 0.48), 10)
    ) {
      pushWaterArea('quay', rectPoly(quayLen, quayW, tangentAngleRad, anchorPoint[0] - nx * 4, anchorPoint[1] - ny * 4), 8);
    } else if (!blocksRiverMouth(anchorPoint[0], anchorPoint[1], 16)) {
      pushWaterArea('quay', rectPoly(quayLen * 0.45, quayW, tangentAngleRad, anchorPoint[0] - nx * 4, anchorPoint[1] - ny * 4), 8);
    }

    const riverHalfW = ctx.localRiverRuns[0]?.halfWidthM ?? 24;
    const pierCount = isOcean
      ? scaleBand === 'village'
        ? 3
        : scaleBand === 'town'
          ? 4
          : scaleBand === 'city'
            ? 6
            : 8
      : 2;
    const pierLen = isOcean
      ? scaleBand === 'village'
        ? 42
        : scaleBand === 'town'
          ? 60
          : scaleBand === 'city'
            ? 88
            : 105
      : Math.min(26, Math.max(12, riverHalfW * 0.55));
    const pierW = isOcean ? 11 : 7;
    for (let i = 0; i < pierCount; i++) {
      const frac = (i / (pierCount - 1) - 0.5) * (isOcean ? 0.86 : 0.65);
      const rootX = anchorPoint[0] + tx * (frac * quayLen);
      const rootY = anchorPoint[1] + ty * (frac * quayLen);
      const px = rootX + nx * (pierLen * 0.45);
      const py = rootY + ny * (pierLen * 0.45);
      const tipX = rootX + nx * (pierLen * 0.85);
      const tipY = rootY + ny * (pierLen * 0.85);
      if (
        blocksRiverMouth(rootX, rootY, 16) ||
        blocksRiverMouth(px, py, 16) ||
        blocksRiverMouth(tipX, tipY, 16)
      ) {
        continue;
      }
      if (isOcean || ctx.isInWater(tipX, tipY)) {
        pushWaterArea('quay', rectPoly(pierW, pierLen, tangentAngleRad, px, py), 10);
      }
    }
    if (isOcean && scaleBand !== 'village') {
      const bwLen = Math.max(90, pierLen * 1.45);
      for (const side of [-0.52, 0.52]) {
        const bwRootX = anchorPoint[0] + tx * (side * quayLen * 1.12);
        const bwRootY = anchorPoint[1] + ty * (side * quayLen * 1.12);
        const bx = bwRootX + nx * (bwLen * 0.48);
        const by = bwRootY + ny * (bwLen * 0.48);
        const bwTipX = bwRootX + nx * (bwLen * 0.92);
        const bwTipY = bwRootY + ny * (bwLen * 0.92);
        if (
          blocksRiverMouth(bwRootX, bwRootY, 18) ||
          blocksRiverMouth(bx, by, 18) ||
          blocksRiverMouth(bwTipX, bwTipY, 18)
        ) {
          continue;
        }
        pushWaterArea('quay', rectPoly(15, bwLen, tangentAngleRad + (side > 0 ? -0.35 : 0.35), bx, by), 10);
      }
    }
  } else if (
    settlement.physicalForm.terrainFeatures.includes('river-crossing') &&
    ctx.harborWaterfront
  ) {
    waterLines.push({
      id: waterLineId.now++,
      kind: 'quay',
      coords: encodeMeterPolyline(ctx.harborWaterfront.shoreArc),
      widthMeters: 8,
      minZoom: 11,
    });
  }
  // Central Mexican chinampa canals strictly gated on wetland / canal site
  const isWetlandOrCanalSite =
    biome === 'wetland' ||
    terrainFeatures.includes('canals') ||
    waterFeatures.includes('canal');
  if (style === 'central-mexican' && isWetlandOrCanalSite) {
    const count = scaleBand === 'village' ? 3 : scaleBand === 'town' ? 5 : 7;
    const chinampaAngle = primaryAxisRad;
    for (let i = 0; i < count; i++) {
      const off = (i - (count - 1) * 0.5) * 32;
      const dist = baseRadiusM * 0.58;
      const [px, py] = rotateTranslate([[dist, off]], chinampaAngle, cx, cy)[0]!;
      const strip = ensureClosedUniqueRing(rectPoly(85, 10, chinampaAngle, px, py), 10);
      if (strip && ctx.isDry(px, py, 6)) {
        pushWaterArea('canal', strip, 11);
      }
    }
  } else if (waterFeatures.includes('canal') && style !== 'central-mexican' && style !== 'naga-amphibious') {
    // Only emit feeder canals anchored to a real river or waterfront
    const anchor = ctx.harborWaterfront?.anchorPoint ?? ctx.localRiverRuns[0]?.pts[0];
    if (anchor) {
      const toCenterAng = Math.atan2(cy - anchor[1], cx - anchor[0]);
      const p0: Pt = anchor;
      const p1: Pt = [anchor[0] + Math.cos(toCenterAng) * Math.min(240, baseRadiusM * 0.38), anchor[1] + Math.sin(toCenterAng) * Math.min(240, baseRadiusM * 0.38)];
      if (Math.hypot(p1[0] - cx, p1[1] - cy) > 85) {
        waterLines.push({
          id: waterLineId.now++,
          kind: 'canal',
          coords: encodeMeterPolyline([p0, p1]),
          widthMeters: 10,
          minZoom: 11,
        });
      }
    }
  }
  // Southeast Asian rectilinear hydraulic Baray reservoir
  if (style === 'southeast-asian' && scaleBand !== 'village') {
    const barayDist = baseRadiusM * 0.58;
    const bx = cx + Math.cos(primaryAxisRad) * barayDist;
    const by = cy + Math.sin(primaryAxisRad) * barayDist;
    if (ctx.isDry(bx, by, 40)) {
      const barayPoly = ensureClosedUniqueRing(
        rectPoly(Math.min(240, baseRadiusM * 0.42), Math.min(120, baseRadiusM * 0.22), primaryAxisRad, bx, by),
        40,
      );
      if (barayPoly) pushWaterArea('baray', barayPoly, 10);
    }
  }
  // South Asian stepwell
  if (style === 'south-asian' && (scaleBand !== 'village' || waterFeatures.includes('reservoir'))) {
    const sx = cx + Math.cos(primaryAxisRad + 0.9) * baseRadiusM * 0.34;
    const sy = cy + Math.sin(primaryAxisRad + 0.9) * baseRadiusM * 0.34;
    if (ctx.isDry(sx, sy, 20)) {
      const sw = ensureClosedUniqueRing(rectPoly(38, 28, primaryAxisRad, sx, sy), 15);
      if (sw) pushWaterArea('stepwell', sw, 11);
    }
  }
  // Maya karst aguada reservoir or Hillside Burrow millpond or Living Flora sap basin
  if (
    style === 'maya' ||
    style === 'living-flora' ||
    (style === 'hillside-burrow' && profile.waterworksFlavor === 'millpond')
  ) {
    const ax = cx + Math.cos(primaryAxisRad + 1.4) * baseRadiusM * 0.38;
    const ay = cy + Math.sin(primaryAxisRad + 1.4) * baseRadiusM * 0.38;
    if (ctx.isDry(ax, ay, 24)) {
      pushWaterArea('pond', regularPoly(14, Math.max(18, baseRadiusM * 0.06), 0, ax, ay), 11);
    }
  }
  return { pushWaterArea };
}

export type WallsAndWaterPushWaterArea = ReturnType<typeof wallsAndWaterPushWaterArea>;
