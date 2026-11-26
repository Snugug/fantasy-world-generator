import { lonLatToTileXY, type Settlement, type WorldState } from '@fantasy-maps/core';
import { describe, expect, it } from 'vitest';
import { RAIL_WORLDS } from '../../generator/test/helpers/rail-worlds.js';
import { stationTracksApartZoom, stripeLeftOffsetPx } from '../src/index.js';
import {
  cutByTileEdge,
  geometryResolver,
  macroLineCompiler,
  railStations,
  stationInTile,
  UNITS_PER_PX,
  type MacroLineCompiler,
  type Resolver,
  type TilePt,
} from './helpers/rail-tiles.js';

// Owner, 2026-11-26: "When we zoom in, rail lines disappear from the rail network, meaning I can't
// actually see what lines go to which platforms, etc... in the zoomed-in view (where a player may
// really want to see)." From the zoom a station's own tracks are shown, every train service is drawn
// as a stripe beside the track it uses: on the open line a stripe each way, and between a station's
// throat ends along the platform, through or bay track it is assigned (generator station-layout.ts
// `assignStationServices`; tiles service-stripes.ts). The open line's stripes give way to the
// station's at the throat ends and the two meet there with no gap (owner, repeatedly: no rail gaps).
// Checked round every station of every rail test world, with the stations' own layouts.

type Feature = { id?: number | string; geometry: unknown; tags?: Record<string, unknown> };

interface World {
  w: WorldState;
  resolve: Resolver;
  compiler: MacroLineCompiler;
}
const worlds = new Map<string, World>();
function world(name: string): World {
  let t = worlds.get(name);
  if (!t) {
    const w = RAIL_WORLDS[name]!();
    const resolve = geometryResolver();
    worlds.set(name, (t = { w, resolve, compiler: macroLineCompiler(w, resolve) }));
  }
  return t;
}

/** The zoom from which a station's own tracks are wholly shown in every tile drawn at it. */
function shownZoom(w: WorldState, town: Settlement): number {
  return Math.ceil(stationTracksApartZoom(town.lat, w.meta.planetRadiusMeters));
}

/** Tiles round a station's rail hub at z (a hub can lie some tiles from its town's centre). */
function tilesRound(w: WorldState, town: Settlement, z: number, resolve: Resolver): Array<{ z: number; x: number; y: number }> {
  const centre = lonLatToTileXY(town.lon, town.lat, z);
  const hub = stationInTile(w, town, { z, ...centre }, resolve).hub;
  const c = hub ? { x: centre.x + Math.floor(hub[0] / 4096), y: centre.y + Math.floor(hub[1] / 4096) } : centre;
  const out: Array<{ z: number; x: number; y: number }> = [];
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) out.push({ z, x: c.x + dx, y: c.y + dy });
  return out;
}

/** Where a stripe drawn for a run's end lies on screen (tile units): the end moved left of the run's direction by the stripe's offset. */
function stripeEnd(run: number[][], atStart: boolean, code: number, pxPerMeter: number, express: boolean): TilePt | null {
  const n = run.length;
  const e = atStart ? run[0]! : run[n - 1]!;
  const o = atStart ? run[1]! : run[n - 2]!;
  // Direction of the run at that end, the way it is drawn.
  const dx = atStart ? o[0]! - e[0]! : e[0]! - o[0]!;
  const dy = atStart ? o[1]! - e[1]! : e[1]! - o[1]!;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return null;
  // Tile space is y down: the left of (dx, dy) on screen is (dy, -dx).
  const off = stripeLeftOffsetPx(code, pxPerMeter, express) * UNITS_PER_PX;
  return [e[0]! + (dy / len) * off, e[1]! - (dx / len) * off];
}

const isService = (f: Feature): boolean => Number(f.tags?.stationService ?? 0) === 1;

