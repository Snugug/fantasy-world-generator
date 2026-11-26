import { describe, expect, it } from 'vitest';
import { CITY_METER_SCALE, stationsAlongService, VICTORIAN_RAIL_PARAMS, type RealizedSettlementGeometry, type WorldState } from '@fantasy-maps/core';
import { synthesizeSettlementGeometry } from '../src/index.js';
import { buildCitySiteContext, type CitySiteContext } from '../src/city/site-context.js';
import { TRACK_HALF_WIDTH_M, type StationLayout } from '../src/city/station-layout.js';
import { CITY_STYLE_PROFILES } from '../src/city/style-profiles.js';
import { OWNER_WORLD, railWorld } from './helpers/rail-worlds.js';

// Station layout (owner, 2026-11-25: "a rail station and its surrounding lines [should] look and feel
// realistic"; all rulings "go with the research", reports/Railway station layout and freight.md and
// reports/Train frequency and platform need.md). Checked at every station of the owner's world.

type P = [number, number];

interface Station {
  name: string;
  ctx: CitySiteContext;
  st: StationLayout;
  geom: RealizedSettlementGeometry;
}

function stationsOf(world: WorldState): Station[] {
  const ids = new Set<number>();
  for (const sv of world.railServices ?? []) for (const id of sv.stationIds) ids.add(id);
  const out: Station[] = [];
  for (const s of world.settlements) {
    if (!ids.has(s.id)) continue;
    const ctx = buildCitySiteContext(world, s);
    if (!ctx.station) continue;
    out.push({ name: s.name, ctx, st: ctx.station, geom: synthesizeSettlementGeometry(world, s) });
  }
  return out;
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
function decode(buf: Int16Array): P[] {
  const out: P[] = [];
  for (let i = 0; i + 1 < buf.length; i += 2) out.push([buf[i]! / CITY_METER_SCALE, buf[i + 1]! / CITY_METER_SCALE]);
  return out;
}
/** Station coordinates: along the axis towards the a end (as transitHubs gives it), and across. */
function alongToA(st: Station, p: P): number {
  const h = st.geom.transitHubs.railHubMeters!;
  const ax = st.geom.transitHubs.railAxisRad;
  return (p[0] - h[0]) * Math.cos(ax) + (p[1] - h[1]) * Math.sin(ax);
}
function across(st: Station, p: P): number {
  const h = st.geom.transitHubs.railHubMeters!;
  const ax = st.geom.transitHubs.railAxisRad;
  return -(p[0] - h[0]) * Math.sin(ax) + (p[1] - h[1]) * Math.cos(ax);
}

const PASSENGER = new Set(['side', 'island']);
const MAIN_ROLES = new Set(['running', 'platform', 'bay', 'through', 'run-round', 'crossover']);

describe('stations laid out from their trains', () => {
  const world = railWorld(OWNER_WORLD);
  const stations = stationsOf(world);

  it('the owner world has stations to check, among them termini and through stations', () => {
    expect(stations.length).toBeGreaterThan(50);
    expect(stations.some((s) => s.st.terminus)).toBe(true);
    expect(stations.some((s) => !s.st.terminus)).toBe(true);
  });

  it('every station draws exactly its laid-out tracks (rail-spur) and platforms (platform ground)', () => {
    for (const s of stations) {
      expect(s.geom.streets.filter((x) => x.tier === 'rail-spur').length, s.name).toBe(s.st.tracks.length);
      expect(s.geom.groundAreas.filter((g) => g.kind === 'platform').length, s.name).toBe(s.st.platforms.length);
    }
  });

  it('a station calls every service that runs through it: passenger trains stop unless an express passes it, short workings turn back at their ends', () => {
    const bad: string[] = [];
    const ends = new Map<number, readonly [number, number]>();
    for (const r of world.routes) if (r.medium === 'rail') ends.set(r.id, [r.fromSettlementId, r.toSettlementId]);
    let expressPasses = 0;
    for (const s of stations) {
      const id = s.ctx.settlement.id;
      for (const sv of world.railServices ?? []) {
        const along = stationsAlongService(sv, (r) => ends.get(r));
        const here = along.find((x) => x.stationId === id);
        const call = s.st.calls.find((c) => c.serviceId === sv.id && c.trainsPerDay === (sv.trainsPerDay > 0 ? sv.trainsPerDay : c.trainsPerDay));
        if (!here) continue;
        if (!call) {
          bad.push(`${s.name}: no call for service ${sv.id}`);
          continue;
        }
        if (sv.kind === 'passenger' && call.stops !== here.stops) bad.push(`${s.name}: service ${sv.id} stops wrongly`);
        if (sv.pattern === 'express' && !here.stops) expressPasses++;
        for (const sw of sv.shortWorkings ?? []) {
          if (!(sw.trainsPerDay > 0)) continue;
          const k = sw.stationIds.indexOf(id);
          if (k !== 0 && k !== sw.stationIds.length - 1) continue;
          const turn = s.st.calls.find((c) => c.serviceId === sv.id && c.trainsPerDay === sw.trainsPerDay && c.ends.length === 1);
          if (!turn) bad.push(`${s.name}: short working of ${sv.id} does not turn back here`);
        }
      }
    }
    expect([...new Set(bad)]).toEqual([]);
    // The owner world's mail express passes stations (rail-service-patterns.ts).
    expect(expressPasses).toBeGreaterThan(0);
  });

  it('every platform lies straight beside each track it serves, along its whole length, and on no track', () => {
    const bad: string[] = [];
    const tracks = (s: Station) => s.st.tracks;
    for (const s of stations) {
      for (const pf of s.st.platforms) {
        const ring = pf.ring;
        // The two long edges.
        const e = [
          [ring[0]!, ring[1]!],
          [ring[2]!, ring[3]!],
          [ring[1]!, ring[2]!],
          [ring[3]!, ring[0]!],
        ] as Array<[P, P]>;
        const len = (q: [P, P]) => Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]);
        const long = len(e[0]!) >= len(e[2]!) ? [e[0]!, e[1]!] : [e[2]!, e[3]!];
        for (const ti of pf.tracks) {
          const t = tracks(s)[ti]!.pts as P[];
          // Some long edge has every point within half a track width plus a margin of this track.
          const beside = long.some((edge) =>
            densify(edge, 2).every((p) => distToLine(p, t) <= TRACK_HALF_WIDTH_M + 0.3),
          );
          expect(beside, `${s.name}: ${pf.kind} platform beside its track`).toBe(true);
        }
        // No track's centreline passes within a sleeper's half-length of the platform.
        for (const t of tracks(s)) {
          for (const p of densify(t.pts as P[], 1)) {
            const inside = pointInRing(p, ring);
            const edgeD = Math.min(...e.map((q) => distToSeg(p, q[0], q[1])));
            if (inside || edgeD < 0.9) bad.push(`${s.name}: ${t.role} track on a ${pf.kind} platform`);
          }
        }
      }
    }
    expect([...new Set(bad)]).toEqual([]);
  });

  it('platform tracks and bays are as many as the plan gives, and a through station with two through services at Victorian frequencies has one platform track a direction', () => {
    for (const s of stations) {
      const count = (role: string) => s.st.tracks.filter((t) => t.role === role).length;
      const plan = s.st.plan;
      if (s.st.terminus) {
        const faces = Math.max(1, plan.bays.a + plan.bays.b + Math.max(plan.platformTracks.aToB, plan.platformTracks.bToA));
        expect(count('bay'), s.name).toBe(faces);
        expect(count('platform'), s.name).toBe(0);
      } else {
        expect(count('platform'), s.name).toBe(plan.platformTracks.aToB + plan.platformTracks.bToA);
        expect(count('bay'), s.name).toBe(plan.bays.a + plan.bays.b);
        expect(count('through'), s.name).toBe(plan.throughTracks * 2);
      }
    }
    // Two services running through at 9 and 12 trains a day each way.
    const busy: WorldState = {
      ...world,
      railServices: (world.railServices ?? []).map((sv, i) => ({ ...sv, trainsPerDay: i % 2 === 0 ? 9 : 12 })),
    };
    let checked = 0;
    for (const s of stations) {
      if (s.st.terminus) continue;
      const ctx = buildCitySiteContext(busy, s.ctx.settlement);
      const calls = ctx.station!.calls;
      if (calls.length !== 2 || !calls.every((c) => c.ends.length === 2)) continue;
      checked++;
      expect(ctx.station!.tracks.filter((t) => t.role === 'platform').length, s.name).toBe(2);
      expect(ctx.station!.tracks.filter((t) => t.role === 'through').length, s.name).toBe(0);
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('throat ends lie on the axis at the distances in transitHubs, where the running lines end, and nothing is drawn beyond them', () => {
    const bad: string[] = [];
    const d = VICTORIAN_RAIL_PARAMS.trackSpacingM;
    for (const s of stations) {
      const { a, b } = s.geom.transitHubs.railThroatEndsM;
      expect(a, s.name).toBeGreaterThan(0);
      if (s.st.terminus) expect(b, s.name).toBe(0);
      else expect(b, s.name).toBeGreaterThan(0);
      const ends: P[] = [];
      for (const [ti, t] of s.st.tracks.entries()) {
        // A freight branch and its depot run out beyond the throats, into the town.
        if (s.st.freightTracks.includes(ti)) continue;
        for (const p of t.pts as P[]) {
          const al = alongToA(s, p);
          if (al > a + 0.01) bad.push(`${s.name}: ${t.role} beyond throat a`);
          if (b > 0 && al < -b - 0.01) bad.push(`${s.name}: ${t.role} beyond throat b`);
        }
        ends.push(t.pts[0] as P, t.pts[t.pts.length - 1] as P);
      }
      for (const [dist, label] of [[a, 'a'], [-b, 'b']] as const) {
        if (dist === 0) continue;
        const lines = s.st.doubleTrackAt[label] ? [d / 2, -d / 2] : [0];
        for (const y of lines) {
          const hit = ends.some((p) => Math.abs(alongToA(s, p) - dist) < 0.01 && Math.abs(across(s, p) - y) < 0.01);
          expect(hit, `${s.name}: running line ${y} ends at throat ${label}`).toBe(true);
        }
      }
    }
    expect([...new Set(bad)]).toEqual([]);
  });

  it('every station track reaches the running lines at a throat end through turnouts no sharper than 1 in N', () => {
    const bad: string[] = [];
    const maxSlope = 1 / VICTORIAN_RAIL_PARAMS.stationTurnoutN;
    for (const s of stations) {
      const tracks = s.st.tracks.map((t) => t.pts as P[]);
      // No segment of a station or yard track runs at more than 1 in N to the axis.
      s.st.tracks.forEach((t, i) => {
        // A freight branch and its depot lie along the branch, not along the station's axis.
        if (s.st.freightTracks.includes(i)) return;
        const pts = tracks[i]!;
        for (let k = 0; k + 1 < pts.length; k++) {
          const dl = Math.abs(alongToA(s, pts[k + 1]!) - alongToA(s, pts[k]!));
          const dy = Math.abs(across(s, pts[k + 1]!) - across(s, pts[k]!));
          if (dl + dy < 0.05) continue;
          if (dy / Math.max(dl, 1e-9) > maxSlope + 1e-3) bad.push(`${s.name}: ${t.role} sharper than 1 in N`);
        }
      });
      // Joined: a track's end lies on another track (a turnout) or at a throat end, and every track is
      // reached from the throat ends.
      const { a, b } = s.geom.transitHubs.railThroatEndsM;
      const atThroat = (p: P) =>
        (Math.abs(alongToA(s, p) - a) < 0.01 || (b > 0 && Math.abs(alongToA(s, p) + b) < 0.01));
      const reached = new Set<number>();
      tracks.forEach((pts, i) => {
        if (atThroat(pts[0]!) || atThroat(pts[pts.length - 1]!)) reached.add(i);
      });
      let grew = true;
      while (grew) {
        grew = false;
        tracks.forEach((pts, i) => {
          if (reached.has(i)) return;
          for (const j of reached) {
            const other = tracks[j]!;
            const joins =
              distToLine(pts[0]!, other) < 0.05 ||
              distToLine(pts[pts.length - 1]!, other) < 0.05 ||
              distToLine(other[0]!, pts) < 0.05 ||
              distToLine(other[other.length - 1]!, pts) < 0.05;
            if (joins) {
              reached.add(i);
              grew = true;
              break;
            }
          }
        });
      }
      s.st.tracks.forEach((t, i) => expect(reached.has(i), `${s.name}: ${t.role} joined to the line`).toBe(true));
    }
    expect([...new Set(bad)]).toEqual([]);
  });

  it('goods sidings are entered from one end by reversing, through one lead, and lie off the running lines', () => {
    const bad: string[] = [];
    let yards = 0;
    for (const s of stations) {
      if (s.st.goodsLayout !== 'yard') continue;
      yards++;
      const main = s.st.tracks.filter((t) => MAIN_ROLES.has(t.role)).map((t) => t.pts as P[]);
      const leads = s.st.tracks.filter((t) => t.role === 'goods-lead');
      expect(leads.length, s.name).toBe(1);
      const lead = leads[0]!.pts as P[];
      // The lead leaves a station track with its points facing in (toe nearer the platforms), so a
      // train from that end passes it and reverses in.
      const toe = lead[0]!;
      const heel = lead[lead.length - 1]!;
      expect(main.some((m) => distToLine(toe, m) < 0.05), `${s.name}: lead joins a station track`).toBe(true);
      expect(Math.abs(alongToA(s, heel)), `${s.name}: lead heads out`).toBeGreaterThan(Math.abs(alongToA(s, toe)));
      const yard = s.st.tracks.filter((t) => t.role === 'siding' || t.role === 'headshunt').map((t) => t.pts as P[]);
      for (const y of yard) {
        // Off the running lines and station tracks: clear of them by a track width at least.
        for (const p of densify(y, 2)) {
          for (const m of main) if (distToLine(p, m) <= 2 * TRACK_HALF_WIDTH_M) bad.push(`${s.name}: yard on the line`);
        }
        // Each yard track has one free end (buffer stop) and one joined to the yard.
        const free = [y[0]!, y[y.length - 1]!].filter(
          (p) => !s.st.tracks.some((t) => (t.pts as P[]) !== y && distToLine(p, t.pts as P[]) < 0.05),
        );
        expect(free.length, `${s.name}: siding dead end`).toBe(1);
      }
    }
    expect(yards).toBeGreaterThan(0);
    expect([...new Set(bad)]).toEqual([]);
  });

  // Owner 2026-11-25: a street crossing the running lines outside the platforms and throats keeps
  // going, over a bridge on double track or on the level on a single-track branch end; nothing else of
  // the station is crossed.
  it('no building, landmark or street stands on the tracks, platforms, throats or goods yard; streets cross only the plain running lines, by a bridge on double track', () => {
    const bad: string[] = [];
    for (const s of stations) {
      const tracks = s.st.tracks.map((t) => t.pts as P[]);
      const pfs = s.st.platforms.map((p) => p.ring as P[]);
      const shed = s.st.goodsShed as P[] | null;
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const pts of [...tracks, ...pfs]) {
        for (const p of pts) {
          x0 = Math.min(x0, p[0]);
          y0 = Math.min(y0, p[1]);
          x1 = Math.max(x1, p[0]);
          y1 = Math.max(y1, p[1]);
        }
      }
      // Track segments in 16 m cells (any reach used below is under 8 m).
      const cell = 16;
      // Streets cross a freight branch at level crossings or run along it (owner 2026-11-25; L,
      // Weymouth harbour tramway), so its own line is left out of the street check.
      const grid = new Map<string, Array<[P, P, boolean, boolean]>>();
      const platEnd = Math.max(s.st.platformEndsM.a, s.st.platformEndsM.b);
      const alongU = (p: P): number => (p[0] - s.st.hub[0]) * s.st.u[0] + (p[1] - s.st.hub[1]) * s.st.u[1];
      for (const [ti, t] of tracks.entries()) {
        const role = s.st.tracks[ti]!.role;
        const branch = role === 'goods-branch';
        // Plain running line or refuge loop, beyond the platforms.
        const plain = role === 'running' || role === 'refuge';
        for (let i = 0; i + 1 < t.length; i++) {
          const a = t[i]!;
          const b = t[i + 1]!;
          for (let gx = Math.floor((Math.min(a[0], b[0]) - 8) / cell); gx <= Math.floor((Math.max(a[0], b[0]) + 8) / cell); gx++) {
            for (let gy = Math.floor((Math.min(a[1], b[1]) - 8) / cell); gy <= Math.floor((Math.max(a[1], b[1]) + 8) / cell); gy++) {
              const k = `${gx},${gy}`;
              let l = grid.get(k);
              if (!l) grid.set(k, (l = []));
              l.push([a, b, branch, plain && Math.min(Math.abs(alongU(a)), Math.abs(alongU(b))) >= platEnd]);
            }
          }
        }
      }
      /** 'none', 'plain' (only plain running lines touched) or 'station' (anything else of it). */
      const touch = (p: P, r: number, street = false): 'none' | 'plain' | 'station' => {
        const m = r + 4;
        if (p[0] < x0 - m || p[0] > x1 + m || p[1] < y0 - m || p[1] > y1 + m) return 'none';
        let hit: 'none' | 'plain' = 'none';
        for (const [a, b, branch, plain] of grid.get(`${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)}`) ?? []) {
          if (street && branch) continue;
          if (distToSeg(p, a, b) < TRACK_HALF_WIDTH_M - 0.6 + r) {
            if (!street || !plain) return 'station';
            hit = 'plain';
          }
        }
        for (const ring of pfs) if (pointInRing(p, ring)) return 'station';
        return hit;
      };
      const onStation = (p: P, r: number): boolean => touch(p, r) !== 'none';
      const bridges = s.geom.streets.filter((x) => x.tier === 'bridge').map((x) => ({ line: decode(x.coords), half: x.widthMeters / 2 }));
      const underBridge = (p: P): boolean => bridges.some((b) => distToLine(p, b.line) <= b.half + 0.5);
      for (const bld of s.geom.buildings) {
        const ring = decode(bld.ring);
        if (shed && bld.kind === 'warehouse' && ring.every((p) => shed.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.5))) continue;
        if (ring.every((p) => p[0] < x0 - 4 || p[0] > x1 + 4 || p[1] < y0 - 4 || p[1] > y1 + 4)) continue;
        for (const p of densify([...ring, ring[0]!], 2)) if (onStation(p, 0)) bad.push(`${s.name}: building on the station`);
      }
      for (const lm of s.geom.landmarks) {
        for (const part of lm.parts) {
          // Platform canopies stand on the platforms.
          if (lm.kind === 'rail-station' && part.role === 'wing' && part.heightClass === 1) continue;
          const ring = decode(part.ring);
          for (const p of densify([...ring, ring[0]!], 2)) if (onStation(p, 0)) bad.push(`${s.name}: ${lm.kind} on the station`);
        }
      }
      for (const stt of s.geom.streets) {
        if (stt.tier === 'rail-spur') continue;
        const line = decode(stt.coords);
        const m = stt.widthMeters / 2 + 4;
        for (let i = 0; i + 1 < line.length; i++) {
          const a = line[i]!;
          const b = line[i + 1]!;
          if (Math.max(a[0], b[0]) < x0 - m || Math.min(a[0], b[0]) > x1 + m) continue;
          if (Math.max(a[1], b[1]) < y0 - m || Math.min(a[1], b[1]) > y1 + m) continue;
          for (const p of densify([a, b], 1)) {
            const t = touch(p, stt.widthMeters / 2, true);
            if (t === 'station') bad.push(`${s.name}: ${stt.tier} street on the station`);
            if (t === 'plain' && stt.tier !== 'bridge') {
              const end = s.st.terminus || alongU(p) < 0 ? 'a' : 'b';
              if (s.st.doubleTrackAt[end] && !underBridge(p)) bad.push(`${s.name}: ${stt.tier} street over double track without a bridge`);
            }
          }
        }
      }
    }
    expect([...new Set(bad)]).toEqual([]);
  });

  // Owner 2026-11-25: no stub shorter than a block left dangling where a street meets the station.
  it('a street ending at the station ends on another street, on the forecourt front, or is at least a block long', () => {
    const bad: string[] = [];
    for (const s of stations) {
      const blockM = CITY_STYLE_PROFILES[s.ctx.style].blockSizeM;
      // The goods yard's own cart roads (inside the yard) are the station's, not streets it cut.
      const yard = s.st.yardRoads as P[][];
      const isYardRoad = (pts: P[]): boolean => yard.some((r) => Math.hypot(r[0]![0] - pts[0]![0], r[0]![1] - pts[0]![1]) < 0.5);
      const lines = s.geom.streets
        .filter((x) => x.tier !== 'rail-spur')
        .map((x) => ({ tier: x.tier, pts: decode(x.coords) }))
        .filter((x) => !isYardRoad(x.pts));
      const fc = (s.st.building?.forecourt ?? []) as P[];
      for (const l of lines) {
        if (l.tier === 'bridge') continue;
        let len = 0;
        for (let i = 1; i < l.pts.length; i++) len += Math.hypot(l.pts[i]![0] - l.pts[i - 1]![0], l.pts[i]![1] - l.pts[i - 1]![1]);
        if (len >= blockM) continue;
        for (const e of [l.pts[0]!, l.pts[l.pts.length - 1]!]) {
          // Ends by the station's own ground (tracks, platforms, building), not by its freight branch.
          const nearStation = s.st.tracks.some((t, ti) => !s.st.freightTracks.includes(ti) && distToLine(e, t.pts as P[]) < 12);
          if (!nearStation) continue;
          const onForecourt = fc.length > 0 && distToLine(e, [...fc, fc[0]!]) < 12;
          // Within 4 m of another street's centre line the two roads (6 m wide and more) meet on the ground.
          const joined = lines.some((o) => o !== l && distToLine(e, o.pts) < 4);
          if (!onForecourt && !joined) bad.push(`${s.name}: ${l.tier} stub ${len.toFixed(0)} m`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});
