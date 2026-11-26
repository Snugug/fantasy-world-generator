import { lonLatToTileXY, type WorldState } from '@fantasy-maps/core';
import { describe, expect, it } from 'vitest';
import { RAIL_WORLDS } from '../../generator/test/helpers/rail-worlds.js';
import {
  distToSegment,
  geometryResolver,
  looseTrackEnds,
  macroLineCompiler,
  railStations,
  type MacroLineCompiler,
  runsOf,
  stationInTile,
  tilesRoundStations,
  UNITS_PER_PX,
  withThroats,
  type Resolver,
  type TilePt,
} from './helpers/rail-tiles.js';

// Owner, 2026-11-25: realistic stations and their lines. A station's tracks lie along its axis and
// gather into the running line(s) at its throat ends (city-geometry.ts CityTransitHubs). The line
// drawn for a station runs onto the axis and reaches each throat end heading along it, so it joins
// the station's running lines end to end; at street zoom, where the city layer draws the station's
// own tracks, the line is left out between the throat ends, and further out it still runs through
// the station. Train services follow the track. Goods services are drawn apart from passenger ones.
//
// The worlds' stations have no throats until the station layouts give them; here every through
// station is given 140 m and 120 m and every terminus 140 m (withThroats), so the claims hold for
// any throat the layouts give.

const THROAT_A = 140;
const THROAT_B = 120;
const STREET_ZOOM = 15;

/** Each rail world with every station given a throat, its tiles compiled once for all the claims. */
interface Throated {
  w: WorldState;
  plain: Resolver;
  resolve: Resolver;
  compiler: MacroLineCompiler;
}
const throatedWorlds = new Map<string, Throated>();
function throated(name: string): Throated {
  let t = throatedWorlds.get(name);
  if (!t) {
    const w = RAIL_WORLDS[name]!();
    const plain = geometryResolver();
    const resolve = withThroats(plain, THROAT_A, THROAT_B);
    throatedWorlds.set(name, (t = { w, plain, resolve, compiler: macroLineCompiler(w, resolve) }));
  }
  return t;
}

/** Direction from a run's end `end` back along it, measured to the first point at least 1 px away. */
function headingAt(run: TilePt[], atStart: boolean): TilePt | null {
  const e = atStart ? run[0]! : run[run.length - 1]!;
  for (let k = 1; k < run.length; k++) {
    const p = atStart ? run[k]! : run[run.length - 1 - k]!;
    const d = Math.hypot(p[0] - e[0], p[1] - e[1]);
    if (d >= UNITS_PER_PX) return [(p[0] - e[0]) / d, (p[1] - e[1]) / d];
  }
  return null;
}

