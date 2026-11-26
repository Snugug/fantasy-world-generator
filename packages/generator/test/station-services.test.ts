import { describe, expect, it } from 'vitest';
import { VICTORIAN_RAIL_PARAMS, type RailService, type Settlement, type WorldState } from '@fantasy-maps/core';
import { buildCitySiteContext } from '../src/city/site-context.js';
import { layoutStation, type StationLayout, type StationTrack } from '../src/city/station-layout.js';
import { OWNER_WORLD, railWorld } from './helpers/rail-worlds.js';

// Train services at street zoom (owner 2026-11-26: "When we zoom in, rail lines disappear from the
// rail network, meaning I can't actually see what lines go to which platforms"). Each service is
// assigned the track it uses at each station, per direction of travel along the station's axis
// (station-layout.ts `assignStationServices`), and given a path along it for drawing. Checked at
// every station of the owner's world, and at made-up stations busy enough for several platform
// tracks a direction, through tracks and bays.

type P = [number, number];
type Dir = 'aToB' | 'bToA';

const d = VICTORIAN_RAIL_PARAMS.trackSpacingM;

function distToSeg(p: P, a: P, b: P): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
function distToLine(p: P, pts: readonly P[]): number {
  let m = Infinity;
  for (let i = 0; i < pts.length - 1; i++) m = Math.min(m, distToSeg(p, pts[i]!, pts[i + 1]!));
  return m;
}
/** Station coordinates: s along a→b from the hub, y across (left of a→b). */
const sOf = (st: StationLayout, p: P): number => (p[0] - st.hub[0]) * st.u[0] + (p[1] - st.hub[1]) * st.u[1];
const yOf = (st: StationLayout, p: P): number => (p[0] - st.hub[0]) * st.l[0] + (p[1] - st.hub[1]) * st.l[1];
const meanY = (st: StationLayout, t: StationTrack): number => t.pts.reduce((a, p) => a + yOf(st, p as P), 0) / t.pts.length;
const left = (dir: Dir): number => (dir === 'aToB' ? 1 : -1);

/** A call's trains travel both ways along the axis: through, or in and back out by one end. */
const DIRS: readonly Dir[] = ['aToB', 'bToA'];
const MAIN = new Set(['running', 'platform', 'through', 'bay']);
function assigned(st: StationLayout, serviceId: number, dir: Dir): StationTrack[] {
  return st.tracks.filter((t) => MAIN.has(t.role) && t.services?.some((x) => x.serviceId === serviceId && x.dir === dir));
}
/** Where the station's goods are reached from: the yard's sidings, else the goods branch's start. */
function goodsSide(st: StationLayout): number | null {
  const sidings = st.tracks.filter((t, i) => t.role === 'siding' && !st.freightTracks.includes(i));
  if (sidings.length > 0) return Math.sign(sidings.reduce((a, t) => a + meanY(st, t), 0));
  const branch = st.tracks.find((t) => t.role === 'goods-branch');
  return branch ? Math.sign(yOf(st, branch.pts[0] as P)) : null;
}

