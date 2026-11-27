// Time budgets from the city-level tile rendering design (§4.4): a zoom-16 city tile compiles in
// under 12 ms and a street-level hit test answers in under 1 ms. A report, not a test (`pnpm bench`):
// on a shared machine the clock measures the machine's load as much as the code (owner, 2026-11-27).
import { bench, describe } from 'vitest';
import { lonLatToTileXY } from '@fantasy-maps/core';
import { buildSettlementBBoxIndex, compileCityTileLayers } from '../src/index.js';
import { engine, fixture, landmarkParts, lonLat, pointInside, resolveGeometry } from './helpers/city-fixture.js';

const { world, city, pipeline, geometry } = fixture();
const coord = lonLatToTileXY(city.lon, city.lat, 16);
const index = buildSettlementBBoxIndex(world);
const { x, y } = pointInside(geometry.buildings, landmarkParts());
const [lon, lat] = lonLat(x, y);
const spatial = engine();

describe('city tiles', () => {
  bench('zoom 16 city tile compile (budget 12 ms)', () => {
    compileCityTileLayers(world, coord, index, pipeline.glyphAtlas, resolveGeometry);
  });
  bench('street-level hit test (budget 1 ms)', () => {
    spatial.queryFeaturesAt(lon, lat, 16);
  });
});
