import { describe, expect, it } from 'vitest';
import {
  CITY_METER_SCALE,
  engineLengthFor,
  goodsTrainLengthFor,
  platformFaces,
  stationBuildingSize,
  VICTORIAN_RAIL_PARAMS,
  type WorldState,
} from '@fantasy-maps/core';
import { synthesizeSettlementGeometry } from '../src/index.js';
import { railMainLineServiceIds, railStretchCapacities } from '../src/rail-capacity.js';
import { buildCitySiteContext, type CitySiteContext } from '../src/city/site-context.js';
import { stationGoodsTonnesPerDay, TRACK_HALF_WIDTH_M, type StationLayout } from '../src/city/station-layout.js';
import { RAIL_WORLDS, railWorld } from './helpers/rail-worlds.js';

// Station siting, building, goods stations and holding loops (owner, 2026-11-25): no station on
// water; the building sized from the plan and clear of the tracks; a separate goods station on a
// freight branch where the goods rule says; refuge loops where the capacity rule says. Rules: core
// rail-stations.ts (rules 9, 11, 12). Checked at every station of every rail test world.

type P = [number, number];
const PARAMS = VICTORIAN_RAIL_PARAMS;

interface Station {
  name: string;
  ctx: CitySiteContext;
  st: StationLayout;
}

const cache = new Map<string, { world: WorldState; stations: Station[] }>();
function stationsOf(name: string): { world: WorldState; stations: Station[] } {
  let v = cache.get(name);
  if (v) return v;
  const world = railWorld(name);
  const ids = new Set<number>();
  for (const sv of world.railServices ?? []) for (const id of sv.stationIds) ids.add(id);
  const stations: Station[] = [];
  for (const s of world.settlements) {
    if (!ids.has(s.id)) continue;
    const ctx = buildCitySiteContext(world, s);
    if (ctx.station) stations.push({ name: s.name, ctx, st: ctx.station });
  }
  v = { world, stations };
  cache.set(name, v);
  return v;
}

function distToSeg(p: P, a: P, b: P): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
function distToLine(p: P, pts: readonly P[]): number {
  let d = Infinity;
  for (let i = 0; i < pts.length - 1; i++) d = Math.min(d, distToSeg(p, pts[i]!, pts[i + 1]!));
  return d;
}
function pointInRing(p: P, ring: readonly P[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function densify(pts: readonly P[], step: number): P[] {
  const out: P[] = [pts[0]!];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}
/** Points along a track and either side of it at its half width. */
function trackGround(pts: readonly P[]): P[] {
  const out: P[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const nx = (-(b[1] - a[1]) / len) * TRACK_HALF_WIDTH_M;
    const ny = ((b[0] - a[0]) / len) * TRACK_HALF_WIDTH_M;
    for (const p of densify([a, b], 4)) out.push(p, [p[0] + nx, p[1] + ny], [p[0] - nx, p[1] - ny]);
  }
  return out;
}
/** Points round a ring and across it. */
function ringGround(ring: readonly P[]): P[] {
  const out = densify([...ring, ring[0]!], 4);
  let cx = 0;
  let cy = 0;
  for (const p of ring) {
    cx += p[0] / ring.length;
    cy += p[1] / ring.length;
  }
  out.push([cx, cy]);
  return out;
}
const local = (st: StationLayout, p: P): P => {
  const dx = p[0] - st.hub[0];
  const dy = p[1] - st.hub[1];
  return [dx * st.u[0] + dy * st.u[1], dx * st.l[0] + dy * st.l[1]];
};
const MAIN_ROLES = new Set(['running', 'platform', 'bay', 'through', 'run-round']);
/** Whether a point lies on one of a track's bridges (within its half width). */
function onBridge(t: StationLayout['tracks'][number], p: P): boolean {
  return (t.bridges ?? []).some((b) => distToLine(p, b as P[]) <= TRACK_HALF_WIDTH_M + 0.01);
}
function lengthOf(pts: readonly P[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
  return len;
}
/** Metres along a polyline to the point on it nearest p. */
function alongLine(pts: readonly P[], p: P): number {
  let best = Infinity;
  let at = 0;
  let run = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const t = len > 1e-9 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / (len * len))) : 0;
    const d = Math.hypot(p[0] - a[0] - t * (b[0] - a[0]), p[1] - a[1] - t * (b[1] - a[1]));
    if (d < best) {
      best = d;
      at = run + t * len;
    }
    run += len;
  }
  return at;
}

