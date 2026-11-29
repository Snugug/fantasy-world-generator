import {
  dequantizeCityMeters,
  encodeMeterRing,
  type CityBuildingFootprint,
  type CityBuildingKind,
  type CityLandmarkFeature,
  type Prng,
  type SettlementScaleBand,
} from '@fantasy-maps/core';
import {
  CircleOccupancyGrid,
  SegmentClearanceGrid,
  ensureClosedUniqueRing,
  ensureWinding,
  polygonCentroid,
  ellipsePoly,
  insetPoly,
  lShapePoly,
  pointInPoly,
  rectPoly,
  regularPoly,
  ringBbox,
  teardropPoly,
  uShapePoly,
  type Pt,
} from './geom-helpers.js';
import type { CitySiteContext } from './site-context.js';
import { onStationFootprint } from './station-layout.js';
import type { CityStyleProfile } from './style-profiles.js';
import type { StreetNetworkResult } from './street-networks.js';
import type { WallsAndWaterResult } from './walls-and-water.js';
import type { WardPartitionResult } from './wards-and-blocks.js';

const TARGET_RANGE_BY_BAND: Readonly<Record<SettlementScaleBand, [number, number, number]>> = {
  village: [30, 80, 58],
  town: [120, 350, 310],
  city: [400, 900, 780],
  metropolis: [900, 1800, 1050],
};

interface WardEntryWithBbox {
  id: string;
  ring: Pt[];
  bbox: [number, number, number, number];
}

function findWardIdAt(x: number, y: number, wardEntries: ReadonlyArray<WardEntryWithBbox>): string {
  for (let i = 0; i < wardEntries.length; i++) {
    const entry = wardEntries[i]!;
    const [minX, minY, maxX, maxY] = entry.bbox;
    if (x < minX || x > maxX || y < minY || y > maxY) continue;
    if (pointInPoly(x, y, entry.ring)) return entry.id;
  }
  return wardEntries[0]?.id ?? 'ward-0';
}

function buildFootprintGeometry(
  profile: CityStyleProfile,
  cx: number,
  cy: number,
  w: number,
  d: number,
  angleRad: number,
  rng: Prng,
): { ring: Pt[]; hole?: Pt[]; kind: CityBuildingKind; heightClass: 1 | 2 | 3 } {
  const arch = profile.archetype;
  let kind: CityBuildingKind = profile.buildingKind;
  let heightClass: 1 | 2 | 3 = rng.next() < 0.18 ? 3 : rng.next() < 0.55 ? 2 : 1;

  if (arch === 'ger-tent') {
    const r = Math.max(4.5, Math.min(w, d) * 0.48);
    return { ring: regularPoly(10, r, angleRad, cx, cy), kind: 'tent', heightClass: 1 };
  }
  if (arch === 'turf-smial') {
    return { ring: ellipsePoly(w * 0.52, d * 0.48, 10, angleRad, cx, cy), kind: 'burrow', heightClass: 1 };
  }
  if (arch === 'canopy-deck') {
    const r = Math.max(5.5, Math.min(w, d) * 0.52);
    return { ring: regularPoly(8, r, angleRad, cx, cy), kind: 'canopy-deck', heightClass: 2 };
  }
  if (arch === 'hive-hex') {
    const r = Math.max(5.5, Math.min(w, d) * 0.52);
    const outer = regularPoly(6, r, angleRad, cx, cy);
    const hole = rng.next() < profile.courtyardProb ? insetPoly(outer, 0.42, [cx, cy]) : undefined;
    return { ring: outer, hole, kind: 'hive-cell', heightClass };
  }
  if (arch === 'flora-pod') {
    return { ring: teardropPoly(w * 1.1, d * 0.9, angleRad, cx, cy), kind: 'flora-pod', heightClass };
  }
  if (arch === 'clockwork-gear') {
    const roll = rng.next();
    if (roll < 0.28) {
      return { ring: regularPoly(8, Math.min(w, d) * 0.5, angleRad, cx, cy), kind: 'clockwork-module', heightClass: 2 };
    }
    return { ring: rectPoly(w, d, angleRad, cx, cy), kind: 'clockwork-module', heightClass };
  }
  if (arch === 'cyclopean-monolith') {
    const outer = rng.next() < 0.35 ? regularPoly(8, w * 0.52, angleRad, cx, cy) : rectPoly(w, d, angleRad, cx, cy);
    const hole = rng.next() < 0.3 ? insetPoly(outer, 0.4, [cx, cy]) : undefined;
    return { ring: outer, hole, kind: 'residential', heightClass: 3 };
  }
  if (arch === 'lotus-court') {
    const roll = rng.next();
    if (roll < 0.38) {
      const outer = regularPoly(8, Math.max(w, d) * 0.52, angleRad, cx, cy);
      const hole = rng.next() < 0.45 ? insetPoly(outer, 0.42, [cx, cy]) : undefined;
      return { ring: outer, hole, kind: 'dock', heightClass: 2 };
    }
    if (roll < 0.72) {
      return { ring: rectPoly(w * 1.15, d * 0.85, angleRad, cx, cy), kind: 'residential', heightClass };
    }
    return { ring: lShapePoly(w * 1.08, d * 1.02, 0.50, 0.50, angleRad, cx, cy), kind: 'dock', heightClass };
  }
  if (arch === 'terraced-roomblock') {
    if (rng.next() < 0.14) {
      return { ring: regularPoly(10, Math.min(w, d) * 0.44, angleRad, cx, cy), kind: 'shrine', heightClass: 1 };
    }
    const ring = rng.next() < 0.4 ? uShapePoly(w, d, 0.32, 0.36, angleRad, cx, cy) : lShapePoly(w, d, 0.55, 0.55, angleRad, cx, cy);
    return { ring, kind: 'residential', heightClass };
  }

  // Courtyard, burgage, longhouse, patio, compound styles
  const roll = rng.next();
  if (roll < profile.courtyardProb) {
    const outer = rectPoly(w, d, angleRad, cx, cy);
    const hole = insetPoly(outer, 0.42, [cx, cy]);
    return { ring: outer, hole, kind, heightClass };
  }
  if (arch === 'burgage-ribbon' && roll < 0.42) {
    return { ring: lShapePoly(w, d, 0.52, 0.52, angleRad, cx, cy), kind, heightClass };
  }
  if ((arch === 'siheyuan-ward' || arch === 'kancha-compound') && roll < 0.88) {
    return { ring: uShapePoly(w, d, 0.28, 0.32, angleRad, cx, cy), kind, heightClass };
  }
  if (rng.next() < 0.1) kind = 'commercial';
  else if (rng.next() < 0.08) kind = 'workshop';
  return { ring: rectPoly(w, d, angleRad, cx, cy), kind, heightClass };
}

