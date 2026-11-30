import type { Pt } from '../geom-helpers.js';
import type { LayoutStationOnceFanAt } from './fan-at.js';
import type { LayoutStationOnceLayPlatformTracks } from './lay-platform-tracks.js';
import type { LayoutStationOnceArgs } from './layout-station-once-args.js';
import { arcTowards } from './station-calls.js';
import { type DepotPlan, divergeLength, divergePts, ladderToes } from './station-layout.js';
import { headshuntLengthFor } from '@fantasy-maps/core';

/** Part of `layoutStationOnce`: `planDepot`, `depot`. */
export function layoutStationOncePlanDepot(
  args: LayoutStationOnceArgs, layPlatformTracksPart: LayoutStationOnceLayPlatformTracks, fanAtPart: LayoutStationOnceFanAt,
) {
  const { input } = args;
  const {
    N, P2P, d, doubleAt, goods, hub, isWater, l, ladderGap, params, platEndA, platEndB, sideEdge, terminus, u, zoneA, zoneB,
  } = layPlatformTracksPart;
  const { depotYardLen, extentOn, fanAt, goodsLayout, loopLenM, outerOn, sidingOffset, sidings, stationLoopExtAt, toWorld } = fanAtPart;
  /**
   * The freight branch and its depot (rules 9a–9d): a trailing lead off the outermost station track at
   * the end nearer the target (as a yard lead: trains pass it and set back), 12 m on along the line, a
   * curve of radius R away from the line towards the target, and a straight to the depot. Where the
   * plan gives the station a run-round loop for the branch (rule 6), the lead leaves beyond it. Along
   * the straight, just short of the depot, a run-round loop beside the branch (on the side away from
   * the sidings) holds a goods train on each road, so trains arrive and leave engine first. The
   * depot's neck line is reached by an S off the branch; a headshunt as long as the longest siding,
   * the wagons for the longest loading platform and the margin (`headshuntLengthFor`) runs on beyond the neck and the sidings fan back
   * alongside the branch, so wagons are set back into them (L, reversing at every size). By a
   * reversal, the branch trails back off the outermost running track at the throat; trains draw
   * forward clear of its points on the running line and set back onto it (no neck track: the
   * station is no longer for it). Targets: the dry points at the quays for a dock branch (on the
   * quays' side of any water, site-context.ts), the commercial side for an overflowing yard. Ends
   * (nearer first), a curve radius of 200 m (E: Victorian goods and dock lines) and the depot's side
   * are tried in order, the depot's neck at the target or set back until its headshunt ends there;
   * the first branch and depot on dry land, clear of the plaza and of the station, is taken. The straight alone may cross water, and only a river, once, on a bridge of at
   * most `branchBridgeMaxSpanM` clear of the loop (rule 9d: never the sea or a lake; curves, loops,
   * the depot and its headshunt stay on dry land). Null when none is.
   */
  function planDepot(): DepotPlan | null {
    const targets: Pt[] =
      goods.separateReason === 'dock'
        ? [...(typeof input.depotTargets === "function" ? input.depotTargets() : (input.depotTargets ?? []))]
        : input.commercialTarget
          ? [input.commercialTarget]
          : [];
    const keep = input.keepClear;
    const isOpen = input.isOpenWater ?? ((x: number, y: number): boolean => isWater(x, y, 0));
    const D = 2 * d;
    const XD = divergeLength(D, N);
    const fanDeltas: number[] = [];
    for (let j = 1; j < sidings; j++) fanDeltas.push(sidingOffset(j));
    const fanToes = ladderToes(fanDeltas, N, ladderGap, 0);
    const fanLen = fanToes.length ? fanToes[fanToes.length - 1]! : 0;
    // Siding 0, the longest, runs from the neck back past the fan to the buffers (layYard).
    const longestSidingM = fanLen + 2 + depotYardLen;
    const depotBack = longestSidingM + 8;
    const depotWide = sidingOffset(Math.max(0, sidings - 1)) + sideEdge + 6 + 4.5 + 4;
    // The longest loading platform the depot lays (layYard): its loading bank (from 14 m inside the
    // buffers to the goods shed or 30 m on) or its cattle dock (11 m).
    const shedLenM = Math.min(30, depotYardLen * 0.45);
    const bankM = goods.shed ? depotYardLen - 21 - shedLenM : Math.min(30, depotYardLen * 0.4);
    const hsLen = headshuntLengthFor(Math.max(bankM, goods.cattleDock ? 11 : 0), params);
    // The depot's loop in the depot frame (a along the branch towards the neck, c across): its depot
    // end 6 m short of the S up to the neck, a goods train's length and two ramps long.
    // The depot's run-round (rule 9c): a goods train working to the depot is set into one of its
    // sidings, so it is no longer than the longest siding; siding 0 (the longest, from the neck back
    // to its buffers) is joined again to the branch at its far end, so siding and branch alongside
    // make a loop that holds such a train: the engine runs round it beside the depot, with no loop on
    // the approach (owner 2026-11-26: a train-long loop on the approach sent Tirilmar's branch round
    // the town). The branch runs straight alongside the depot from that connection to the neck.
    const loopS = -longestSidingM + 4 - XD - 2;
    const minStraight = -loopS + 6;
    const maxSpan = params.branchBridgeMaxSpanM;
    const throatGuess = Math.max(platEndA.now, platEndB.now) + P2P + 120 + Math.max(stationLoopExtAt('a'), stationLoopExtAt('b'));
    // Ways off the station, in order: straight off the lead with a turn of at most 100°; by a reversal
    // (the branch trails back off the running line alongside the station,
    // L: "a reversal from an inner-city branch", Dallam branch: trains "had no option but to set back");
    // straight off the lead with any turn up to 200°.
    const modes: Array<{ reverse: boolean; maxTurn: number }> = [
      { reverse: false, maxTurn: 100 },
      { reverse: true, maxTurn: 200 },
      { reverse: false, maxTurn: 200 },
    ];
    // The simplest way off the station to any of the targets first (a nearer quay by a loop round the
    // town is no better than a farther one by one curve).
    for (const mode of modes) {
    for (const T of targets) {
      const dx = T[0] - hub[0];
      const dy = T[1] - hub[1];
      // A branch keeps near the straight line to its target (one curve and a straight, or a reversal
      // alongside the station first): a target that line crosses the sea or a lake to (tested every
      // 25 m) is across a bay from the station and is not tried (a river is bridged).
      const steps = Math.ceil(Math.hypot(dx, dy) / 25);
      let crosses = false;
      for (let k = 1; k < steps && !crosses; k++) crosses = isOpen(hub[0] + (dx * k) / steps, hub[1] + (dy * k) / steps);
      if (crosses) continue;
      const ts = dx * u[0] + dy * u[1];
      const ty = dx * l[0] + dy * l[1];
      const sideT: 1 | -1 = ty >= 0 ? 1 : -1;
      const prefEnd: 'a' | 'b' = terminus ? 'a' : ts >= 0 ? 'b' : 'a';
      const endsTry: Array<'a' | 'b'> = terminus ? ['a'] : [prefEnd, prefEnd === 'a' ? 'b' : 'a'];
      const extSide = extentOn(sideT);
      const extOther = extentOn((-sideT) as 1 | -1);
      const onStation = (ps: number, py: number): boolean =>
        Math.abs(ps) < throatGuess && py * sideT < extSide + 4 && -py * sideT < extOther + 4;
      const check = (ps: number, py: number, r: number, offStation: boolean): boolean => {
        if (offStation && onStation(ps, py)) return false;
        const w = toWorld(ps, py);
        if (keep && keep(w[0], w[1], r)) return false;
        if (isWater(w[0], w[1], r)) return false;
        return true;
      };
      {
        for (const end of endsTry) {
          const sE = end === 'a' ? -1 : 1;
          const platEnd = end === 'a' ? platEndA.now : platEndB.now;
          const stationLoopExt = stationLoopExtAt(end);
          const outer = outerOn(sideT, end);
          if (outer.lane < 0) continue;
          const yBranch = extSide + 8;
          const dc = yBranch - outer.y;
          const lc = divergeLength(dc, N);
          const sToe = sE * (platEnd + 8 + stationLoopExt);
          const lead = divergePts(sToe, sideT * outer.y, sE, sideT * dc, N);
          let start: [number, number];
          let startHeading: number;
          let head: Array<[number, number]>;
          let neck: Array<[number, number]> | null = null;
          let reach: number;
          if (!mode.reverse) {
            start = [sToe + sE * (lc + 12), sideT * yBranch];
            startHeading = sE;
            head = [start];
            reach = platEnd + 8 + stationLoopExt + lc + 12;
          } else {
            // By a reversal (L: "a reversal from an inner-city branch"; trailing connections, trains
            // "set back"): the branch trails off the outermost running track at the throat, heading back
            // alongside the station; a goods train draws forward clear of its points on the running line
            // itself, as any train standing at the station does, and sets back onto it. No neck track is
            // laid, so the station is no longer for it (owner 2026-11-26).
            // Its points on the plain running line of that side, between the fan and the crossover.
            const runY = doubleAt[end] ? d / 2 : 0;
            const sBranchToe = sE * ((end === 'a' ? zoneA.now : zoneB.now) + fanAt(end).fan + 3);
            head = divergePts(sBranchToe, sideT * runY, -sE, sideT * (yBranch + D - runY), N);
            start = head[head.length - 1]!;
            startHeading = -sE;
            reach = Math.abs(sBranchToe) + 4;
          }
          for (const R of [200]) {
            const arc = arcTowards(start, startHeading, sideT, R, [ts, ty], mode.maxTurn);
            if (!arc) continue;
            const arcEnd = arc[arc.length - 1]!;
            const straightLen = Math.hypot(ts - arcEnd[0], ty - arcEnd[1]);
            if (straightLen < minStraight) continue;
            const hd: [number, number] = [(ts - arcEnd[0]) / straightLen, (ty - arcEnd[1]) / straightLen];
            // The lead's end (or the reversal's S) and the curve: on dry land, off the plaza and the station.
            const curve: Array<[number, number]> = [...head, ...arc.slice(1)];
            const firstFree = head.length; // the reversal's S may pass close to the neck
            let ok = true;
            for (let i = 0; i + 1 < curve.length && ok; i++) {
              const p0 = curve[i]!;
              const p1 = curve[i + 1]!;
              const k = Math.max(1, Math.ceil(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) / 8));
              for (let q = 0; q <= k && ok; q++) {
                if (!check(p0[0] + ((p1[0] - p0[0]) * q) / k, p0[1] + ((p1[1] - p0[1]) * q) / k, 3, i >= firstFree)) ok = false;
              }
            }
            if (!ok) continue;
            // The straight, sampled every 4 m or so from the curve's end (a = −straightLen) to the target
            // (a = 0): ground the branch may not cross (the station, the plaza, the sea or a lake) and river.
            const atS = (aa: number): [number, number] => [ts + hd[0] * aa, ty + hd[1] * aa];
            const kS = Math.max(1, Math.ceil(straightLen / 4));
            const stepS = straightLen / kS;
            const sampleBad: boolean[] = [];
            const sampleWet: boolean[] = [];
            for (let q = 0; q <= kS; q++) {
              const [ps, py] = atS(-straightLen + q * stepS);
              const w = toWorld(ps, py);
              sampleBad.push(onStation(ps, py) || (keep !== undefined && keep(w[0], w[1], 3)) || isOpen(w[0], w[1]));
              sampleWet.push(isWater(w[0], w[1], 3));
            }
            // The depot stands with its neck at the target, or set back along the branch until its
            // headshunt ends at the target (the quays' edge beyond): `shift` metres back from it.
            for (const shift of [0, hsLen]) {
              if (straightLen - shift < minStraight) continue;
              // Dry up to the loop's outer turnout, or over one river on a bridge that ends short of it.
              const qEnd = Math.floor((straightLen - shift + loopS) / stepS);
              let span: [number, number] | null = null;
              let spans = 0;
              let wetPrev = false;
              let ok2 = true;
              for (let q = 0; q <= qEnd; q++) {
                if (sampleBad[q]) {
                  ok2 = false;
                  break;
                }
                const aa = -straightLen + q * stepS;
                const wet = sampleWet[q]!;
                if (wet && !wetPrev) {
                  spans++;
                  span = [aa, aa];
                }
                if (wet) span![1] = aa;
                wetPrev = wet;
              }
              // A bridge ends on dry land before the loop, and spans no more than the era allows.
              // The bridge runs 4 m onto the ground at each end (its abutments).
              if (!ok2 || spans > 1 || wetPrev || (span && span[1] - span[0] + 8 > maxSpan)) continue;
              const bridge: Array<[[number, number], [number, number]]> = span
                ? [[atS(Math.max(-straightLen, span[0] - 4)), atS(Math.min(loopS - shift - 4, span[1] + 4))]]
                : [];
              const T0 = atS(-shift);
              for (const depSide of [1, -1] as const) {
                // Depot frame in station coordinates: neck J, along hd, across n (sidings on +n). The branch
                // runs at −D from the neck line, through the depot's point T0, and joins it by an S ending at J.
                const n: [number, number] = [-hd[1] * depSide, hd[0] * depSide];
                const J: [number, number] = [T0[0] + n[0] * D, T0[1] + n[1] * D];
                const at = (aa: number, cc: number): [number, number] => [J[0] + hd[0] * aa + n[0] * cc, J[1] + hd[1] * aa + n[1] * cc];
                const sPts = divergePts(-XD, -D, 1, D, N).map(([aa, cc]) => at(aa, cc));
                // The connection closing the loop: off siding 0 just inside its buffers, heading away from
                // the neck, across to the branch (c = −D) beyond the depot.
                const loopAc: Array<[number, number]> = divergePts(-longestSidingM + 4, 0, -1, -D, N);
                const loop = loopAc.map(([aa, cc]) => at(aa, cc));
                let fine = true;
                for (const pts of [sPts, loop]) {
                  for (let i = 0; i + 1 < pts.length && fine; i++) {
                    const p0 = pts[i]!;
                    const p1 = pts[i + 1]!;
                    const k = Math.max(1, Math.ceil(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) / 8));
                    for (let q = 0; q <= k && fine; q++) {
                      if (!check(p0[0] + ((p1[0] - p0[0]) * q) / k, p0[1] + ((p1[1] - p0[1]) * q) / k, 3, true)) fine = false;
                    }
                  }
                }
                // The depot: from the headshunt end back past the buffers, across the sidings and roads.
                // Every 8 m or so, ending exactly at the headshunt's end.
                const stepsA = Math.max(1, Math.ceil((hsLen + depotBack) / 8));
                for (let q = 0; q <= stepsA && fine; q++) {
                  const aa = -depotBack + ((hsLen + depotBack) * q) / stepsA;
                  for (let cc = -2; cc <= depotWide + 0.01 && fine; cc += 6) {
                    const [ps, py] = at(aa, cc);
                    if (!check(ps, py, 2, true)) fine = false;
                  }
                }
                if (!fine) continue;
                // The straight, with the bridge's ends and the loop's turnouts on it.
                const straight: Array<[number, number]> = [];
                for (const [p, q] of bridge) straight.push(p, q);
                straight.push(atS(loopS + 2 - shift));
                const tail: Array<[number, number]> = [...curve, ...straight, ...sPts];
                const branch: Array<[number, number]> = mode.reverse ? tail : [...lead, ...tail];
                let stationLoop: Array<[number, number]> | null = null;
                if (stationLoopExt > 0) {
                  // The station's loop for the branch (rule 6), outside the track the lead leaves.
                  const s0 = sE * (platEnd + 8);
                  const s1 = sE * (platEnd + 8 + loopLenM);
                  stationLoop = [
                    ...divergePts(s0, sideT * outer.y, sE, sideT * d, N),
                    ...divergePts(s1, sideT * outer.y, -sE, sideT * d, N).reverse(),
                  ];
                }
                return {
                  end,
                  branch,
                  neck,
                  leadPts: mode.reverse ? 0 : lead.length,
                  J,
                  hd,
                  n,
                  hsLen,
                  leadReach: reach,
                  loop,
                  bridges: bridge,
                  stationLoop,
                };
              }
            }
          }
        }
      }
    }
    }
    return null;
  }
  const depot = goodsLayout.now === 'depot' ? planDepot() : null;
  return { depot };
}

export type LayoutStationOncePlanDepot = ReturnType<typeof layoutStationOncePlanDepot>;