const WORLDS = Object.keys(RAIL_WORLDS);

describe('stations stand on dry land', () => {
  // Owner 2026-11-26: a dock branch may cross a river on a bridge (rule 9d), never the sea or a lake.
  it.each(WORLDS)('%s: no track, platform, yard, branch, depot, building or forecourt of any station on a river, lake or the sea, bar a freight branch on its river bridge', (name) => {
    const { stations } = stationsOf(name);
    expect(stations.length).toBeGreaterThan(20);
    const bad: string[] = [];
    for (const { name: town, ctx, st } of stations) {
      const wet = (p: P) => ctx.isInOceanOrLake(p[0], p[1]) || ctx.isInRiver(p[0], p[1], 0);
      for (const t of st.tracks) {
        const off = trackGround(t.pts as P[]).filter(wet);
        if (off.some((p) => !onBridge(t, p) || ctx.isInOceanOrLake(p[0], p[1]))) bad.push(`${town}: ${t.role}`);
      }
      for (const pf of st.platforms) if (ringGround(pf.ring as P[]).some(wet)) bad.push(`${town}: ${pf.kind}`);
      if (st.goodsShed && ringGround(st.goodsShed as P[]).some(wet)) bad.push(`${town}: goods shed`);
      if (st.building) {
        if (ringGround(st.building.ring as P[]).some(wet)) bad.push(`${town}: building`);
        if (ringGround(st.building.forecourt as P[]).some(wet)) bad.push(`${town}: forecourt`);
      }
    }
    expect([...new Set(bad)]).toEqual([]);
  });
});

describe('the station building follows the plan', () => {
  it.each(WORLDS)('%s: every station has a building sized by its platform faces, platform length and town tier, clear of every track and platform', (name) => {
    const { stations } = stationsOf(name);
    const bad: string[] = [];
    for (const { name: town, ctx, st } of stations) {
      const b = st.building;
      if (!b) {
        bad.push(`${town}: no building`);
        continue;
      }
      const size = stationBuildingSize(platformFaces(st.plan, st.terminus), st.plan.platformLengthM, PARAMS, ctx.settlement.administrativeTier);
      expect(b.lengthM, town).toBeCloseTo(size.lengthM, 6);
      expect(b.depthM, town).toBeCloseTo(size.depthM, 6);
      expect(b.forecourtDepthM, town).toBeCloseTo(size.forecourtDepthM, 6);
      const r = b.ring as P[];
      const e = [Math.hypot(r[1]![0] - r[0]![0], r[1]![1] - r[0]![1]), Math.hypot(r[2]![0] - r[1]![0], r[2]![1] - r[1]![1])];
      expect(Math.max(...e), town).toBeCloseTo(Math.max(size.lengthM, size.depthM), 3);
      expect(Math.min(...e), town).toBeCloseTo(Math.min(size.lengthM, size.depthM), 3);
      const ground = [...ringGround(b.ring as P[]), ...ringGround(b.forecourt as P[])];
      for (const p of ground) {
        if (st.tracks.some((t) => distToLine(p, t.pts as P[]) < TRACK_HALF_WIDTH_M)) bad.push(`${town}: building on a track`);
        if (st.platforms.some((pf) => pointInRing(p, pf.ring as P[]))) bad.push(`${town}: building on a platform`);
      }
    }
    expect([...new Set(bad)]).toEqual([]);
  });
});