describe.each(Object.keys(RAIL_WORLDS))('%s: the line drawn into a station', (name) => {
  it('reaches its throat ends within 1 px, heading along the station axis, and ends nowhere else near the station', () => {
    const { w, resolve, compiler } = throated(name);
    const { compile } = compiler;
    const problems: string[] = [];
    let ends = 0;
    for (const town of railStations(w)) {
      const centre = lonLatToTileXY(town.lon, town.lat, STREET_ZOOM);
      let reached = 0;
      for (let dx = -2; dx <= 2; dx++) {
        for (let dy = -2; dy <= 2; dy++) {
          const coord = { z: STREET_ZOOM, x: centre.x + dx, y: centre.y + dy };
          const st = stationInTile(w, town, coord, resolve);
          if (!st.hub) continue;
          const throatEnds = [st.endA, st.endB].filter((e): e is TilePt => e !== null);
          const near = (Math.max(THROAT_A, THROAT_B) + 30) * st.perMetre;
          for (const run of runsOf(compile('rails', coord))) {
            for (const atStart of [true, false]) {
              const e = atStart ? run[0]! : run[run.length - 1]!;
              if (e[0] < 8 || e[1] < 8 || e[0] > 4088 || e[1] > 4088) continue; // cut by the tile's edge
              if (Math.hypot(e[0] - st.hub[0], e[1] - st.hub[1]) > near) continue;
              const at = throatEnds.find((t) => Math.hypot(e[0] - t[0], e[1] - t[1]) <= UNITS_PER_PX);
              if (!at) {
                problems.push(`${town.name}: track ends ${(Math.hypot(e[0] - st.hub[0], e[1] - st.hub[1]) / st.perMetre).toFixed(0)} m from the hub, not at a throat end`);
                continue;
              }
              reached++;
              ends++;
              const h = headingAt(run, atStart);
              const off = h ? (Math.acos(Math.min(1, Math.abs(h[0] * st.axis[0] + h[1] * st.axis[1]))) * 180) / Math.PI : 90;
              if (off > 3) problems.push(`${town.name}: track reaches its throat end ${off.toFixed(1)}° off the station axis`);
            }
          }
        }
      }
      if (reached === 0) problems.push(`${town.name}: no track reaches the station`);
    }
    expect(ends).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  }, 300_000);

  it('is not drawn across the station between its throat ends at street zoom', () => {
    const { w, resolve, compiler } = throated(name);
    const { compile } = compiler;
    const crossings: string[] = [];
    for (const { coord } of tilesRoundStations(w, STREET_ZOOM)) {
      const runs = runsOf([...compile('rails', coord), ...compile('rail-services', coord)]);
      if (runs.length === 0) continue;
      for (const town of railStations(w)) {
        const st = stationInTile(w, town, coord, resolve);
        if (!st.hub || st.hub[0] < -4096 || st.hub[1] < -4096 || st.hub[0] > 8192 || st.hub[1] > 8192) continue;
        // The station between its throat ends, 2 px short of each.
        const inset = 2 * UNITS_PER_PX;
        const a: TilePt = st.endA ? [st.endA[0] - st.axis[0] * inset, st.endA[1] - st.axis[1] * inset] : st.hub;
        const b: TilePt = st.endB ? [st.endB[0] + st.axis[0] * inset, st.endB[1] + st.axis[1] * inset] : st.hub;
        for (const run of runs) {
          const hit = run.find((p) => distToSegment(p, a, b) < UNITS_PER_PX);
          if (hit) crossings.push(`${town.name} (tile ${coord.x}/${coord.y})`);
        }
      }
    }
    expect([...new Set(crossings)]).toEqual([]);
  }, 300_000);

  it('every drawn piece of track ends at a throat end or on other track', () => {
    const { w, resolve, compiler } = throated(name);
    expect(looseTrackEnds(w, resolve, STREET_ZOOM, compiler)).toEqual([]);
  }, 300_000);

  it('still runs through the station below the zoom at which the station is drawn', () => {
    const { w, resolve, compiler } = throated(name);
    const { compile } = compiler;
    const missed: string[] = [];
    for (const town of railStations(w)) {
      const centre = lonLatToTileXY(town.lon, town.lat, 8);
      const coord = { z: 8, ...centre };
      const st = stationInTile(w, town, coord, resolve);
      if (!st.hub) continue;
      let nearest = Infinity;
      for (const run of runsOf(compile('rails', coord))) {
        for (let i = 0; i + 1 < run.length; i++) nearest = Math.min(nearest, distToSegment(st.hub, run[i]!, run[i + 1]!));
      }
      if (nearest > UNITS_PER_PX) missed.push(`${town.name}: ${(nearest / UNITS_PER_PX).toFixed(1)} px`);
    }
    expect(missed).toEqual([]);
  }, 300_000);

  it('runs its train services on the track', () => {
    const { w, resolve, compiler } = throated(name);
    const { compile } = compiler;
    const off: string[] = [];
    for (const { coord, town } of tilesRoundStations(w, STREET_ZOOM, 1)) {
      const track = runsOf(compile('rails', coord));
      for (const run of runsOf(compile('rail-services', coord))) {
        for (const p of run) {
          if (p[0] < 0 || p[1] < 0 || p[0] > 4096 || p[1] > 4096) continue;
          let d = Infinity;
          for (const t of track) for (let i = 0; i + 1 < t.length && d > UNITS_PER_PX; i++) d = Math.min(d, distToSegment(p, t[i]!, t[i + 1]!));
          if (d > UNITS_PER_PX) {
            off.push(`near ${town.name} (tile ${coord.x}/${coord.y})`);
            break;
          }
        }
      }
    }
    expect([...new Set(off)]).toEqual([]);
  }, 300_000);

  it('where a station has no throat, its axis changes nothing', () => {
    const { w, plain } = throated(name);
    // Both without throats (stations now have real ones): the same station, one with its axis turned.
    const unthroated: Resolver = (state, s) => {
      const g = plain(state, s);
      const hubs = g.transitHubs;
      return hubs ? { ...g, transitHubs: { ...hubs, railThroatEndsM: { a: 0, b: 0 } } } : g;
    };
    const turned: Resolver = (state, s) => {
      const g = unthroated(state, s);
      const hubs = g.transitHubs;
      return hubs ? { ...g, transitHubs: { ...hubs, railAxisRad: hubs.railAxisRad + 1 } } : g;
    };
    const a = macroLineCompiler(w, unthroated);
    const b = macroLineCompiler(w, turned);
    for (const { coord } of tilesRoundStations(w, STREET_ZOOM, 0)) {
      expect(runsOf(b.compile('rails', coord))).toEqual(runsOf(a.compile('rails', coord)));
    }
  }, 300_000);
});
