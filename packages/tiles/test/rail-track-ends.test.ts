import { describe, expect, it } from 'vitest';
import { RAIL_WORLDS } from '../../generator/test/helpers/rail-worlds.js';
import { geometryResolver, looseTrackEnds } from './helpers/rail-tiles.js';

// Owner, 2026-11-25: at zoom 15 the Ryasladogdal line stopped short of Yanovgorskol while its train
// route ran on in, and every such place was to be found. Track shared by two stretches is drawn once
// (world-geojson.ts), so a stretch's drawn piece can end where it meets the other's; bent towards
// each station's rail hub at street zoom (city-tile.ts), every piece must still end at a station or
// on other track. A station is its town and rail hub, or, where it has a throat, its throat ends
// (the station's own tracks are drawn between them). Checked on the rail test worlds (the owner's
// world among them).

describe('rail track at street zoom', () => {
  it.each(Object.keys(RAIL_WORLDS))('%s: every drawn piece of track ends at a station or on other track', (name) => {
    expect(looseTrackEnds(RAIL_WORLDS[name]!(), geometryResolver(), 15)).toEqual([]);
  }, 600_000);
});