describe('goods stations and freight branches', () => {
  it.each(WORLDS)('%s: a separate goods station exactly where the goods rule says, laid on a freight branch', (name) => {
    const { stations } = stationsOf(name);
    const fallbacks: string[] = [];
    for (const { name: town, ctx, st } of stations) {
      const tonnes = stationGoodsTonnesPerDay(ctx.settlement);
      const goods = st.plan.goods;
      if (goods.kind === 'none') continue;
      const sidings = Math.max(1, Math.ceil(tonnes / PARAMS.goodsTonnesPerSiding - 1e-9));
      const quay = ctx.harborWaterfront?.anchorPoint;
      const quayM = quay ? Math.hypot(quay[0] - st.hub[0], quay[1] - st.hub[1]) : null;
      const expected =
        sidings > PARAMS.maxYardSidings
          ? 'sidings'
          : quayM !== null && quayM >= PARAMS.dockBranchMinDistanceM && sidings >= PARAMS.dockBranchMinSidings
            ? 'dock'
            : null;
      expect(goods.separateReason, town).toBe(expected);
      expect(goods.kind, town).toBe(expected ? 'separate' : 'yard');
      // Laid on a freight branch, unless no branch to a depot exists on dry land clear of the plaza
      // (the quays across a river): then a yard, with the reason recorded.
      if (!expected) expect(st.goodsFallback, town).toBe(null);
      expect(st.goodsLayout, town).toBe(expected && !st.goodsFallback ? 'depot' : 'yard');
      if (st.goodsFallback) fallbacks.push(town);
    }
    // Most separate goods stations get their branch.
    const separate = stations.filter((s) => s.st.plan.goods.kind === 'separate').length;
    expect(fallbacks.length, fallbacks.join(', ')).toBeLessThanOrEqual(separate / 2);
  });

  it.each(WORLDS)('%s: a freight branch leaves a station track by a trailing connection and its depot sidings are entered by reversing', (name) => {
    const { stations } = stationsOf(name);
    for (const { name: town, st } of stations) {
      if (st.goodsLayout !== 'depot') continue;
      const tracks = st.tracks.map((t) => t.pts as P[]);
      const branchIdx = st.tracks.findIndex((t) => t.role === 'goods-branch');
      expect(branchIdx, town).toBeGreaterThanOrEqual(0);
      const branch = tracks[branchIdx]!;
      const main = st.tracks.filter((t) => MAIN_ROLES.has(t.role)).map((t) => t.pts as P[]);
      // The connection off the station: the branch itself, or the lead to its reversing neck, starts on
      // a station track with its toe nearer the platforms and heads outwards (trains pass and set back).
      const neck = st.tracks.find((t, i) => t.role === 'goods-lead' && !st.freightTracks.includes(i))?.pts as P[] | undefined;
      const lead = neck ?? branch;
      expect(main.some((m) => distToLine(lead[0]!, m) < 0.05), `${town}: joins a station track`).toBe(true);
      // Heads out from its toe: the connection's first 10 m run away from the platforms (the branch
      // beyond may curve back past them to its depot).
      const next = lead.find((p) => Math.hypot(p[0] - lead[0]![0], p[1] - lead[0]![1]) >= 10) ?? lead[lead.length - 1]!;
      expect(Math.abs(local(st, next)[0]), `${town}: heads out`).toBeGreaterThan(Math.abs(local(st, lead[0]!)[0]));
      if (neck) expect(distToLine(branch[0]!, neck), `${town}: branch trails off the neck`).toBeLessThan(0.05);
      // At the depot: the branch ends at the neck, a headshunt runs on beyond it, and every siding
      // leaves back the other way, so wagons are set back into them.
      const J = branch[branch.length - 1]!;
      const arrive = branch[branch.length - 2]!;
      const depot = st.freightTracks.filter((i) => i !== branchIdx).map((i) => ({ role: st.tracks[i]!.role, pts: tracks[i]! }));
      const hs = depot.find((t) => t.role === 'headshunt');
      expect(hs, `${town}: depot headshunt`).toBeDefined();
      expect(Math.hypot(hs!.pts[0]![0] - J[0], hs!.pts[0]![1] - J[1]), town).toBeLessThan(0.05);
      const hd: P = [hs!.pts[1]![0] - J[0], hs!.pts[1]![1] - J[1]];
      expect(hd[0] * (J[0] - arrive[0]) + hd[1] * (J[1] - arrive[1]), `${town}: runs on onto the headshunt`).toBeGreaterThan(0);
      const sidings = depot.filter((t) => t.role === 'siding');
      expect(sidings.length, town).toBe(Math.min(st.plan.goods.sidings, 12));
      for (const sd of sidings) {
        const far = sd.pts[sd.pts.length - 1]!;
        expect(hd[0] * (far[0] - J[0]) + hd[1] * (far[1] - J[1]), `${town}: siding leaves back from the neck`).toBeLessThan(0);
        // Joined at its neck end to another depot track or the neck.
        const near = sd.pts[0]!;
        const joined = Math.hypot(near[0] - J[0], near[1] - J[1]) < 0.05 || sidings.some((o) => o !== sd && distToLine(near, o.pts) < 0.05);
        expect(joined, `${town}: siding joined`).toBe(true);
      }
    }
  });

  it.each(WORLDS)('%s: no building stands on a freight branch or its depot', (name) => {
    const { world, stations } = stationsOf(name);
    const bad: string[] = [];
    let depots = 0;
    for (const { name: town, ctx, st } of stations) {
      if (st.goodsLayout !== 'depot') continue;
      depots++;
      const geom = synthesizeSettlementGeometry(world, ctx.settlement);
      const freight = st.freightTracks.map((i) => st.tracks[i]!.pts as P[]);
      const shed = st.goodsShed as P[] | null;
      for (const bld of geom.buildings) {
        const ring: P[] = [];
        for (let i = 0; i + 1 < bld.ring.length; i += 2) ring.push([bld.ring[i]! / CITY_METER_SCALE, bld.ring[i + 1]! / CITY_METER_SCALE]);
        if (shed && bld.kind === 'warehouse' && ring.every((p) => shed.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.5))) continue;
        for (const p of densify([...ring, ring[0]!], 2)) {
          if (freight.some((t) => distToLine(p, t) < TRACK_HALF_WIDTH_M - 0.6)) bad.push(`${town}: building on the freight branch or depot`);
        }
      }
    }
    expect([...new Set(bad)]).toEqual([]);
    expect(depots).toBeGreaterThanOrEqual(0);
  });
});

