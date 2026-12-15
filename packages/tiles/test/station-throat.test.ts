import { lonLatToTileXY, type Settlement, type WorldState } from '@fantasy-maps/core';
import { describe, expect, it } from 'vitest';
import { RAIL_WORLDS, railWorld } from '../../worldgen/test/helpers/rail-worlds.js';
import { STATION_THROUGH_SCALAR_B, stationTracksApartZoom } from '../src/index.js';
import {
  cutByTileEdge,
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
// the station's running lines end to end. From the zoom at which the station's own tracks can be
// told apart on screen (city-tile.ts stationTracksApartZoom) the bare running track is left out
// between the throat ends; below it the running track still runs through the station (between the
// throat ends as a piece of its own, which the renderer fades out as the station's tracks fade in),
// so the line never has a gap. Train services are the trains calling there: they always run through
// the station along its axis, never cut into staggered stubs. Goods services are drawn apart from
// passenger ones.
//
// Every station is given 140 m and 120 m throats (a terminus 140 m; withThroats), so the claims
// hold for any throat the layouts give.

const THROAT_A = 140;
const THROAT_B = 120;
/** The owner's street zoom; at these worlds' latitudes the station's tracks are not yet told apart there. */
const STREET_ZOOM = 15;

/** The lowest tile zoom at which every station of the world has its own tracks told apart. */
function tracksZoom(w: WorldState): number {
  return Math.max(...railStations(w).map((t) => Math.ceil(stationTracksApartZoom(t.lat, w.meta.planetRadiusMeters))));
}

/** A tile's bare running track (without the pieces drawn through a station to be faded out). */
function bareTrack(features: ReadonlyArray<{ geometry: unknown; tags?: Record<string, unknown> | null | undefined }>): TilePt[][] {
  return runsOf(features.filter((f) => Number(f.tags?.scalarB ?? 0) !== STATION_THROUGH_SCALAR_B));
}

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
    const w = railWorld(name);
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

/** The tile at `z` holding a station's rail hub (a hub can lie some tiles from its town's centre at street zoom). */
function hubTile(w: WorldState, town: Settlement, z: number, resolve: Resolver): { x: number; y: number } {
  const centre = lonLatToTileXY(town.lon, town.lat, z);
  const hub = stationInTile(w, town, centre, resolve).hub;
  return hub ? { x: centre.x + Math.floor(hub[0] / 4096), y: centre.y + Math.floor(hub[1] / 4096) } : centre;
}

/** The station's axis between its throat ends, `insetPx` short of each. */
function between(st: ReturnType<typeof stationInTile>, insetPx: number): [TilePt, TilePt] {
  const hub = st.hub!;
  const inset = insetPx * UNITS_PER_PX;
  return [
    st.endA ? [st.endA[0] - st.axis[0] * inset, st.endA[1] - st.axis[1] * inset] : hub,
    st.endB ? [st.endB[0] + st.axis[0] * inset, st.endB[1] + st.axis[1] * inset] : hub,
  ];
}

const ZOOMS = [
  ['street zoom', () => STREET_ZOOM],
  ['the zoom its tracks are told apart', tracksZoom],
] as const;

describe.each(Object.keys(RAIL_WORLDS))('%s: the line drawn into a station', (name) => {
  it.each(ZOOMS)('reaches its throat ends within 1 px at %s, heading along the station axis, and as bare track ends nowhere else near the station', (_, zoomOf) => {
    const { w, resolve, compiler } = throated(name);
    const { compile } = compiler;
    const zoom = zoomOf(w);
    const problems: string[] = [];
    let ends = 0;
    for (const town of railStations(w)) {
      const centre = hubTile(w, town, zoom, resolve);
      let reached = 0;
      for (let dx = -2; dx <= 2; dx++) {
        for (let dy = -2; dy <= 2; dy++) {
          const coord = { z: zoom, x: centre.x + dx, y: centre.y + dy };
          const st = stationInTile(w, town, coord, resolve);
          if (!st.hub) continue;
          const near = (Math.max(THROAT_A, THROAT_B) + 30) * st.perMetre;
          const bx = Math.max(-128, Math.min(4224, st.hub[0]));
          const by = Math.max(-128, Math.min(4224, st.hub[1]));
          if (Math.hypot(st.hub[0] - bx, st.hub[1] - by) > near) continue;
          const throatEnds = [st.endA, st.endB].filter((e): e is TilePt => e !== null);
          const allRuns = bareTrack(compile('rails', coord));
          for (let ri = 0; ri < allRuns.length; ri++) {
            const run = allRuns[ri]!;
            for (const atStart of [true, false]) {
              const e = atStart ? run[0]! : run[run.length - 1]!;
              if (cutByTileEdge(e)) continue;
              const dHub = Math.hypot(e[0] - st.hub[0], e[1] - st.hub[1]);
              if (dHub > near) continue;
              const at = throatEnds.find((t) => Math.hypot(e[0] - t[0], e[1] - t[1]) <= UNITS_PER_PX);
              if (!at) {
                // A shared-track junction outside the throat on its side lies directly on another track piece.
                const side = (e[0] - st.hub[0]) * st.axis[0] + (e[1] - st.hub[1]) * st.axis[1] >= 0 ? THROAT_A : THROAT_B;
                const onOtherTrack =
                  dHub >= side * st.perMetre - UNITS_PER_PX &&
                  allRuns.some((other, oi) => {
                    if (oi === ri) return false;
                    for (let k = 0; k + 1 < other.length; k++) {
                      if (distToSegment(e, other[k]!, other[k + 1]!) <= UNITS_PER_PX) return true;
                    }
                    return false;
                  });
                if (onOtherTrack) continue;
                problems.push(`${town.name}: track ends ${(dHub / st.perMetre).toFixed(0)} m from the hub, not at a throat end`);
                continue;
              }
              reached++;
              ends++;
              const h = headingAt(run, atStart);
              // A sliver under a pixel from the end to the tile's buffer edge: the neighbouring tile
              // holds the same end with the line behind it and measures its heading.
              if (!h && cutByTileEdge(atStart ? run[run.length - 1]! : run[0]!)) continue;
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

  it('as bare track, is not drawn across the station between its throat ends once its own tracks are told apart', () => {
    const { w, resolve, compiler } = throated(name);
    const { compile } = compiler;
    const crossings: string[] = [];
    for (const { coord } of tilesRoundStations(w, tracksZoom(w), 2, resolve)) {
      const runs = runsOf(compile('rails', coord));
      if (runs.length === 0) continue;
      for (const town of railStations(w)) {
        const st = stationInTile(w, town, coord, resolve);
        if (!st.hub || st.hub[0] < -4096 || st.hub[1] < -4096 || st.hub[0] > 8192 || st.hub[1] > 8192) continue;
        const [a, b] = between(st, 2);
        for (const run of runs) {
          const hit = run.find((p) => distToSegment(p, a, b) < UNITS_PER_PX);
          if (hit) crossings.push(`${town.name} (tile ${coord.x}/${coord.y})`);
        }
      }
    }
    expect([...new Set(crossings)]).toEqual([]);
  }, 300_000);

  it.each(ZOOMS)('every drawn piece of track ends at a throat end, a hub or on other track at %s', (_, zoomOf) => {
    const { w, resolve, compiler } = throated(name);
    expect(looseTrackEnds(w, resolve, zoomOf(w), compiler)).toEqual([]);
  }, 300_000);

  it('runs through the station below the city-approach zoom where station tracks take over, and cuts cleanly at the throat ends from then on (no fade band)', () => {
    const { w, resolve, compiler } = throated(name);
    const { compile } = compiler;
    const missed: string[] = [];
    for (const town of railStations(w)) {
      const below = Math.ceil(stationTracksApartZoom(town.lat, w.meta.planetRadiusMeters)) - 1;
      for (const z of [8, below]) {
        const coord = { z, ...hubTile(w, town, z, resolve) };
        const st = stationInTile(w, town, coord, resolve);
        if (!st.hub) continue;
        const features = compile('rails', coord);
        let nearest = Infinity;
        for (const run of runsOf(features)) {
          for (let i = 0; i + 1 < run.length; i++) nearest = Math.min(nearest, distToSegment(st.hub, run[i]!, run[i + 1]!));
        }
        if (nearest > UNITS_PER_PX) missed.push(`${town.name} at z${z}: ${(nearest / UNITS_PER_PX).toFixed(1)} px`);
      }
    }
    expect(missed).toEqual([]);
  }, 300_000);

  it.each(ZOOMS)('runs its train services through the station at %s: no service ends near a station but at its hub', (_, zoomOf) => {
    const { w, resolve, compiler } = throated(name);
    const { compile } = compiler;
    const stubs: string[] = [];
    const stations = railStations(w);
    for (const { coord } of tilesRoundStations(w, zoomOf(w), 1, resolve)) {
      const runs = runsOf(compile('rail-services', coord));
      if (runs.length === 0) continue;
      for (const town of stations) {
        const st = stationInTile(w, town, coord, resolve);
        if (!st.hub) continue;
        const near = (Math.max(THROAT_A, THROAT_B) + 30) * st.perMetre;
        for (const run of runs) {
          for (const e of [run[0]!, run[run.length - 1]!]) {
            if (cutByTileEdge(e)) continue;
            const d = Math.hypot(e[0] - st.hub[0], e[1] - st.hub[1]);
            if (d <= near && d > UNITS_PER_PX) stubs.push(`${town.name}: a service ends ${(d / st.perMetre).toFixed(0)} m from the hub`);
          }
        }
      }
    }
    expect([...new Set(stubs)]).toEqual([]);
  }, 300_000);

  it.each(ZOOMS)('runs its train services on the track at %s, or between the throat ends on the station axis', (_, zoomOf) => {
    const { w, resolve, compiler } = throated(name);
    const { compile } = compiler;
    const off: string[] = [];
    const stations = railStations(w);
    for (const { coord, town } of tilesRoundStations(w, zoomOf(w), 1, resolve)) {
      const track = runsOf(compile('rails', coord));
      // Each station's axis between its throat ends, where the station's own tracks are drawn.
      for (const t of stations) {
        const st = stationInTile(w, t, coord, resolve);
        if (st.hub && (st.endA || st.endB)) track.push(between(st, 0));
      }
      for (const run of runsOf(compile('rail-services', coord))) {
        for (const p of run) {
          const px = p[0];
          const py = p[1];
          if (px < 0 || py < 0 || px > 4096 || py > 4096) continue;
          let d = Infinity;
          for (const t of track) {
            for (let i = 0; i + 1 < t.length && d > UNITS_PER_PX; i++) {
              const a = t[i]!;
              const b = t[i + 1]!;
              if (
                Math.max(a[0], b[0]) < px - d ||
                Math.min(a[0], b[0]) > px + d ||
                Math.max(a[1], b[1]) < py - d ||
                Math.min(a[1], b[1]) > py + d
              ) {
                continue;
              }
              d = Math.min(d, distToSegment(p, a, b));
            }
          }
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
    const noThroat =
      (turn: number): Resolver =>
      (state, s) => {
        const g = plain(state, s);
        const hubs = g.transitHubs;
        return hubs ? { ...g, transitHubs: { ...hubs, railAxisRad: hubs.railAxisRad + turn, railThroatEndsM: { a: 0, b: 0 } } } : g;
      };
    const a = macroLineCompiler(w, noThroat(0));
    const b = macroLineCompiler(w, noThroat(1));
    for (const { coord } of tilesRoundStations(w, STREET_ZOOM, 0)) {
      expect(runsOf(b.compile('rails', coord))).toEqual(runsOf(a.compile('rails', coord)));
    }
  }, 300_000);
});
