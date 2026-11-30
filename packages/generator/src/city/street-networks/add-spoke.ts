import type { Pt } from '../geom-helpers.js';
import type { StreetNetworkAddLine } from './add-line.js';
import type { GenerateStreetNetworkArgs } from './generate-street-network-args.js';
import type { StreetNetworkIsInRailEminentDomain } from './is-in-rail-eminent-domain.js';
import type { CityStreetTier } from '@fantasy-maps/core';

/**
 * Part of `generateStreetNetwork`: `radialArterialRays`, `addSpoke`, `rayPolyRadiusAtAngle`, `coreOuterRingR`, `addArcRing`, `addArcSegment` and what goes with them.
 */
export function streetNetworkAddSpoke(
  args: GenerateStreetNetworkArgs, isInRailEminentDomainPart: StreetNetworkIsInRailEminentDomain, addLinePart: StreetNetworkAddLine,
) {
  const { ctx, profile } = args;
  const { baseRadiusM, cx, cy, emittedBridges, innerRingR, outerRingR, primaryAxisRad, rawLines, scaleBand } = isInRailEminentDomainPart;
  const { addLine } = addLinePart;
  // Track major radial arterial/causeway rays so transit hubs merge onto nearby avenues instead of
  // creating irrational split/parallel double-arterials 12m apart.
  const radialArterialRays: Array<{ angleRad: number; maxR: number }> = [];
  const addSpoke = (
    angle: number,
    rStart: number,
    rEnd: number,
    tier: CityStreetTier,
    w: number,
    curveAmt = 0,
    clipToCity = true,
  ): void => {
    if (rEnd <= rStart + 8) return;
    let effStart = rStart;
    // If innerRingR dips inside a river, step slightly inward toward dry center so the spoke
    // begins on dry ground and emits a flush bank-to-bank bridge as it crosses the river!
    if (
      ctx.localRiverRuns.length > 0 &&
      (tier === 'arterial' || tier === 'secondary' || tier === 'causeway')
    ) {
      const sx0 = cx + Math.cos(angle) * effStart;
      const sy0 = cy + Math.sin(angle) * effStart;
      if (ctx.isInRiver(sx0, sy0, 0.5) && !ctx.isInOceanOrLake(sx0, sy0)) {
        for (const frac of [0.75, 0.55, 0.35, 0.15]) {
          const candR = Math.max(12, rStart * frac);
          const tx = cx + Math.cos(angle) * candR;
          const ty = cy + Math.sin(angle) * candR;
          if (ctx.isDry(tx, ty, 2)) {
            effStart = candR;
            break;
          }
        }
      }
    }
    const steps = curveAmt === 0 ? 2 : 6;
    const pts: Pt[] = [];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const r = effStart + (rEnd - effStart) * t;
      const a = angle + Math.sin(t * Math.PI) * curveAmt;
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    addLine(tier, pts, w, true, clipToCity);
    if (tier === 'arterial' || tier === 'causeway') {
      radialArterialRays.push({ angleRad: angle, maxR: rEnd });
    }
  };
  // Exact ray-polygon distance from `center` to a polygon along `angle`.
  const rayPolyRadiusAtAngle = (poly: ReadonlyArray<Pt>, angle: number): number => {
    if (poly.length < 3) return baseRadiusM;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    let bestT = Infinity;
    for (let i = 0, n = poly.length, j = n - 1; i < n; j = i++) {
      const a = poly[j]!;
      const b = poly[i]!;
      const ex = b[0] - a[0];
      const ey = b[1] - a[1];
      const denom = dx * ey - dy * ex;
      if (Math.abs(denom) < 1e-9) continue;
      const rx = a[0] - cx;
      const ry = a[1] - cy;
      const t = (rx * ey - ry * ex) / denom;
      const u = (rx * dy - ry * dx) / denom;
      if (t > 1e-4 && u >= -1e-6 && u <= 1 + 1e-6 && t < bestT) {
        bestT = t;
      }
    }
    return Number.isFinite(bestT) ? bestT : baseRadiusM;
  };
  // Compute the true unstretched urban core radius from `ctx.envelope` (ignoring harbor tail
  // stretching, which inflates mean `baseRadiusM` on ports like Kenas while leaving N/W/E smaller).
  // Using a uniform circular radius keeps geometric ring boulevards clean, unpinched circles on
  // dry land while still clipping naturally at genuine ocean/lake shorelines.
  const coreOuterRingR = (() => {
    const env = ctx.envelope;
    if (env.length < 3) return outerRingR;
    const samples: number[] = new Array(env.length);
    for (let i = 0; i < env.length; i++) {
      const p = env[i]!;
      samples[i] = Math.hypot(p[0] - cx, p[1] - cy);
    }
    samples.sort((a, b) => a - b);
    const p25 = samples[Math.floor(samples.length * 0.25)] ?? baseRadiusM;
    const minEnv = samples[0] ?? p25;
    // Stay cleanly inside the unstretched town envelope without ever shrinking below innerRingR
    const capped = Math.min(outerRingR, p25 * 0.88, minEnv * 0.96);
    return Math.max(innerRingR + 24, capped);
  })();
  const addArcRing = (
    radius: number,
    segs: number,
    tier: CityStreetTier,
    w: number,
    wobble = 0,
  ): void => {
    // Scale radii proportionally when harbor-lobe stretching inflated outerRingR above coreOuterRingR
    const effRadius = outerRingR > 1 ? radius * Math.min(1, coreOuterRingR / outerRingR) : radius;
    const pts: Pt[] = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const rr = effRadius * (1 + (wobble > 0 ? Math.sin(a * 3 + effRadius * 0.02) * wobble : 0));
      pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
    }
    // Use clipToCity=false so dry land never tears holes in a circular ring road, while
    // checkDry=true still clips cleanly at genuine ocean/lake shorelines and bridges rivers.
    addLine(tier, pts, w, true, false);
  };
  const addArcSegment = (
    radius: number,
    a0: number,
    a1: number,
    tier: CityStreetTier,
    w: number,
  ): void => {
    let diff = a1 - a0;
    while (diff < 0) diff += Math.PI * 2;
    if (diff < 0.08 || diff > Math.PI * 1.5) return;
    const effRadius = outerRingR > 1 ? radius * Math.min(1, coreOuterRingR / outerRingR) : radius;
    const steps = Math.max(2, Math.ceil((diff * effRadius) / 60));
    const pts: Pt[] = [];
    for (let s = 0; s <= steps; s++) {
      const a = a0 + (diff * s) / steps;
      pts.push([cx + Math.cos(a) * effRadius, cy + Math.sin(a) * effRadius]);
    }
    addLine(tier, pts, w, true, false);
  };
  const pattern = ctx.palimpsest.streetStyleSpec().streetPattern;
  const cosA = Math.cos(primaryAxisRad);
  const sinA = Math.sin(primaryAxisRad);
  const rotPt = (lx: number, ly: number): Pt => [cx + lx * cosA - ly * sinA, cy + lx * sinA + ly * cosA];
  const toLocalGrid = (p: Pt): Pt => {
    const dx = p[0] - cx;
    const dy = p[1] - cy;
    return [dx * cosA + dy * sinA, -dx * sinA + dy * cosA];
  };
  const isOrthoGrid = pattern === 'orthogonal-grid' || pattern === 'cardinal-ward-grid';
  const isRectGrid = isOrthoGrid && profile.wallShape === 'rect';
  const fitRectExtent = (desired: number, axisAngle: number): number => {
    const dPos = rayPolyRadiusAtAngle(ctx.envelope, axisAngle) - 16;
    const dNeg = rayPolyRadiusAtAngle(ctx.envelope, axisAngle + Math.PI) - 16;
    // Also respect coreOuterRingR so harbor-lobe stretching never inflates a rectangular grid
    // past the unstretched dry town core.
    return Math.max(innerRingR + 24, Math.min(desired, coreOuterRingR * 0.92, dPos, dNeg));
  };
  const rectHalfW = isRectGrid ? fitRectExtent(baseRadiusM * 0.72, primaryAxisRad) : baseRadiusM * 0.72;
  const rectHalfH = isRectGrid ? fitRectExtent(baseRadiusM * 0.64, primaryAxisRad + Math.PI * 0.5) : baseRadiusM * 0.64;
  const coreSpan = Math.min(baseRadiusM, scaleBand === 'metropolis' ? 680 : scaleBand === 'city' ? 540 : 420);
  const isMainRoadTier = (tier: CityStreetTier): boolean =>
    tier === 'arterial' || tier === 'causeway' || tier === 'bridge';
  const segmentCrossesOceanOrLake = (a: Pt, b: Pt): boolean => {
    if (!ctx.hasOceanOrLakeWater) return false;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(2, Math.min(18, Math.ceil(len / 28)));
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      if (ctx.isInOceanOrLake(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)) return true;
    }
    return false;
  };
  const segmentCrossesRiver = (a: Pt, b: Pt): boolean => {
    if (ctx.localRiverRuns.length === 0) return false;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(2, Math.min(14, Math.ceil(len / 32)));
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      if (ctx.isInRiver(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, 0.5)) return true;
    }
    return false;
  };
  let emittedBridgeCount = 0;
  const flushNewBridges = (): void => {
    while (emittedBridgeCount < emittedBridges.length) {
      const br = emittedBridges[emittedBridgeCount++]!;
      rawLines.push({ tier: 'bridge', pts: br.pts, widthM: br.widthM });
    }
  };
  const cachedMainCompRawLen = { now: -1 };
  const cachedMainCompBridgeLen = { now: -1 };
  const cachedMainCompResult: { now: {
    indices: number[];
    components: number[][];
    primaryComponent: number[];
  } | null } = { now: null };
  return {
    addArcRing, addArcSegment, addSpoke, cachedMainCompBridgeLen, cachedMainCompRawLen, cachedMainCompResult, coreOuterRingR, coreSpan,
    flushNewBridges, isMainRoadTier, isOrthoGrid, isRectGrid, pattern, radialArterialRays, rectHalfH, rectHalfW, rotPt,
    segmentCrossesOceanOrLake, segmentCrossesRiver,
  };
}

export type StreetNetworkAddSpoke = ReturnType<typeof streetNetworkAddSpoke>;