describe('refuge loops where the capacity rule says', () => {
  it.each(WORLDS)('%s: a station has refuge loops exactly where a double-track stretch out of it asks for them, each joined to the line at both ends', (name) => {
    const { world, stations } = stationsOf(name);
    const caps = railStretchCapacities(world);
    for (const { name: town, ctx, st } of stations) {
      const asked = [...caps.values()].some(
        (c) => (c.fromId === ctx.settlement.id || c.toId === ctx.settlement.id) && !c.singleTrack && c.refugeLoopsAtEnds > 0,
      );
      const planned = st.plan.refugeLoops.aToB + st.plan.refugeLoops.bToA;
      expect(planned > 0, town).toBe(asked);
      const loops = st.tracks.filter((t) => t.role === 'refuge').map((t) => t.pts as P[]);
      // Loops are laid only at an end met by double track (rule 13); a terminus is left by its a end.
      const drawn = (st.doubleTrackAt.a ? st.plan.refugeLoops.bToA : 0) + (!st.terminus && st.doubleTrackAt.b ? st.plan.refugeLoops.aToB : 0);
      expect(loops.length, town).toBe(drawn);
      const others = st.tracks.filter((t) => t.role !== 'refuge').map((t) => t.pts as P[]);
      for (const lp of loops) {
        for (const end of [lp[0]!, lp[lp.length - 1]!]) {
          const onLine = [...others, ...loops.filter((o) => o !== lp)].some((o) => distToLine(end, o) < 0.05);
          expect(onLine, `${town}: refuge loop joined at both ends`).toBe(true);
        }
        // Long enough to hold the era's longest goods train.
        const straight = lp.filter((p) => Math.abs(local(st, p)[1]) > Math.abs(local(st, lp[0]!)[1]) + PARAMS.trackSpacingM - 0.05);
        if (straight.length >= 2) {
          const len = Math.abs(local(st, straight[straight.length - 1]!)[0] - local(st, straight[0]!)[0]);
          expect(len, town).toBeGreaterThan(PARAMS.goodsTonnesPerTrain / PARAMS.wagonTonnes * PARAMS.wagonLengthM);
        }
      }
    }
  });

  it('more trains on the owner world never give a station fewer refuge loops or a stretch fewer holding points', () => {
    const world = railWorld(WORLDS.find((w) => w.startsWith('owner'))!);
    const base = railStretchCapacities(world);
    for (const factor of [1.5, 2, 4]) {
      const busy = railStretchCapacities({
        ...world,
        railServices: (world.railServices ?? []).map((sv) => ({ ...sv, trainsPerDay: Math.ceil(sv.trainsPerDay * factor) })),
      });
      for (const [id, c] of base) {
        expect(busy.get(id)!.holdingPoints, `stretch ${id}`).toBeGreaterThanOrEqual(c.holdingPoints);
        expect(busy.get(id)!.refugeLoopsAtEnds, `stretch ${id}`).toBeGreaterThanOrEqual(c.refugeLoopsAtEnds);
      }
    }
  });
});

