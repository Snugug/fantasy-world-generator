import { describe, expect, it } from 'vitest';
import { RAIL_WORLDS, railWorld } from '../../generator/test/helpers/rail-worlds.js';
import { stationTracksApartZoom } from '../src/index.js';
import { geometryResolver, looseTrackEnds, macroLineCompiler, railStations } from './helpers/rail-tiles.js';

// Owner, 2026-11-25: at zoom 15 the Ryasladogdal line stopped short of Yanovgorskol while its train
// route ran on in, and every such place was to be found. Track shared by two stretches is drawn once
// (world-geojson.ts), so a stretch's drawn piece can end where it meets the other's; bent towards
// each station's rail hub at street zoom (city-tile.ts), every piece must still end at a station or
// on other track. A station is its town and rail hub, or, where it has a throat, its throat ends
// (from the zoom its own tracks are told apart they are drawn between them) and its hub (below it
// the running track runs on to the hub). Checked at zoom 15 and from the zoom every station's
// tracks are told apart, on the rail test worlds (the owner's world among them).

describe('rail track at street zoom', () => {
  it.each(Object.keys(RAIL_WORLDS))('%s: every drawn piece of track ends at a station or on other track', (name) => {
    const w = railWorld(name);
    const resolve = geometryResolver();
    const compiler = macroLineCompiler(w, resolve);
    const tracksZoom = Math.max(...railStations(w).map((t) => Math.ceil(stationTracksApartZoom(t.lat, w.meta.planetRadiusMeters))));
    expect(looseTrackEnds(w, resolve, 15, compiler)).toEqual([]);
    expect(looseTrackEnds(w, resolve, tracksZoom, compiler)).toEqual([]);
  }, 600_000);
});
