import geojsonvt from 'geojson-vt';
import {
  localMetersToLonLat,
  lonLatToTileLocal,
  lonLatToTileXY,
  type RealizedSettlementGeometry,
  type Settlement,
  type TileCoord,
  type WorldState,
} from '@fantasy-maps/core';
import { synthesizeSettlementGeometry } from '@fantasy-maps/generator';
import {
  buildSettlementBBoxIndex,
  buildWorldGeoJsonSources,
  compileCityAdjustedMacroLines,
  indexMacroLineCollection,
  type MacroTransitSource,
} from '../../src/index.js';

export type Resolver = (state: WorldState, s: Settlement) => RealizedSettlementGeometry;
export type TilePt = [number, number];

export const UNITS_PER_PX = 4096 / 512;

/** Each town's city geometry, synthesized once. */
export function geometryResolver(): Resolver {
  const geometry = new Map<number, RealizedSettlementGeometry>();
  return (state, s) => {
    let g = geometry.get(s.id);
    if (!g) geometry.set(s.id, (g = synthesizeSettlementGeometry(state, s)));
    return g;
  };
}

/** The world's rail stations: every town at an end of a rail stretch. */
/**
 * Whether a run's end is where the tile pipeline clipped it: tiles keep lines out to a 128-unit
 * buffer round the tile (city-tile.ts CLIP_MIN/CLIP_MAX), so a run cut by the tile ends on that
 * buffer's edge. An end inside the buffer (even a few units from the tile's own edge) is a real end
 * of the drawn line and is seen, the same, by both tiles either side of the edge.
 */
export function cutByTileEdge([x, y]: readonly [number, number]): boolean {
  const lo = -128 + 2;
  const hi = 4224 - 2;
  return x <= lo || y <= lo || x >= hi || y >= hi;
}

export function railStations(world: WorldState): Settlement[] {
  const ids = new Set<number>();
  for (const r of world.routes) if (r.medium === 'rail') ids.add(r.fromSettlementId).add(r.toSettlementId);
  return world.settlements.filter((t) => ids.has(t.id));
}

/** A station's places in tile units: its town centre, rail hub, axis (tile space, y down) and throat ends (null where 0). */
export interface StationInTile {
  centre: TilePt;
  hub: TilePt | null;
  axis: TilePt;
  /** Tile units per metre. */
  perMetre: number;
  endA: TilePt | null;
  endB: TilePt | null;
}

export function stationInTile(world: WorldState, town: Settlement, coord: TileCoord, resolve: Resolver): StationInTile {
  const [ox, oy] = lonLatToTileLocal(town.lon, town.lat, coord);
  const [eastLon] = localMetersToLonLat(town.lon, town.lat, 1, 0, world.meta.planetRadiusMeters);
  const perMetre = lonLatToTileLocal(eastLon, town.lat, coord)[0] - ox;
  const hubs = resolve(world, town).transitHubs;
  const hubM = hubs?.railHubMeters ?? null;
  const hub: TilePt | null = hubM ? [ox + hubM[0] * perMetre, oy - hubM[1] * perMetre] : null;
  const axis: TilePt = [Math.cos(hubs?.railAxisRad ?? 0), -Math.sin(hubs?.railAxisRad ?? 0)];
  const a = hubs?.railThroatEndsM?.a ?? 0;
  const b = hubs?.railThroatEndsM?.b ?? 0;
  return {
    centre: [ox, oy],
    hub,
    axis,
    perMetre,
    endA: hub && a > 0 ? [hub[0] + axis[0] * a * perMetre, hub[1] + axis[1] * a * perMetre] : null,
    endB: hub && b > 0 ? [hub[0] - axis[0] * b * perMetre, hub[1] - axis[1] * b * perMetre] : null,
  };
}

export type MacroLineCompiler = ReturnType<typeof macroLineCompiler>;

/** Compiles one macro line source for a tile, as the tile pipeline does at z >= 7. */
export function macroLineCompiler(world: WorldState, resolve: Resolver) {
  const sources = buildWorldGeoJsonSources(world) as unknown as Record<string, GeoJSON.FeatureCollection>;
  const bbox = buildSettlementBBoxIndex(world);
  const indexed = new Map<MacroTransitSource, ReturnType<typeof indexMacroLineCollection>>();
  const vtIndexes = new Map<MacroTransitSource, ReturnType<typeof geojsonvt>>();
  const compiled = new Map<string, ReturnType<typeof compileCityAdjustedMacroLines> & object>();
  return {
    sources,
    /** A tile's features (compiled once). */
    compile(source: MacroTransitSource, coord: TileCoord) {
      const key = `${source}/${coord.z}/${coord.x}/${coord.y}`;
      let out = compiled.get(key);
      if (!out) {
        let idx = indexed.get(source);
        if (!idx) indexed.set(source, (idx = indexMacroLineCollection(sources[source])));
        let res = compileCityAdjustedMacroLines(source, idx, coord, world, bbox, resolve);
        if (res === null) {
          let vt = vtIndexes.get(source);
          if (!vt) {
            vt = geojsonvt(sources[source] as Parameters<typeof geojsonvt>[0], {
              maxZoom: 20,
              indexMaxZoom: 7,
              indexMaxPoints: 200_000,
              tolerance: 0.25,
              extent: 4096,
              buffer: 128,
              lineMetrics: true,
            });
            vtIndexes.set(source, vt);
          }
          res = (vt.getTile(coord.z, coord.x, coord.y)?.features ?? []) as unknown as NonNullable<
            ReturnType<typeof compileCityAdjustedMacroLines>
          >;
        }
        compiled.set(key, (out = res));
      }
      return out;
    },
  };
}