// Owner 2026-11-25 (polish after a browser review): main lines double, branches single (rule 13);
// platforms as long as the longest train calling (rule 8); a dock branch drawn at every city zoom
// and on dry land.
describe('track and train length follow the line class', () => {
  it.each(WORLDS)('%s: every stretch a main-line service runs over is double, and each station end has the track of the stretches it meets', (name) => {
    const { world, stations } = stationsOf(name);
    const caps = railStretchCapacities(world);
    const main = railMainLineServiceIds(world);
    const bad: string[] = [];
    for (const sv of world.railServices ?? []) {
      if (!main.has(sv.id)) continue;
      for (const rid of sv.routeIds) if (caps.get(rid)?.singleTrack) bad.push(`stretch ${rid} of main-line service ${sv.id} is single`);
    }
    for (const { name: town, ctx, st } of stations) {
      const own = [...caps.values()].filter((c) => c.fromId === ctx.settlement.id || c.toId === ctx.settlement.id);
      // A station all of whose stretches are single is single at both ends; all double, double at both.
      if (own.length > 0 && own.every((c) => c.singleTrack) && (st.doubleTrackAt.a || st.doubleTrackAt.b)) bad.push(`${town}: double on single stretches`);
      if (own.length > 0 && own.every((c) => !c.singleTrack) && !(st.doubleTrackAt.a && st.doubleTrackAt.b)) bad.push(`${town}: single on double stretches`);
    }
    expect(bad).toEqual([]);
  });

  it.each(WORLDS)('%s: a station a main-line train stops at has platforms long enough for it; every platform holds a branch train', (name) => {
    const { stations } = stationsOf(name);
    const train = (carriages: number) => carriages * PARAMS.carriageLengthM + (PARAMS.engineLengthM ?? 15) + PARAMS.platformMarginM;
    for (const { name: town, st } of stations) {
      const mainStops = st.calls.some((c) => c.kind === 'passenger' && c.stops && c.mainLine);
      expect(st.plan.platformLengthM, town).toBeGreaterThanOrEqual(train(mainStops ? PARAMS.carriagesPerMainTrain : PARAMS.carriagesPerBranchTrain) - 1e-6);
    }
  });
});

describe('dock branches at every city zoom, on dry land', () => {
  it.each(WORLDS)('%s: a station with a goods depot has its branch and depot tracks marked freight from the lowest city zoom, none crossing water', (name) => {
    const { world, stations } = stationsOf(name);
    const bad: string[] = [];
    for (const { name: town, ctx, st } of stations) {
      if (st.goodsLayout !== 'depot') continue;
      const geom = synthesizeSettlementGeometry(world, ctx.settlement);
      const freight = geom.streets.filter((s) => s.freight);
      if (freight.length === 0) bad.push(`${town}: no freight tracks drawn`);
      for (const s of freight) {
        if (s.tier !== 'rail-spur') bad.push(`${town}: freight on a ${s.tier}`);
        if (s.minZoom > 7) bad.push(`${town}: freight drawn only from z${s.minZoom}`);
      }
      for (const ti of st.freightTracks) {
        const t = st.tracks[ti]!;
        for (const p of densify(t.pts as P[], 4)) {
          if (!ctx.isDry(p[0], p[1], 0) && (!onBridge(t, p) || ctx.isInOceanOrLake(p[0], p[1]))) bad.push(`${town}: ${t.role} in water`);
        }
      }
      // A bridge carries the branch over a river only (never the sea or a lake), no longer than the era allows.
      for (const t of st.tracks) {
        for (const b of t.bridges ?? []) {
          if (t.role !== 'goods-branch') bad.push(`${town}: bridge on a ${t.role}`);
          if (lengthOf(b as P[]) > PARAMS.branchBridgeMaxSpanM + 1e-6) bad.push(`${town}: bridge ${lengthOf(b as P[]).toFixed(0)} m`);
          if (densify(b as P[], 2).some((p) => ctx.isInOceanOrLake(p[0], p[1]))) bad.push(`${town}: bridge over the sea or a lake`);
          if (!densify(b as P[], 2).some((p) => ctx.isInRiver(p[0], p[1], 0))) bad.push(`${town}: bridge over no river`);
        }
      }
      // Each river bridge is drawn: a deck beneath the track over it, at every city zoom like the branch.
      const bridges = st.tracks.flatMap((t) => t.bridges ?? []).length;
      const decks = geom.streets.filter((x) => x.railBridge);
      if (decks.length !== bridges) bad.push(`${town}: ${bridges} bridges, ${decks.length} decks drawn`);
      for (const x of decks) if (!x.freight || x.tier !== 'rail-spur' || x.minZoom > 7) bad.push(`${town}: bridge deck not drawn with the branch`);
    }
    expect([...new Set(bad)]).toEqual([]);
  });
});