/** Problems with the services' tracks at a station: rules 1–4 of `assignStationServices`. */
function ruleBreaches(name: string, st: StationLayout): string[] {
  const bad: string[] = [];
  const g = goodsSide(st);
  // A service is one line at the station: on a track at most once each way (its short workings ride with it).
  for (const t of st.tracks) {
    const keys = (t.services ?? []).map((x) => `${x.serviceId} ${x.dir}`);
    if (new Set(keys).size !== keys.length) bad.push(`${name}: a service twice on one ${t.role} track`);
  }
  for (const c of st.calls) {
    if (!(c.trainsPerDay > 0)) continue;
    const through = c.ends.length === 2 && !st.terminus;
    for (const dir of DIRS) {
      const all = assigned(st, c.serviceId, dir);
      if (all.length === 0) {
        bad.push(`${name}: service ${c.serviceId} has no track ${dir}`);
        continue;
      }
      if (through) {
        // A service may also turn back here (a short working, in a bay): its through trains use its direction's tracks.
        const own = st.tracks.filter((t) => (t.role === 'platform' || t.role === 'running' || t.role === 'through') && meanY(st, t) * left(dir) > 0);
        const hasThrough = own.some((t) => t.role === 'through');
        const on = all.filter((t) => own.includes(t));
        if (on.length === 0) bad.push(`${name}: service ${c.serviceId} runs through ${dir} on no track of its direction`);
        if (c.kind === 'goods' && c.stops) {
          if (g !== null) {
            const best = Math.max(...own.map((t) => meanY(st, t) * g));
            if (!on.some((t) => Math.abs(meanY(st, t) * g - best) < 0.01)) bad.push(`${name}: goods ${c.serviceId} ${dir} not on its direction's track nearest the goods`);
          }
        } else if (!c.stops && hasThrough) {
          if (!on.some((t) => t.role === 'through')) bad.push(`${name}: service ${c.serviceId} passes ${dir} off the through track`);
        } else if (c.stops && !on.some((t) => t.role === 'platform' || t.role === 'running')) {
          bad.push(`${name}: service ${c.serviceId} stops ${dir} off a platform track`);
        }
      } else if (c.kind === 'passenger') {
        const e = st.terminus ? 'a' : c.ends[0]!;
        const baysHere = st.tracks.filter((t) => t.role === 'bay' && Math.abs(sOf(st, (e === 'a' ? t.pts[0] : t.pts[t.pts.length - 1]) as P)) > st.platformEndsM[e]);
        if (baysHere.length > 0 && !all.some((t) => baysHere.includes(t))) bad.push(`${name}: service ${c.serviceId} turns back at ${e} off its bays`);
      }
    }
  }
  return bad;
}

/** Problems with the services' paths: on track, from throat end to throat end on their direction's running line. */
function pathBreaches(name: string, st: StationLayout): string[] {
  const bad: string[] = [];
  const lines = st.tracks.map((t) => t.pts as P[]);
  for (const p of st.servicePaths) {
    const pts = p.pts as P[];
    if (p.endWeights.length !== pts.length) bad.push(`${name}: path of ${p.serviceId} has ${p.endWeights.length} weights for ${pts.length} points`);
    pts.forEach((q, k) => {
      const end: 'a' | 'b' = sOf(st, q) < 0 ? 'a' : 'b';
      // At a single-track end a path runs up to half a track spacing to the left of travel (rule).
      const slack = 0.05 + (!st.doubleTrackAt[end] ? (Math.abs(p.endWeights[k]!) * d) / 2 : 0);
      if (Math.min(...lines.map((l) => distToLine(q, l))) > slack) bad.push(`${name}: path of ${p.serviceId} off the station's track`);
    });
    for (const [end, q, travel] of [
      [p.from, pts[0]!, p.dir],
      [p.to, pts[pts.length - 1]!, p.dir],
    ] as const) {
      if (end === null) continue;
      const s = sOf(st, q);
      const want = end === 'a' ? -st.throatEndsM.a : st.throatEndsM.b;
      // The running line of its direction at a double end; at a single end, moved as above.
      const runY = (left(travel) * d) / 2;
      if (Math.abs(s - want) > 0.05 || Math.abs(yOf(st, q) - runY) > 0.05) bad.push(`${name}: path of ${p.serviceId} ${p.dir} does not meet throat end ${end} on its running line`);
    }
  }
  return [...new Set(bad)];
}

// ---- A made-up through station busy enough for two platform tracks a direction, a through track
// each way (expresses pass), a bay (a short working turns back) and a goods yard.
const SID = 1;
const settlement = {
  id: SID,
  name: 'Busyford',
  cellId: 0,
  administrativeTier: 'municipal',
  economy: { surplusDeficit: { grain: 3650 } },
} as unknown as Settlement;
const routeEnds = (r: number): readonly [number, number] | undefined => (r === 10 ? [2, SID] : r === 11 ? [SID, 3] : undefined);
const approaches = [
  { routeId: 10, bearingRad: Math.PI },
  { routeId: 11, bearingRad: 0 },
];
const svc = (id: number, over: Partial<RailService>): RailService => ({
  id,
  stationIds: [2, SID, 3],
  routeIds: [10, 11],
  kind: 'passenger',
  trainsPerDay: 30,
  ...over,
});
function busyStation(services: RailService[], terminus = false): StationLayout {
  return layoutStation({
    settlement,
    railServices: services,
    routeEnds,
    approaches: terminus ? [approaches[0]!] : approaches,
    hub: [0, 0],
    axisRad: 0,
    townNormal: [0, 1],
    terminus,
    goodsTarget: null,
    isWet: () => false,
  });
}
const BUSY: RailService[] = [
  ...[0, 1, 2, 3, 4, 5, 6, 7].map((k) => svc(1 + k, { trainsPerDay: 30 - k })),
  ...[0, 1, 2, 3, 4, 5].map((k) => svc(9 + k, { stationIds: [2, 3], pattern: 'express', trainsPerDay: 29 - k })),
  svc(15, { stationIds: [2, SID], routeIds: [10], trainsPerDay: 12 }),
  svc(16, { kind: 'goods', trainsPerDay: 2 }),
  svc(17, { kind: 'goods', stationIds: [2, SID], routeIds: [10], trainsPerDay: 1 }),
];

