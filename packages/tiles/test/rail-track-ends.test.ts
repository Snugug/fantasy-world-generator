import { describe, expect, it } from 'vitest';
import {
  localMetersToLonLat,
  lonLatToTileLocal,
  lonLatToTileXY,
  type RealizedSettlementGeometry,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { synthesizeSettlementGeometry } from '@fantasy-maps/generator';
import { RAIL_WORLDS } from '../../generator/test/helpers/rail-worlds.js';
import {
  buildSettlementBBoxIndex,
  buildWorldGeoJsonSources,
  compileCityAdjustedMacroLines,
  indexMacroLineCollection,
} from '../src/index.js';

// Owner, 2026-11-25: at zoom 15 the Ryasladogdal line stopped short of Yanovgorskol while its train
// route ran on in, and every such place was to be found. Track shared by two stretches is drawn once
// (world-geojson.ts), so a stretch's drawn piece can end where it meets the other's; bent towards
// each station's rail hub at street zoom (city-tile.ts), every piece must still end at a station or
// on other track. Checked on the rail test worlds (the owner's world among them).

const UNITS_PER_PX = 4096 / 512;
const ZOOM = 15;

function looseTrackEnds(world: WorldState): string[] {
  const geometry = new Map<number, RealizedSettlementGeometry>();
  const resolve = (state: WorldState, s: Settlement): RealizedSettlementGeometry => {
    let g = geometry.get(s.id);
    if (!g) geometry.set(s.id, (g = synthesizeSettlementGeometry(state, s)));
    return g;
  };
  const sources = buildWorldGeoJsonSources(world) as unknown as Record<string, GeoJSON.FeatureCollection>;
  const rails = indexMacroLineCollection(sources['rails']);
  const bbox = buildSettlementBBoxIndex(world);
  const byId = new Map(world.settlements.map((t) => [t.id, t]));
  const stations = new Set<number>();
  for (const r of world.routes) if (r.medium === 'rail') stations.add(r.fromSettlementId).add(r.toSettlementId);

  const loose: string[] = [];
  const seen = new Set<string>();
  for (const id of stations) {
    const town = byId.get(id)!;
    const centre = lonLatToTileXY(town.lon, town.lat, ZOOM);
    // A station's hub bends track within about 2 km: the tiles round the town hold all of it.
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        const coord = { z: ZOOM, x: centre.x + dx, y: centre.y + dy };
        const key = `${coord.x}/${coord.y}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const runs = (compileCityAdjustedMacroLines('rails', rails, coord, world, bbox, resolve) ?? []).flatMap(
          (f) => f.geometry as unknown as Array<Array<[number, number]>>,
        );
        if (runs.length === 0) continue;
        // Where track may end: each station's town centre and its rail hub.
        const stops: Array<[number, number]> = [];
        for (const sid of stations) {
          const t = byId.get(sid)!;
          const [ox, oy] = lonLatToTileLocal(t.lon, t.lat, coord);
          if (ox < -8192 || oy < -8192 || ox > 12288 || oy > 12288) continue;
          stops.push([ox, oy]);
          const hub = resolve(world, t).transitHubs?.railHubMeters;
          if (hub) {
            const [eastLon] = localMetersToLonLat(t.lon, t.lat, 1, 0, world.meta.planetRadiusMeters);
            const perMetre = lonLatToTileLocal(eastLon, t.lat, coord)[0] - ox;
            stops.push([ox + hub[0] * perMetre, oy - hub[1] * perMetre]);
          }
        }
        runs.forEach((run, ri) => {
          for (const [ex, ey] of [run[0]!, run[run.length - 1]!]) {
            if (ex < 8 || ey < 8 || ex > 4088 || ey > 4088) continue; // cut by the tile's edge
            if (stops.some(([x, y]) => Math.hypot(ex - x, ey - y) < 3 * UNITS_PER_PX)) continue;
            let nearest = Infinity;
            runs.forEach((other, oi) => {
              for (let i = 0; i + 1 < other.length; i++) {
                if (oi === ri && (i === 0 || i === other.length - 2)) continue;
                const [ax, ay] = other[i]!;
                const [bx, by] = other[i + 1]!;
                const l = (bx - ax) ** 2 + (by - ay) ** 2;
                const u = l > 0 ? Math.max(0, Math.min(1, ((ex - ax) * (bx - ax) + (ey - ay) * (by - ay)) / l)) : 0;
                nearest = Math.min(nearest, Math.hypot(ex - ax - u * (bx - ax), ey - ay - u * (by - ay)));
              }
            });
            const px = nearest / UNITS_PER_PX;
            if (px > 1.5) loose.push(`near ${town.name} (tile ${key}): ends ${Number.isFinite(px) ? `${px.toFixed(0)} px from` : 'away from any'} other track`);
          }
        });
      }
    }
  }
  return loose;
}

describe('rail track at street zoom', () => {
  it.each(Object.keys(RAIL_WORLDS))('%s: every drawn piece of track ends at a station or on other track', (name) => {
    expect(looseTrackEnds(RAIL_WORLDS[name]!())).toEqual([]);
  }, 600_000);
});