function resolveWardBuildingKind(
  baseKind: CityBuildingKind,
  landUse: string | undefined,
  economy: CitySiteContext['settlement']['economy'],
  rng: Prng,
): CityBuildingKind {
  // Preserve distinctive fantasy / vernacular residential forms except in explicit craft/industrial/commercial wards
  if (
    baseKind !== 'residential' &&
    baseKind !== 'commercial' &&
    baseKind !== 'workshop'
  ) {
    return baseKind;
  }
  if (!landUse) return baseKind;
  const prod = economy.production ?? {};
  const sectors = economy.sectors ?? {};
  const hasOre = (prod.ore ?? 0) > 5 || (sectors.mining ?? 0) >= 0.08 || (sectors.metallurgy ?? 0) >= 0.08;
  const hasTimber = (prod.timber ?? 0) > 15 || (sectors.forestry ?? 0) >= 0.08;
  const hasLivestock = (prod.livestock ?? 0) > 5 || (prod.leatherwork ?? 0) > 1 || (sectors.livestock ?? 0) >= 0.08;
  const r = rng.next();

  if (landUse === 'artisanal') {
    // Genuine craft quarter: artisan workshops, forges, bakeries, brewhouses, kilns, and guild storefronts
    if (r < 0.34) return 'workshop';
    if (r < 0.44) return 'smithy';
    if (r < 0.51) return 'bakery';
    if (r < 0.57) return 'brewery';
    if (r < 0.63) return 'kiln';
    if (r < 0.74) return 'commercial';
    return 'residential';
  }
  if (landUse === 'industrial') {
    // Heavy outer industry & storage: warehouses, workshops, kilns, tanneries, forges/smelters, sawmills (economy-gated!)
    if (r < 0.24) return 'warehouse';
    if (r < 0.40) return 'workshop';
    if (r < 0.48) return 'kiln';
    if (r < 0.55 && hasLivestock) return 'tannery';
    if (r < 0.61 && hasOre) return 'smelter';
    if (r < 0.66 && hasTimber) return 'sawmill';
    if (r < 0.72) return 'smithy';
    return 'residential';
  }
  if (landUse === 'commercial') {
    if (r < 0.38) return 'commercial';
    if (r < 0.50) return 'warehouse';
    if (r < 0.57) return 'bakery';
    if (r < 0.63) return 'workshop';
    return 'residential';
  }
  if (landUse === 'maritime') {
    if (r < 0.30) return 'warehouse';
    if (r < 0.42) return 'commercial';
    if (r < 0.50) return 'workshop';
    return 'residential';
  }
  return baseKind;
}

