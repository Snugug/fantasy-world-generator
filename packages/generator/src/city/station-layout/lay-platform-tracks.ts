import type { Pt } from '../geom-helpers.js';
import type { LayoutStationOnceArgs } from './layout-station-once-args.js';
import { endOf, type Lane, type PlatformBox, stationCalls, stationGoodsTonnesPerDay } from './station-calls.js';
import type { StationTrack, StationTrackRole } from './station-layout.js';
import { planStation, VICTORIAN_RAIL_PARAMS } from '@fantasy-maps/core';

/** Part of `layoutStationOnce`: `params`, `settlement`, `hub`, `terminus`, `axisRad`, `u` and what goes with them. */
export function layoutStationOnceLayPlatformTracks(args: LayoutStationOnceArgs) {
  const { input } = args;
  const params = input.params ?? VICTORIAN_RAIL_PARAMS;
  const { settlement, hub, terminus } = input;
  const axisRad = input.axisRad;
  const u: Pt = [Math.cos(axisRad), Math.sin(axisRad)];
  const l: Pt = [-u[1], u[0]];
  const townSide: 1 | -1 = input.townNormal[0] * l[0] + input.townNormal[1] * l[1] >= 0 ? 1 : -1;
  const farSide = (-townSide) as 1 | -1;
  const goodsTonnesPerDay = stationGoodsTonnesPerDay(settlement);
  const calls = stationCalls(
    settlement,
    input.railServices,
    input.routeEnds,
    input.approaches,
    axisRad,
    terminus,
    goodsTonnesPerDay,
    params,
    input.mainLineServiceIds,
  );
  const isWater = input.isWater ?? input.isWet;
  // Rule 9b measures from the station to the quays; rule 11's refuge loops come from the stretches
  // out of the station, each for the direction leaving by the end that stretch comes in at (a
  // terminus is left by its a end, on the b→a line).
  const quayDistanceM = input.goodsTarget
    ? Math.hypot(input.goodsTarget[0] - hub[0], input.goodsTarget[1] - hub[1])
    : null;
  const refugeAsked = { aToB: 0, bToA: 0 };
  if (input.stretchCapacity) {
    const seen = new Set<string>();
    for (const ap of input.approaches) {
      const c = input.stretchCapacity(ap.routeId);
      if (!c || !(c.refugeLoopsAtEnds > 0)) continue;
      const dir: 'aToB' | 'bToA' = terminus ? 'bToA' : endOf(ap.bearingRad, axisRad) === 'b' ? 'aToB' : 'bToA';
      const key = `${ap.routeId}|${dir}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refugeAsked[dir] = Math.max(refugeAsked[dir], c.refugeLoopsAtEnds);
    }
  }
  const plan = planStation(calls, goodsTonnesPerDay, params, { quayDistanceM, refugeLoops: refugeAsked });
  const d = params.trackSpacingM;
  const N = params.stationTurnoutN;
  const L = plan.platformLengthM;
  const sideEdge = Math.max(0.5, (params.sidePlatformTrackSpacingM - params.sidePlatformWidthM) / 2);
  const sideW = params.sidePlatformWidthM;
  const islandSp = params.islandPlatformTrackSpacingM;
  const islandEdge = Math.max(0.5, (islandSp - params.islandPlatformWidthM) / 2);
  const ladderGap = N * d;
  const lanes: Lane[] = [];
  const boxes: PlatformBox[] = [];
  const halfL = L / 2;
  // Each throat end takes the track of the stretch(es) it meets (rule 13): double where any of them is
  // double, or where no stretch data says otherwise; a terminus is met at its a end only.
  const doubleAt = { a: true, b: true };
  if (input.stretchCapacity) {
    const seen = { a: false, b: false };
    const anyDouble = { a: false, b: false };
    for (const ap of input.approaches) {
      const c = input.stretchCapacity(ap.routeId);
      if (!c || c.singleTrack === undefined) continue;
      const end = terminus ? 'a' : endOf(ap.bearingRad, axisRad);
      seen[end] = true;
      if (!c.singleTrack) anyDouble[end] = true;
    }
    for (const end of ['a', 'b'] as const) if (seen[end]) doubleAt[end] = anyDouble[end];
    if (terminus) doubleAt.b = doubleAt.a;
  }
  const doubleTrack = doubleAt.a && doubleAt.b;
  /** Lays one direction's (or a terminus's) platform tracks outwards from `cursor` on side σ. */
  const layPlatformTracks = (
    count: number,
    sigma: 1 | -1,
    cursor: number,
    island: boolean,
    s0: number,
    s1: number,
    connA: boolean,
    connB: boolean,
    role: StationTrackRole,
    sidePlatformOutside: boolean,
  ): number => {
    let k = 0;
    while (k < count) {
      if (count - k >= 2 && island) {
        const i1 = lanes.push({ y: sigma * cursor, role, s0, s1, connA, connB }) - 1;
        const i2 = lanes.push({ y: sigma * (cursor + islandSp), role, s0, s1, connA, connB }) - 1;
        const ya = sigma * (cursor + islandEdge);
        const yb = sigma * (cursor + islandSp - islandEdge);
        boxes.push({ s0, s1, y0: Math.min(ya, yb), y1: Math.max(ya, yb), lanes: [i1, i2], kind: 'island' });
        cursor += islandSp;
        k += 2;
        if (k < count) cursor += d;
      } else {
        const i = lanes.push({ y: sigma * cursor, role, s0, s1, connA, connB }) - 1;
        if (sidePlatformOutside) {
          const ya = sigma * (cursor + sideEdge);
          const yb = sigma * (cursor + sideEdge + sideW);
          boxes.push({ s0, s1, y0: Math.min(ya, yb), y1: Math.max(ya, yb), lanes: [i], kind: 'side' });
        }
        k += 1;
        if (k < count) cursor += sidePlatformOutside ? sideEdge * 2 + sideW : d;
      }
    }
    return cursor;
  };
  // Buffer stops' s at a terminus, and the extents of the platform zone at each end.
  const platEndA = { now: halfL };
  const platEndB = { now: halfL };
  function k0RunRound(end: 'a' | 'b'): boolean {
    // One run-round loop, at the first bay end listed (a before b).
    return end === 'a' ? true : plan.bays.a === 0;
  }
  if (!terminus) {
    for (const sigma of [1, -1] as const) {
      const p = sigma > 0 ? plan.platformTracks.aToB : plan.platformTracks.bToA;
      let cursor = d / 2;
      if (p === 0) {
        // Every train here turns back (in bays): the running line passes the station without a platform.
        lanes.push({ y: sigma * cursor, role: 'running', s0: -halfL, s1: halfL, connA: true, connB: true });
        continue;
      }
      if (plan.throughTracks > 0) {
        for (let t = 0; t < plan.throughTracks; t++) {
          lanes.push({ y: sigma * cursor, role: 'through', s0: -halfL, s1: halfL, connA: true, connB: true });
          cursor += d;
        }
      }
      layPlatformTracks(p, sigma, cursor, plan.island, -halfL, halfL, true, true, 'platform', true);
    }
    // Bays on the town side at the end(s) trains turn back at.
    const bayEnds: Array<'a' | 'b'> = [];
    if (plan.bays.a > 0) bayEnds.push('a');
    if (plan.bays.b > 0) bayEnds.push('b');
    if (bayEnds.length > 0) {
      let outerTown = 0;
      let outerLane = -1;
      for (let i = 0; i < lanes.length; i++) {
        if (lanes[i]!.y * townSide > outerTown) {
          outerTown = lanes[i]!.y * townSide;
          outerLane = i;
        }
      }
      // Split the outer town-side side platform around the bay stretches so pieces do not overlap.
      const sideBoxIdx = boxes.findIndex((b) => b.kind === 'side' && b.lanes.includes(outerLane));
      const bayRange = (end: 'a' | 'b'): [number, number] =>
        end === 'a' ? [-halfL - 0.6 * L, -halfL + 0.4 * L] : [halfL - 0.4 * L, halfL + 0.6 * L];
      let maxBayLateral = outerTown;
      for (const end of bayEnds) {
        const n = end === 'a' ? plan.bays.a : plan.bays.b;
        const [b0, b1] = bayRange(end);
        let prevLane = outerLane;
        let prevY = outerTown;
        for (let k = 0; k < n; k++) {
          const y = outerTown + islandSp * (k + 1);
          const li = lanes.push({
            y: townSide * y,
            role: 'bay',
            s0: b0,
            s1: b1,
            connA: end === 'a',
            connB: end === 'b',
          }) - 1;
          const ya = townSide * (prevY + sideEdge);
          const yb = townSide * (y - sideEdge);
          boxes.push({
            s0: b0,
            s1: b1,
            y0: Math.min(ya, yb),
            y1: Math.max(ya, yb),
            lanes: [prevLane, li],
            kind: 'island',
          });
          prevLane = li;
          prevY = y;
          if (y > maxBayLateral) maxBayLateral = y;
        }
        if (end === 'a') platEndA.now = Math.max(platEndA.now, -b0);
        else platEndB.now = Math.max(platEndB.now, b1);
        if (plan.runRoundFor.turnback && k0RunRound(end)) {
          // Run-round loop beside the outermost bay, released into it near the buffers.
          const yLoop = prevY + d;
          lanes.push({
            y: townSide * yLoop,
            role: 'run-round',
            s0: b0,
            s1: b1,
            connA: end === 'a',
            connB: end === 'b',
            release: { toY: townSide * prevY, end: end === 'a' ? 'b' : 'a' },
          });
        }
      }
      if (sideBoxIdx >= 0) {
        const sb = boxes[sideBoxIdx]!;
        let s0 = sb.s0;
        let s1 = sb.s1;
        if (plan.bays.a > 0) s0 = Math.max(s0, bayRange('a')[1]);
        if (plan.bays.b > 0) s1 = Math.min(s1, bayRange('b')[0]);
        if (s1 - s0 > 2) {
          sb.s0 = s0;
          sb.s1 = s1;
        } else boxes.splice(sideBoxIdx, 1);
      }
      void maxBayLateral;
    } else if (plan.runRoundFor.turnback) {
      // Only goods trains turn here: a loop behind the far platform, joined at both throats.
      let outerFar = 0;
      for (const b of boxes) outerFar = Math.max(outerFar, b.y0 * farSide, b.y1 * farSide);
      for (const ln of lanes) outerFar = Math.max(outerFar, ln.y * farSide);
      lanes.push({
        y: farSide * (outerFar + sideEdge),
        role: 'run-round',
        s0: -halfL,
        s1: halfL,
        connA: true,
        connB: true,
      });
    }
  } else {
    // Terminus: every face a dead end at the b side, the throat at a.
    const faces = Math.max(
      1,
      plan.bays.a + plan.bays.b + Math.max(plan.platformTracks.aToB, plan.platformTracks.bToA),
    );
    const island = plan.island || faces >= 2;
    // Lay faces from the far side towards the town (σ = +1 here, mirrored after).
    layPlatformTracks(faces, 1, 0, island, -halfL, halfL, true, false, 'bay', true);
    // Run-round beside the far-most face (its far side is free of platform).
    if (plan.runRoundFor.turnback) {
      lanes.push({ y: -d, role: 'run-round', s0: -halfL, s1: halfL, connA: true, connB: false, release: { toY: 0, end: 'b' } });
    }
    // Shift so a middle face sits on a running line, then mirror to the town side.
    const faceLanes = lanes.filter((ln) => ln.role === 'bay').map((ln) => ln.y).sort((p, q) => p - q);
    const mid = faceLanes[Math.floor((faceLanes.length - 1) / 2)] ?? 0;
    const shift = (doubleAt.a ? d / 2 : 0) - mid;
    for (const ln of lanes) {
      ln.y = townSide * (ln.y + shift);
      if (ln.release) ln.release.toY = townSide * (ln.release.toY + shift);
    }
    for (const b of boxes) {
      const y0 = townSide * (b.y0 + shift);
      const y1 = townSide * (b.y1 + shift);
      b.y0 = Math.min(y0, y1);
      b.y1 = Math.max(y0, y1);
    }
    platEndB.now = halfL + 3;
    for (const ln of lanes) ln.s1 = halfL + 3;
    let yMin = Infinity;
    let yMax = -Infinity;
    for (const ln of lanes) {
      yMin = Math.min(yMin, ln.y - 1.5);
      yMax = Math.max(yMax, ln.y + 1.5);
    }
    for (const b of boxes) {
      yMin = Math.min(yMin, b.y0);
      yMax = Math.max(yMax, b.y1);
    }
    // Concourse across the buffer end.
    boxes.push({ s0: halfL + 4, s1: halfL + 14, y0: yMin, y1: yMax, lanes: [], kind: 'concourse' });
  }
  // ---- Throats: plain track beyond the platforms, then the turnouts.
  const goods = plan.goods;
  const P2P = params.platformToPointsM;
  // Plain track out to the points at each end; the end a freight branch leaves by runs on past the
  // station's run-round loop for the branch to the branch's turnout (set once the branch is planned).
  const zoneA = { now: platEndA.now + P2P };
  const zoneB = { now: terminus ? platEndB.now : platEndB.now + P2P };
  // ---- Running lines and throats.
  const runYsAt = (end: 'a' | 'b'): number[] => (doubleAt[end] ? [d / 2, -d / 2] : [0]);
  const tracksOut: StationTrack[] = [];
  return {
    L, N, P2P, axisRad, boxes, calls, d, doubleAt, doubleTrack, farSide, goods, goodsTonnesPerDay, halfL, hub, isWater, l, ladderGap,
    lanes, params, plan, platEndA, platEndB, runYsAt, settlement, sideEdge, terminus, townSide, tracksOut, u, zoneA, zoneB,
  };
}

export type LayoutStationOnceLayPlatformTracks = ReturnType<typeof layoutStationOnceLayPlatformTracks>;
