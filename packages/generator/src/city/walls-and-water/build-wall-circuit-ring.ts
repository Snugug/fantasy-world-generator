// `WaterAreaMask`, `WallsAndWaterResult`, `buildWallCircuitRing`, `ALWAYS_UNWALLED_STYLES`.
import { insetPoly, type Pt, rectPoly, regularPoly } from '../geom-helpers.js';
import type { CitySiteContext } from '../site-context.js';
import type { CityStyleProfile } from '../style-profiles.js';
import type { ArchitecturalStyle, CityFortNode, CityWallSegment, CityWaterArea, CityWaterLine, Prng } from '@fantasy-maps/core';

export interface WaterAreaMask {
  ring: Pt[];
  hole?: Pt[];
}

export interface WallsAndWaterResult {
  walls: CityWallSegment[];
  fortNodes: CityFortNode[];
  waterAreas: CityWaterArea[];
  waterLines: CityWaterLine[];
  wallRadii: number[];
  waterAreaRings: WaterAreaMask[];
}

export const ALWAYS_UNWALLED_STYLES: ReadonlySet<ArchitecturalStyle> = new Set<ArchitecturalStyle>([
  'maya',
  'polynesian',
  'hillside-burrow',
  'sylvan-canopy',
  'naga-amphibious',
]);

export function buildWallCircuitRing(
  ctx: CitySiteContext,
  profile: CityStyleProfile,
  radiusScale: number,
  rng: Prng,
): Pt[] {
  const { center, baseRadiusM, primaryAxisRad, dryEnvelope } = ctx;
  const [cx, cy] = center;
  const r = baseRadiusM * radiusScale;

  if (profile.wallShape === 'rect') {
    return rectPoly(r * 1.82, r * 1.62, primaryAxisRad, cx, cy);
  }
  if (profile.wallShape === 'octagon') {
    return regularPoly(8, r * 0.96, primaryAxisRad + Math.PI / 8, cx, cy);
  }
  if (profile.wallShape === 'concentric-circle') {
    return regularPoly(20, r * 0.94, primaryAxisRad, cx, cy);
  }
  if (profile.wallShape === 'semicircle') {
    // Trelleborg semicircular earthwork facing landward from the waterfront
    const shoreAng = ctx.waterBearingRad ?? primaryAxisRad - Math.PI * 0.5;
    const pts: Pt[] = [];
    const steps = 14;
    for (let i = 0; i <= steps; i++) {
      const a = shoreAng + Math.PI * 0.45 + (i / steps) * Math.PI * 1.1;
      pts.push([cx + Math.cos(a) * r * 0.92, cy + Math.sin(a) * r * 0.92]);
    }
    return pts;
  }

  // Organic / polygon circuit hugging dryEnvelope scaled inward cleanly
  if (dryEnvelope.length >= 6) {
    const scaled = insetPoly(dryEnvelope, radiusScale, center);
    const sampled: Pt[] = [];
    const stride = Math.max(1, Math.floor(scaled.length / 16));
    for (let i = 0; i < scaled.length; i += stride) {
      const p = scaled[i]!;
      const dx = p[0] - cx;
      const dy = p[1] - cy;
      const jit = 1 + rng.range(-0.04, 0.04);
      sampled.push([cx + dx * jit, cy + dy * jit]);
    }
    if (sampled.length >= 6) return sampled;
  }
  return regularPoly(12, r * 0.92, primaryAxisRad, cx, cy);
}
