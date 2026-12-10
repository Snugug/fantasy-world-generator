import { lonLatToTileXY, type Settlement, type WorldState } from '@fantasy-maps/core';
import { describe, expect, it } from 'vitest';
import { RAIL_WORLDS, railWorld } from '../../worldgen/test/helpers/rail-worlds.js';
import { serviceLaneCode, stationTracksApartZoom, stripeLeftOffsetPx } from '../src/index.js';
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
// really want to see)." Then: lines must match up with the rail and run into the platforms. From the
// zoom a station's own tracks are shown, every train service is drawn on the track its trains run on:
// on the open line on each running track, and between a station's throat ends along the platform,
// through or bay track it is assigned (generator station-layout.ts `assignStationServices`; tiles
// service-stripes.ts). The open line's bands give way to the station's at the throat ends and the
// two meet there with no gap (owner, repeatedly: no rail gaps), and a service is drawn the same on
// both sides of every tile edge (owner 2026-11-26: lines jumped at tile edges). Checked round every
// station of every rail test world, with the stations' own layouts.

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
    const w = railWorld(name);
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
  const hub = stationInTile(w, town, centre, resolve).hub;
  const c = hub ? { x: centre.x + Math.floor(hub[0] / 4096), y: centre.y + Math.floor(hub[1] / 4096) } : centre;
  const out: Array<{ z: number; x: number; y: number }> = [];
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) out.push({ z, x: c.x + dx, y: c.y + dy });
  return out;
}

/** Where a stripe drawn for a run's end lies on screen (tile units): the end moved left of the run's direction by the stripe's offset. */
function stripeEnd(run: number[][], atStart: boolean, code: number, pxPerMeter: number): TilePt | null {
  const n = run.length;
  const e = atStart ? run[0]! : run[n - 1]!;
  const o = atStart ? run[1]! : run[n - 2]!;
  // Direction of the run at that end, the way it is drawn.
  const dx = atStart ? o[0]! - e[0]! : e[0]! - o[0]!;
  const dy = atStart ? o[1]! - e[1]! : e[1]! - o[1]!;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return null;
  // Tile space is y down: the left of (dx, dy) on screen is (dy, -dx).
  const off = stripeLeftOffsetPx(code, pxPerMeter) * UNITS_PER_PX;
  return [e[0]! + (dy / len) * off, e[1]! - (dx / len) * off];
}

const isService = (f: Feature): boolean => Number(f.tags?.stationService ?? 0) === 1;

