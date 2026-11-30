import { getArchitecturalStyleSpec } from '../../architectural-styles.js';
import { groundElevationAt } from '../../terrain-ground.js';
import { distPointToSegmentSq, ensureClosedUniqueRing, type Pt, ringBbox } from '../geom-helpers.js';
import { resolveCityPalimpsest } from '../palimpsest.js';
import type { BuildCitySiteContextArgs } from './build-city-site-context-args.js';
import {
  buildRingBands,
  clipCoordsToLocalRuns,
  clipWorldRingToLocalBox,
  computeRiverHalfWidthM,
  pointInBandedRing,
  pointInRingWithBbox,
  type RingBands,
} from './clip-world-ring-to-local-box.js';
import { bboxOverlapsRange, getWorldWaterIndex, type LocalRiverRun, type MeterRingWithBbox } from './get-world-water-index.js';
import {
  ARCHITECTURAL_STYLES,
  type ArchitecturalStyle,
  type Biome,
  BIOMES,
  degToRad,
  localMetersToLonLat,
  lonLatToLocalMeters,
  radToDeg,
  resolveSettlementScaleBand,
} from '@fantasy-maps/core';

/** Part of `buildCitySiteContext`: `meta`, `cells`, `radiusM`, `culture`, `style`, `styleIndex` and what goes with them. */
export function citySiteContextIsInRiver(args: BuildCitySiteContextArgs) {
  const { settlement, state } = args;
  const { meta, cells } = state;
  const radiusM = meta.planetRadiusMeters;
  const culture = state.cultures.find((c) => c.id === settlement.cultureId);
  const style: ArchitecturalStyle =
    settlement.architecture?.primaryStyle ?? culture?.architecturalStyle ?? 'medieval-european';
  const styleIndex = Math.max(0, ARCHITECTURAL_STYLES.indexOf(style));
  const styleSpec = getArchitecturalStyleSpec(style);
  const palimpsest = resolveCityPalimpsest(state, settlement, style);
  const scaleBand = resolveSettlementScaleBand(settlement.population, settlement.administrativeTier);
  const biome: Biome =
    settlement.cellId < cells.biomeId.length
      ? (BIOMES[cells.biomeId[settlement.cellId]!] ?? 'temperate-deciduous-forest')
      : 'temperate-deciduous-forest';
  const rawMult = styleSpec.tileAnchor.footprintScaleMultiplier;
  // Calibrate city physical span (~3,200 people/km^2 pre-industrial density) while honoring cultural multiplier
  const scaleMult = 1.65 * rawMult;
  const envelope: { now: Pt[] } = { now: [] };
  if (settlement.boundaryPolygon.length >= 3) {
    for (const [lon, lat] of settlement.boundaryPolygon) {
      const [dx, dy] = lonLatToLocalMeters(settlement.lon, settlement.lat, lon, lat, radiusM);
      envelope.now.push([dx * scaleMult, dy * scaleMult]);
    }
    envelope.now = ensureClosedUniqueRing(envelope.now, 100) ?? [];
  }
  if (envelope.now.length < 3) {
    const fallbackR =
      Math.max(160, Math.sqrt(((Math.max(500, settlement.population) / 3_200) * 1_000_000) / Math.PI)) *
      rawMult;
    envelope.now = [];
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      envelope.now.push([Math.cos(a) * fallbackR, Math.sin(a) * fallbackR]);
    }
  }
  let sumR = 0;
  let maxR = 0;
  for (const [x, y] of envelope.now) {
    const r = Math.hypot(x, y);
    sumR += r;
    if (r > maxR) maxR = r;
  }
  const unclampedR = Math.max(120, sumR / envelope.now.length);
  // Pre-industrial metropolises grow denser rather than sprawling to modern car-suburb radii
  // (compress normalized human radius before cultural footprintScaleMultiplier so cyclopean/burrow ratios stay exact)
  const normR = unclampedR / Math.max(0.25, rawMult);
  let targetR = unclampedR;
  if (normR > 1_600) {
    const compressedNormR = Math.min(2_800, 1_600 + (normR - 1_600) * 0.45);
    targetR = compressedNormR * rawMult;
    const compScale = targetR / unclampedR;
    envelope.now = envelope.now.map(([x, y]) => [x * compScale, y * compScale]);
    maxR *= compScale;
  }
  if (maxR > 7_000) {
    const clampScale = 7_000 / maxR;
    envelope.now = envelope.now.map(([x, y]) => [x * clampScale, y * clampScale]);
    maxR = 7_000;
  }
  const baseRadiusM = { now: Math.min(7_000, targetR) };
  const maxExtentM = { now: Math.min(7_400, Math.max(baseRadiusM.now * 1.35, maxR * 1.15)) };
  // Nearby landmass & lake polygons clipped cleanly to local city box (wider search for harbors)
  const waterIdx = getWorldWaterIndex(state);
  const hasHarbor = settlement.physicalForm.terrainFeatures.includes('harbor');
  const clipBoundM = Math.min(7_600, hasHarbor ? Math.max(maxExtentM.now + 600, 3_800) : maxExtentM.now + 400);
  const cosLat = Math.max(1e-5, Math.cos(degToRad(settlement.lat)));
  const mPerDegLat = degToRad(1) * radiusM;
  const mPerDegLon = mPerDegLat * cosLat;
  const dLat = radToDeg(clipBoundM / radiusM);
  const dLon = radToDeg(clipBoundM / (radiusM * cosLat));
  const qMinLon = settlement.lon - dLon;
  const qMaxLon = settlement.lon + dLon;
  const qMinLat = settlement.lat - dLat;
  const qMaxLat = settlement.lat + dLat;
  const landmassRings: MeterRingWithBbox[] = [];
  for (const entry of waterIdx.landmass) {
    const clipped = clipWorldRingToLocalBox(
      entry,
      settlement.lon,
      settlement.lat,
      qMinLon,
      qMaxLon,
      qMinLat,
      qMaxLat,
      mPerDegLon,
      mPerDegLat,
      clipBoundM,
    );
    if (clipped) {
      const bbox = ringBbox(clipped);
      if (bboxOverlapsRange(bbox, clipBoundM - 50)) {
        landmassRings.push({ bbox, ring: clipped });
      }
    }
  }
  const lakeRings: MeterRingWithBbox[] = [];
  for (const entry of waterIdx.lakes) {
    const clipped = clipWorldRingToLocalBox(
      entry,
      settlement.lon,
      settlement.lat,
      qMinLon,
      qMaxLon,
      qMinLat,
      qMaxLat,
      mPerDegLon,
      mPerDegLat,
      clipBoundM,
    );
    if (clipped) {
      const bbox = ringBbox(clipped);
      if (bboxOverlapsRange(bbox, clipBoundM - 50)) {
        lakeRings.push({ bbox, ring: clipped });
      }
    }
  }
  // Sample a 3-point local elevation plane via core's smoothGroundElevation
  const probe = Math.max(40, baseRadiusM.now * 0.45);
  const e0 = groundElevationAt(state, settlement.lon, settlement.lat);
  const [lonE, latE] = localMetersToLonLat(settlement.lon, settlement.lat, probe, 0, radiusM);
  const [lonN, latN] = localMetersToLonLat(settlement.lon, settlement.lat, 0, probe, radiusM);
  const eX = groundElevationAt(state, lonE, latE);
  const eY = groundElevationAt(state, lonN, latN);
  const dEdx = (eX - e0) / probe;
  const dEdy = (eY - e0) / probe;
  const sampleElevation = (x: number, y: number): number => e0 + dEdx * x + dEdy * y;
  const gxElev = (eX - e0) * 2;
  const gyElev = (eY - e0) * 2;
  const uphillAngleRad = Math.hypot(gxElev, gyElev) > 0.05 ? Math.atan2(gyElev, gxElev) : Math.PI * 0.35;
  const contourAngleRad = uphillAngleRad + Math.PI * 0.5;
  const hasLandmassPolys = state.landmassPolygons.length > 0;
  const fullBoxDryLand =
    hasLandmassPolys &&
    landmassRings.length === 1 &&
    landmassRings[0]!.ring.length === 4 &&
    lakeRings.length === 0 &&
    landmassRings[0]!.ring.every(
      ([rx, ry]) => Math.abs(Math.abs(rx) - clipBoundM) < 0.5 && Math.abs(Math.abs(ry) - clipBoundM) < 0.5,
    );
  const landmassBands: Array<RingBands | null> = landmassRings.map(buildRingBands);
  const lakeBands: Array<RingBands | null> = lakeRings.map(buildRingBands);
  const inRing = (x: number, y: number, item: MeterRingWithBbox, bands: RingBands | null): boolean =>
    bands ? pointInBandedRing(x, y, item, bands) : pointInRingWithBbox(x, y, item);
  const isInOceanOrLake = (x: number, y: number): boolean => {
    if (fullBoxDryLand) return false;
    if (hasLandmassPolys) {
      let insideCount = 0;
      for (let i = 0; i < landmassRings.length; i++) {
        if (inRing(x, y, landmassRings[i]!, landmassBands[i]!)) insideCount++;
      }
      if (insideCount % 2 === 0) return true;
    } else if (sampleElevation(x, y) < 0) {
      return true;
    }
    for (let i = 0; i < lakeRings.length; i++) {
      if (inRing(x, y, lakeRings[i]!, lakeBands[i]!)) return true;
    }
    return false;
  };
  // Extract local rivers via exact Liang-Barsky segment clipping so long river reaches never disappear
  const localRiverRuns: LocalRiverRun[] = [];
  const riverLimit = clipBoundM;
  for (const r of waterIdx.rivers) {
    if (r.maxLon < qMinLon || r.minLon > qMaxLon || r.maxLat < qMinLat || r.minLat > qMaxLat) {
      continue;
    }
    const runs = clipCoordsToLocalRuns(
      r.coords,
      settlement.lon,
      settlement.lat,
      mPerDegLon,
      mPerDegLat,
      riverLimit,
    );
    if (runs.length === 0) continue;
    let maxQ = 0.6;
    const count = r.coords.length >>> 1;
    for (let i = 0; i < count; i++) {
      const rx = (r.coords[i * 2]! - settlement.lon) * mPerDegLon;
      const ry = (r.coords[i * 2 + 1]! - settlement.lat) * mPerDegLat;
      if (Math.abs(rx) <= riverLimit * 1.8 && Math.abs(ry) <= riverLimit * 1.8) {
        const q = r.discharge[i] ?? 0.6;
        if (q > maxQ) maxQ = q;
      }
    }
    const halfWidthM = computeRiverHalfWidthM(maxQ);
    const metaRiver = state.rivers.find((rv) => rv.coordinates === r.coords);
    for (const pts of runs) {
      localRiverRuns.push({
        riverId: metaRiver?.id ?? 0,
        name: metaRiver?.name ?? 'River',
        pts,
        halfWidthM,
        discharge: maxQ,
        bbox: ringBbox(pts),
      });
    }
  }
  const localRivers: Pt[][] = localRiverRuns.map((run) => run.pts);
  const allDry = fullBoxDryLand && localRiverRuns.length === 0;
  const isInRiver = (x: number, y: number, extraMarginM: number = 0): boolean => {
    for (let i = 0; i < localRiverRuns.length; i++) {
      const run = localRiverRuns[i]!;
      const reach = run.halfWidthM + extraMarginM;
      const [bMinX, bMinY, bMaxX, bMaxY] = run.bbox;
      if (x < bMinX - reach || x > bMaxX + reach || y < bMinY - reach || y > bMaxY + reach) continue;
      const reachSq = reach * reach;
      const pts = run.pts;
      for (let j = 0; j < pts.length - 1; j++) {
        const a = pts[j]!;
        const b = pts[j + 1]!;
        // Off the segment's box by more than the reach: not within it.
        if ((x < a[0] - reach && x < b[0] - reach) || (x > a[0] + reach && x > b[0] + reach)) continue;
        if ((y < a[1] - reach && y < b[1] - reach) || (y > a[1] + reach && y > b[1] + reach)) continue;
        if (distPointToSegmentSq(x, y, a[0], a[1], b[0], b[1]) <= reachSq) return true;
      }
    }
    return false;
  };
  /** Whether a box (local metres) comes within `extraMarginM` of any river's box: if not, no point in it is in a river. */
  const boxNearRiver = (minX: number, minY: number, maxX: number, maxY: number, extraMarginM: number): boolean => {
    for (let i = 0; i < localRiverRuns.length; i++) {
      const run = localRiverRuns[i]!;
      const reach = run.halfWidthM + extraMarginM;
      const [bMinX, bMinY, bMaxX, bMaxY] = run.bbox;
      if (maxX >= bMinX - reach && minX <= bMaxX + reach && maxY >= bMinY - reach && minY <= bMaxY + reach) return true;
    }
    return false;
  };
  const isInWater = (x: number, y: number, extraMarginM: number = 0): boolean =>
    isInOceanOrLake(x, y) || isInRiver(x, y, extraMarginM);
  const isDry = (x: number, y: number, extraMarginM: number = 0): boolean =>
    !isInWater(x, y, extraMarginM);
  // Extract closest real ocean/lake shoreline arc & extend harbor boundaries to touch the water
  const isOnBoxEdge = (a: Pt, b: Pt): boolean =>
    (Math.abs(a[0]) >= clipBoundM - 1 &&
      Math.abs(b[0]) >= clipBoundM - 1 &&
      a[0] * b[0] > 0) ||
    (Math.abs(a[1]) >= clipBoundM - 1 &&
      Math.abs(b[1]) >= clipBoundM - 1 &&
      a[1] * b[1] > 0);
  const bestShore: { now: {
    ring: Pt[];
    edgeIdx: number;
    anchor: Pt;
    distSq: number;
    isOcean: boolean;
  } | null } = { now: null };
  const shoreSearchR = hasHarbor ? Math.min(clipBoundM - 40, 3_600) : Math.min(clipBoundM - 40, baseRadiusM.now * 1.45);
  const shoreSearchRSq = shoreSearchR * shoreSearchR;
  return {
    allDry, baseRadiusM, bestShore, biome, boxNearRiver, clipBoundM, contourAngleRad, envelope, fullBoxDryLand, hasHarbor, isDry,
    isInOceanOrLake, isInRiver, isInWater, isOnBoxEdge, lakeRings, landmassRings, localRiverRuns, localRivers, mPerDegLat, mPerDegLon,
    maxExtentM, palimpsest, radiusM, sampleElevation, scaleBand, shoreSearchRSq, style, styleIndex, styleSpec, uphillAngleRad,
  };
}

export type CitySiteContextIsInRiver = ReturnType<typeof citySiteContextIsInRiver>;
