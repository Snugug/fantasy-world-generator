// `buildRealizedUrbanPad`, `appendArborealCanopyCrowns`, `SYLVAN_CANOPY_STYLE_INDEX`, `LIVING_FLORA_STYLE_INDEX`.
import { ensureClosedUniqueRing, insetPoly, type Pt, regularPoly } from '../geom-helpers.js';
import type { CitySiteContext } from '../site-context.js';
import type { StreetNetworkResult } from '../street-networks.js';
import type { WallsAndWaterResult } from '../walls-and-water.js';
import {
  ARCHITECTURAL_STYLES,
  type CityBuildingFootprint,
  type CityGroundArea,
  type CityLandmarkFeature,
  dequantizeCityMeters,
  encodeMeterRing,
  type Prng,
} from '@fantasy-maps/core';

/**
 * Builds a smooth, dry-land-clamped `urban-pad` polygon tightly wrapping the city's actual
 * realized built-up footprint (placed buildings — including outer-ring cottages — plus core
 * streets, walls, and in-town landmarks). Avoids both concave harbor-lobe "belt pinches" inside
 * the outer ring and giant empty countryside blobs along distant harbor or highway approaches.
 */
export function buildRealizedUrbanPad(
  ctx: CitySiteContext,
  streets: StreetNetworkResult,
  wallsWater: WallsAndWaterResult,
  landmarks: ReadonlyArray<CityLandmarkFeature>,
  buildings: ReadonlyArray<CityBuildingFootprint>,
): Pt[] | null {
  const [cx, cy] = ctx.center;
  const N = 48;
  const twoPi = Math.PI * 2;
  const rawR = new Float64Array(N);
  const bldgFloorR = new Float64Array(N);

  const recordSample = (x: number, y: number, padM: number, spreadNeighbors: boolean, isFloor: boolean): void => {
    const dx = x - cx;
    const dy = y - cy;
    const r = Math.hypot(dx, dy);
    if (r < 1) return;
    let a = Math.atan2(dy, dx);
    if (a < 0) a += twoPi;
    const f = (a / twoPi) * N;
    const k = Math.floor(f) % N;
    const target = r + padM;
    if (target > rawR[k]!) rawR[k] = target;
    if (isFloor) {
      const fl = r + 14;
      if (fl > bldgFloorR[k]!) bldgFloorR[k] = fl;
      // Also guard the nearest neighboring sector center so chord interpolation never clips a building
      const frac = f - Math.floor(f);
      const adj = frac < 0.5 ? (k + N - 1) % N : (k + 1) % N;
      if (fl > bldgFloorR[adj]!) bldgFloorR[adj] = fl;
    }
    if (spreadNeighbors) {
      const sideTarget = r + padM * 0.72;
      const prev = (k + N - 1) % N;
      const next = (k + 1) % N;
      if (sideTarget > rawR[prev]!) rawR[prev] = sideTarget;
      if (sideTarget > rawR[next]!) rawR[next] = sideTarget;
    }
  };

  // 1. All placed buildings (covers interior blocks AND buildings just outside the outer ring)
  const bldgRadii: number[] = [];
  for (let i = 0; i < buildings.length; i++) {
    const ring = buildings[i]!.ring;
    const vc = ring.length >>> 1;
    if (vc === 0) continue;
    let sx = 0;
    let sy = 0;
    for (let j = 0; j < ring.length; j += 2) {
      const vx = dequantizeCityMeters(ring[j]!);
      const vy = dequantizeCityMeters(ring[j + 1]!);
      sx += vx;
      sy += vy;
      recordSample(vx, vy, 26, true, true);
    }
    bldgRadii.push(Math.hypot(sx / vc - cx, sy / vc - cy));
  }

  bldgRadii.sort((a, b) => a - b);
  const p90BldgR =
    bldgRadii.length > 0 ? bldgRadii[Math.min(bldgRadii.length - 1, Math.floor(bldgRadii.length * 0.9))]! : 0;
  const maxBldgR = bldgRadii.length > 0 ? bldgRadii[bldgRadii.length - 1]! : 0;
  const coreArterialCap = Math.max(p90BldgR + 28, Math.min(ctx.baseRadiusM * 0.72, maxBldgR + 12));

  // 2. City walls (always part of the core urban perimeter)
  for (let i = 0; i < wallsWater.walls.length; i++) {
    const coords = wallsWater.walls[i]!.coords;
    for (let j = 0; j + 1 < coords.length; j += 2) {
      recordSample(dequantizeCityMeters(coords[j]!), dequantizeCityMeters(coords[j + 1]!), 20, true, true);
    }
  }

  // 3. Urban core streets (secondary, alley, canopy-walk, plus arterial/causeway strictly inside the
  //    urban core — excluding long external regional gate highways & distant harbor approach roads!)
  for (let i = 0; i < streets.rawLines.length; i++) {
    const line = streets.rawLines[i]!;
    if (line.tier === 'subterranean' || line.tier === 'rail-spur' || line.tier === 'bridge') continue;
    const isInteriorGrid =
      line.tier === 'secondary' || line.tier === 'alley' || line.tier === 'canopy-walk';
    for (let j = 0; j < line.pts.length; j++) {
      const pt = line.pts[j]!;
      const r = Math.hypot(pt[0] - cx, pt[1] - cy);
      if (isInteriorGrid || r <= coreArterialCap) {
        recordSample(pt[0], pt[1], 18, false, true);
      }
    }
  }

  // 4. In-town landmarks (skip distant isolated waterfront harbors far out in empty countryside)
  const landmarkCap = Math.max(maxBldgR + 36, coreArterialCap + 30);
  for (let i = 0; i < landmarks.length; i++) {
    const lm = landmarks[i]!;
    const dist = Math.hypot(lm.centroid[0] - cx, lm.centroid[1] - cy);
    if (dist > landmarkCap) continue;
    const [minX, minY, maxX, maxY] = lm.boundsMeters;
    recordSample(minX, minY, 22, true, true);
    recordSample(maxX, minY, 22, true, true);
    recordSample(maxX, maxY, 22, true, true);
    recordSample(minX, maxY, 22, true, true);
  }

  // Fill any empty angular sector by interpolating across neighboring populated sectors
  let populatedCount = 0;
  for (let k = 0; k < N; k++) {
    if (rawR[k]! > 0) populatedCount++;
  }
  if (populatedCount < 4) {
    return ensureClosedUniqueRing(insetPoly(ctx.dryEnvelope, 0.84, ctx.center), 40);
  }
  if (populatedCount < N) {
    const filled = new Float64Array(rawR);
    for (let k = 0; k < N; k++) {
      if (filled[k]! > 0) continue;
      let prevStep = 1;
      while (prevStep < N && rawR[(k - prevStep + N) % N]! <= 0) prevStep++;
      let nextStep = 1;
      while (nextStep < N && rawR[(k + nextStep) % N]! <= 0) nextStep++;
      const rPrev = rawR[(k - prevStep + N) % N]!;
      const rNext = rawR[(k + nextStep) % N]!;
      const t = prevStep / (prevStep + nextStep);
      filled[k] = rPrev * (1 - t) + rNext * t;
    }
    rawR.set(filled);
  }

  // 3 circular Gaussian smoothing passes while preserving the outward building/street floor
  let cur = new Float64Array(rawR);
  let nextArr = new Float64Array(N);
  for (let pass = 0; pass < 3; pass++) {
    for (let k = 0; k < N; k++) {
      const sm = cur[(k + N - 1) % N]! * 0.25 + cur[k]! * 0.5 + cur[(k + 1) % N]! * 0.25;
      nextArr[k] = Math.max(sm, bldgFloorR[k]!);
    }
    const tmp = cur;
    cur = nextArr;
    nextArr = tmp;
  }

  // Build final polygon vertices and clamp strictly onto dry land (never bleeding into ocean/lakes)
  const poly: Pt[] = new Array(N);
  for (let k = 0; k < N; k++) {
    const a = ((k + 0.5) / N) * twoPi;
    const ux = Math.cos(a);
    const uy = Math.sin(a);
    let r = cur[k]!;
    if (ctx.hasOceanOrLakeWater && ctx.isInOceanOrLake(cx + ux * r, cy + uy * r)) {
      let lo = 0;
      let hi = r;
      for (let step = 0; step < 10; step++) {
        const mid = (lo + hi) * 0.5;
        if (ctx.isInOceanOrLake(cx + ux * mid, cy + uy * mid)) hi = mid;
        else lo = mid;
      }
      r = Math.max(12, lo - 4);
    }
    poly[k] = [cx + ux * r, cy + uy * r];
  }

  return ensureClosedUniqueRing(poly, 40);
}