describe('a busy made-up through station', () => {
  const st = busyStation(BUSY);

  it('is laid out with two platform tracks a direction, a through track each way, a bay and a goods yard', () => {
    expect(st.plan.platformTracks).toEqual({ aToB: 2, bToA: 2 });
    expect(st.plan.throughTracks).toBe(1);
    expect(st.plan.bays.a).toBeGreaterThan(0);
    expect(st.goodsLayout).toBe('yard');
  });

  it('gives every service a track each way, by rules 1–4', () => {
    expect(ruleBreaches('Busyford', st)).toEqual([]);
  });

  it('balances the stopping trains of a direction over its platform tracks: the busier carries at most one service more than its share', () => {
    for (const dir of ['aToB', 'bToA'] as const) {
      const platforms = st.tracks.filter((t) => t.role === 'platform' && meanY(st, t) * left(dir) > 0);
      const loadOf = (t: StationTrack): number =>
        (t.services ?? [])
          .filter((x) => x.dir === dir)
          .reduce((a, x) => {
            const c = st.calls.find((k) => k.serviceId === x.serviceId && k.ends.length === 2)!;
            return a + c.trainsPerDay * (c.kind === 'goods' ? VICTORIAN_RAIL_PARAMS.goodsPathWeight : 1);
          }, 0);
      const loads = platforms.map(loadOf);
      expect(loads.every((x) => x > 0)).toBe(true);
      expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(30);
    }
  });

  it('draws every service from throat end to throat end on the track it uses', () => {
    expect(pathBreaches('Busyford', st)).toEqual([]);
  });

  it('as a terminus, turns every train back in a face, goods in the one nearest the yard', () => {
    const term = busyStation(BUSY.map((sv) => ({ ...sv, stationIds: [2, SID], routeIds: [10], pattern: undefined })), true);
    expect(term.terminus).toBe(true);
    expect(ruleBreaches('Busyford terminus', term)).toEqual([]);
    expect(pathBreaches('Busyford terminus', term)).toEqual([]);
  });
});

describe('services at the stations of the owner world', () => {
  const world: WorldState = railWorld(OWNER_WORLD);
  const ids = new Set<number>();
  for (const sv of world.railServices ?? []) for (const id of sv.stationIds) ids.add(id);
  const stations: Array<{ name: string; st: StationLayout }> = [];
  for (const s of world.settlements) {
    if (!ids.has(s.id)) continue;
    const ctx = buildCitySiteContext(world, s);
    if (ctx.station) stations.push({ name: s.name, st: ctx.station });
  }

  it('gives every service calling at a station a track there in each direction it travels, by rules 1–4', () => {
    expect(stations.length).toBeGreaterThan(50);
    expect(stations.flatMap(({ name, st }) => ruleBreaches(name, st))).toEqual([]);
  });

  it('draws each service along the track it uses, from the throat end it comes in by to the one it leaves by', () => {
    expect(stations.flatMap(({ name, st }) => pathBreaches(name, st))).toEqual([]);
  });

  it('draws the goods trains calling at a station with a goods depot along the goods branch', () => {
    let depots = 0;
    const bad: string[] = [];
    for (const { name, st } of stations) {
      if (st.goodsLayout !== 'depot') continue;
      depots++;
      const branch = st.tracks.findIndex((t) => t.role === 'goods-branch');
      for (const c of st.calls) {
        if (c.kind !== 'goods' || !c.stops) continue;
        if (!st.servicePaths.some((p) => p.serviceId === c.serviceId && p.track === branch)) bad.push(`${name}: goods ${c.serviceId} not on the branch`);
      }
    }
    expect(depots).toBeGreaterThan(0);
    expect(bad).toEqual([]);
  });
});