describe.each(Object.keys(RAIL_WORLDS))('%s: train services along a station\'s tracks', (name) => {
  it('meet the open line\'s bands at both throat ends, each way, within a pixel', () => {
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
          const sv = Number(f.id);
          for (const run of f.geometry as number[][][]) {
            for (const atStart of [true, false]) {
              const e = atStart ? run[0]! : run[run.length - 1]!;
              if (cutByTileEdge(e as unknown as TilePt)) continue;
              if (isService(f)) {
                // Local goods-yard trip trains (trip === 1) never leave the station onto an open line.
                if (Number(f.tags?.trip ?? 0) === 1) continue;
                // A station path starts on its running line, beside the throat end.
                if (!ends.some((t) => Math.hypot(e[0]! - t[0], e[1]! - t[1]) < 3.5 * st.perMetre)) continue;
                const p = stripeEnd(run, atStart, e[2]!, ppm);
                if (p) station.push({ sv, p });
              } else if (Number(f.tags?.stationThrough ?? 0) !== 1) {
                if (!ends.some((t) => Math.hypot(e[0]! - t[0], e[1]! - t[1]) < 0.1)) continue;
                const lanes = Number(f.tags?.lanes ?? 1);
                const slot = Number(f.tags?.scalarB ?? 0);
                const band = Number(f.tags?.band ?? 0);
                for (const copy of [1, 2] as const) {
                  const code = serviceLaneCode(copy, slot, lanes, band, false);
                  const p = stripeEnd(run, atStart, code, ppm);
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
          if (px > 1) problems.push(`${town.name} z${z}: service ${o.sv}'s open-line band ends ${Number.isFinite(px) ? px.toFixed(1) + ' px from' : 'with no'} station band`);
          else met++;
        }
        for (const s of station) {
          const px = near(s.p, open, s.sv);
          if (px > 1) problems.push(`${town.name} z${z}: service ${s.sv}'s station band starts ${Number.isFinite(px) ? px.toFixed(1) + ' px from' : 'with no'} open-line band`);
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

  it('draws the trains working a goods branch along it, and its depot, from the zoom the branch is drawn, not only once the station\'s tracks are', () => {
    // Owner 2026-11-26: the trip train's line "clearly fades in after you can see the rest of the city
    // infrastructure, it should be visible at the same zoom level as the rest of inner-city major
    // infrastructure". A path on the branch or depot is drawn in every tile the branch is, at once.
    const { w, resolve, compiler } = world(name);
    const missing: string[] = [];
    let checked = 0;
    for (const town of railStations(w)) {
      const geom = resolve(w, town);
      const onBranch = new Set((geom.transitHubs?.railServices?.paths ?? []).filter((p) => p.freight).map((p) => p.serviceId));
      if (onBranch.size === 0) continue;
      const branchZ = Math.min(...geom.streets.filter((st) => st.tier === 'rail-spur' && st.freight).map((st) => st.minZoom));
      for (const z of [Math.max(Math.ceil(branchZ), 12), shownZoom(w, town) - 1]) {
        const seen = new Set<number>();
        for (const coord of tilesRound(w, town, z, resolve)) {
          for (const f of compiler.compile('rail-services', coord) as Feature[]) if (isService(f)) seen.add(Number(f.id));
        }
        checked++;
        for (const sv of onBranch) if (!seen.has(sv)) missing.push(`${town.name} z${z}: ${sv} on the branch not drawn`);
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect(missing).toEqual([]);
  }, 600_000);

  it('draws a service the same on both sides of every tile edge round a station', () => {
    const { w, resolve, compiler } = world(name);
    const problems: string[] = [];
    let checked = 0;
    // Where a run of one tile's piece lies in the strip both tiles draw (the clip buffer), the other
    // tile draws the same service there, on the same line, with the same code.
    const sample = (A: Feature[], B: Feature[], ox: number, oy: number, label: string): void => {
      const aByKey = new Map<string, Feature[]>();
      for (const f of A) {
        const k = `${f.id}|${isService(f)}|${f.tags?.scalarB}`;
        let list = aByKey.get(k);
        if (!list) aByKey.set(k, (list = []));
        list.push(f);
      }
      for (const fb of B) {
        const fa = aByKey.get(`${fb.id}|${isService(fb)}|${fb.tags?.scalarB}`) ?? [];
        const minPx = -96 - ox;
        const maxPx = 4192 - ox;
        const minPy = -96 - oy;
        const maxPy = 4192 - oy;
        for (const run of fb.geometry as number[][][]) {
          for (let k = 0; k + 1 < run.length; k++) {
            const r0 = run[k]!;
            const r1 = run[k + 1]!;
            const r0x = r0[0]!;
            const r0y = r0[1]!;
            const r1x = r1[0]!;
            const r1y = r1[1]!;
            if (
              Math.max(r0x, r1x) < minPx ||
              Math.min(r0x, r1x) > maxPx ||
              Math.max(r0y, r1y) < minPy ||
              Math.min(r0y, r1y) > maxPy
            ) {
              continue;
            }
            for (const t of [0, 0.5]) {
              const qx = r0x + (r1x - r0x) * t + ox;
              const qy = r0y + (r1y - r0y) * t + oy;
              const q: TilePt = [qx, qy];
              if (qx < -96 || qx > 4192 || qy < -96 || qy > 4192 || cutByTileEdge(q)) continue;
              const pCode = (r0[2] ?? 0) + ((r1[2] ?? r0[2] ?? 0) - (r0[2] ?? 0)) * t;
              let ok = false;
              for (const f of fa) {
                for (const ra of f.geometry as number[][][]) {
                  for (let i = 0; i + 1 < ra.length && !ok; i++) {
                    const s0 = ra[i]!;
                    const s1 = ra[i + 1]!;
                    const s0x = s0[0]!;
                    const s0y = s0[1]!;
                    const s1x = s1[0]!;
                    const s1y = s1[1]!;
                    if (
                      Math.max(s0x, s1x) < qx - 1.5 ||
                      Math.min(s0x, s1x) > qx + 1.5 ||
                      Math.max(s0y, s1y) < qy - 1.5 ||
                      Math.min(s0y, s1y) > qy + 1.5
                    ) {
                      continue;
                    }
                    const dx = s1x - s0x;
                    const dy = s1y - s0y;
                    const l2 = dx * dx + dy * dy || 1;
                    const tt = Math.max(0, Math.min(1, ((qx - s0x) * dx + (qy - s0y) * dy) / l2));
                    const d = Math.hypot(s0x + dx * tt - qx, s0y + dy * tt - qy);
                    const code = (s0[2] ?? 0) + ((s1[2] ?? 0) - (s0[2] ?? 0)) * tt;
                    if (d <= 1 && Math.abs(code - pCode) < 1) ok = true;
                  }
                }
              }
              checked++;
              if (!ok) problems.push(`${label}: service ${fb.id} at (${qx.toFixed(0)}, ${qy.toFixed(0)})`);
            }
          }
        }
      }
    };
    const seenEdges = new Set<string>();
    for (const town of railStations(w)) {
      if (!resolve(w, town).transitHubs?.railServices?.paths.length) continue;
      const z = shownZoom(w, town) + 1;
      for (const c of tilesRound(w, town, z, resolve)) {
        const A = compiler.compile('rail-services', c) as Feature[];
        for (const [dx, dy] of [
          [1, 0],
          [0, 1],
        ] as const) {
          const edgeKey = `${z}/${c.x}/${c.y}+${dx}/${dy}`;
          if (seenEdges.has(edgeKey)) continue;
          seenEdges.add(edgeKey);
          const B = compiler.compile('rail-services', { z, x: c.x + dx, y: c.y + dy }) as Feature[];
          sample(A, B, dx * 4096, dy * 4096, `${town.name} z${z} ${c.x},${c.y}+${dx},${dy}`);
          sample(B, A, -dx * 4096, -dy * 4096, `${town.name} z${z} ${c.x + dx},${c.y + dy}-${dx},${dy}`);
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect([...new Set(problems)].slice(0, 20)).toEqual([]);
  }, 600_000);
});