export function runsOf(features: ReadonlyArray<{ geometry: unknown }>): TilePt[][] {
  return features.flatMap((f) => f.geometry as TilePt[][]);
}

export function distToSegment(p: TilePt, a: TilePt, b: TilePt): number {
  const l = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
  const u = l > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / l)) : 0;
  return Math.hypot(p[0] - a[0] - u * (b[0] - a[0]), p[1] - a[1] - u * (b[1] - a[1]));
}

/**
 * The tiles round each station at `zoom` (a station bends track within about 2 km), each once: round
 * its town's centre and, given `resolve`, round its rail hub too (at street zoom a hub can lie some
 * tiles from the centre).
 */
export function tilesRoundStations(
  world: WorldState,
  zoom: number,
  span = 2,
  resolve?: Resolver,
): Array<{ coord: TileCoord; town: Settlement }> {
  const out: Array<{ coord: TileCoord; town: Settlement }> = [];
  const seen = new Set<string>();
  for (const town of railStations(world)) {
    const centre = lonLatToTileXY(town.lon, town.lat, zoom);
    const centres = [centre];
    const hub = resolve ? stationInTile(world, town, { z: zoom, ...centre }, resolve).hub : null;
    if (hub) centres.push({ x: centre.x + Math.floor(hub[0] / 4096), y: centre.y + Math.floor(hub[1] / 4096) });
    for (const c of centres) {
      for (let dx = -span; dx <= span; dx++) {
        for (let dy = -span; dy <= span; dy++) {
          const coord = { z: zoom, x: c.x + dx, y: c.y + dy };
          const key = `${coord.x}/${coord.y}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ coord, town });
        }
      }
    }
  }
  return out;
}

/**
 * Every drawn end of rail track round the stations at `zoom` that is neither at a station nor on other
 * track. Where track may end: each station's town centre and rail hub where it has no throat, else
 * its throat ends and its hub (below the zoom its own tracks are told apart the running track is
 * drawn on to the hub, where a stretch ends at its station; city-tile.ts throatBetween).
 */
export function looseTrackEnds(
  world: WorldState,
  resolve: Resolver,
  zoom: number,
  compiler: MacroLineCompiler = macroLineCompiler(world, resolve),
): string[] {
  const { compile } = compiler;
  const stations = railStations(world);
  const loose: string[] = [];
  for (const { coord, town } of tilesRoundStations(world, zoom, 2, resolve)) {
    const runs = runsOf(compile('rails', coord));
    if (runs.length === 0) continue;
    const stops: TilePt[] = [];
    for (const t of stations) {
      const st = stationInTile(world, t, coord, resolve);
      // Near the tile by its town centre or its rail hub (at street zoom they can lie tiles apart).
      const far = ([x, y]: TilePt): boolean => x < -8192 || y < -8192 || x > 12288 || y > 12288;
      if (far(st.centre) && (!st.hub || far(st.hub))) continue;
      if (st.endA || st.endB) {
        if (st.hub) stops.push(st.hub);
        if (st.endA) stops.push(st.endA);
        if (st.endB) stops.push(st.endB);
      } else {
        stops.push(st.centre);
        if (st.hub) stops.push(st.hub);
      }
    }
    runs.forEach((run, ri) => {
      for (const e of [run[0]!, run[run.length - 1]!]) {
        const [ex, ey] = e;
        if (cutByTileEdge(e)) continue;
        if (stops.some(([x, y]) => Math.hypot(ex - x, ey - y) < 3 * UNITS_PER_PX)) continue;
        let nearest = Infinity;
        runs.forEach((other, oi) => {
          for (let i = 0; i + 1 < other.length; i++) {
            if (oi === ri && (i === 0 || i === other.length - 2)) continue;
            nearest = Math.min(nearest, distToSegment(e, other[i]!, other[i + 1]!));
          }
        });
        const px = nearest / UNITS_PER_PX;
        if (px > 1.5) loose.push(`near ${town.name} (tile ${coord.x}/${coord.y}): ends ${Number.isFinite(px) ? `${px.toFixed(0)} px from` : 'away from any'} other track`);
      }
    });
  }
  return loose;
}

/**
 * A resolver giving every station throat ends: `a` and `b` metres for a through station, `a` alone
 * for a terminus (the generator's own layouts set them; this stands in for any).
 */
export function withThroats(resolve: Resolver, a: number, b: number): Resolver {
  const cache = new Map<number, RealizedSettlementGeometry>();
  return (state, s) => {
    let g = cache.get(s.id);
    if (!g) {
      const base = resolve(state, s);
      const hubs = base.transitHubs;
      g = hubs?.railHubMeters
        ? { ...base, transitHubs: { ...hubs, railThroatEndsM: hubs.railIsThrough ? { a, b } : { a, b: 0 } } }
        : base;
      cache.set(s.id, g);
    }
    return g;
  };
}
