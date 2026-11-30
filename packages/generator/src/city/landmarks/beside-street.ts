import { pointInPoly, type Pt } from '../geom-helpers.js';
import type { PlaceCityLandmarksPartsBaseRadiusM } from './base-radius-m.js';
import type { PlaceCityLandmarksPartsArgs } from './place-city-landmarks-parts-args.js';
import { LANDMARK_STREET_MARGIN_M, scaleSizeMeters } from './street-segment-index.js';
import type { InstitutionScale } from '@fantasy-maps/core';

/**
 * Part of `placeCityLandmarksParts`: the block at `isCore`, `isOuter`, `minR`, `maxR`, `preferredHubPoints`, `avoidOceanAir` and what goes with them.
 */
export function placeCityLandmarksPartsBesideStreet(given: PlaceCityLandmarksPartsArgs, baseRadiusMPart: PlaceCityLandmarksPartsBaseRadiusM) {
  const { i } = given;
  const {
    CORE_KINDS, OUTER_KINDS, angle, baseRadiusM, center, clearOfStreets, ctx, distToFreshwaterRiverBank, isBlockedSpot,
    isNearOceanHarbor, item, itemWard, landmarks, lmSpec, lmStyle, mainStreetAnchors, occupancy, pos, primaryAxisRad, radius, reachOf,
    rng, streetAnchors, wardCenter, wardPart, wardRing,
  } = baseRadiusMPart;
  const isCore = CORE_KINDS.has(item.kind);
  const isOuter = OUTER_KINDS.has(item.kind);
  const minR = isCore
    ? wardPart.plazaRadiusM + radius + 10
    : isOuter
      ? Math.max(wardPart.plazaRadiusM + 40, baseRadiusM * 0.34)
      : Math.max(wardPart.plazaRadiusM + 20, baseRadiusM * 0.22);
  const maxR = isCore
    ? Math.max(minR + 80, baseRadiusM * 0.42)
    : isOuter
      ? Math.max(minR + 80, baseRadiusM * 0.65)
      : Math.max(minR + 80, baseRadiusM * 0.56);
  // Functional support landmarks prefer street anchors tightly clustered near their parent hub:
  // - Warehouses & customs-houses -> harbor, rail station, or market
  // - Granaries -> mill first (dry inland grain chain), else market (never damp ocean harbor)
  // - Bakeries -> granary first, else market (forming a dry inland Mill -> Granary -> Bakery cluster)
  // - General stores & jewelers -> market
  const preferredHubPoints: Pt[] = [];
  if (item.kind === 'warehouse' || item.kind === 'customs-house') {
    for (const lm of landmarks) {
      if (lm.kind === 'harbor' || lm.kind === 'rail-station' || lm.kind === 'market') {
        preferredHubPoints.push(lm.centroid);
      }
    }
  } else if (item.kind === 'granary') {
    for (const lm of landmarks) {
      if (lm.kind === 'mill') preferredHubPoints.push(lm.centroid);
    }
    if (preferredHubPoints.length === 0) {
      for (const lm of landmarks) {
        if (lm.kind === 'market') preferredHubPoints.push(lm.centroid);
      }
    }
  } else if (item.kind === 'bakery') {
    for (const lm of landmarks) {
      if (lm.kind === 'granary') preferredHubPoints.push(lm.centroid);
    }
    if (preferredHubPoints.length === 0) {
      for (const lm of landmarks) {
        if (lm.kind === 'market' || lm.kind === 'mill') preferredHubPoints.push(lm.centroid);
      }
    }
  } else if (item.kind === 'general-store' || item.kind === 'jeweler') {
    for (const lm of landmarks) {
      if (lm.kind === 'market') preferredHubPoints.push(lm.centroid);
    }
  }
  // Dry grain- and paper-handling landmarks stay inland away from damp ocean salt air.
  const avoidOceanAir =
    item.kind === 'mill' ||
    item.kind === 'paper-mill' ||
    item.kind === 'granary' ||
    item.kind === 'bakery';
  const preferRiverBank =
    (item.kind === 'mill' || item.kind === 'paper-mill') && ctx.localRiverRuns.length > 0;
  // First try freshwater riverbanks (for watermills), then street segments closest to a parent
  // functional hub, then inside the institution's assigned ward (so Artisans Quarter, Temple Precinct,
  // Collegiate Precinct, and Trades & Market Ward contain their own landmarks), then city-wide streets.
  const preferAssignedWard =
    wardRing.length >= 3 &&
    (itemWard?.landUse === 'artisanal' ||
      itemWard?.landUse === 'industrial' ||
      itemWard?.landUse === 'academic' ||
      itemWard?.landUse === 'sacred' ||
      itemWard?.landUse === 'commercial' ||
      itemWard?.landUse === 'maritime');
  const minDistToHub = (x: number, y: number): number => {
    let best = Infinity;
    for (const hp of preferredHubPoints) {
      const d = Math.hypot(x - hp[0], y - hp[1]);
      if (d < best) best = d;
    }
    return best;
  };
  const besideStreet = (scale: InstitutionScale): { pos: Pt; angle: number } | null => {
    const rad = scaleSizeMeters(scale, lmSpec.tileAnchor.footprintScaleMultiplier) * 0.72;
    const pools =
      (item.scale === 'monumental' || item.scale === 'major') && mainStreetAnchors.length > 0
        ? [mainStreetAnchors, streetAnchors]
        : [streetAnchors];
    const passes: Array<'river' | 'hub' | 'ward' | 'any-dry' | 'any'> = [];
    if (preferRiverBank) passes.push('river');
    if (preferredHubPoints.length > 0) passes.push('hub');
    if (preferAssignedWard) passes.push('ward');
    if (avoidOceanAir) passes.push('any-dry');
    passes.push('any');
    for (const mode of passes) {
      const enforceOceanMargin = avoidOceanAir && mode !== 'any';
      for (const pool of pools) {
        let candidates = pool;
        if (mode === 'river') {
          candidates = pool
            .filter((a) => distToFreshwaterRiverBank(a.pos[0], a.pos[1]) <= 145)
            .sort(
              (a, b) =>
                distToFreshwaterRiverBank(a.pos[0], a.pos[1]) -
                distToFreshwaterRiverBank(b.pos[0], b.pos[1]),
            );
        } else if (mode === 'hub') {
          candidates = pool
            .filter((a) => minDistToHub(a.pos[0], a.pos[1]) <= 210)
            .sort(
              (a, b) =>
                minDistToHub(a.pos[0], a.pos[1]) - minDistToHub(b.pos[0], b.pos[1]),
            );
        }
        let checkedAnchors = 0;
        const scanLimit = mode === 'any' || mode === 'any-dry' ? 36 : candidates.length;
        const tryBothSides = mode === 'river' || mode === 'hub';
        for (let sa = 0; sa < candidates.length && checkedAnchors < scanLimit; sa++) {
          const cand =
            mode === 'river' || mode === 'hub'
              ? candidates[sa]!
              : candidates[(sa + i * 3) % candidates.length]!;
          if (
            (mode === 'any' || mode === 'any-dry') &&
            (cand.distFromCenter < minR || cand.distFromCenter > maxR)
          )
            continue;
          if (mode === 'ward' && !pointInPoly(cand.pos[0], cand.pos[1], wardRing)) continue;
          checkedAnchors++;
          const firstSide = sa % 2 === 0 ? 1 : -1;
          const sides = tryBothSides ? [firstSide, -firstSide] : [firstSide];
          const off = Math.max(rad + 10, reachOf(item.kind, scale, lmStyle, lmSpec) + cand.halfW + LANDMARK_STREET_MARGIN_M + 0.5);
          for (const side of sides) {
            const cx = cand.pos[0] - Math.sin(cand.angleRad) * off * side;
            const cy = cand.pos[1] + Math.cos(cand.angleRad) * off * side;
            if (mode === 'ward' && !pointInPoly(cx, cy, wardRing)) continue;
            if (enforceOceanMargin && isNearOceanHarbor(cx, cy, 190)) continue;
            if (!clearOfStreets(item.kind, scale, cx, cy, cand.angleRad, lmStyle, lmSpec)) continue;
            if (ctx.isInWater(cx, cy, rad * 0.45)) continue;
            if (!ctx.isInsideEnvelope(cx, cy)) continue;
            if (occupancy.overlaps(cx, cy, rad, 6)) continue;
            if (isBlockedSpot(cx, cy, rad)) continue;
            return { pos: [cx, cy], angle: cand.angleRad };
          }
        }
      }
    }
    return null;
  };
  const first = besideStreet(item.scale);
  if (first) {
    pos.now = first.pos;
    angle.now = first.angle;
  }
  if (!pos.now) {
    const anchor: Pt = isCore ? center : wardCenter;
    for (let attempt = 0; attempt < 28; attempt++) {
      const a = primaryAxisRad + ((attempt + i * 5) / 28) * Math.PI * 2 + rng.range(-0.12, 0.12);
      const r = minR * (isCore ? 1.0 : 0.45) + (attempt / 28) * (maxR - minR) * 0.75;
      const cx = anchor[0] + Math.cos(a) * r;
      const cy = anchor[1] + Math.sin(a) * r;
      if (!clearOfStreets(item.kind, item.scale, cx, cy, angle.now, lmStyle, lmSpec)) continue;
      if (ctx.isInWater(cx, cy, radius * 0.45)) continue;
      if (!ctx.isInsideEnvelope(cx, cy)) continue;
      if (attempt < 14 && !pointInPoly(cx, cy, wardRing)) continue;
      if (occupancy.overlaps(cx, cy, radius, 6)) continue;
      if (isBlockedSpot(cx, cy, radius)) continue;
      pos.now = [cx, cy];
      break;
    }
  }
  // A landmark too large for the blocks there is built a size smaller (a Victorian institution
  // fitted the block it was given) before it is sent further out.
  const SMALLER: Record<InstitutionScale, InstitutionScale | null> = { monumental: 'major', major: 'standard', standard: 'minor', minor: null };
  for (let sc = SMALLER[item.scale]; !pos.now && sc; sc = SMALLER[sc]) {
    const got = besideStreet(sc);
    if (got) {
      pos.now = got.pos;
      angle.now = got.angle;
      item.scale = sc;
    }
  }
  if (!pos.now) {
    for (let attempt = 0; attempt < 20; attempt++) {
      const a = rng.range(0, Math.PI * 2);
      const r = rng.range(wardPart.plazaRadiusM + 18, baseRadiusM * 0.58);
      const cx = center[0] + Math.cos(a) * r;
      const cy = center[1] + Math.sin(a) * r;
      if (!clearOfStreets(item.kind, item.scale, cx, cy, angle.now, lmStyle, lmSpec)) continue;
      if (ctx.isInWater(cx, cy, radius * 0.4)) continue;
      if (occupancy.overlaps(cx, cy, radius * 0.75, 2)) continue;
      if (isBlockedSpot(cx, cy, radius * 0.8)) continue;
      pos.now = [cx, cy];
      break;
    }
  }
  if (!pos.now) {
    // Last: rings out from the town's centre to its edge, any dry spot clear of the rail and of
    // every street (a landmark never stands on a street).
    const ringStep = Math.max(12, radius);
    search: for (let r = ringStep; r <= baseRadiusM; r += ringStep) {
      const n = Math.max(8, Math.ceil((2 * Math.PI * r) / ringStep));
      for (let k = 0; k < n; k++) {
        const a = primaryAxisRad + (k / n) * Math.PI * 2;
        const cx = center[0] + Math.cos(a) * r;
        const cy = center[1] + Math.sin(a) * r;
        if (!clearOfStreets(item.kind, item.scale, cx, cy, angle.now, lmStyle, lmSpec)) continue;
        if (ctx.isInWater(cx, cy, radius * 0.45)) continue;
        if (!ctx.isInsideEnvelope(cx, cy)) continue;
        if (isBlockedSpot(cx, cy, radius * 0.6)) continue;
        pos.now = [cx, cy];
        break search;
      }
    }
  }
  // Nowhere in the town clear of its streets: the landmark is not drawn.
  if (!pos.now) return 'return' as const;
  return undefined;
}
