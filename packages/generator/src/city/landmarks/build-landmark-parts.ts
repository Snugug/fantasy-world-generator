// `buildLandmarkParts`.
import type { ArchitecturalStyleSpec } from '../../architectural-styles.js';
import type { CitySiteContext } from '../site-context.js';
import type { BuildLandmarkPartsArgs } from './build-landmark-parts-args.js';
import { landmarkPartsLandmarkPartsPart2 } from './landmark-parts-part2.js';
import { landmarkPartsPushPart } from './push-part.js';
import type { StreetSegmentIndex } from './street-segment-index.js';
import type { ArchitecturalStyle, CityLandmarkPart, InstitutionKind, InstitutionScale } from '@fantasy-maps/core';

export function buildLandmarkParts(
  kind: InstitutionKind,
  scale: InstitutionScale,
  ctx: CitySiteContext,
  cx: number,
  cy: number,
  angleRad: number,
  railMode: 'terminus' | 'through' | 'central' = 'terminus',
  streets: StreetSegmentIndex | null = null,
  styleOverride?: ArchitecturalStyle,
  styleSpecOverride?: ArchitecturalStyleSpec,
): CityLandmarkPart[] {
  const args: BuildLandmarkPartsArgs = { kind, scale, ctx, cx, cy, angleRad, railMode, streets, styleOverride, styleSpecOverride };
  const pushPartPart = landmarkPartsPushPart(args);
  const landmarkPartsPart2Part = landmarkPartsLandmarkPartsPart2(args, pushPartPart);
  const { parts } = pushPartPart;
  return parts;
}