const SYLVAN_CANOPY_STYLE_INDEX = ARCHITECTURAL_STYLES.indexOf('sylvan-canopy');

const LIVING_FLORA_STYLE_INDEX = ARCHITECTURAL_STYLES.indexOf('living-flora');

/**
 * Anchors organic `canopy-zone` tree crowns directly underneath placed `canopy-deck` / `flora-pod`
 * buildings and sylvan/flora landmarks when no canopy crown already covers that cluster.
 * Ensures syncretic, foreign-quarter, and outer-ward arboreal architecture visibly sits within
 * lush canopy crowns instead of floating bare on a rectilinear street grid.
 */
export function appendArborealCanopyCrowns(
  ctx: CitySiteContext,
  groundAreas: CityGroundArea[],
  buildings: ReadonlyArray<CityBuildingFootprint>,
  landmarks: ReadonlyArray<CityLandmarkFeature>,
  rng: Prng,
): void {
  const existingCenters: Array<[number, number, number]> = [];
  let maxId = 1;
  for (let i = 0; i < groundAreas.length; i++) {
    const g = groundAreas[i]!;
    if (g.id > maxId) maxId = g.id;
    if (g.kind !== 'canopy-zone') continue;
    const ring = g.ring;
    const vc = ring.length >>> 1;
    if (vc < 3) continue;
    let sx = 0;
    let sy = 0;
    let maxR2 = 0;
    for (let j = 0; j < ring.length; j += 2) {
      sx += dequantizeCityMeters(ring[j]!);
      sy += dequantizeCityMeters(ring[j + 1]!);
    }
    const cx = sx / vc;
    const cy = sy / vc;
    for (let j = 0; j < ring.length; j += 2) {
      const dx = dequantizeCityMeters(ring[j]!) - cx;
      const dy = dequantizeCityMeters(ring[j + 1]!) - cy;
      if (dx * dx + dy * dy > maxR2) maxR2 = dx * dx + dy * dy;
    }
    existingCenters.push([cx, cy, Math.sqrt(maxR2)]);
  }

  const isCovered = (x: number, y: number, minGapM: number): boolean => {
    for (let i = 0; i < existingCenters.length; i++) {
      const e = existingCenters[i]!;
      const dx = x - e[0];
      const dy = y - e[1];
      const thresh = Math.max(minGapM, e[2] * 0.72);
      if (dx * dx + dy * dy <= thresh * thresh) return true;
    }
    return false;
  };

  let nextId = maxId + 1;

  for (let i = 0; i < landmarks.length; i++) {
    const lm = landmarks[i]!;
    const sIdx = lm.styleIndex ?? ctx.styleIndex;
    if (sIdx !== SYLVAN_CANOPY_STYLE_INDEX && sIdx !== LIVING_FLORA_STYLE_INDEX) continue;
    const [cx, cy] = lm.centroid;
    if (!ctx.isDry(cx, cy) || isCovered(cx, cy, 24)) continue;
    const [x0, y0, x1, y1] = lm.boundsMeters;
    const crownR = Math.max(24, Math.min(48, Math.hypot(x1 - x0, y1 - y0) * 0.58 + rng.range(4, 10)));
    groundAreas.push({
      id: nextId++,
      kind: 'canopy-zone',
      wardId: lm.wardId,
      ring: encodeMeterRing(regularPoly(12, crownR, rng.range(0, 1), cx, cy)),
      tone: 3,
      minZoom: 10,
      styleIndex: sIdx,
    });
    existingCenters.push([cx, cy, crownR]);
  }

  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i]!;
    if (b.kind !== 'canopy-deck' && b.kind !== 'flora-pod') continue;
    const vc = b.ring.length >>> 1;
    if (vc < 3) continue;
    let sx = 0;
    let sy = 0;
    for (let j = 0; j < b.ring.length; j += 2) {
      sx += dequantizeCityMeters(b.ring[j]!);
      sy += dequantizeCityMeters(b.ring[j + 1]!);
    }
    const cx = sx / vc;
    const cy = sy / vc;
    if (!ctx.isDry(cx, cy) || isCovered(cx, cy, 26)) continue;
    const crownR = rng.range(22, 36);
    const sIdx = b.styleIndex ?? (b.kind === 'flora-pod' ? LIVING_FLORA_STYLE_INDEX : SYLVAN_CANOPY_STYLE_INDEX);
    groundAreas.push({
      id: nextId++,
      kind: 'canopy-zone',
      wardId: b.wardId,
      ring: encodeMeterRing(regularPoly(12, crownR, rng.range(0, 1), cx, cy)),
      tone: 3,
      minZoom: 10,
      styleIndex: sIdx,
    });
    existingCenters.push([cx, cy, crownR]);
  }
}
