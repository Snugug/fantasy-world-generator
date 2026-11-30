import { type Pt, SegmentClearanceGrid } from '../geom-helpers.js';
import type { EndFan, LayoutStationOnceFanAt } from './fan-at.js';
import type { LayoutStationOnceLayPlatformTracks } from './lay-platform-tracks.js';
import type { LayoutStationOncePlanDepot } from './plan-depot.js';
import type { PlatformBox } from './station-calls.js';
import { divergeLength, divergePts, ladderToes, type StationPlatformArea, type StationTrackRole } from './station-layout.js';
import type { LayoutStationOnceYardChoice } from './yard-choice.js';

/**
 * Part of `layoutStationOnce`: `runningStubs`, `layRefuges`, `platforms`, `yardRoads`, `goodsShed`, `pushBox` and what goes with them.
 */
export function layoutStationOnceLayYard(
  layPlatformTracksPart: LayoutStationOnceLayPlatformTracks, fanAtPart: LayoutStationOnceFanAt,
  planDepotPart: LayoutStationOncePlanDepot, yardChoicePart: LayoutStationOnceYardChoice,
) {
  const { N, boxes, d, doubleAt, goods, ladderGap, lanes, runYsAt, sideEdge, tracksOut, zoneA, zoneB } = layPlatformTracksPart;
  const { addTrack, depotYardLen, goodsLayout, rects, sidingOffset, sidings, toWorld, yardLen } = fanAtPart;
  const { depot } = planDepotPart;
  const {
    exchangeChoice, exchangeLenM, exchangeN, fanA, fanB, laneIndexToTrack, laneLocal, refugeAtA, refugeAtB, refugeLen, refugeX,
    straightA, straightB, throatA, throatA0, throatB, throatB0, xoverLen, yardChoice, zoneOf,
  } = yardChoicePart;
  for (let i = 0; i < lanes.length; i++) {
    const ln = lanes[i]!;
    const pts: Array<[number, number]> = [];
    // a end
    if (ln.connA) {
      const ft = fanA.toe.get(i);
      if (ft) {
        const start = -(zoneA.now + ft.toe);
        const dp = divergePts(start, ft.runY, 1, ln.y - ft.runY, N);
        pts.push(...dp);
      } else if (straightA.has(i)) {
        pts.push([-throatA, ln.y]);
      } else {
        pts.push([-zoneA.now, ln.y]);
      }
    } else {
      pts.push([ln.s0, ln.y]);
    }
    // b end
    if (ln.connB && fanB) {
      const ft = fanB.toe.get(i);
      if (ft) {
        const start = zoneB.now + ft.toe;
        const dp = divergePts(start, ft.runY, -1, ln.y - ft.runY, N).reverse();
        pts.push(...dp);
      } else if (straightB.has(i)) {
        pts.push([throatB, ln.y]);
      } else {
        pts.push([zoneB.now, ln.y]);
      }
    } else if (ln.release) {
      // Release crossover into the neighbouring lane before the dead end.
      const xl = divergeLength(ln.y - ln.release.toY, N);
      const deadEnd = ln.release.end === 'b' ? ln.s1 - 6 : ln.s0 + 6;
      if (ln.release.end === 'b') {
        const startS = deadEnd - xl;
        pts.push([startS, ln.y]);
        pts.push(...divergePts(startS, ln.y, 1, ln.release.toY - ln.y, N).slice(1));
      } else {
        pts.push([ln.s1, ln.y]);
      }
    } else {
      pts.push([ln.s1, ln.y]);
    }
    if (ln.release && ln.release.end === 'a' && !ln.connA) {
      const xl = divergeLength(ln.y - ln.release.toY, N);
      const startS = ln.s0 + 6 + xl;
      const head = divergePts(startS, ln.y, -1, ln.release.toY - ln.y, N).reverse();
      pts.splice(0, 1, ...head);
    }
    const ti = addTrack(ln.role, pts);
    laneIndexToTrack.set(i, ti);
    laneLocal.set(i, pts);
  }
  // Running lines that no lane continues: from the throat end to their innermost turnout.
  const runningStubs = (end: 'a' | 'b', fan: EndFan, throat: number): void => {
    const sgn = end === 'a' ? -1 : 1;
    const zone = zoneOf(end);
    for (const ry of runYsAt(end)) {
      if (fan.straight.has(ry)) continue;
      const inner = fan.innermost.get(ry) ?? fan.fan;
      addTrack('running', [
        [sgn * throat, ry],
        [sgn * (zone + inner), ry],
      ]);
    }
    if (doubleAt[end]) {
      const c0 = zone + fan.fan + 6;
      // Trailing crossover from the +y line out to the −y line in.
      addTrack(
        'crossover',
        divergePts(sgn * (c0 + xoverLen), d / 2, -sgn, -d, N),
      );
    }
  };
  runningStubs('a', fanA, throatA);
  if (fanB) runningStubs('b', fanB, throatB);
  const layRefuges = (end: 'a' | 'b', k: number, throat0: number): void => {
    if (k <= 0) return;
    const sgn = end === 'a' ? -1 : 1;
    const sigma = end === 'a' ? -1 : 1;
    const runY = (sigma * d) / 2;
    const r0 = throat0 + 6;
    const r1 = r0 + refugeLen + 2 * k * refugeX;
    for (let j = 1; j <= k; j++) {
      const y0 = runY + sigma * d * (j - 1);
      const inn = divergePts(sgn * (r0 + (j - 1) * refugeX), y0, sgn, sigma * d, N);
      const out = divergePts(sgn * (r1 - (j - 1) * refugeX), y0, -sgn, sigma * d, N).reverse();
      addTrack('refuge', [...inn, ...out]);
    }
  };
  layRefuges('a', refugeAtA, throatA0);
  if (fanB) layRefuges('b', refugeAtB, throatB0);
  // Junctions: tiles/src/city-tile.ts brings every line meeting one end of the station onto the axis
  // at the throat end (a 60 m straight lead beyond it, then each line curving off to its own heading),
  // so lines from one end join just outside the throat and one pair of running lines enters it. Nothing
  // is drawn here beyond the throat ends, where the overworld line takes over.

  // ---- Goods.
  const platforms: StationPlatformArea[] = [];
  const yardRoads: Pt[][] = [];
  const goodsShed: { now: Pt[] | null } = { now: null };
  const pushBox = (b: PlatformBox): void => {
    const ring: Pt[] = [toWorld(b.s0, b.y0), toWorld(b.s1, b.y0), toWorld(b.s1, b.y1), toWorld(b.s0, b.y1)];
    rects.push([b.s0, b.s1, b.y0, b.y1]);
    platforms.push({
      ring,
      tracks: b.lanes.map((li) => laneIndexToTrack.get(li) ?? -1).filter((t) => t >= 0),
      kind: b.kind,
    });
  };
  for (const b of boxes) pushBox(b);
  /**
   * A goods yard laid in a frame (a along the yard, positive towards the headshunt; c across it,
   * positive away from the lead): the neck at (0, 0), a headshunt on beyond it, siding 0 back from the
   * neck and the others fanning off it in pairs with a cart road between, a goods shed straddling the
   * second siding at the neck end, a loading bank beside it towards the buffers, a cattle dock at the
   * buffer end of the outermost, and cart roads between pairs and along the outer side.
   * `station` maps the frame to station coordinates for a yard beside the platforms (so the yard
   * joins the station's rectangles); a depot maps it to world points only.
   */
  const layYard = (
    frame: { at: (a: number, c: number) => Pt; station?: (a: number, c: number) => [number, number] },
    hsLen: number,
    opts: { sidings: number; lenM: number; handling: boolean } = { sidings, lenM: yardLen, handling: true },
  ): number[] => {
    // An exchange yard (rule 9c of the plan) handles no goods: no shed, bank, cattle dock or cart roads.
    const sidings = opts.sidings;
    const yardLen = opts.lenM;
    const handling = opts.handling;
    const track = (role: StationTrackRole, ac: Array<[number, number]>): number => {
      if (frame.station) return addTrack(role, ac.map(([a, c]) => frame.station!(a, c)));
      return tracksOut.push({ role, pts: ac.map(([a, c]) => frame.at(a, c)) }) - 1;
    };
    const box = (a0: number, a1: number, c0: number, c1: number, kind: StationPlatformArea['kind'], trackIdx: number): void => {
      const ring: Pt[] = [frame.at(a0, c0), frame.at(a1, c0), frame.at(a1, c1), frame.at(a0, c1)];
      if (frame.station) {
        const p = frame.station(a0, c0);
        const q = frame.station(a1, c1);
        rects.push([Math.min(p[0], q[0]), Math.max(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[1], q[1])]);
      }
      platforms.push({ ring, tracks: trackIdx >= 0 ? [trackIdx] : [], kind });
    };
    if (hsLen > 8) track('headshunt', [[0, 0], [hsLen, 0]]);
    const deltas = [] as number[];
    for (let j = 1; j < sidings; j++) deltas.push(sidingOffset(j));
    const toes = ladderToes(deltas, N, ladderGap, 0);
    const fanLen = toes.length ? toes[toes.length - 1]! : 0;
    const aZone = -(fanLen + 2); // where all sidings run parallel
    const aBuf = aZone - yardLen;
    const sidingTrack: number[] = [track('siding', [[0, 0], [aBuf, 0]])];
    for (let j = 1; j < sidings; j++) {
      const pts = divergePts(aZone + toes[j - 1]!, 0, -1, sidingOffset(j), N);
      pts.push([aBuf, sidingOffset(j)]);
      sidingTrack.push(track('siding', pts));
    }
    if (!handling) return sidingTrack;
    const js = Math.min(1, sidings - 1);
    const shedLen = Math.min(30, yardLen * 0.45);
    const shedNear = aZone - 4;
    const shedFar = shedNear - shedLen;
    if (goods.shed) {
      const ring: Pt[] = [
        frame.at(shedFar, sidingOffset(js) - 2),
        frame.at(shedNear, sidingOffset(js) - 2),
        frame.at(shedNear, sidingOffset(js) + 6),
        frame.at(shedFar, sidingOffset(js) + 6),
      ];
      goodsShed.now = ring;
      if (frame.station) {
        const p = frame.station(shedFar, sidingOffset(js) - 2);
        const q = frame.station(shedNear, sidingOffset(js) + 6);
        rects.push([Math.min(p[0], q[0]), Math.max(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[1], q[1])]);
      }
    }
    const bankFrom = aBuf + 14;
    const bankTo = goods.shed ? shedFar - 3 : aBuf + 14 + Math.min(30, yardLen * 0.4);
    if (bankTo - bankFrom > 6) {
      box(bankFrom, bankTo, sidingOffset(js) + sideEdge, sidingOffset(js) + sideEdge + 3, 'loading-bank', sidingTrack[js]!);
    }
    const jo = sidings - 1;
    if (goods.cattleDock) {
      box(aBuf + 1, aBuf + 12, sidingOffset(jo) + sideEdge, sidingOffset(jo) + sideEdge + 6, 'cattle-dock', sidingTrack[jo]!);
    }
    for (let j = 1; j < sidings; j += 2) {
      const cr = sidingOffset(j) + sideEdge + 3 + 0.5 + 3;
      if (j + 1 < sidings) yardRoads.push([frame.at(aBuf, cr), frame.at(aZone, cr)]);
    }
    const cOut = sidingOffset(jo) + sideEdge + (goods.cattleDock ? 6 : 3) + 4.5;
    yardRoads.push([frame.at(aBuf - 6, cOut), frame.at(aZone + 6, cOut)]);
    return sidingTrack;
  };
  const branchTracks = new Set<number>();
  let depotFrom = -1;
  if (goodsLayout.now === 'yard' && yardChoice.now) {
    const { side, sE, platEnd, yOuter, yNeck, dc, lc } = yardChoice.now;
    // Trailing lead: toe inward, diverging leg heading out towards the end (trains from that end
    // pass it, stop, and reverse into the yard).
    const sToe = sE * (platEnd + 8);
    const lead = divergePts(sToe, side * yOuter, sE, side * dc, N);
    addTrack('goods-lead', lead);
    const jS = sToe + sE * lc;
    // Headshunt beyond the neck, parallel to the running lines, ending short of the throat end.
    const throatHere = yardChoice.now.end === 'a' ? throatA0 : throatB0;
    const hsEnd = Math.min(Math.abs(jS) + 50, throatHere - 4);
    const station = (a: number, c: number): [number, number] => [jS + sE * a, side * (yNeck + c)];
    layYard({ at: (a, c) => toWorld(...station(a, c)), station }, hsEnd - Math.abs(jS));
  } else if (goodsLayout.now === 'depot' && depot) {
    // Separate goods station: the freight branch off the station to its depot (planDepot).
    if (depot.neck) addTrack('goods-lead', depot.neck);
    // The station's run-round loop for the branch (plan rule 6), part of the station.
    if (depot.stationLoop) addTrack('run-round', depot.stationLoop);
    const bi = addTrack('goods-branch', depot.branch);
    branchTracks.add(bi);
    if (depot.bridges.length > 0) tracksOut[bi]!.bridges = depot.bridges.map(([p, q]) => [toWorld(...p), toWorld(...q)]);
    depotFrom = tracksOut.length;
    const { J, hd, n } = depot;
    const at = (a: number, c: number): Pt => toWorld(J[0] + hd[0] * a + n[0] * c, J[1] + hd[1] * a + n[1] * c);
    layYard({ at }, depot.hsLen, { sidings, lenM: depotYardLen, handling: true });
    // The depot's run-round loop beside the branch's approach (rule 9c).
    tracksOut.push({ role: 'run-round', pts: depot.loop.map(([s, y]) => toWorld(s, y)) });
  }
  if (depotFrom >= 0) for (let i = depotFrom; i < tracksOut.length; i++) branchTracks.add(i);
  // The exchange sidings (rule 9c of the plan): a trailing lead off the outermost track, a headshunt
  // beyond the neck, the roads back alongside the platforms; part of the station.
  const exchangeTracks: number[] = [];
  const exchangeSidingTracks: number[] = [];
  if (exchangeChoice.now) {
    const { side, sE, platEnd, yOuter, yNeck, dc, lc } = exchangeChoice.now;
    void platEnd;
    const { sToe, outward } = exchangeChoice.now;
    // Alongside the platforms the lead runs in from its toe to the neck and the roads on in; beyond the
    // platform end it runs out from its toe and the roads on out.
    const way = outward ? sE : -sE;
    const jS = sToe + way * lc;
    const from = tracksOut.length;
    addTrack('goods-lead', divergePts(sToe, side * yOuter, way, side * dc, N));
    const station = (a: number, c: number): [number, number] => [jS - way * a, side * (yNeck + c)];
    exchangeSidingTracks.push(
      ...layYard({ at: (a, c) => toWorld(...station(a, c)), station }, 0, { sidings: exchangeN, lenM: exchangeLenM, handling: false }),
    );
    for (let i = from; i < tracksOut.length; i++) exchangeTracks.push(i);
  }
  const depotPlatformsFrom = goodsLayout.now === 'depot' ? platforms.findIndex((p) => p.kind === 'loading-bank' || p.kind === 'cattle-dock') : -1;
  // ---- Footprint for clearances.
  const footprint = new SegmentClearanceGrid(48);
  /** The footprint without the freight branch line: streets cross the branch at level crossings or run along it (L: Weymouth harbour tramway), never the station or depot. */
  const streetCut = new SegmentClearanceGrid(48);
  const streetBlock = new SegmentClearanceGrid(48);
  const platformBlock = new SegmentClearanceGrid(48);
  const footprintSegs: Array<[number, number, number, number, number]> = [];
  const bridgeSegs: Array<[number, number, number, number, number]> = [];
  /** Segments of the station proper (not the freight branch or its depot) whose ground the hub search moves: x0, y0, x1, y1, r. */
  const coreSegs: Array<[number, number, number, number, number]> = [];
  const bx0 = { now: Infinity };
  const by0 = { now: Infinity };
  const bx1 = { now: -Infinity };
  const by1 = { now: -Infinity };
  return {
    branchTracks, bridgeSegs, bx0, bx1, by0, by1, coreSegs, depotPlatformsFrom, exchangeSidingTracks, exchangeTracks, footprint,
    footprintSegs, goodsShed, platformBlock, platforms, streetBlock, streetCut, yardRoads,
  };
}

export type LayoutStationOnceLayYard = ReturnType<typeof layoutStationOnceLayYard>;
