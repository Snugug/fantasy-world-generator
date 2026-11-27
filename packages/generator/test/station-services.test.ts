import { describe, expect, it } from 'vitest';
import { isTripServiceId, VICTORIAN_RAIL_PARAMS, type RailService, type Settlement, type WorldState } from '@fantasy-maps/core';
import { buildCitySiteContext } from '../src/city/site-context.js';
import { layoutStation, type StationLayout, type StationServicePath, type StationTrack } from '../src/city/station-layout.js';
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

  // Goods at a depot station (reports/Steam goods working and engine turning.md, G; rule 9c of core
  // rail-stations.ts; owner 2026-11-26: every train works engine first, as railways really did). The
  // main-line goods train leaves the depot's wagons at the station's exchange sidings (G rule 1) and a
  // trip train works the branch (G rule 2); where a station has no exchange sidings, each goods train
  // calling works the branch itself.
  /** The trains that work a depot station's branch: its trip train, or each goods train calling where it has no exchange sidings. */
  const branchWorkers = (st: StationLayout): number[] =>
    st.exchangeSidingTracks.length > 0
      ? [...new Set(st.servicePaths.filter((p) => isTripServiceId(p.serviceId)).map((p) => p.serviceId))]
      : st.calls.filter((c) => c.kind === 'goods' && c.stops).map((c) => c.serviceId);
  const touches = (a: P[], b: P[]): boolean => [a[0]!, a[a.length - 1]!].some((q) => distToLine(q, b) <= 0.5) || [b[0]!, b[b.length - 1]!].some((q) => distToLine(q, a) <= 0.5);
  /** Pieces of `ways` not joined, end to end, to the pieces `seed` picks. */
  const apart = (ways: StationServicePath[], seed: (p: StationServicePath) => boolean): number => {
    const joined = new Set(ways.flatMap((p, i) => (seed(p) ? [i] : [])));
    if (joined.size === 0) return ways.length;
    for (let grew = true; grew; ) {
      grew = false;
      ways.forEach((p, i) => {
        if (joined.has(i)) return;
        if ([...joined].some((j) => touches(p.pts as P[], ways[j]!.pts as P[]))) {
          joined.add(i);
          grew = true;
        }
      });
    }
    return ways.length - joined.size;
  };

  it('draws each goods train calling at a depot station unbroken from the line beyond, and the train working its branch unbroken from the station along the branch to the depot', () => {
    // Owner 2026-11-26: "the freight lines are disconnected from each other". A goods train's pieces at
    // the station all join the line beyond (a piece reaching a throat end); the trip train's all join
    // its way out of the exchange sidings; each piece touches one so joined within half a metre.
    let depots = 0;
    const bad: string[] = [];
    for (const { name, st } of stations) {
      if (st.goodsLayout !== 'depot') continue;
      depots++;
      const branch = st.tracks.findIndex((t) => t.role === 'goods-branch');
      for (const c of st.calls) {
        if (c.kind !== 'goods' || !c.stops) continue;
        const ways = st.servicePaths.filter((p) => p.serviceId === c.serviceId);
        const n = apart(ways, (p) => p.from !== null || p.to !== null);
        if (n > 0) bad.push(`${name}: goods ${c.serviceId}'s way at the station is broken (${n} of ${ways.length} pieces apart)`);
      }
      const workers = branchWorkers(st);
      if (workers.length === 0) bad.push(`${name}: no train works the branch`);
      for (const w of workers) {
        const ways = st.servicePaths.filter((p) => p.serviceId === w);
        if (!ways.some((p) => p.track === branch)) bad.push(`${name}: ${w} not on the branch`);
        const n = isTripServiceId(w)
          ? apart(ways, (p) => st.exchangeSidingTracks.includes(p.track))
          : apart(ways, (p) => p.from !== null || p.to !== null);
        if (n > 0) bad.push(`${name}: ${w}'s way to the depot is broken (${n} of ${ways.length} pieces apart)`);
      }
    }
    expect(depots).toBeGreaterThan(0);
    expect(bad).toEqual([]);
  });

  it('leaves the depot\'s wagons at a depot station\'s exchange sidings: each goods train calling runs to the buffers of the inward and the outward road, and never onto the branch or the depot', () => {
    // G rule 1: the main-line goods "does not run to the quays. It stops at the town station and sets
    // down or collects dock wagons on sidings there".
    let exchanges = 0;
    const bad: string[] = [];
    const near = (a: P, b: P): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.6;
    for (const { name, st } of stations) {
      if (st.goodsLayout !== 'depot' || st.exchangeSidingTracks.length === 0) continue;
      exchanges++;
      const roads = [st.exchangeSidingTracks[0]!, st.exchangeSidingTracks[Math.min(1, st.exchangeSidingTracks.length - 1)]!];
      for (const c of st.calls) {
        if (c.kind !== 'goods' || !c.stops) continue;
        const ways = st.servicePaths.filter((p) => p.serviceId === c.serviceId);
        if (ways.some((p) => st.freightTracks.includes(p.track))) bad.push(`${name}: goods ${c.serviceId} runs onto the branch or depot`);
        for (const r of roads) {
          const buf = st.tracks[r]!.pts[st.tracks[r]!.pts.length - 1] as P;
          if (!ways.some((p) => p.track === r && near(p.pts[p.pts.length - 1] as P, buf))) bad.push(`${name}: goods ${c.serviceId} does not reach the buffers of exchange road ${r}`);
        }
      }
      const trips = branchWorkers(st);
      if (trips.length !== 1) bad.push(`${name}: ${trips.length} trip trains`);
      // G rule 12, "A facing connection needs a run-round loop, or is served on the return trip": a
      // goods train running through both ways passes the exchange unbroken the way its lead faces.
      const lead = st.exchangeTracks.map((i) => st.tracks[i]!).find((t) => t.role === 'goods-lead')!;
      const trailing: Dir = sOf(st, lead.pts[0] as P) > sOf(st, lead.pts[lead.pts.length - 1] as P) ? 'aToB' : 'bToA';
      for (const c of st.calls) {
        if (c.kind !== 'goods' || !c.stops || c.ends.length !== 2 || st.terminus) continue;
        const facing = st.servicePaths.filter((p) => p.serviceId === c.serviceId && p.dir !== trailing && p.role !== 'branch');
        if (!facing.some((p) => p.from !== null && p.to !== null)) bad.push(`${name}: goods ${c.serviceId} does not pass the exchange unbroken the way its lead faces`);
      }
    }
    expect(exchanges).toBeGreaterThan(0);
    expect(bad).toEqual([]);
  });

  it('works a depot engine first with the train that works its branch: onto the branch towards the depot, to the end of the headshunt, set back to the loading platform, and away from the depot over its loop', () => {
    // Owner 2026-11-26: the goods lines did not reach the end of the headshunt or the loading platforms,
    // and a train must never have to run propelled (in reverse) along a line. G rule 15: the trip
    // engine runs round on the depot's loop.
    let depots = 0;
    const bad: string[] = [];
    const near = (a: P, b: P): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.6;
    for (const { name, st } of stations) {
      if (st.goodsLayout !== 'depot') continue;
      depots++;
      const branchIdx = st.tracks.findIndex((t) => t.role === 'goods-branch');
      const branch = st.tracks[branchIdx]!.pts as P[];
      const hsIdx = st.tracks.findIndex((t, i) => t.role === 'headshunt' && st.freightTracks.includes(i));
      const hs = st.tracks[hsIdx]!.pts as P[];
      const bankTracks = new Set(st.platforms.filter((p) => p.kind === 'loading-bank' || p.kind === 'cattle-dock').flatMap((p) => p.tracks));
      for (const w of branchWorkers(st)) {
        const ways = st.servicePaths.filter((p) => p.serviceId === w);
        const runs = (ti: number, from: P, to: P): boolean => ways.some((p) => p.track === ti && near(p.pts[0] as P, from) && near(p.pts[p.pts.length - 1] as P, to));
        if (!runs(branchIdx, branch[0]!, branch[branch.length - 1]!)) bad.push(`${name}: ${w} does not run the branch from the station to the depot`);
        if (!runs(hsIdx, hs[0]!, hs[hs.length - 1]!)) bad.push(`${name}: ${w} does not run to the end of the headshunt`);
        const toBank = ways.some((p) => bankTracks.has(p.track) && near(p.pts[p.pts.length - 1] as P, st.tracks[p.track]!.pts[st.tracks[p.track]!.pts.length - 1] as P));
        if (!toBank) bad.push(`${name}: ${w} is not set back to the loading platform`);
        // Away over the depot's loop: along it to where it rejoins the branch.
        const loopIdx = st.tracks.findIndex((t, i) => t.role === 'run-round' && st.freightTracks.includes(i));
        const lp = st.tracks[loopIdx]?.pts as P[] | undefined;
        const overLoop = lp && ways.some((p) => p.track === loopIdx && near(p.pts[p.pts.length - 1] as P, lp[lp.length - 1]!) && Math.hypot(p.pts[0]![0] - lp[0]![0], p.pts[0]![1] - lp[0]![1]) < 12);
        if (!overLoop) bad.push(`${name}: ${w} does not leave the depot over its loop`);
        // A trip train ends in the outward exchange road, at its buffers.
        if (isTripServiceId(w)) {
          const r = st.exchangeSidingTracks[Math.min(1, st.exchangeSidingTracks.length - 1)]!;
          const buf = st.tracks[r]!.pts[st.tracks[r]!.pts.length - 1] as P;
          if (!ways.some((p) => p.track === r && near(p.pts[p.pts.length - 1] as P, buf))) bad.push(`${name}: trip train does not return to the outward exchange road`);
        }
      }
    }
    expect(depots).toBeGreaterThan(0);
    expect(bad).toEqual([]);
  });

  it('never pushes a goods or trip train along a depot station\'s goods branch, and sets wagons into every dead-end road but a headshunt wagons first, its engine pushing from the end it can leave by', () => {
    // Owner 2026-11-26: engine first, never propelled along a line; a train run into a dead end
    // engine first would leave its engine trapped behind its wagons. G rule 10: pushing only on short
    // siding trips (shunting).
    let moves = 0;
    const bad: string[] = [];
    const near = (a: P, b: P): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.6;
    for (const { name, st } of stations) {
      if (st.goodsLayout !== 'depot') continue;
      const branch = st.tracks.findIndex((t) => t.role === 'goods-branch');
      for (const p of st.servicePaths) {
        if (p.role !== 'branch') continue;
        moves++;
        if (p.track === branch && p.engineLeads === false) bad.push(`${name}: ${p.serviceId} pushed along the goods branch`);
        // Ending at a track's buffers (a far end joined to nothing) with its engine leading.
        const t = st.tracks[p.track]!.pts as P[];
        const end = p.pts[p.pts.length - 1] as P;
        const atEnd = [t[0]!, t[t.length - 1]!].find((q) => near(q, end));
        // A headshunt is run onto engine first and set back from (the engine is never trapped there).
        if (!atEnd || st.tracks[p.track]!.role === 'headshunt') continue;
        const joined = st.tracks.some((o, i) => i !== p.track && distToLine(atEnd, o.pts as P[]) < 0.5);
        if (!joined && p.engineLeads !== false) bad.push(`${name}: ${p.serviceId} runs engine first into the dead end of ${st.tracks[p.track]!.role} ${p.track}`);
      }
    }
    expect(moves).toBeGreaterThan(0);
    expect(bad).toEqual([]);
  });

  it('keeps a track\'s services in one order across it whichever way their trains run, and every path\'s band within its count', () => {
    // A service turning back in a bay runs in and out on it: its band stays on one side (owner
    // 2026-11-26: a goods line vanished under the passenger line it shares a bay with).
    const bad: string[] = [];
    for (const { name, st } of stations) {
      const side = new Map<string, number>();
      for (const p of st.servicePaths) {
        p.bands.forEach(([k, n], i) => {
          if (!(n >= 1) || k < -1e-9 || k > n - 1 + 1e-9) bad.push(`${name}: service ${p.serviceId} band ${k} of ${n}`);
          if (p.endWeights[i] !== 0) return;
          // Band counted from the +y side (the left of a→b travel).
          const fixed = p.dir === 'aToB' ? k : n - 1 - k;
          const key = `${p.track}|${p.serviceId}`;
          const was = side.get(key);
          if (was === undefined) side.set(key, fixed);
          else if (Math.abs(was - fixed) > 1e-9) bad.push(`${name}: service ${p.serviceId} changes band on track ${p.track}`);
        });
      }
    }
    expect([...new Set(bad)]).toEqual([]);
  });
});
