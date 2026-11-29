import { localMetersToLonLat, lonLatToTileLocal, type TileCoord, type WorldState } from '@fantasy-maps/core';
import { describe, expect, it } from 'vitest';
import { OWNER_WORLD, railWorld } from '../../generator/test/helpers/rail-worlds.js';
import { geometryResolver, macroLineCompiler, runsOf, tilesRoundStations, type Resolver, type TilePt } from './helpers/rail-tiles.js';

// Owner 2026-11-25: no regional road (nor a river or sea route) is drawn across a station at street
// zoom; it is cut where the station is (city-tile.ts compileCityAdjustedMacroLines). The station is
// its tracks, platforms, building and forecourt (transitHubs.railStationOutlineM).

const ZOOM = 16;

/** The station's outline in a tile's units, shrunk by a metre (the cut is made a little outside it). */
function outlineInTile(world: WorldState, resolve: Resolver, townId: number, coord: TileCoord): TilePt[] | null {
  const town = world.settlements.find((s) => s.id === townId)!;
  const outline = resolve(world, town).transitHubs?.railStationOutlineM;
  if (!outline) return null;
  const cx = outline.reduce((a, p) => a + p[0], 0) / outline.length;
  const cy = outline.reduce((a, p) => a + p[1], 0) / outline.length;
  return outline.map(([x, y]) => {
    const d = Math.hypot(x - cx, y - cy);
    const k = d > 1 ? (d - 1) / d : 0;
    const [lon, lat] = localMetersToLonLat(town.lon, town.lat, cx + (x - cx) * k, cy + (y - cy) * k, world.meta.planetRadiusMeters);
    return lonLatToTileLocal(lon, lat, coord) as TilePt;
  });
}

/** Whether a segment enters a convex polygon. */
function segmentEnters(a: TilePt, b: TilePt, poly: TilePt[]): boolean {
  let area = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) area += poly[j]![0] * poly[i]![1] - poly[i]![0] * poly[j]![1];
  const sign = area >= 0 ? 1 : -1;
  for (let k = 0; k <= 32; k++) {
    const t = k / 32;
    const p: TilePt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    let inside = true;
    for (let i = 0, j = poly.length - 1; i < poly.length && inside; j = i++) {
      const e: TilePt = [poly[i]![0] - poly[j]![0], poly[i]![1] - poly[j]![1]];
      inside = sign * (e[0] * (p[1] - poly[j]![1]) - e[1] * (p[0] - poly[j]![0])) > 0;
    }
    if (inside) return true;
  }
  return false;
}

/** The stations a compiled routes layer is drawn across, at ZOOM round every station. */
function stationsCrossed(world: WorldState, resolve: Resolver, outlineOf: Resolver): Set<string> {
  const compiler = macroLineCompiler(world, resolve);
  const crossed = new Set<string>();
  for (const { coord, town } of tilesRoundStations(world, ZOOM, 1, resolve)) {
    const quad = outlineInTile(world, outlineOf, town.id, coord);
    if (!quad) continue;
    for (const run of runsOf(compiler.compile('routes', coord))) {
      for (let i = 0; i + 1 < run.length; i++) if (segmentEnters(run[i]!, run[i + 1]!, quad)) crossed.add(town.name);
    }
  }
  return crossed;
}

describe('regional routes at stations', () => {
  it('no road, river or sea route is drawn across a station at street zoom (some would be, uncut)', () => {
    const world = railWorld(OWNER_WORLD);
    const resolve = geometryResolver();
    // Real stations sit clear of regional routes and have none drawn across them.
    expect([...stationsCrossed(world, resolve, resolve)]).toEqual([]);

    // Exercise the tile cutter itself: expand each station outline so some regional routes enter it
    // when uncut, then verify compileCityAdjustedMacroLines cuts every one of them cleanly.
    const expanded: Resolver = (state, s) => {
      const g = resolve(state, s);
      const outline = g.transitHubs?.railStationOutlineM;
      if (!outline) return g;
      const cx = outline.reduce((a, p) => a + p[0], 0) / outline.length;
      const cy = outline.reduce((a, p) => a + p[1], 0) / outline.length;
      const grown = outline.map(([x, y]): [number, number] => {
        const d = Math.hypot(x - cx, y - cy) || 1;
        const k = (d + 120) / d;
        return [cx + (x - cx) * k, cy + (y - cy) * k];
      });
      return { ...g, transitHubs: { ...g.transitHubs!, railStationOutlineM: grown } };
    };
    const uncut: Resolver = (state, s) => {
      const g = resolve(state, s);
      if (!g.transitHubs) return g;
      return { ...g, transitHubs: { ...g.transitHubs, railStationOutlineM: null } };
    };
    expect(stationsCrossed(world, uncut, expanded).size).toBeGreaterThan(0);
    expect([...stationsCrossed(world, expanded, expanded)]).toEqual([]);
  });
});
