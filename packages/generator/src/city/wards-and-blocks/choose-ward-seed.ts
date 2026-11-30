// `WardPartitionResult`, `clipPolygonByBisector`, `findMatchingWardRule`, `chooseWardSeed`, `buildPlazaRing`.
import type { WardPlacementRule } from '../../architectural-styles.js';
import { ellipsePoly, ensureClosedUniqueRing, type Pt, rectPoly, regularPoly, trapezoidPoly } from '../geom-helpers.js';
import type { CitySiteContext } from '../site-context.js';
import type { CityStyleProfile } from '../style-profiles.js';
import type { CityGroundArea, CityWardPolygon, Prng, Ward } from '@fantasy-maps/core';

export interface WardPartitionResult {
  wards: CityWardPolygon[];
  wardRingsById: Map<string, Pt[]>;
  groundAreas: CityGroundArea[];
  plazaCenter: Pt;
  plazaRadiusM: number;
  plazaRing: Pt[];
}

/** Clips convex/star polygon `poly` against half-plane (p - mid) . n <= 0 (keeps closer to `seedA` than `seedB`). */
export function clipPolygonByBisector(poly: ReadonlyArray<Pt>, seedA: Pt, seedB: Pt): Pt[] {
  const mx = (seedA[0] + seedB[0]) * 0.5;
  const my = (seedA[1] + seedB[1]) * 0.5;
  const nx = seedB[0] - seedA[0];
  const ny = seedB[1] - seedA[1];
  if (Math.hypot(nx, ny) < 1e-4) return poly.map((p) => [p[0], p[1]]);

  const isInside = (p: Pt): boolean => (p[0] - mx) * nx + (p[1] - my) * ny <= 0;
  const out: Pt[] = [];
  const count = poly.length;
  for (let i = 0; i < count; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % count]!;
    const aIn = isInside(a);
    const bIn = isInside(b);
    if (aIn && bIn) {
      out.push([b[0], b[1]]);
    } else if (aIn && !bIn) {
      const da = (a[0] - mx) * nx + (a[1] - my) * ny;
      const db = (b[0] - mx) * nx + (b[1] - my) * ny;
      const t = Math.abs(da - db) > 1e-9 ? da / (da - db) : 0.5;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    } else if (!aIn && bIn) {
      const da = (a[0] - mx) * nx + (a[1] - my) * ny;
      const db = (b[0] - mx) * nx + (b[1] - my) * ny;
      const t = Math.abs(da - db) > 1e-9 ? da / (da - db) : 0.5;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      out.push([b[0], b[1]]);
    }
  }
  return out;
}

export function findMatchingWardRule(
  ward: Ward,
  rules: readonly WardPlacementRule[],
): WardPlacementRule | undefined {
  return rules.find((r) => r.landUse === ward.landUse);
}

export function chooseWardSeed(
  ward: Ward,
  idx: number,
  total: number,
  ctx: CitySiteContext,
  rule: WardPlacementRule | undefined,
  rng: Prng,
): Pt {
  if (total === 1) return [ctx.center[0], ctx.center[1]];

  const centerBias = rule?.centerBias ?? (ward.enclosureRank >= 2 ? 0.6 : ward.enclosureRank === 0 ? -0.4 : 0.1);
  const rNorm = Math.max(0.12, Math.min(0.78, 0.45 - centerBias * 0.3));
  const r = ctx.baseRadiusM * rNorm;

  let angle = ctx.primaryAxisRad + (idx / total) * Math.PI * 2 + rng.range(-0.22, 0.22);
  if ((rule?.waterBias ?? 0) > 0.35 && ctx.waterBearingRad !== null) {
    angle = ctx.waterBearingRad + rng.range(-0.35, 0.35);
  } else if ((rule?.elevationBias ?? 0) > 0.35) {
    angle = ctx.uphillAngleRad + rng.range(-0.35, 0.35);
  } else if ((rule?.elevationBias ?? 0) < -0.35) {
    angle = ctx.uphillAngleRad + Math.PI + rng.range(-0.35, 0.35);
  } else if ((rule?.routeApproachBias ?? 0) > 0.35 && ctx.landBearings.length > 0) {
    angle = ctx.landBearings[idx % ctx.landBearings.length]! + rng.range(-0.25, 0.25);
  }

  let sx = ctx.center[0] + Math.cos(angle) * r;
  let sy = ctx.center[1] + Math.sin(angle) * r;
  if (ctx.isInWater(sx, sy)) {
    for (const frac of [0.55, 0.3, 0.1]) {
      const tx = ctx.center[0] + (sx - ctx.center[0]) * frac;
      const ty = ctx.center[1] + (sy - ctx.center[1]) * frac;
      if (!ctx.isInWater(tx, ty)) {
        sx = tx;
        sy = ty;
        break;
      }
    }
  }
  return [sx, sy];
}

export function buildPlazaRing(
  ctx: CitySiteContext,
  profile: CityStyleProfile,
  center: Pt,
): { ring: Pt[]; radiusM: number } {
  const scaleFactor =
    ctx.scaleBand === 'metropolis'
      ? 0.09
      : ctx.scaleBand === 'city'
        ? 0.11
        : ctx.scaleBand === 'town'
          ? 0.13
          : 0.16;
  const r = Math.max(16, Math.min(84, ctx.baseRadiusM * scaleFactor));
  const ang = ctx.primaryAxisRad;
  let raw: Pt[];
  switch (profile.plazaShape) {
    case 'square':
      raw = rectPoly(r * 1.85, r * 1.85, ang, center[0], center[1]);
      break;
    case 'rect':
      raw = rectPoly(r * 2.1, r * 1.45, ang, center[0], center[1]);
      break;
    case 'trapezoid':
      raw = trapezoidPoly(r * 2.1, r * 1.35, r * 1.65, ang, center[0], center[1]);
      break;
    case 'octagon':
      raw = regularPoly(8, r * 1.05, ang + Math.PI / 8, center[0], center[1]);
      break;
    case 'oval':
      raw = ellipsePoly(r * 1.25, r * 0.88, 16, ang, center[0], center[1]);
      break;
    case 'circle':
    default:
      raw = regularPoly(16, r, ang, center[0], center[1]);
      break;
  }
  return { ring: ensureClosedUniqueRing(raw, 20) ?? regularPoly(8, r, ang, center[0], center[1]), radiusM: r };
}
