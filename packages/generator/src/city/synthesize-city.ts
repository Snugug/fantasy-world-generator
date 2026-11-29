import {
  computeQuantizedBoundsMeters,
  createPrng,
  dequantizeCityMeters,
  deriveSeed,
  encodeMeterRing,
  type CityMicroLabel,
  type RealizedSettlementGeometry,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { generateCityBuildings } from './buildings.js';
import { CircleOccupancyGrid } from './geom-helpers.js';
import { placeCityLandmarks } from './landmarks.js';
import { buildPeriUrbanBelt } from './peri-urban.js';
import { buildCitySiteContext } from './site-context.js';
import { CITY_STYLE_PROFILES } from './style-profiles.js';
import { generateStreetNetwork } from './street-networks.js';
import { generateWallsAndWater } from './walls-and-water.js';
import { appendArborealCanopyCrowns, buildRealizedUrbanPad, partitionCityWards } from './wards-and-blocks.js';

function expandBoundsFromBuffer(
  buf: Int16Array,
  padM: number,
  bounds: [number, number, number, number],
): void {
  for (let i = 0; i + 1 < buf.length; i += 2) {
    const x = dequantizeCityMeters(buf[i]!);
    const y = dequantizeCityMeters(buf[i + 1]!);
    if (x - padM < bounds[0]) bounds[0] = x - padM;
    if (y - padM < bounds[1]) bounds[1] = y - padM;
    if (x + padM > bounds[2]) bounds[2] = x + padM;
    if (y + padM > bounds[3]) bounds[3] = y + padM;
  }
}

/**
 * Lazily and deterministically synthesizes street-level geometry (`z10..z20`) for a settlement
 * in quantized local tangent-plane meters (`Int16` at `0.25 m` resolution).
 */
export function synthesizeSettlementGeometry(
  state: WorldState,
  settlement: Settlement,
): RealizedSettlementGeometry {
  const ctx = buildCitySiteContext(state, settlement);
  const profile = CITY_STYLE_PROFILES[ctx.style];

  const wardRng = createPrng(deriveSeed(settlement.citySeed, 'micro-geometry:wards'));
  const streetRng = createPrng(deriveSeed(settlement.citySeed, 'micro-geometry:streets'));
  const wallRng = createPrng(deriveSeed(settlement.citySeed, 'micro-geometry:walls'));
  const landmarkRng = createPrng(deriveSeed(settlement.citySeed, 'micro-geometry:landmarks'));
  const bldgRng = createPrng(deriveSeed(settlement.citySeed, 'micro-geometry:buildings'));
  const periRng = createPrng(deriveSeed(settlement.citySeed, 'micro-geometry:peri-urban'));

  const wardPart = partitionCityWards(ctx, profile, wardRng);
  const streets = generateStreetNetwork(ctx, ctx.palimpsest.streetProfile(), streetRng);
  const wallsWater = generateWallsAndWater(ctx, ctx.palimpsest.wallProfile(), streets, wallRng);

  const occupancy = new CircleOccupancyGrid(Math.max(24, profile.blockSizeM * 0.5));
  const landmarks = placeCityLandmarks(ctx, profile, wardPart, streets, wallsWater, occupancy, landmarkRng);
  // Ensure every transit hub & major/monumental institution connects directly onto the main paved
  // arterial road network before ordinary buildings are packed around the streets.
  streets.connectKeyLandmarks?.(landmarks);
  const buildings = generateCityBuildings(
    ctx,
    profile,
    wardPart,
    streets,
    wallsWater,
    occupancy,
    bldgRng,
    landmarks,
  );

  appendArborealCanopyCrowns(ctx, wardPart.groundAreas, buildings, landmarks, wardRng);

  // Build urban-pad AFTER streets, walls, landmarks, and buildings exist so the subtle cleared-ground
  // wash wraps the actual realized urban core (including outer-ring buildings) with zero belt pinch
  // and without stretching into empty countryside toward distant harbors.
  if (profile.emitUrbanPad || ctx.style === 'naga-amphibious' || ctx.style === 'nomadic') {
    const padPoly = buildRealizedUrbanPad(ctx, streets, wallsWater, landmarks, buildings);
    if (padPoly) {
      wardPart.groundAreas.unshift({
        id: 1,
        kind: 'urban-pad',
        wardId: settlement.wards[0]?.id ?? 'ward-0',
        ring: encodeMeterRing(padPoly),
        tone: 0,
        minZoom: 7,
        styleIndex: ctx.styleIndex,
      });
    }
  }

  // Micro-labels: ward names at z14+ and localized institution names at z15..z16+
  const labels: CityMicroLabel[] = [];
  let labelId = 1;
  for (const w of wardPart.wards) {
    labels.push({
      id: labelId++,
      text: w.name,
      xMeters: w.centroid[0],
      yMeters: w.centroid[1],
      kind: 'ward',
      minZoom: 14,
      priority: 10 + w.enclosureRank,
    });
  }
  for (const lm of landmarks) {
    const isMajor = lm.scale === 'monumental' || lm.scale === 'major';
    labels.push({
      id: labelId++,
      text: lm.localizedLabel,
      xMeters: lm.centroid[0],
      yMeters: lm.centroid[1],
      kind: 'landmark',
      minZoom: isMajor ? 15 : 16,
      priority: isMajor ? 25 : 18,
    });
  }

  // Tight meter bounding box across all synthesized features
  const bounds: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const w of wardPart.wards) expandBoundsFromBuffer(w.ring, 0, bounds);
  for (const g of wardPart.groundAreas) expandBoundsFromBuffer(g.ring, 0, bounds);
  for (const wa of wallsWater.waterAreas) expandBoundsFromBuffer(wa.ring, 0, bounds);
  for (const wl of wallsWater.waterLines) expandBoundsFromBuffer(wl.coords, wl.widthMeters, bounds);
  for (const st of streets.streets) expandBoundsFromBuffer(st.coords, st.widthMeters, bounds);
  for (const wall of wallsWater.walls) expandBoundsFromBuffer(wall.coords, wall.thicknessMeters, bounds);
  for (const fn of wallsWater.fortNodes) expandBoundsFromBuffer(fn.ring, 0, bounds);
  for (const b of buildings) expandBoundsFromBuffer(b.ring, 0, bounds);
  for (const lm of landmarks) {
    const lb = lm.boundsMeters;
    if (lb[0] < bounds[0]) bounds[0] = lb[0];
    if (lb[1] < bounds[1]) bounds[1] = lb[1];
    if (lb[2] > bounds[2]) bounds[2] = lb[2];
    if (lb[3] > bounds[3]) bounds[3] = lb[3];
  }

  if (!Number.isFinite(bounds[0])) {
    const fallback = computeQuantizedBoundsMeters(encodeMeterRing(wardPart.plazaRing));
    bounds[0] = fallback[0];
    bounds[1] = fallback[1];
    bounds[2] = fallback[2];
    bounds[3] = fallback[3];
  }

  const periUrban = buildPeriUrbanBelt(ctx, streets, wallsWater, landmarks, buildings, periRng);

  return {
    version: 1,
    style: ctx.style,
    styleIndex: ctx.styleIndex,
    streetStyleIndex: ctx.palimpsest.streetStyleIndex(),
    wallStyleIndex: ctx.palimpsest.wallStyleIndex(),
    scaleBand: ctx.scaleBand,
    boundsMeters: bounds,
    wards: wardPart.wards,
    groundAreas: wardPart.groundAreas,
    waterAreas: wallsWater.waterAreas,
    waterLines: wallsWater.waterLines,
    streets: streets.streets,
    walls: wallsWater.walls,
    fortNodes: wallsWater.fortNodes,
    buildings,
    landmarks,
    labels,
    transitHubs: ctx.transitHubs,
    periUrban,
  };
}
