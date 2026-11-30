import type { EndFan, LayoutStationOnceFanAt } from './fan-at.js';
import type { LayoutStationOnceLayPlatformTracks } from './lay-platform-tracks.js';
import type { LayoutStationOnceArgs } from './layout-station-once-args.js';
import type { LayoutStationOncePlanDepot } from './plan-depot.js';
import { divergeLength, divergePts, ladderToes, STATION_BANK_CLEARANCE_M, TRACK_HALF_WIDTH_M } from './station-layout.js';
import { goodsTrainLengthFor, platformFaces, stationBuildingSize } from '@fantasy-maps/core';

/**
 * Part of `layoutStationOnce`: `yardWidth`, `yardChoice`, `exchangeChoice`, `exchangeFallback`, `exchangeN`, `exchangeLenM` and what goes with them.
 */
export function layoutStationOnceYardChoice(
  args: LayoutStationOnceArgs, layPlatformTracksPart: LayoutStationOnceLayPlatformTracks, fanAtPart: LayoutStationOnceFanAt,
  planDepotPart: LayoutStationOncePlanDepot,
) {
  const { input } = args;
  const {
    L, N, d, doubleAt, farSide, goods, ladderGap, params, plan, platEndA, platEndB, settlement, sideEdge, terminus, townSide, zoneA,
    zoneB,
  } = layPlatformTracksPart;
  const {
    extentOn, fanAt, goodsFallback, goodsLayout, leadReach, naturalThroat, outerOn, rectDry, sidingOffset, sidings, stationLoopExtAt,
    toWorld, tripTrainM, yardLen,
  } = fanAtPart;
  const { depot } = planDepotPart;
  if (goodsLayout.now === 'depot' && !depot) {
    goodsLayout.now = 'yard';
    goodsFallback.now =
      goods.separateReason === 'dock'
        ? 'no branch on dry land (bar one river bridge) clear of the plaza reaches the quays'
        : 'no branch on dry land (bar one river bridge) clear of the plaza reaches the commercial side';
  }
  if (depot) {
    leadReach[depot.end] = depot.leadReach;
    if (depot.stationLoop) {
      // The plain track at the branch's end runs on past the loop to the branch's turnout.
      const pe = depot.end === 'a' ? platEndA.now : platEndB.now;
      const ext = stationLoopExtAt(depot.end);
      if (depot.end === 'a') zoneA.now = Math.max(zoneA.now, pe + 8 + ext + 8);
      else zoneB.now = Math.max(zoneB.now, pe + 8 + ext + 8);
    }
  }
  const yardWidth = sidingOffset(Math.max(0, sidings - 1)) + 14;
  const yardChoice: { now: {
    side: 1 | -1;
    end: 'a' | 'b';
    sE: number;
    platEnd: number;
    yOuter: number;
    yNeck: number;
    dc: number;
    lc: number;
  } | null } = { now: null };
  if (goodsLayout.now === 'yard') {
    // Try the far side at each end, then the town side: the first whose yard is dry and off the roads.
    const endsTry: Array<'a' | 'b'> = terminus ? ['a'] : ['b', 'a'];
    const options: Array<{ side: 1 | -1; end: 'a' | 'b' }> = [];
    for (const side of [farSide, townSide]) for (const end of endsTry) options.push({ side, end });
    let chosen = options[0]!;
    for (const opt of options) {
      const base = extentOn(opt.side) + 6;
      const sE = opt.end === 'a' ? -1 : 1;
      const sMid = sE * ((opt.end === 'a' ? platEndA.now : platEndB.now) - yardLen / 2);
      const yMid = opt.side * (base + yardWidth / 2);
      let wet = false;
      for (const [ss, yy] of [
        [sMid, yMid],
        [sMid - yardLen / 2, yMid],
        [sMid + yardLen / 2, yMid],
        [sMid, opt.side * (base + yardWidth)],
      ] as const) {
        const p = toWorld(ss, yy);
        if (input.isWet(p[0], p[1], 4)) wet = true;
      }
      if (!wet) {
        // The whole yard, from its headshunt to the buffers, on dry land.
        const pe = opt.end === 'a' ? platEndA.now : platEndB.now;
        const sFar = sE * (pe + 8 + 110);
        const sBack = sE * (pe - yardLen - 30);
        wet = !rectDry(Math.min(sFar, sBack), Math.max(sFar, sBack), opt.side * base, opt.side * (base + yardWidth), 2);
      }
      if (!wet) {
        chosen = opt;
        break;
      }
    }
    const side = chosen.side;
    const sE = chosen.end === 'a' ? -1 : 1;
    const platEnd = chosen.end === 'a' ? platEndA.now : platEndB.now;
    const outer = outerOn(side, chosen.end);
    const yOuter = outer.y; // a positive distance on `side`
    const yNeck = extentOn(side) + 6;
    const dc = yNeck - yOuter;
    const lc = divergeLength(dc, N);
    yardChoice.now = { side, end: chosen.end, sE, platEnd, yOuter, yNeck, dc, lc };
    // The lead and a headshunt of at least 30 m lie inside the throat end.
    leadReach[chosen.end] = platEnd + 8 + lc + 34;
  }
  // Exchange sidings (rule 9c of the plan; G = reports/Steam goods working and engine turning.md): at a
  // station whose goods go to a depot, the main-line goods train sets the depot's wagons down and
  // takes the depot's wagons up on sidings here (G rule 1), entered by a trailing lead (G rule 12),
  // and a trip train works them to and from the depot (G rule 2). They are a yard laid as rule 9a's
  // beside the platforms (so the station is no longer for them), with `exchangeSidings` roads each
  // holding a trip train (G rule 13) and nothing loaded there. The far side first, then the town side,
  // at each end: the first on dry land and clear of the depot's branch.
  const exchangeChoice: { now: (NonNullable<typeof yardChoice.now> & { sToe: number; outward: boolean }) | null } = { now: null };
  const exchangeFallback: { now: string | null } = { now: null };
  const exchangeN = Math.max(1, Math.round(params.exchangeSidings));
  const exchangeLenM = tripTrainM;
  if (goodsLayout.now === 'depot' && depot) {
    const exFan = (() => {
      const deltas: number[] = [];
      for (let j = 1; j < exchangeN; j++) deltas.push(sidingOffset(j));
      const toes = ladderToes(deltas, N, ladderGap, 0);
      return toes.length ? toes[toes.length - 1]! : 0;
    })();
    const exWidth = sidingOffset(exchangeN - 1);
    // The depot's tracks at the station end, sampled every 4 m (station coordinates).
    const branchPts: Array<[number, number]> = [];
    for (const line of [depot.branch, depot.neck ?? [], depot.stationLoop ?? []]) {
      for (let i = 0; i + 1 < line.length; i++) {
        const p0 = line[i]!;
        const p1 = line[i + 1]!;
        const k = Math.max(1, Math.ceil(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) / 4));
        for (let q = 0; q <= k; q++) branchPts.push([p0[0] + ((p1[0] - p0[0]) * q) / k, p0[1] + ((p1[1] - p0[1]) * q) / k]);
      }
    }
    // Two ways to lay them, in order: beyond the platform end on either side, inside the station's
    // ends as its own tracks lay them (clear of the building, which stands along the platforms); then
    // alongside the platforms on the far side (never on the town side, between the platforms and the
    // building, where passengers would cross them).
    const endsTry: Array<'a' | 'b'> = terminus ? ['a'] : ['b', 'a'];
    // Last, beyond the platform end with the station's end moved out to take them where nothing else
    // fits (owner 2026-11-26, "a is fine": a depot no train can work is worse than a longer station).
    for (const [outward, lengthen] of [[true, false], [false, false], ...(input.plain ? [] : [[true, true] as const])] as const) {
    for (const side of [farSide, townSide] as const) {
      if (!outward && side !== farSide) continue;
      // Alongside the platforms on the far side only where the building can stand on the town side.
      if (!outward) {
        const sz = stationBuildingSize(platformFaces(plan, terminus), L, params, input.tier ?? settlement.administrativeTier ?? 'none');
        const yIn = extentOn(townSide) + 3;
        const yOut = yIn + sz.depthM + sz.forecourtDepthM;
        if (!rectDry(-sz.lengthM / 2, sz.lengthM / 2, Math.min(townSide * yIn, townSide * yOut), Math.max(townSide * yIn, townSide * yOut), 1)) continue;
      }
      for (const end of endsTry) {
        if (exchangeChoice.now) break;
        const sE = end === 'a' ? -1 : 1;
        const platEnd = end === 'a' ? platEndA.now : platEndB.now;
        const outer = outerOn(side, end);
        if (outer.lane < 0) continue;
        const fanHere = fanAt(end);
        const ownToe = fanHere.toe.get(outer.lane);
        const zoneHere = end === 'a' ? zoneA.now : zoneB.now;
        /** The outermost track's y (as a positive distance on `side`) at |s|: it may curve in to its running line in the fan. */
        const outerYAt = (sAbs: number): number => {
          if (!ownToe) return outer.y;
          const curve = divergePts(zoneHere + ownToe.toe, ownToe.runY, -1, side * outer.y - ownToe.runY, N);
          if (sAbs <= curve[curve.length - 1]![0]) return outer.y;
          for (let i = 0; i + 1 < curve.length; i++) {
            const [s0, y0] = curve[i + 1]!;
            const [s1, y1] = curve[i]!;
            if (sAbs >= s0 && sAbs <= s1) return (y0 + ((y1 - y0) * (sAbs - s0)) / Math.max(1e-9, s1 - s0)) * side;
          }
          return ownToe.runY * side;
        };
        let sToeAbs = -1;
        let yToe = 0;
        let lengthenTo = 0;
        let yNeck: number;
        let sBufAbs: number;
        if (!outward) {
          // Alongside the platforms: the roads clear the outermost platform's edge as a platform track
          // does (sideEdge). The lead's toe on the outermost track beyond the platform end, before that
          // track's own turnout in the fan, its heel (the neck) in towards the platforms: a train leaving
          // by this end passes it, stops on its running line clear of it and sets back into the roads
          // (G rule 12), so no headshunt is laid and the throat is no longer for it (owner 2026-11-26).
          yNeck = extentOn(side) + Math.max(sideEdge, 1.5) + 0.5;
          const lastS = ownToe ? zoneHere + ownToe.toe - 4 : naturalThroat(end) - 4;
          // The toe as far in as the S across to the neck allows (the neck 8 m past the platform end).
          for (let sa = platEnd + 8 + divergeLength(yNeck - outer.y, N); sa <= lastS + 1e-9; sa += 2) {
            const y = outerYAt(sa);
            if (platEnd + 8 + divergeLength(yNeck - y, N) <= sa + 1e-9) {
              sToeAbs = sa;
              yToe = y;
              break;
            }
          }
          if (sToeAbs < 0) continue;
          sBufAbs = sToeAbs - divergeLength(yNeck - yToe, N) - exFan - 2 - exchangeLenM;
        } else {
          // Beyond the platform end: the toe 8 m past it on the outermost track, the lead heading out to
          // the neck a track spacing outside it, the roads on out to their buffers short of the throat's
          // end: a train coming in by this end passes the lead, stops at the platform and sets back into
          // the roads (G rule 12).
          sToeAbs = platEnd + 8;
          yToe = outerYAt(sToeAbs);
          yNeck = yToe + d;
          sBufAbs = sToeAbs + divergeLength(yNeck - yToe, N) + exFan + 2 + exchangeLenM;
          // The station's end as it is laid without them: its throat, and beyond it any refuge loops
          // (plan rule 11) on the other side of the running lines, beside which the roads may run.
          const refugeK = end === 'a' ? (doubleAt.a ? plan.refugeLoops.bToA : 0) : doubleAt.b && !terminus ? plan.refugeLoops.aToB : 0;
          const refugeSide = end === 'a' ? -1 : 1;
          const refugeExtM = refugeK > 0 && side !== refugeSide ? 6 + goodsTrainLengthFor(params) + 2 * refugeK * divergeLength(d, N) + 6 : 0;
          const within = Math.max(naturalThroat(end), leadReach[end]) + refugeExtM;
          if (sBufAbs + 4 > within && !lengthen) continue;
          lengthenTo = sBufAbs + 4 > within ? sBufAbs + 4 - refugeExtM : 0;
          // Clear of the outermost track all along (it only curves in, away from them, in the fan).
        }
        const yOuter = yToe;
        const dc = yNeck - yOuter;
        const lc = divergeLength(dc, N);
        const sToe = sE * sToeAbs;
        const sBuf = sE * sBufAbs;
        const s0 = Math.min(sBuf, sToe);
        const s1 = Math.max(sBuf, sToe);
        const yIn = side * (yOuter + TRACK_HALF_WIDTH_M);
        const yFar = side * (yNeck + exWidth + TRACK_HALF_WIDTH_M + 2);
        const y0 = Math.min(yIn, yFar);
        const y1 = Math.max(yIn, yFar);
        if (branchPts.some(([ps, py]) => ps > s0 - 6 && ps < s1 + 6 && py > y0 - 6 && py < y1 + 6 && Math.abs(py) > Math.abs(yOuter) + 1)) continue;
        // Dry with the bank kept clear as for the whole station (site-context.ts tests its footprint so).
        if (!rectDry(s0, s1, Math.min(yIn, yFar), Math.max(yIn, yFar), STATION_BANK_CLEARANCE_M + TRACK_HALF_WIDTH_M)) continue;
        // Off the plaza (site-context.ts keeps the whole station off it).
        if (input.keepClear) {
          let onPlaza = false;
          for (let sa = s0; sa <= s1 + 1e-9 && !onPlaza; sa += 8) {
            for (let yy = Math.min(yIn, yFar); yy <= Math.max(yIn, yFar) + 1e-9 && !onPlaza; yy += 4) {
              const w = toWorld(sa, yy);
              onPlaza = input.keepClear(w[0], w[1], TRACK_HALF_WIDTH_M);
            }
          }
          if (onPlaza) continue;
        }
        exchangeChoice.now = { side, end, sE, platEnd, yOuter, yNeck, dc, lc, sToe, outward };
        if (lengthenTo > 0) leadReach[end] = Math.max(leadReach[end], lengthenTo);
      }
    }
    }
    if (!exchangeChoice.now) {
      exchangeFallback.now = 'no dry ground beside the platforms (far side) or beyond them within the throat, clear of the goods branch, for exchange sidings';
    }
  }
  // Plain track before the goods lead: the lead leaves the outermost far-side track in the plain stretch.
  const fanA = fanAt('a');
  const fanB = terminus ? null : fanAt('b');
  const xoverLen = divergeLength(d, N);
  const throatLen = (fan: EndFan, end: 'a' | 'b'): number => fan.fan + (doubleAt[end] ? 6 + xoverLen : 0) + 6;
  const throatA0 = Math.max(zoneA.now + throatLen(fanA, 'a'), leadReach.a);
  const throatB0 = fanB ? Math.max(zoneB.now + throatLen(fanB, 'b'), leadReach.b) : 0;
  // Refuge loops (plan rule 11) beyond the throat at the end trains leave by into the stretch that
  // asks for them: the a→b line's loops beyond the b throat on its own (+y) side, the b→a line's
  // beyond the a throat on −y (a terminus is left by its a end). Each loop holds the era's longest
  // goods train and is joined to the running line (an outer loop to the loop inside it) by a turnout
  // at either end; the throat end moves out past them.
  const refugeX = divergeLength(d, N);
  const refugeLen = goodsTrainLengthFor(params);
  const refugeAtA = doubleAt.a ? plan.refugeLoops.bToA : 0;
  const refugeAtB = doubleAt.b && fanB ? plan.refugeLoops.aToB : 0;
  const refugeExt = (k: number): number => (k > 0 ? 6 + refugeLen + 2 * k * refugeX + 6 : 0);
  // The engine turntable's ground beyond everything else at an end (rule 14), where it is moved out for it.
  const ttExt = divergeLength(params.turntableDiameterM / 2 + TRACK_HALF_WIDTH_M + 2.5, N) + 3 + params.turntableDiameterM + 12;
  const ttAdd = input.turntableExtM ?? ttExt;
  const throatA = throatA0 + refugeExt(refugeAtA) + (input.turntableExtAt === 'a' ? ttAdd : 0);
  const throatB = fanB ? throatB0 + refugeExt(refugeAtB) + (input.turntableExtAt === 'b' ? ttAdd : 0) : 0;
  // Lanes → polylines (a side to b side).
  const zoneOf = (end: 'a' | 'b'): number => (end === 'a' ? zoneA.now : zoneB.now);
  const laneIndexToTrack = new Map<number, number>();
  /** Each lane's polyline in station coordinates (a side to b side), for the services' paths. */
  const laneLocal = new Map<number, Array<[number, number]>>();
  const straightA = new Set(fanA.straight.values());
  const straightB = new Set(fanB ? fanB.straight.values() : []);
  return {
    exchangeChoice, exchangeFallback, exchangeLenM, exchangeN, fanA, fanB, laneIndexToTrack, laneLocal, refugeAtA, refugeAtB, refugeLen,
    refugeX, straightA, straightB, throatA, throatA0, throatB, throatB0, ttAdd, xoverLen, yardChoice, zoneOf,
  };
}

export type LayoutStationOnceYardChoice = ReturnType<typeof layoutStationOnceYardChoice>;
