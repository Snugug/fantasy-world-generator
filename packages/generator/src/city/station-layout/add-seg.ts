import { type Pt, SegmentClearanceGrid } from '../geom-helpers.js';
import type { LayoutStationOnceFanAt } from './fan-at.js';
import type { LayoutStationOnceLayPlatformTracks } from './lay-platform-tracks.js';
import type { LayoutStationOnceLayYard } from './lay-yard.js';
import type { LayoutStationOnceArgs } from './layout-station-once-args.js';
import type { LayoutStationOncePlanDepot } from './plan-depot.js';
import {
  divergeLength,
  divergePts,
  STATION_BANK_CLEARANCE_M,
  type StationBuilding,
  type StationLayout,
  TRACK_HALF_WIDTH_M,
} from './station-layout.js';
import type { LayoutStationOnceYardChoice } from './yard-choice.js';
import { platformFaces, stationBuildingSize } from '@fantasy-maps/core';

/** Part of `layoutStationOnce`: `addSeg`, `exchangeSegs`, `addRingFootprint`, `faces`, `size`, `building` and what goes with them. */
export function layoutStationOnceAddSeg(
  args: LayoutStationOnceArgs, layPlatformTracksPart: LayoutStationOnceLayPlatformTracks, fanAtPart: LayoutStationOnceFanAt,
  planDepotPart: LayoutStationOncePlanDepot, yardChoicePart: LayoutStationOnceYardChoice, layYardPart: LayoutStationOnceLayYard,
) {
  const { input } = args;
  const {
    L, N, axisRad, calls, d, farSide, hub, isWater, l, params, plan, platEndA, platEndB, settlement, terminus, townSide, tracksOut, u,
  } = layPlatformTracksPart;
  const { addTrack, goodsLayout, rects, toWorld } = fanAtPart;
  const { depot } = planDepotPart;
  const { exchangeChoice, throatA, throatB, ttAdd } = yardChoicePart;
  const {
    branchTracks, bridgeSegs, bx0, bx1, by0, by1, coreSegs, depotPlatformsFrom, exchangeTracks, footprint, footprintSegs, goodsShed,
    platformBlock, platforms, streetBlock, streetCut, yardRoads,
  } = layYardPart;
  /** `street`: 'block' for what no street crosses (building, forecourt), 'bridge' for what only a bridge crosses (platforms, shed). */
  const addSeg = (a: Pt, b: Pt, r: number, part: 'core' | 'depot' | 'branch', street: 'track' | 'bridge' | 'block' = 'track'): void => {
    footprint.insertSegment(a[0], a[1], b[0], b[1], r);
    if (part !== 'branch') streetCut.insertSegment(a[0], a[1], b[0], b[1], r);
    if (street === 'block') streetBlock.insertSegment(a[0], a[1], b[0], b[1], r);
    if (street === 'bridge') platformBlock.insertSegment(a[0], a[1], b[0], b[1], r);
    const seg: [number, number, number, number, number] = [a[0], a[1], b[0], b[1], r];
    footprintSegs.push(seg);
    if (part === 'core') coreSegs.push(seg);
    bx0.now = Math.min(bx0.now, a[0] - r, b[0] - r);
    by0.now = Math.min(by0.now, a[1] - r, b[1] - r);
    bx1.now = Math.max(bx1.now, a[0] + r, b[0] + r);
    by1.now = Math.max(by1.now, a[1] + r, b[1] + r);
  };
  /** The exchange sidings' segments (part of the core), each site choosing its own. */
  const exchangeSegs: Array<[number, number, number, number, number]> = [];
  tracksOut.forEach((t, ti) => {
    const part = !branchTracks.has(ti) ? 'core' : t.role === 'goods-branch' ? 'branch' : 'depot';
    const fromSeg = footprintSegs.length;
    // The branch's lead off the station track is the station's ground too.
    const leadSegs = part === 'branch' && depot ? depot.leadPts - 1 : 0;
    const bridged = t.bridges ?? [];
    for (let i = 0; i < t.pts.length - 1; i++) {
      addSeg(t.pts[i]!, t.pts[i + 1]!, TRACK_HALF_WIDTH_M, i < leadSegs ? 'core' : part);
      // A bridge's ends are points of the track (planDepot), so a bridged segment is one of its spans.
      const a = t.pts[i]!;
      const b = t.pts[i + 1]!;
      if (bridged.some(([p, q]) => p![0] === a[0] && p![1] === a[1] && q![0] === b[0] && q![1] === b[1])) {
        bridgeSegs.push(footprintSegs[footprintSegs.length - 1]!);
      }
    }
    if (exchangeTracks.includes(ti)) exchangeSegs.push(...footprintSegs.slice(fromSeg));
  });
  const addRingFootprint = (ring: Pt[], part: 'core' | 'depot', street: 'bridge' | 'block'): void => {
    // A rectangle: its long centre line with half its short side.
    const e01 = Math.hypot(ring[1]![0] - ring[0]![0], ring[1]![1] - ring[0]![1]);
    const e12 = Math.hypot(ring[2]![0] - ring[1]![0], ring[2]![1] - ring[1]![1]);
    const mid = (p: Pt, q: Pt): Pt => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    if (e01 >= e12) addSeg(mid(ring[0]!, ring[3]!), mid(ring[1]!, ring[2]!), e12 / 2, part, street);
    else addSeg(mid(ring[0]!, ring[1]!), mid(ring[3]!, ring[2]!), e01 / 2, part, street);
  };
  platforms.forEach((p, i) => addRingFootprint(p.ring, depotPlatformsFrom >= 0 && i >= depotPlatformsFrom ? 'depot' : 'core', 'bridge'));
  if (goodsShed.now) addRingFootprint(goodsShed.now, goodsLayout.now === 'depot' ? 'depot' : 'core', 'bridge');
  // ---- The station building and forecourt (plan rule 12), behind the platforms on the town side
  // (the far side where the town side is wet or taken), along the platforms, clear of every track,
  // platform, yard and branch and of water. Offsets along the platforms are tried centre first.
  const faces = platformFaces(plan, terminus);
  const size = stationBuildingSize(faces, L, params, input.tier ?? settlement.administrativeTier ?? 'none');
  const building: { now: StationBuilding | null } = { now: null };
  const halfB = size.lengthM / 2;
  // The goods yard's cart roads (6 m, and a footway) are kept off too.
  const yardRoadGrid = new SegmentClearanceGrid(48);
  for (const r of yardRoads) for (let i = 0; i + 1 < r.length; i++) yardRoadGrid.insertSegment(r[i]![0], r[i]![1], r[i + 1]![0], r[i + 1]![1], 3 + 2);
  const fits = (s0: number, s1: number, y0: number, y1: number): boolean => {
    const ns = Math.max(1, Math.ceil((s1 - s0) / 6));
    const ny = Math.max(1, Math.ceil(Math.abs(y1 - y0) / 6));
    for (let i = 0; i <= ns; i++) {
      for (let j = 0; j <= ny; j++) {
        const p = toWorld(s0 + ((s1 - s0) * i) / ns, y0 + ((y1 - y0) * j) / ny);
        if (isWater(p[0], p[1], 1)) return false;
        if (footprint.overlaps(p[0], p[1], 0.5, 0)) return false;
        if (yardRoadGrid.overlaps(p[0], p[1], 0.5, 0)) return false;
      }
    }
    return true;
  };
  search: for (const side of [townSide, farSide]) {
    // Not across exchange roads laid alongside the platforms (passengers would cross them).
    if (exchangeChoice.now && !exchangeChoice.now.outward && side === exchangeChoice.now.side) continue;
    for (const extraY of [0, 8, 18, 30]) {
      for (const k of [0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 1, -1]) {
        const sc = k * L;
        let extent = 0;
        for (const r of rects) {
          if (r[1] < sc - halfB || r[0] > sc + halfB) continue;
          extent = Math.max(extent, r[2] * side, r[3] * side);
        }
        const yIn = extent + 3 + extraY;
        const yMid = yIn + size.depthM;
        const yOut = yMid + size.forecourtDepthM;
        if (!fits(sc - halfB, sc + halfB, side * yIn, side * yOut)) continue;
        const ring: Pt[] = [
          toWorld(sc - halfB, side * yIn),
          toWorld(sc + halfB, side * yIn),
          toWorld(sc + halfB, side * yMid),
          toWorld(sc - halfB, side * yMid),
        ];
        const forecourt: Pt[] = [
          toWorld(sc - halfB, side * yMid),
          toWorld(sc + halfB, side * yMid),
          toWorld(sc + halfB, side * yOut),
          toWorld(sc - halfB, side * yOut),
        ];
        building.now = {
          center: toWorld(sc, side * (yIn + size.depthM / 2)),
          // Local +y (rotate (0,1) by angle) must equal side·l: angle = axis on +y, axis + π otherwise.
          angleRad: side > 0 ? axisRad : axisRad + Math.PI,
          lengthM: size.lengthM,
          depthM: size.depthM,
          forecourtDepthM: size.forecourtDepthM,
          faces,
          ring,
          forecourt,
          approach: toWorld(sc, side * (yOut + 8)),
        };
        break search;
      }
    }
  }
  if (building.now) {
    addRingFootprint(building.now.ring, 'core', 'block');
    addRingFootprint(building.now.forecourt, 'core', 'block');
  }
  // ---- Engine turntable (rule 14 of core rail-stations.ts): where any train turns back, its engine
  // runs round it and is turned here, so it never leaves tender first (owner 2026-11-26). A short
  // engine road off the outermost station track, turning out a pit's radius and more from it, then
  // straight to the pit; beyond the platform end at an end trains turn back by first (outwards, inside
  // the station's ends), then the other end, then alongside the platforms (inwards); either side.
  const turntable: { now: StationLayout['turntable'] } = { now: null };
  const turntableFallback: { now: string | null } = { now: null };
  const turnEnds = new Set<'a' | 'b'>();
  for (const c of calls) if (c.trainsPerDay > 0 && c.ends.length > 0 && (terminus || c.ends.length === 1)) turnEnds.add(terminus ? 'a' : c.ends[0]!);
  if (turnEnds.size > 0 && !input.plain) {
    const R = params.turntableDiameterM / 2;
    const local = (p: Pt): [number, number] => {
      const dx = p[0] - hub[0];
      const dy = p[1] - hub[1];
      return [dx * u[0] + dy * u[1], dx * l[0] + dy * l[1]];
    };
    // The station's own tracks (not its goods branch, depot or exchange roads), in station coordinates.
    // Any track of the station proper (a goods yard's or exchange roads' too: engine roads left yards
    // as often as running lines), never the goods branch or its depot.
    const mains = tracksOut
      .map((t, i) => ({ i, t }))
      .filter(({ i, t }) => !branchTracks.has(i) && t.role !== 'crossover' && t.role !== 'junction')
      .map(({ i, t }) => ({ i, pts: t.pts.map(local) }));
    /** y of a local polyline at s, or null where it does not reach s. */
    const yAt = (pts: Array<[number, number]>, sv: number): number | null => {
      for (let k = 0; k + 1 < pts.length; k++) {
        const [s0, y0] = pts[k]!;
        const [s1, y1] = pts[k + 1]!;
        if ((sv - s0) * (sv - s1) <= 0 && Math.abs(s1 - s0) > 1e-9) return y0 + ((y1 - y0) * (sv - s0)) / (s1 - s0);
      }
      return null;
    };
    const throatOf = (e: 'a' | 'b'): number => (e === 'a' ? throatA : terminus ? platEndB.now : throatB);
    const dc = R + TRACK_HALF_WIDTH_M + 2.5;
    const lc = divergeLength(dc, N);
    // Dry (the bank kept clear), off the station's tracks, platforms and building, its yard's cart
    // roads and the plaza.
    const clearOf = (p: Pt, r: number): boolean =>
      !isWater(p[0], p[1], STATION_BANK_CLEARANCE_M) &&
      !footprint.overlaps(p[0], p[1], r, 0) &&
      !yardRoadGrid.overlaps(p[0], p[1], r, 0) &&
      !(input.keepClear && input.keepClear(p[0], p[1], r));
    const ends: Array<'a' | 'b'> = [...turnEnds];
    if (!terminus) for (const e of ['a', 'b'] as const) if (!turnEnds.has(e)) ends.push(e);
    search: for (const way of ['out', 'in'] as const) {
      for (const e of ends) {
        const sE = e === 'a' ? -1 : 1;
        const platEnd = e === 'a' ? platEndA.now : platEndB.now;
        const limit = throatOf(e) - 2;
        for (const side of [farSide, townSide] as const) {
          for (let sa = platEnd + 8; sa <= limit; sa += 4) {
            // The outermost station track on this side here, straight along the engine road's turnout.
            let best: { i: number; y: number } | null = null;
            for (const m of mains) {
              const y = yAt(m.pts, sE * sa);
              if (y !== null && (!best || y * side > best.y * side)) best = { i: m.i, y };
            }
            if (!best || best.y * side < -0.1) continue;
            const track = mains.find((m) => m.i === best!.i)!;
            const span = way === 'out' ? [sa, sa + lc + 2] : [sa - lc - 2, sa];
            const straight = [span[0]!, (span[0]! + span[1]!) / 2, span[1]!].every((q) => {
              const y = yAt(track.pts, sE * q);
              return y !== null && Math.abs(y - best!.y) < 0.05;
            });
            if (!straight) continue;
            const dir = way === 'out' ? sE : -sE;
            const road = divergePts(sE * sa, best.y, dir, side * dc, N);
            const neck = road[road.length - 1]!;
            const cS = neck[0] + dir * (3 + R);
            const cY = neck[1];
            const farS = cS + dir * R;
            if (way === 'out' && Math.abs(farS) > limit) continue;
            // Clear of everything but the track it leaves (from half the turnout on), dry, off the plaza.
            let ok = true;
            for (let k = Math.floor(road.length / 2); k < road.length && ok; k++) ok = clearOf(toWorld(...road[k]!), TRACK_HALF_WIDTH_M + 0.5);
            for (let q = 0; q <= 3 && ok; q++) ok = clearOf(toWorld(neck[0] + (dir * (3 * q)) / 3, cY), TRACK_HALF_WIDTH_M + 0.5);
            for (let a = 0; a < 16 && ok; a++) {
              const ang = (a / 16) * 2 * Math.PI;
              ok = clearOf(toWorld(cS + Math.cos(ang) * R, cY + Math.sin(ang) * R), 1);
            }
            if (ok) ok = clearOf(toWorld(cS, cY), R);
            if (!ok) continue;
            const roadTrack = addTrack('engine-road', [...road, [cS - dir * R, cY]]);
            const bridgeTrack = addTrack('turntable', [[cS - dir * R, cY], [cS + dir * R, cY]]);
            const center = toWorld(cS, cY);
            const ring: Pt[] = [];
            for (let a = 0; a < 24; a++) {
              const ang = (a / 24) * 2 * Math.PI;
              ring.push(toWorld(cS + Math.cos(ang) * R, cY + Math.sin(ang) * R));
            }
            platforms.push({ ring, tracks: [bridgeTrack], kind: 'turntable-pit' });
            for (const ti of [roadTrack, bridgeTrack]) {
              const tp = tracksOut[ti]!.pts;
              for (let k = 0; k + 1 < tp.length; k++) addSeg(tp[k]!, tp[k + 1]!, TRACK_HALF_WIDTH_M, 'core');
            }
            addSeg(center, center, R, 'core', 'bridge');
            turntable.now = { center, diameterM: params.turntableDiameterM, tracks: [roadTrack, bridgeTrack] };
            break search;
          }
        }
      }
    }
    if (!turntable.now) turntableFallback.now = 'no dry ground clear of the station for an engine turntable beyond or beside its platforms within its ends';
    // An end moved out for it runs its tracks on over dry land only.
    const ext = input.turntableExtAt;
    if (turntable.now && ext) {
      const sE = ext === 'a' ? -1 : 1;
      const to = ext === 'a' ? throatA : throatB;
      for (let sa = to - ttAdd; sa <= to + 1e-9 && turntable.now; sa += 4) {
        for (const yy of [-d, 0, d]) {
          const w = toWorld(sE * sa, yy);
          if (isWater(w[0], w[1], STATION_BANK_CLEARANCE_M)) {
            turntable.now = null;
            turntableFallback.now = 'the end moved out for the engine turntable would run onto water';
            break;
          }
        }
      }
    }
  }
  // ---- Which track each service uses, and its way through the station on it.
  const buildingSide: 1 | -1 = building.now
    ? ((building.now.center[0] - hub[0]) * l[0] + (building.now.center[1] - hub[1]) * l[1] >= 0 ? 1 : -1)
    : townSide;
  const tracksBeforeAssign = tracksOut.length;
  return { addSeg, building, buildingSide, exchangeSegs, tracksBeforeAssign, turntable, turntableFallback };
}

export type LayoutStationOnceAddSeg = ReturnType<typeof layoutStationOnceAddSeg>;