describe.each(Object.keys(RAIL_WORLDS))('%s: train services along a station\'s tracks', (name) => {
  it('meet the open line\'s stripes at both throat ends, each way, within a pixel', () => {
    const { w, resolve, compiler } = world(name);
    const problems: string[] = [];
    let met = 0;
    for (const town of railStations(w)) {
      const z = shownZoom(w, town) + 1;
      const hubs = resolve(w, town).transitHubs;
      if (!hubs?.railServices?.paths.length) continue;
      for (const coord of tilesRound(w, town, z, resolve)) {
        const st = stationInTile(w, town, coord, resolve);
        const ppm = st.perMetre / UNITS_PER_PX;
        const ends = [st.endA, st.endB].filter((e): e is TilePt => e !== null && e[0] >= 0 && e[1] >= 0 && e[0] < 4096 && e[1] < 4096);
        if (ends.length === 0) continue;
        const features = compiler.compile('rail-services', coord) as Feature[];
        // Every stripe end at each throat end: the open line's (both copies) and the station's.
        const open: Array<{ sv: number; p: TilePt }> = [];
        const station: Array<{ sv: number; p: TilePt }> = [];
        for (const f of features) {
          const express = Number(f.tags?.express ?? 0) === 1;
          const sv = Number(f.id);
          for (const run of f.geometry as number[][][]) {
            for (const atStart of [true, false]) {
              const e = atStart ? run[0]! : run[run.length - 1]!;
              if (cutByTileEdge(e as unknown as TilePt)) continue;
              if (isService(f)) {
                // A station path starts on its running line, beside the throat end.
                if (!ends.some((t) => Math.hypot(e[0]! - t[0], e[1]! - t[1]) < 3.5 * st.perMetre)) continue;
                const p = stripeEnd(run, atStart, e[2]!, ppm, express);
                if (p) station.push({ sv, p });
              } else if (Number(f.tags?.stationThrough ?? 0) !== 1) {
                if (!ends.some((t) => Math.hypot(e[0]! - t[0], e[1]! - t[1]) < 0.1)) continue;
                const lanes = Number(f.tags?.lanes ?? 1);
                const slot = Number(f.tags?.scalarB ?? 0);
                for (const copy of [1, 2] as const) {
                  const code = copy * 10_000 + 100 * lanes + Math.round(2 * slot + 50);
                  const p = stripeEnd(run, atStart, code, ppm, express);
                  if (p) open.push({ sv, p });
                }
              }
            }
          }
        }
        const near = (a: TilePt, list: Array<{ sv: number; p: TilePt }>, sv: number): number =>
          Math.min(Infinity, ...list.filter((x) => x.sv === sv).map((x) => Math.hypot(a[0] - x.p[0], a[1] - x.p[1]) / UNITS_PER_PX));
        for (const o of open) {
          const px = near(o.p, station, o.sv);
          if (px > 1) problems.push(`${town.name} z${z}: service ${o.sv}'s open-line stripe ends ${Number.isFinite(px) ? px.toFixed(1) + ' px from' : 'with no'} station stripe`);
          else met++;
        }
        for (const s of station) {
          const px = near(s.p, open, s.sv);
          if (px > 1) problems.push(`${town.name} z${z}: service ${s.sv}'s station stripe starts ${Number.isFinite(px) ? px.toFixed(1) + ' px from' : 'with no'} open-line stripe`);
        }
      }
    }
    expect(met).toBeGreaterThan(0);
    expect([...new Set(problems)]).toEqual([]);
  }, 600_000);

  it('draw every service running through a station along its tracks, from the zoom they are shown', () => {
    const { w, resolve, compiler } = world(name);
    const missing: string[] = [];
    let drawn = 0;
    for (const town of railStations(w)) {
      const hubs = resolve(w, town).transitHubs;
      if (!hubs?.railHubMeters || !(hubs.railThroatEndsM.a > 0)) continue;
      // Every service whose line is drawn through the station (its calls, and the stations its stretches end at).
      const through = new Set<number>();
      const ends = new Map<number, number[]>();
      for (const r of w.routes) if (r.medium === 'rail') ends.set(r.id, [r.fromSettlementId, r.toSettlementId]);
      for (const sv of w.railServices ?? []) {
        for (const p of [sv, ...(sv.shortWorkings ?? [])]) {
          if (p.stationIds.includes(town.id) || p.routeIds.some((r) => ends.get(r)?.includes(town.id))) through.add(sv.id);
        }
      }
      for (const z of [shownZoom(w, town), 18]) {
        const seen = new Set<number>();
        for (const coord of tilesRound(w, town, z, resolve)) {
          for (const f of compiler.compile('rail-services', coord) as Feature[]) if (isService(f)) seen.add(Number(f.id));
        }
        for (const sv of through) {
          if (seen.has(sv)) drawn++;
          else missing.push(`${town.name} z${z}: service ${sv}`);
        }
      }
    }
    expect(drawn).toBeGreaterThan(0);
    expect(missing).toEqual([]);
  }, 600_000);
});
