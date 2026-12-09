/**
 * Dumps what `buildPeriUrbanBelt` receives besides the site context (the street network's raw
 * lines after `connectKeyLandmarks`, the walls, landmarks and buildings), for checking the
 * peri-urban port before the street and building ports land:
 *
 *   node peri-probe.mjs <transport.jsb> <out.jsb> [--only i,j,...]
 *
 * Writes `[{ id, index, rawLines, walls, landmarks, buildings }]`.
 */
import fs from 'node:fs';
import { createPrng, deriveSeed, type WorldState } from '@fantasy-maps/core';
import { generateCityBuildings } from '../../generator/src/city/buildings.js';
import { CircleOccupancyGrid } from '../../generator/src/city/geom-helpers.js';
import { placeCityLandmarks } from '../../generator/src/city/landmarks.js';
import { buildCitySiteContext } from '../../generator/src/city/site-context.js';
import { CITY_STYLE_PROFILES } from '../../generator/src/city/style-profiles.js';
import { generateStreetNetwork } from '../../generator/src/city/street-networks.js';
import { generateWallsAndWater } from '../../generator/src/city/walls-and-water.js';
import { partitionCityWards } from '../../generator/src/city/wards-and-blocks.js';
import { decodeJsb, encodeJsb } from '../src/jsb.js';

const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? args.splice(onlyAt, 2)[1]!.split(',').map(Number) : null;
const [input, output] = args;
if (!input || !output) throw new Error('usage: peri-probe <transport.jsb> <out.jsb> [--only i,j]');
const state = decodeJsb(fs.readFileSync(input)) as WorldState;
const out: unknown[] = [];
state.settlements.forEach((settlement, index) => {
  if (only && !only.includes(index)) return;
  const ctx = buildCitySiteContext(state, settlement);
  const profile = CITY_STYLE_PROFILES[ctx.style];
  const wardRng = createPrng(deriveSeed(settlement.citySeed, 'micro-geometry:wards'));
  const streetRng = createPrng(deriveSeed(settlement.citySeed, 'micro-geometry:streets'));
  const wallRng = createPrng(deriveSeed(settlement.citySeed, 'micro-geometry:walls'));
  const landmarkRng = createPrng(deriveSeed(settlement.citySeed, 'micro-geometry:landmarks'));
  const bldgRng = createPrng(deriveSeed(settlement.citySeed, 'micro-geometry:buildings'));
  const wardPart = partitionCityWards(ctx, profile, wardRng);
  const streets = generateStreetNetwork(ctx, ctx.palimpsest.streetProfile(), streetRng);
  const wallsWater = generateWallsAndWater(ctx, ctx.palimpsest.wallProfile(), streets, wallRng);
  const occupancy = new CircleOccupancyGrid(Math.max(24, profile.blockSizeM * 0.5));
  const landmarks = placeCityLandmarks(ctx, profile, wardPart, streets, wallsWater, occupancy, landmarkRng);
  streets.connectKeyLandmarks?.(landmarks);
  const buildings = generateCityBuildings(ctx, profile, wardPart, streets, wallsWater, occupancy, bldgRng, landmarks);
  out.push({
    id: settlement.id,
    index,
    rawLines: streets.rawLines.map((l) => ({ tier: l.tier, pts: l.pts, widthM: l.widthM })),
    walls: wallsWater.walls,
    landmarks,
    buildings,
  });
});
fs.writeFileSync(output, encodeJsb(out));
