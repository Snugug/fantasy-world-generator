import { detCos } from '../det-math.js';
import { MinHeap } from '../min-heap.js';
import { THROUGH_RUNNING_MAX_TURN_DEG } from '../rail-services.js';
import { edgeKey } from './dry-land.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanCorridor } from './plan-corridor.js';
import type { PlanCrowding } from './plan-crowding.js';
import type { PlanEconomy } from './plan-economy.js';
import type { PlanLegs } from './plan-legs.js';
import type { PlanPaths } from './plan-paths.js';
import type { PlanRouteLine } from './plan-route-line.js';
import type { PlanThroughRunning } from './plan-through-running.js';
import type { PlanTrunks } from './plan-trunks.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import { HOME_DETOUR } from './rules.js';
import type { Settlement } from '@fantasy-maps/core';

/** Links laid across gaps: stations near each other and far apart by rail. */
export function planGaps(
  args: RailPlanArgs, reportPart: PlanReport, worldPart: PlanWorld, pathsPart: PlanPaths, economyPart: PlanEconomy, callsPart: PlanCalls,
  corridorPart: PlanCorridor, legsPart: PlanLegs, routeLinePart: PlanRouteLine, crowdingPart: PlanCrowding,
  throughRunningPart: PlanThroughRunning, trunksPart: PlanTrunks,
) {
  const { crowdingLines, existingPinnedRailRoutes, lateBanned, noHomeSeats, runOnFirst, waterPortIds } = args;
  const { report } = reportPart;
  const {
    capitals, chainByPair, dist, landComp, pairKeyOf, railGraph, settlementByCell, settlementById, settlementCells, splitAtStations,
    stationable, stations,
  } = worldPart;
  const { joinedStations } = pathsPart;
  const { pathMeters } = economyPart;
  const { RULES, gapCorridor, isCallingPlace, isSeat } = callsPart;
  const { onLandStations } = corridorPart;
  const { dirOf, dot } = legsPart;
  const { linePaths, routeLine, stopsOn } = routeLinePart;
  const { ringsAreNoJourney } = crowdingPart;
  const { rulesHold, throughRunningOk } = throughRunningPart;
  const { layLine } = trunksPart;
  /**
   * Ways the network of `paths` leaves stations `at` badly off by rail: a station near one of them
   * far round by rail (the near and far limits), or one of them ending pointed at a station it is
   * far round from (a line stopping short). A branch moves only where it adds none of these.
   */
  const roundabout = (paths: ReadonlyArray<ReadonlyArray<number>>, at: ReadonlyArray<number>): Set<string> => {
    const adj = new Map<number, Array<[number, number, number]>>();
    const firstOut = new Map<string, number>();
    for (const p of paths) {
      for (const seg of splitAtStations(p)) {
        const u = seg[0]!;
        const v = seg[seg.length - 1]!;
        if (u === v) continue;
        const m = pathMeters(seg);
        (adj.get(u) ?? adj.set(u, []).get(u)!).push([v, m, seg[seg.length - 2]!]);
        (adj.get(v) ?? adj.set(v, []).get(v)!).push([u, m, seg[1]!]);
        firstOut.set(`${u}>${v}`, seg[1]!);
        firstOut.set(`${v}>${u}`, seg[seg.length - 2]!);
      }
    }
    const out = new Set<string>();
    const coneCos = detCos((RULES.stopShortConeDeg * Math.PI) / 180);
    // Where a journey may turn back: a capital or a major place (passengers change there).
    const turns = (u: number): boolean => {
      const st = settlementByCell.get(u)!;
      return st.administrativeTier === 'capital' || (st.population >= RULES.majorPopulation && (st.administrativeTier === 'provincial' || waterPortIds.has(st.id)));
    };
    for (const c of at) {
      // Journeys without reversing: a state is a station and the cell the train came in by.
      const by = new Map<number, number>([[c, 0]]);
      const seen = new Map<string, number>();
      const heap = new MinHeap();
      const states: Array<[number, number, number]> = [];
      const push = (u: number, inCell: number, m: number): void => {
        const key = `${u}:${inCell}`;
        if ((seen.get(key) ?? Infinity) <= m) return;
        seen.set(key, m);
        states.push([u, inCell, m]);
        heap.push(states.length - 1, m);
        if (m < (by.get(u) ?? Infinity)) by.set(u, m);
      };
      for (const [v, m, inV] of adj.get(c) ?? []) push(v, inV, m);
      while (heap.size > 0) {
        const [u, inCell, mu] = states[heap.pop()!.id]!;
        if (seen.get(`${u}:${inCell}`)! < mu || mu > RULES.farKm * 1000 * RULES.farDetour) continue;
        const back = dirOf(u, inCell);
        for (const [v, m, inV] of adj.get(u) ?? []) {
          const first = firstOut.get(`${u}>${v}`)!;
          if (first === inCell) continue;
          if (!turns(u) && dot(back, dirOf(u, first)) > 0) continue;
          push(v, inV, mu + m);
        }
      }
      const me = settlementByCell.get(c)!;
      const tracks = adj.get(c) ?? [];
      const ahead = tracks.length === 1 ? dirOf(tracks[0]![2], c) : null;
      // Only journeys between places a line calls at (a seat, or a town of callPopulation or more).
      if (!isCallingPlace(me)) continue;
      for (const o of adj.keys()) {
        if (o === c || !isCallingPlace(settlementByCell.get(o)!)) continue;
        const d = dist(me, settlementByCell.get(o)!);
        if (d >= RULES.farKm * 1000) continue;
        // A pair no train links without reversing is not a journey one makes round.
        const m = by.get(o);
        if (m === undefined) continue;
        if ((d < RULES.neighbourKm * 1000 && m > RULES.neighbourDetour * d) || m > RULES.farDetour * d) {
          out.add(`${Math.min(c, o)}~${Math.max(c, o)}`);
          if (ahead && dot(ahead, dirOf(c, o)) >= coneCos) out.add(`${c}>${o}`);
        }
      }
    }
    return out;
  };
  /** Home lines laid below: laid to join a seat at home, they are not taken up as the end of a sharp meeting. */
  const homeLines = new Set<(typeof linePaths)[number]>();
  // ---- Home lines (owner, 2026-11-23: Yanovgorskol reached its country's network only through
  // Dahliabloom or round the coast, and should run through Ryasladogdal; Wutuo reached Tianming only
  // back through Dahlia, and should run south through Taiqilingwuj and Fanmenyanmen to Olena and on
  // by the line there). A seat's rail journey to its capital is at most HOME_DETOUR times the
  // straight line; where it is more, a line is laid from the seat to a station joined to the capital
  // that shortens that journey most (to at most farDetour times the straight line), leaving the seat
  // carrying straight on (within the through-running limit) from a track it has, and calling only at
  // places of its own country on the way.
  {
    /** Metres by rail from `from` to every station joined to it. */
    const railFrom = (from: number): Map<number, number> => {
      const by = new Map<number, number>([[from, 0]]);
      const heap = new MinHeap();
      heap.push(from, 0);
      while (heap.size > 0) {
        const { id: u } = heap.pop()!;
        const mu = by.get(u)!;
        for (const v of joinedStations(u)) {
          const m = mu + pathMeters(chainByPair.get(pairKeyOf(u, v))!);
          if (m < (by.get(v) ?? Infinity)) {
            by.set(v, m);
            heap.push(v, m);
          }
        }
      }
      return by;
    };
    const carryCos = -detCos((THROUGH_RUNNING_MAX_TURN_DEG * Math.PI) / 180);
    for (const cap of capitals.slice().sort((a, b) => a.id - b.id)) {
      if (!stations.has(cap.id)) continue;
      const land = landComp[cap.cellId]!;
      const seats = stationable
        .filter((x) => x !== cap && x.polityId === cap.polityId && isSeat(x) && stations.has(x.id) && landComp[x.cellId] === land)
        .sort((a, b) => b.population - a.population || a.id - b.id);
      for (const seat of seats) {
        if (noHomeSeats.has(seat.id)) continue;
        const fromCap = railFrom(cap.id);
        const straight = dist(seat, cap);
        const now = fromCap.get(seat.id) ?? Infinity;
        if (now <= HOME_DETOUR * straight) continue;
        const total = (x: Settlement): number => dist(seat, x) + fromCap.get(x.id)!;
        const options = [...fromCap.keys()]
          .filter((id) => id !== seat.id)
          .map((id) => settlementById.get(id)!)
          .filter((x) => dist(seat, x) <= RULES.maxLineKm * 1000 && total(x) < now && total(x) <= RULES.farDetour * straight)
          .sort((x, y) => total(x) - total(y) || x.id - y.id)
          .slice(0, RULES.joinTries);
        for (const st of options) {
          // Its own line: clear of the other stations (it may call at places without rail on the way).
          const clear = [...stations].filter((id) => id !== seat.id && id !== st.id);
          let r = routeLine([seat, st], gapCorridor(seat, st), { clear });
          if (!r.path) r = routeLine([seat, st], null, { clear });
          if (!r.path) continue;
          const path = r.path[0] === seat.cellId ? r.path : r.path.slice().reverse();
          // Out of the seat carrying straight on from a track there, as the track is laid.
          const out = dirOf(seat.cellId, path[1]!);
          if (![...(railGraph.now.nodeNeighbors.get(seat.cellId) ?? [])].some((o) => dot(dirOf(seat.cellId, o), out) <= carryCos)) continue;
          // It calls only at places of its own country on the way (its far end may lie across a border).
          if (stopsOn(path).slice(0, -1).some((x) => x.polityId !== cap.polityId)) continue;
          // A seat's way home is not track beside other track: neither the crowding limit nor two
          // tracks leaving a station close together holds it back (Wutuo's line into Olena, 27° from the
          // Yingzixiangz line, parts from it a few km out).
          if (rulesHold(path, false, false)) continue;
          // Nor may it make any journey between places a line calls at far round by rail that was not.
          const pinned = existingPinnedRailRoutes.map((x) => Array.from(x.cellPath));
          const all = [...stations].map((id) => settlementById.get(id)!.cellId);
          const before = roundabout([...pinned, ...linePaths.map((l) => l.path)], all);
          const after = roundabout([...pinned, ...linePaths.map((l) => l.path), path], all);
          if ([...after].some((k) => !before.has(k))) continue;
          // And by the planner's own reading of journeys (station sides), over every station.
          const farBefore = new Set<string>();
          throughRunningOk([], farBefore);
          const farAfter = new Set<string>();
          throughRunningOk(path, farAfter);
          if ([...farAfter].some((k) => !farBefore.has(k))) continue;
          layLine(path, 'home', seat.id);
          homeLines.add(linePaths[linePaths.length - 1]!);
          break;
        }
      }
    }
  }
  // ---- Run on: a line ending pointed (within stopShortConeDeg) at a station under farKm ahead that
  // it does not reach runs on to it, straight, where the extension keeps every rule (owner,
  // 2026-11-19: Jingxianyuji–Bixian ended pointed at Tianming, 87 km on; the straight run, with its
  // tunnel, is the line). Nearest first; lines laid stay as they are.
  {
    const coneCos = detCos((RULES.stopShortConeDeg * Math.PI) / 180);
    const tried = new Set<string>();
    for (const l of linePaths.slice()) {
      const st = l.path.filter((c) => settlementCells.has(c));
      if (st.length < 2) continue;
      // The way the line heads at its end: from the station before it (its cells zigzag).
      for (const [endCell, from] of [
        [st[0]!, st[1]!],
        [st[st.length - 1]!, st[st.length - 2]!],
      ] as const) {
        const me = settlementByCell.get(endCell)!;
        if ((railGraph.now.nodeNeighbors.get(endCell)?.size ?? 0) !== 1) continue;
        const ahead = dirOf(from, endCell);
        const targets = onLandStations(landComp[endCell]!)
          .filter((t) => t.id !== me.id && dist(me, t) < RULES.farKm * 1000 && dot(ahead, dirOf(endCell, t.cellId)) >= coneCos)
          .sort((x, y) => dist(me, x) - dist(me, y) || x.id - y.id);
        const t = targets[0];
        if (!t) continue;
        const key = pairKeyOf(me.id, t.id);
        if (tried.has(key) || crowdingLines.has(key) || railGraph.now.edges.has(edgeKey(endCell, t.cellId))) continue;
        tried.add(key);
        let r = routeLine([me, t], gapCorridor(me, t));
        if (!r.path) r = routeLine([me, t], null);
        if (!r.path) {
          report.skipped.push({ targetId: t.id, why: `run on ${me.name}–${t.name}: ${r.why}`, score: 0 });
          continue;
        }
        const why = rulesHold(r.path);
        if (why) {
          report.skipped.push({ targetId: t.id, why: `run on ${me.name}–${t.name}: ${why}`, score: 0 });
          continue;
        }
        layLine(r.path, 'main');
      }
      // A second try for ends that stopped short on the drawn track in an earlier plan, at the station
      // the drawn track points them at: held as a seat's late line is, and checked on the drawn
      // network after (a run-on that breaks a rule there is barred and the next plan tries without it).
      for (const endCell of [st[0]!, st[st.length - 1]!]) {
        const me = settlementByCell.get(endCell)!;
        if ((railGraph.now.nodeNeighbors.get(endCell)?.size ?? 0) !== 1) continue;
        for (const key of [...runOnFirst].filter((k) => k.startsWith(`${me.id}>`)).sort()) {
          if (lateBanned.has(key)) continue;
          const t = settlementById.get(Number(key.split('>')[1]))!;
          if (!t || railGraph.now.edges.has(edgeKey(endCell, t.cellId))) continue;
          ringsAreNoJourney.now = true;
          let r = routeLine([me, t], gapCorridor(me, t));
          if (!r.path) r = routeLine([me, t], null);
          // Where no way leaves the end (a coast town), the line is searched from the far station in.
          if (!r.path) r = routeLine([t, me], gapCorridor(t, me));
          const why = r.path ? rulesHold(r.path) : r.why;
          ringsAreNoJourney.now = false;
          if (!r.path || why) {
            report.skipped.push({ targetId: t.id, why: `run on (second try) ${me.name}–${t.name}: ${why}`, score: 0 });
            continue;
          }
          layLine(r.path, 'late', me.id);
          (report.runOns ??= []).push({ endId: me.id, toId: t.id, stationIds: stopsOn(r.path).map((x) => x.id) });
          break;
        }
      }
    }
  }
  return { homeLines, roundabout };
}

export type PlanGaps = ReturnType<typeof planGaps>;
