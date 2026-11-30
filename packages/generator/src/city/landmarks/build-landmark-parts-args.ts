import type { ArchitecturalStyleSpec } from '../../architectural-styles.js';
import type { CitySiteContext } from '../site-context.js';
import type { StreetSegmentIndex } from './street-segment-index.js';
import type { ArchitecturalStyle, InstitutionKind, InstitutionScale } from '@fantasy-maps/core';

/** The arguments of `buildLandmarkParts`, as its parts take them. */
export interface BuildLandmarkPartsArgs {
  kind: InstitutionKind;
  scale: InstitutionScale;
  ctx: CitySiteContext;
  cx: number;
  cy: number;
  angleRad: number;
  railMode: 'terminus' | 'through' | 'central';
  streets: StreetSegmentIndex | null;
  styleOverride?: ArchitecturalStyle;
  styleSpecOverride?: ArchitecturalStyleSpec;
}