export function generateCityBuildings(
  ctx: CitySiteContext,
  profile: CityStyleProfile,
  wardPart: WardPartitionResult,
  streets: StreetNetworkResult,
  wallsWater: WallsAndWaterResult,
  occupancy: CircleOccupancyGrid,
  rng: Prng,
  landmarks: ReadonlyArray<CityLandmarkFeature> = [],
): CityBuildingFootprint[] {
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
  let bldgId = 1;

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
    const activeWardStyle = wardStyleOverride ?? resolvePlotStyle(wardId, px, py, bldgId);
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
      id: bldgId++,
      wardId,
      kind: resolvedKind,
      ring: encodeMeterRing(cleanRing),
      holes: cleanHole ? [encodeMeterRing(cleanHole)] : undefined,
      roofTone: bldgId % 4,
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
  for (let li = 0; li < streets.rawLines.length; li++) {
    const line = streets.rawLines[li]!;
    if (line.tier === 'subterranean' || line.tier === 'bridge' || line.tier === 'rail-spur' || line.railCrossing) continue;
    const halfLineW = line.widthM * 0.5;
    for (let pi = 0; pi < line.pts.length - 1; pi++) {
      const a = line.pts[pi]!;
      const b = line.pts[pi + 1]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const segLen = Math.hypot(dx, dy);
      if (segLen < 16) continue;
      const mx = (a[0] + b[0]) * 0.5;
      const my = (a[1] + b[1]) * 0.5;
      streetSegs.push({
        ax: a[0],
        ay: a[1],
        ux: dx / segLen,
        uy: dy / segLen,
        segLen,
        segAng: Math.atan2(dy, dx),
        halfLineW,
        midDist: Math.hypot(mx - cx, my - cy),
      });
    }
  }
  streetSegs.sort((s1, s2) => s1.midDist - s2.midDist);

  // Two balanced passes so no single long highway eats the entire frontage budget
  const perSegCapPass1 = scaleBand === 'village' ? 4 : scaleBand === 'town' ? 6 : 10;
  for (let fp = 0; fp < 2 && buildings.length < frontageTarget; fp++) {
    const cap = fp === 0 ? perSegCapPass1 : 40;
    const radLimit = fp === 0 ? maxCoreFrontageR : baseRadiusM * 0.90;
    for (let si = 0; si < streetSegs.length && buildings.length < frontageTarget; si++) {
      const seg = streetSegs[si]!;
      if (seg.midDist > radLimit) break;
      const nx = -seg.uy;
      const ny = seg.ux;
      let dist = fp === 0 ? 10 : 18;
      let placedHere = 0;
      let sideToggle = si;
      const strideMult = fp === 0 && seg.segLen > 180 ? Math.max(1.0, seg.segLen / (cap * 26)) : 1.0;
      while (dist < seg.segLen - 8 && buildings.length < frontageTarget && placedHere < cap) {
        const baseX = seg.ax + seg.ux * dist;
        const baseY = seg.ay + seg.uy * dist;
        const distC = Math.hypot(baseX - cx, baseY - cy);
        if (distC > radLimit) {
          dist += 28 * strideMult;
          continue;
        }
        const coreSizeBoost = distC < baseRadiusM * 0.48 ? 1.12 : 0.94;
        const probeWardId = findWardIdAt(baseX, baseY, wardEntries);
        const probeStyle = resolvePlotStyle(probeWardId, baseX, baseY, bldgId);
        const wardSetback = probeStyle.profile.archetype === 'canopy-deck' ? 4.5 : setback;
        const w = Math.min(
          maxClampedW,
          rng.range(probeStyle.profile.bldgMinW, probeStyle.profile.bldgMaxW) *
            bandSizeMult *
            coreSizeBoost,
        );
        const d = Math.min(
          maxClampedD,
          rng.range(probeStyle.profile.bldgMinD, probeStyle.profile.bldgMaxD) *
            bandSizeMult *
            coreSizeBoost,
        );
        const side = sideToggle % 2 === 0 ? 1 : -1;
        sideToggle++;
        for (const sgn of [side, -side]) {
          if (buildings.length >= frontageTarget || placedHere >= cap) break;
          const off = seg.halfLineW + d * 0.5 + wardSetback + rng.range(0, 2.2);
          const px = baseX + nx * off * sgn;
          const py = baseY + ny * off * sgn;
          const finalWardId = findWardIdAt(px, py, wardEntries);
          const finalStyle = resolvePlotStyle(finalWardId, px, py, bldgId);
          if (
            tryPlaceBuilding(
              px,
              py,
              w,
              d,
              seg.segAng + rng.range(-0.14, 0.14) * finalStyle.profile.jitter,
              frontageGap,
              0.55,
              finalStyle,
              finalWardId,
            )
          ) {
            placedHere++;
          }
        }
        dist += (w * frontageStepMult + rng.range(2, 6)) * strideMult;
      }
    }
  }

  // Phase B & C: Dense interior block infill focused in the urban core (0.08..0.72R) tapering naturally to the margins
  const goldenAngle = 2.399963229728653; // ~137.508 deg
  const avgFootprint = (profile.bldgMinW + profile.bldgMaxW + profile.bldgMinD + profile.bldgMaxD) * 0.25 * bandSizeMult;
  const maxAttempts = Math.min(1800, Math.max((idealTarget - buildings.length) * 3, 280));
  const envelopeR = Math.max(baseRadiusM * 0.86, avgFootprint * 5);
  const coreSpan = Math.min(envelopeR * 0.88, Math.max(220, baseRadiusM * 0.72));

  for (let pass = 0; pass < 2 && buildings.length < idealTarget; pass++) {
    if (pass === 1 && buildings.length >= minTarget) break;
    const spacingMult = pass === 0 ? 1.0 : 0.72;
    const gap = (scaleBand === 'village' ? 3.2 : scaleBand === 'town' ? 2.0 : 1.3) * spacingMult;
    const passAttempts = pass === 0 ? maxAttempts : Math.min(3600, maxTarget * 3);

    for (let k = 0; k < passAttempts && buildings.length < maxTarget; k++) {
      if (pass === 0 && buildings.length >= idealTarget) break;
      if (pass === 1 && buildings.length >= minTarget + 25) break;

      const inInnerCore = pass === 0 && k < passAttempts * 0.78;
      const activeR = inInnerCore ? coreSpan : envelopeR;

      let px: number;
      let py: number;
      let angleRad: number;

      if (isRadialPattern || pass === 1 || k % 3 === 0) {
        const minR = Math.min(activeR * 0.18, Math.max(24, baseRadiusM * 0.08));
        const rawT = (k + 0.5) / passAttempts;
        const frac = inInnerCore ? Math.pow(rawT, 0.66) : Math.sqrt(rawT);
        const r = minR + frac * (activeR - minR);
        const theta = k * goldenAngle + rng.range(-0.18, 0.18) * profile.jitter;
        px = cx + Math.cos(theta) * r;
        py = cy + Math.sin(theta) * r;
        angleRad =
          profile.archetype === 'flora-pod' || profile.archetype === 'clockwork-gear'
            ? theta
            : primaryAxisRad + rng.range(-0.35, 0.35) * profile.jitter;
      } else {
        const step = Math.max(12, avgFootprint * (1.12 * spacingMult));
        const gridHalf = Math.max(2, Math.floor(activeR / step));
        const gx = rng.int(-gridHalf, gridHalf);
        const gy = rng.int(-gridHalf, gridHalf);
        const baseAng =
          profile.archetype === 'terraced-roomblock' || profile.archetype === 'turf-smial'
            ? contourAngleRad
            : primaryAxisRad;
        const jx = rng.range(-step * 0.22, step * 0.22) * profile.jitter;
        const jy = rng.range(-step * 0.22, step * 0.22) * profile.jitter;
        const lx = gx * step + jx;
        const ly = gy * step + jy;
        const cosA = Math.cos(baseAng);
        const sinA = Math.sin(baseAng);
        px = cx + lx * cosA - ly * sinA;
        py = cy + lx * sinA + ly * cosA;
        angleRad = baseAng + (rng.next() < 0.5 ? 0 : Math.PI * 0.5) + rng.range(-0.2, 0.2) * profile.jitter;
      }

      const sizeMult = (pass === 0 ? (inInnerCore ? 1.04 : 0.88) : 0.78) * bandSizeMult;
      const candWardId = findWardIdAt(px, py, wardEntries);
      const candStyle = resolvePlotStyle(candWardId, px, py, bldgId);
      const w = Math.min(
        maxClampedW,
        rng.range(candStyle.profile.bldgMinW, candStyle.profile.bldgMaxW) * sizeMult,
      );
      const d = Math.min(
        maxClampedD,
        rng.range(candStyle.profile.bldgMinD, candStyle.profile.bldgMaxD) * sizeMult,
      );
      tryPlaceBuilding(
        px,
        py,
        w,
        d,
        angleRad,
        gap,
        pass === 0 ? 0.62 : 0.42,
        candStyle,
        candWardId,
      );
    }
  }

  // The goods shed straddles its siding (station-layout.ts), so it is placed here, not by the
  // clearance rules above.
  const shed = ctx.station?.goodsShed;
  if (shed) {
    const ring = ensureClosedUniqueRing(ensureWinding(shed, true), 4);
    if (ring) {
      const c = polygonCentroid(ring);
      buildings.push({
        id: bldgId++,
        wardId: findWardIdAt(c[0], c[1], wardEntries),
        kind: 'warehouse',
        ring: encodeMeterRing(ring),
        roofTone: 2,
        heightClass: 2,
        minZoom: 10,
        styleIndex: ctx.styleIndex,
      });
    }
  }

  return buildings;
}
