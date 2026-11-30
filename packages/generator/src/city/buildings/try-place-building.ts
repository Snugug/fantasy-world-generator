import { pointInPoly, type Pt, ringBbox, SegmentClearanceGrid } from '../geom-helpers.js';
import { onStationFootprint } from '../station-layout.js';
import type { CityStyleProfile } from '../style-profiles.js';
import {
  buildFootprintGeometry,
  findWardIdAt,
  resolveWardBuildingKind,
  TARGET_RANGE_BY_BAND,
  type WardEntryWithBbox,
} from './build-footprint-geometry.js';
import type { GenerateCityBuildingsArgs } from './generate-city-buildings-args.js';
import { type CityBuildingFootprint, type CityBuildingKind, dequantizeCityMeters, encodeMeterRing } from '@fantasy-maps/core';

/**
 * Part of `generateCityBuildings`: `style`, `scaleBand`, `center`, `baseRadiusM`, `primaryAxisRad`, `contourAngleRad` and what goes with them.
 */
export function cityBuildingsTryPlaceBuilding(args: GenerateCityBuildingsArgs) {
  const { ctx, landmarks, occupancy, profile, rng, streets, wallsWater, wardPart } = args;
  const { style, scaleBand, center, baseRadiusM, primaryAxisRad, contourAngleRad } = ctx;
  const [minTarget, maxTarget, idealTarget] = TARGET_RANGE_BY_BAND[scaleBand];
  const [cx, cy] = center;
  // Build fast O(1) street, wall, and eminent-domain rail corridor clearance grid
  // (skip subterranean corridors so surface buildings can sit above them!)
  const clearanceGrid = new SegmentClearanceGrid(96);
  for (const line of streets.rawLines) {
    if (line.tier === 'subterranean') continue;
    // Station tracks are cleared through the station footprint below.
    if (line.tier === 'rail-spur') continue;
    const clearR = Math.max(4.5, line.widthM * 0.6);
    for (let i = 0; i < line.pts.length - 1; i++) {
      const a = line.pts[i]!;
      const b = line.pts[i + 1]!;
      clearanceGrid.insertSegment(a[0], a[1], b[0], b[1], clearR);
    }
  }
  // Eminent-domain railway right-of-way clearance (strictly outside trackside vegetated embankments)
  if (ctx.deflectedRailCorridors.length > 0) {
    const railClearR = 24;
    const cityBound = baseRadiusM * 1.1;
    for (const corrPts of ctx.deflectedRailCorridors) {
      for (let i = 0; i < corrPts.length - 1; i++) {
        const a = corrPts[i]!;
        const b = corrPts[i + 1]!;
        if (
          (a[0] < -cityBound && b[0] < -cityBound) ||
          (a[0] > cityBound && b[0] > cityBound) ||
          (a[1] < -cityBound && b[1] < -cityBound) ||
          (a[1] > cityBound && b[1] > cityBound)
        ) {
          continue;
        }
        clearanceGrid.insertSegment(a[0], a[1], b[0], b[1], railClearR);
      }
    }
  }
  for (const w of wallsWater.walls) {
    const n = w.coords.length >>> 1;
    const clearR = Math.max(5, w.thicknessMeters * 0.75);
    for (let i = 0; i < n - 1; i++) {
      const ax = dequantizeCityMeters(w.coords[i * 2]!);
      const ay = dequantizeCityMeters(w.coords[i * 2 + 1]!);
      const bx = dequantizeCityMeters(w.coords[(i + 1) * 2]!);
      const by = dequantizeCityMeters(w.coords[(i + 1) * 2 + 1]!);
      clearanceGrid.insertSegment(ax, ay, bx, by, clearR);
    }
  }
  const waterAreaEntries = wallsWater.waterAreaRings.map((w) => ({
    ring: w.ring,
    hole: w.hole,
    bbox: ringBbox(w.ring),
  }));
  const isBlockedWaterArea = (x: number, y: number): boolean => {
    for (let i = 0; i < waterAreaEntries.length; i++) {
      const e = waterAreaEntries[i]!;
      if (x < e.bbox[0] || x > e.bbox[2] || y < e.bbox[1] || y > e.bbox[3]) continue;
      if (pointInPoly(x, y, e.ring) && !(e.hole && pointInPoly(x, y, e.hole))) return true;
    }
    return false;
  };
  const checkOceanLake = !ctx.allDry;
  const wardEntries: WardEntryWithBbox[] = Array.from(wardPart.wardRingsById.entries()).map(
    ([id, ring]) => ({ id, ring, bbox: ringBbox(ring) }),
  );
  const wardById = new Map<string, { ward: (typeof ctx.settlement.wards)[number]; index: number }>();
  for (let wi = 0; wi < ctx.settlement.wards.length; wi++) {
    const w = ctx.settlement.wards[wi]!;
    wardById.set(w.id, { ward: w, index: wi });
  }
  const resolvePlotStyle = (wardId: string, px: number, py: number, seq: number): { profile: CityStyleProfile; styleIndex: number } => {
    const entry = wardById.get(wardId);
    const resolved = ctx.palimpsest.buildingStyle(entry?.ward, entry?.index ?? 0, px, py, seq);
    return { profile: resolved.profile, styleIndex: resolved.styleIndex };
  };
  const buildings: CityBuildingFootprint[] = [];
  const bldgId = { now: 1 };
  const isRadialPattern =
    profile.archetype === 'ger-tent' ||
    profile.archetype === 'flora-pod' ||
    profile.archetype === 'clockwork-gear' ||
    profile.archetype === 'lotus-court' ||
    profile.archetype === 'canopy-deck';
  const bandSizeMult =
    scaleBand === 'metropolis' ? 1.48 : scaleBand === 'city' ? 1.50 : scaleBand === 'town' ? 1.40 : 1.18;
  const maxProfileW = Math.max(profile.bldgMaxW, ctx.palimpsest.substrateProfile?.bldgMaxW ?? 0);
  const maxProfileD = Math.max(profile.bldgMaxD, ctx.palimpsest.substrateProfile?.bldgMaxD ?? 0);
  const maxClampedW = Math.max(maxProfileW * bandSizeMult * 1.35, 36);
  const maxClampedD = Math.max(maxProfileD * bandSizeMult * 1.35, 36);
  // Pre-collect functional hub centroids so support buildings naturally cluster around them:
  // warehouses & dockhouses by harbors/rail stations/markets, granaries & bakeries by mills,
  // and workshops/warehouses around craft & industrial landmarks!
  const freightHubs: Pt[] = [];
  const grainHubs: Pt[] = [];
  const craftHubs: Pt[] = [];
  for (const lm of landmarks) {
    if (lm.kind === 'harbor' || lm.kind === 'naval-yard' || lm.kind === 'rail-station' || lm.kind === 'market') {
      freightHubs.push(lm.centroid);
    }
    if (lm.kind === 'mill' || lm.kind === 'granary') {
      grainHubs.push(lm.centroid);
    }
    if (
      lm.kind === 'smithy' ||
      lm.kind === 'kiln' ||
      lm.kind === 'tannery' ||
      lm.kind === 'brewery' ||
      lm.kind === 'distillery' ||
      lm.kind === 'carpenter' ||
      lm.kind === 'tailor' ||
      lm.kind === 'glassworks' ||
      lm.kind === 'stonemason' ||
      lm.kind === 'paper-mill' ||
      lm.kind === 'manufactory'
    ) {
      craftHubs.push(lm.centroid);
    }
  }
  const nearAnyPt = (x: number, y: number, pts: readonly Pt[], radiusM: number): boolean => {
    const r2 = radiusM * radiusM;
    for (let i = 0; i < pts.length; i++) {
      const dx = x - pts[i]![0];
      const dy = y - pts[i]![1];
      if (dx * dx + dy * dy <= r2) return true;
    }
    return false;
  };
  const resolveSupportBuildingKind = (
    px: number,
    py: number,
    baseKind: CityBuildingKind,
    landUse: string | undefined,
  ): CityBuildingKind => {
    if (
      baseKind === 'residential' ||
      baseKind === 'commercial' ||
      baseKind === 'workshop'
    ) {
      if (grainHubs.length > 0 && nearAnyPt(px, py, grainHubs, 95)) {
        const gr = rng.next();
        if (gr < 0.36) return 'granary';
        if (gr < 0.58) return 'warehouse';
        if (gr < 0.72) return 'bakery';
      }
      if (freightHubs.length > 0 && nearAnyPt(px, py, freightHubs, 110)) {
        const fr = rng.next();
        if (fr < 0.44) return 'warehouse';
        if (fr < 0.56 && landUse === 'maritime') return 'dock';
        if (fr < 0.68) return 'commercial';
      }
      if (craftHubs.length > 0 && nearAnyPt(px, py, craftHubs, 82)) {
        const cr = rng.next();
        if (cr < 0.36) return 'workshop';
        if (cr < 0.54) return 'warehouse';
      }
    }
    return resolveWardBuildingKind(baseKind, landUse, ctx.settlement.economy, rng);
  };
  const tryPlaceBuilding = (
    px: number,
    py: number,
    w: number,
    d: number,
    angleRad: number,
    gap: number,
    streetScale: number,
    wardStyleOverride?: { profile: CityStyleProfile; styleIndex: number },
    resolvedWardId?: string,
  ): boolean => {
    if (!ctx.isInsideEnvelope(px, py)) return false;
    const footprintRadius = Math.hypot(w, d) * 0.46;
    const riverPad = footprintRadius * 1.18 + 1;
    if (ctx.localRiverRuns.length > 0 && ctx.isInRiver(px, py, riverPad)) return false;
    if (checkOceanLake && ctx.hasOceanOrLakeWater && ctx.isInOceanOrLake(px, py)) return false;
    let nearWaterArea = false;
    for (let wi = 0; wi < waterAreaEntries.length; wi++) {
      const e = waterAreaEntries[wi]!;
      if (
        px >= e.bbox[0] - riverPad &&
        px <= e.bbox[2] + riverPad &&
        py >= e.bbox[1] - riverPad &&
        py <= e.bbox[3] + riverPad
      ) {
        nearWaterArea = true;
        if (pointInPoly(px, py, e.ring) && !(e.hole && pointInPoly(px, py, e.hole))) return false;
      }
    }

    if (occupancy.overlaps(px, py, footprintRadius, gap)) return false;
    if (clearanceGrid.overlaps(px, py, footprintRadius * streetScale, 0)) return false;

    const wardId = resolvedWardId ?? findWardIdAt(px, py, wardEntries);
    const wardInfo = wardById.get(wardId)?.ward;
    const activeWardStyle = wardStyleOverride ?? resolvePlotStyle(wardId, px, py, bldgId.now);
    const geom = buildFootprintGeometry(activeWardStyle.profile, px, py, w, d, angleRad, rng);
    const resolvedKind = resolveSupportBuildingKind(px, py, geom.kind, wardInfo?.landUse);
    const cleanRing = geom.ring;
    if (cleanRing.length < 3) return false;
    // Nothing of the building on the station (its outline, not just its centre circle).
    if (ctx.station && onStationFootprint(ctx.station, px, py, footprintRadius * 2 + 4)) {
      for (let vi = 0; vi < cleanRing.length; vi++) {
        const a = cleanRing[vi]!;
        const b = cleanRing[(vi + 1) % cleanRing.length]!;
        for (const t of [0, 0.25, 0.5, 0.75]) {
          if (onStationFootprint(ctx.station, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, 3)) return false;
        }
      }
    }

    if ((checkOceanLake && ctx.hasOceanOrLakeWater) || nearWaterArea) {
      for (let vi = 0; vi < cleanRing.length; vi++) {
        const vx = cleanRing[vi]![0];
        const vy = cleanRing[vi]![1];
        if (
          (checkOceanLake && ctx.hasOceanOrLakeWater && ctx.isInOceanOrLake(vx, vy)) ||
          (nearWaterArea && isBlockedWaterArea(vx, vy))
        ) {
          return false;
        }
      }
    }

    const cleanHole = geom.hole && geom.hole.length >= 3 ? geom.hole : null;
    if (cleanHole) cleanHole.reverse();

    occupancy.insert(px, py, footprintRadius);
    buildings.push({
      id: bldgId.now++,
      wardId,
      kind: resolvedKind,
      ring: encodeMeterRing(cleanRing),
      holes: cleanHole ? [encodeMeterRing(cleanHole)] : undefined,
      roofTone: bldgId.now % 4,
      heightClass: geom.heightClass,
      minZoom: 10,
      styleIndex: activeWardStyle.styleIndex,
    });
    return true;
  };
  // Phase A: Core-first street-fronted buildings balanced evenly across ALL inner streets & rings (~56% of target)
  const frontageTarget = Math.min(maxTarget, Math.floor(idealTarget * 0.56));
  const frontageGap = scaleBand === 'village' ? 3.2 : scaleBand === 'town' ? 2.0 : 1.3;
  const frontageStepMult = 1.14 * (scaleBand === 'village' ? 1.35 : 1.02);
  const setback = profile.archetype === 'canopy-deck' ? 4.5 : 3.0;
  const maxCoreFrontageR = baseRadiusM * 0.78;
  const streetSegs: Array<{
    ax: number;
    ay: number;
    ux: number;
    uy: number;
    segLen: number;
    segAng: number;
    halfLineW: number;
    midDist: number;
  }> = [];
  return {
    bandSizeMult, baseRadiusM, bldgId, buildings, contourAngleRad, cx, cy, frontageGap, frontageStepMult, frontageTarget, idealTarget,
    isRadialPattern, maxClampedD, maxClampedW, maxCoreFrontageR, maxTarget, minTarget, primaryAxisRad, resolvePlotStyle, scaleBand,
    setback, streetSegs, tryPlaceBuilding, wardEntries,
  };
}

export type CityBuildingsTryPlaceBuilding = ReturnType<typeof cityBuildingsTryPlaceBuilding>;