// Owner 2026-11-26 (Tirilmar): the depot's headshunt was too short to draw a rake out of a siding;
// the depot stood across the river from the quays it served; and the branch's one-way junction and
// dead-end depot left trains no way to get their engine to the front again. Rules 6 and 9c–9d of
// core rail-stations.ts. Checked at every goods depot of every rail test world.
describe('goods depots at the quays, worked engine first', () => {
  const freightOf = (st: StationLayout, role: string): P[][] =>
    st.freightTracks.filter((i) => st.tracks[i]!.role === role).map((i) => st.tracks[i]!.pts as P[]);

  it.each(WORLDS)("%s: a dock branch's depot stands on the quays' side of any water: reached from the quays' edge over dry land", (name) => {
    const { stations } = stationsOf(name);
    const bad: string[] = [];
    for (const { name: town, ctx, st } of stations) {
      if (st.goodsLayout !== 'depot' || st.plan.goods.separateReason !== 'dock') continue;
      const hw = ctx.harborWaterfront!;
      const q: P = [hw.anchorPoint[0] - hw.waterNormal[0] * 12, hw.anchorPoint[1] - hw.waterNormal[1] * 12];
      const branch = freightOf(st, 'goods-branch')[0]!;
      const J = branch[branch.length - 1]!;
      // Flood the dry ground (10 m cells) from the depot's neck, within a box round it and the quays.
      const cell = 10;
      const pad = 300;
      const bx0 = Math.min(J[0], q[0]) - pad;
      const by0 = Math.min(J[1], q[1]) - pad;
      const nx = Math.ceil((Math.max(J[0], q[0]) + pad - bx0) / cell);
      const ny = Math.ceil((Math.max(J[1], q[1]) + pad - by0) / cell);
      const wet = (i: number, j: number): boolean => {
        const x = bx0 + (i + 0.5) * cell;
        const y = by0 + (j + 0.5) * cell;
        return ctx.isInOceanOrLake(x, y) || ctx.isInRiver(x, y, 0);
      };
      const cellOf = (p: P): [number, number] => [Math.floor((p[0] - bx0) / cell), Math.floor((p[1] - by0) / cell)];
      const [qi, qj] = cellOf(q);
      const start = cellOf(J);
      const seen = new Uint8Array(nx * ny);
      seen[start[1] * nx + start[0]] = 1;
      const queue: Array<[number, number]> = [start];
      let reached = false;
      while (queue.length > 0 && !reached) {
        const [i, j] = queue.pop()!;
        if (Math.abs(i - qi) <= 1 && Math.abs(j - qj) <= 1) reached = true;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const a = i + di;
          const b = j + dj;
          if (a < 0 || b < 0 || a >= nx || b >= ny || seen[b * nx + a]) continue;
          seen[b * nx + a] = 1;
          if (!wet(a, b)) queue.push([a, b]);
        }
      }
      if (!reached) bad.push(`${town}: depot across the water from the quays`);
    }
    expect(bad).toEqual([]);
  });

  it.each(WORLDS)("%s: a depot has a run-round loop on its branch's approach, each road holding the era's longest goods train", (name) => {
    const { stations } = stationsOf(name);
    const train = goodsTrainLengthFor(PARAMS);
    const bad: string[] = [];
    for (const { name: town, st } of stations) {
      if (st.goodsLayout !== 'depot') continue;
      const branch = freightOf(st, 'goods-branch')[0]!;
      const loops = freightOf(st, 'run-round');
      if (loops.length !== 1) {
        bad.push(`${town}: ${loops.length} depot loops`);
        continue;
      }
      const loop = loops[0]!;
      const ends = [loop[0]!, loop[loop.length - 1]!];
      if (ends.some((p) => distToLine(p, branch) > 0.05)) bad.push(`${town}: depot loop not joined to the branch at both ends`);
      // The branch between the loop's turnouts and the loop road itself each hold a goods train.
      const main = Math.abs(alongLine(branch, ends[1]!) - alongLine(branch, ends[0]!));
      if (main < train) bad.push(`${town}: depot loop's main road ${main.toFixed(0)} m`);
      if (lengthOf(loop) < train) bad.push(`${town}: depot loop road ${lengthOf(loop).toFixed(0)} m`);
      // On the approach: short of the branch's end at the depot's neck.
      if (ends.some((p) => alongLine(branch, p) > lengthOf(branch) - 1)) bad.push(`${town}: depot loop beyond the neck`);
    }
    expect(bad).toEqual([]);
  });

  it.each(WORLDS)("%s: a depot's headshunt holds the engine and the longest siding's rake", (name) => {
    const { stations } = stationsOf(name);
    const bad: string[] = [];
    for (const { name: town, st } of stations) {
      if (st.goodsLayout !== 'depot') continue;
      const hs = freightOf(st, 'headshunt')[0]!;
      const longest = Math.max(...freightOf(st, 'siding').map(lengthOf));
      const need = longest + engineLengthFor(PARAMS) + PARAMS.platformMarginM;
      if (lengthOf(hs) < need - 1e-6) bad.push(`${town}: headshunt ${lengthOf(hs).toFixed(0)} m < ${need.toFixed(0)} m`);
    }
    expect(bad).toEqual([]);
  });

  it.each(WORLDS)("%s: a reversing neck holds a goods train beyond the branch's points", (name) => {
    const { stations } = stationsOf(name);
    const train = goodsTrainLengthFor(PARAMS);
    const bad: string[] = [];
    for (const { name: town, st } of stations) {
      if (st.goodsLayout !== 'depot') continue;
      const neck = st.tracks.find((t, i) => t.role === 'goods-lead' && !st.freightTracks.includes(i))?.pts as P[] | undefined;
      if (!neck) continue;
      const branch = freightOf(st, 'goods-branch')[0]!;
      const beyond = lengthOf(neck) - alongLine(neck, branch[0]!);
      if (beyond < train) bad.push(`${town}: reversing neck ${beyond.toFixed(0)} m beyond the branch's points`);
    }
    expect(bad).toEqual([]);
  });

  it.each(WORLDS)("%s: a station whose goods go to a depot has a run-round loop holding a goods train on the track the branch leaves, between its platforms and the branch's turnout", (name) => {
    const { stations } = stationsOf(name);
    const train = goodsTrainLengthFor(PARAMS);
    const bad: string[] = [];
    for (const { name: town, st } of stations) {
      if (st.goodsLayout !== 'depot') continue;
      if (!st.plan.runRound || !st.plan.runRoundFor.branch) bad.push(`${town}: plan has no run-round for the branch`);
      const neck = st.tracks.find((t, i) => t.role === 'goods-lead' && !st.freightTracks.includes(i))?.pts as P[] | undefined;
      const toe = (neck ?? freightOf(st, 'goods-branch')[0]!)[0]!;
      const toeAlong = local(st, toe)[0];
      // The station track the branch's turnout is on.
      const carriers = st.tracks
        .filter((t, i) => !st.freightTracks.includes(i) && t.role !== 'goods-lead' && distToLine(toe, t.pts as P[]) < 0.05)
        .map((t) => t.pts as P[]);
      const fits = st.tracks
        .filter((t, i) => t.role === 'run-round' && !st.freightTracks.includes(i))
        .map((t) => t.pts as P[])
        .some((lp) => {
          const ends = [lp[0]!, lp[lp.length - 1]!];
          const onCarrier = carriers.some((c) => c !== lp && ends.every((p) => distToLine(p, c) < 0.05));
          const shortOfToe = ends.every((p) => Math.sign(local(st, p)[0]) === Math.sign(toeAlong) && Math.abs(local(st, p)[0]) <= Math.abs(toeAlong));
          const holds = Math.abs(local(st, ends[1]!)[0] - local(st, ends[0]!)[0]) >= train && lengthOf(lp) >= train;
          return onCarrier && shortOfToe && holds;
        });
      if (!fits) bad.push(`${town}: no goods run-round loop on the track the branch leaves, short of its turnout`);
    }
    expect(bad).toEqual([]);
  });
});
