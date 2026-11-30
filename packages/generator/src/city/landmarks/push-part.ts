import { ensureClosedUniqueRing, ensureWinding, type Pt } from '../geom-helpers.js';
import type { BuildLandmarkPartsArgs } from './build-landmark-parts-args.js';
import { scaleSizeMeters } from './street-segment-index.js';
import { type CityLandmarkPart, encodeMeterRing } from '@fantasy-maps/core';

/** Part of `buildLandmarkParts`: `style`, `styleSpec`, `s`, `parts`, `pushPart`. */
export function landmarkPartsPushPart(args: BuildLandmarkPartsArgs) {
  const { ctx, scale, styleOverride, styleSpecOverride } = args;
  const style = styleOverride ?? ctx.style;
  const styleSpec = styleSpecOverride ?? ctx.styleSpec;
  const s = scaleSizeMeters(scale, styleSpec.tileAnchor.footprintScaleMultiplier);
  const parts: CityLandmarkPart[] = [];
  const pushPart = (
    rawPts: Pt[],
    role: CityLandmarkPart['role'],
    heightClass: 1 | 2 | 3 | 4,
    roofTone: number,
    holePts?: Pt[],
  ): void => {
    const clean = ensureClosedUniqueRing(rawPts, 2);
    if (!clean) return;
    const cleanHole = holePts ? ensureClosedUniqueRing(holePts, 1) : null;
    parts.push({
      ring: encodeMeterRing(clean),
      holes: cleanHole ? [encodeMeterRing(ensureWinding(cleanHole, false))] : undefined,
      role,
      roofTone,
      heightClass,
    });
  };
  return { parts, pushPart, s, style };
}

export type LandmarkPartsPushPart = ReturnType<typeof landmarkPartsPushPart>;
