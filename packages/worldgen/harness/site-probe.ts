/**
 * Dumps the plain-data fields of `buildCitySiteContext` (and its closures sampled on a grid) for
 * the settlements of a finished world, for checking the site-context port:
 *
 *   node site-probe.mjs <transport.jsb> <out.jsb> [--only i,j,...]
 *
 * Writes `[{ id, geometry: { ...ctx fields } }]` (the city-compare shape). Prints the positions of
 * the settlements without a station (comma separated) on stdout.
 */
import fs from 'node:fs';
import type { WorldState } from '@fantasy-maps/core';
import { buildCitySiteContext } from '../../generator/src/city/site-context.js';
import { decodeJsb, encodeJsb } from '../src/jsb.js';

const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? args.splice(onlyAt, 2)[1]!.split(',').map(Number) : null;
const [input, output] = args;
if (!input || !output) throw new Error('usage: site-probe <transport.jsb> <out.jsb> [--only i,j]');
const state = decodeJsb(fs.readFileSync(input)) as WorldState;
const out: Array<{ id: number; geometry: unknown }> = [];
const noStation: number[] = [];
state.settlements.forEach((s, i) => {
  if (only && !only.includes(i)) return;
  const ctx = buildCitySiteContext(state, s);
  if (!ctx.station) noStation.push(i);
  const ext = ctx.maxExtentM * 1.2;
  const mask: number[] = [];
  const elev: number[] = [];
  for (let gy = 0; gy <= 24; gy++) {
    for (let gx = 0; gx <= 24; gx++) {
      const x = -ext + (2 * ext * gx) / 24;
      const y = -ext + (2 * ext * gy) / 24;
      mask.push(
        (ctx.isInOceanOrLake(x, y) ? 1 : 0) |
          (ctx.isInRiver(x, y) ? 2 : 0) |
          (ctx.isInRiver(x, y, 30) ? 4 : 0) |
          (ctx.isInsideEnvelope(x, y) ? 8 : 0) |
          (ctx.isDry(x, y, 12) ? 16 : 0),
      );
      elev.push(ctx.sampleElevation(x, y));
    }
  }
  out.push({
    id: s.id,
    geometry: {
      biome: ctx.biome,
      baseRadiusM: ctx.baseRadiusM,
      maxExtentM: ctx.maxExtentM,
      envelope: ctx.envelope,
      dryEnvelope: ctx.dryEnvelope,
      center: ctx.center,
      landmassRings: ctx.landmassRings,
      lakeRings: ctx.lakeRings,
      localRivers: ctx.localRivers,
      localRiverRuns: ctx.localRiverRuns,
      incomingRoads: ctx.incomingRoads,
      roadGateEntries: ctx.roadGateEntries,
      railCorridors: ctx.railCorridors,
      deflectedRailCorridors: ctx.deflectedRailCorridors,
      railStationMode: ctx.railStationMode,
      railBranchCount: ctx.railBranchCount,
      railServiceCount: ctx.railServiceCount,
      railHubAngleRad: ctx.railHubAngleRad,
      railSideNormal: ctx.railSideNormal,
      station: ctx.station
        ? { hub: ctx.station.hub, axisRad: ctx.station.axisRad, onDryLand: ctx.station.onDryLand, movedM: ctx.station.movedM }
        : null,
      harborWaterfront: ctx.harborWaterfront,
      transitHubs: ctx.transitHubs,
      landBearings: ctx.landBearings,
      railBearings: ctx.railBearings,
      waterBearings: ctx.waterBearings,
      primaryAxisRad: ctx.primaryAxisRad,
      waterBearingRad: ctx.waterBearingRad,
      shorelinePoints: ctx.shorelinePoints,
      uphillAngleRad: ctx.uphillAngleRad,
      contourAngleRad: ctx.contourAngleRad,
      allDry: ctx.allDry,
      hasOceanOrLakeWater: ctx.hasOceanOrLakeWater,
      mask,
      elev,
    },
  });
});
fs.writeFileSync(output, encodeJsb(out));
console.log(noStation.join(','));
