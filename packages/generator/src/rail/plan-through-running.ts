import { haversineMeters } from '../det-geo.js';
import { detCos } from '../det-math.js';
import { MinHeap } from '../min-heap.js';
import { findNearestCell } from '../voronoi-geom.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanCorridor } from './plan-corridor.js';
import type { PlanCrowding } from './plan-crowding.js';
import type { PlanEconomy } from './plan-economy.js';
import type { PlanLegs } from './plan-legs.js';
import type { PlanRouteLine } from './plan-route-line.js';
import type { PlanReport, PlanWorld } from './plan-world.js';

/** Whether a train can run through each station a line meets, and the rules a line is held to before it is laid. */
export function planThroughRunning(
  args: RailPlanArgs, reportPart: PlanReport, worldPart: PlanWorld, economyPart: PlanEconomy, callsPart: PlanCalls,
  corridorPart: PlanCorridor, legsPart: PlanLegs, routeLinePart: PlanRouteLine, crowdingPart: PlanCrowding,
) {
  const { memo, waterPortIds } = args;
  const { mesh, report } = reportPart;
  const {
    R, chainByPair, dist, halfEdgeOf, idSpan, pairKeyOf, railGraph, settlementByCell, settlementById, splitAtStations, stations,
  } = worldPart;
  const { railLinks, railMetersOver } = economyPart;
  const { RULES, cellKm, lonLatOf } = callsPart;
  const { farApart, neighboursWhy, ringClosedBy, runningOn, stopsShort } = corridorPart;
  const { dirOf, dot } = legsPart;
  const { routeLine, stopsOn } = routeLinePart;
  const { densityOk, reachableAhead, ringsAreNoJourney, sideBySideOk, sideToward } = crowdingPart;
  /**
   * With `collect`, every station is read (not only the path's), and each pair or end that breaks a
   * limit is added to it (keyed `a~b`, `a>b` for an end stopping short) instead of the first ending
   * the check: what a line adds anywhere in the network is then the difference with and without it.
   */
  const throughRunningOk = (path: ReadonlyArray<number>, collect?: Set<string>, links: Map<number, Array<[number, number]>> = railLinks(splitAtStations(path))): boolean => {
    // Sides of stretches on the new path itself, read from the path.
    // (Keyed by the two station ids as one number, `from * idSpan + to`.)
    const pathSide = new Map<number, number>();
    for (const seg of splitAtStations(path)) {
      const a = settlementByCell.get(seg[0]!)!;
      const b = settlementByCell.get(seg[seg.length - 1]!)!;
      pathSide.set(a.id * idSpan.now + b.id, railGraph.now.sideOf(a.cellId, seg[1]!));
      pathSide.set(b.id * idSpan.now + a.id, railGraph.now.sideOf(b.cellId, seg[seg.length - 2]!));
    }
    // The side a stretch leaves a station by is read over and over below: kept while the check runs
    // (let go where a line is searched, see `reachableAhead`).
    const sideKept = new Map<number, number>();
    const side = (s: number, o: number): number => {
      const key = s * idSpan.now + o;
      let v = sideKept.get(key);
      if (v === undefined) sideKept.set(key, (v = pathSide.get(key) ?? sideToward(s, o)));
      return v;
    };
    const touched = collect ? [...stations].sort((x, y) => x - y) : stopsOn(path).map((s) => s.id);
    // Where a journey may turn back: a central station (a major place: passengers change there) or
    // an end station (every track on one side: trains reverse there) (owner, 2026-11-19).
    const turnsKept = new Map<number, boolean>();
    const turnsAt = (id: number): boolean => {
      let v = turnsKept.get(id);
      if (v === undefined) turnsKept.set(id, (v = turnsAtOf(id)));
      return v;
    };
    const turnsAtOf = (id: number): boolean => {
      const st = settlementById.get(id)!;
      if (st.administrativeTier === 'capital' || (st.population >= RULES.majorPopulation && (st.administrativeTier === 'provincial' || waterPortIds.has(id)))) return true;
      const sides = (links.get(id) ?? []).map(([o]) => side(id, o));
      return sides.length >= 2 && sides.every((x) => x !== 0 && x === sides[0]);
    };
    const farLimit = RULES.farKm * 1000 * RULES.farDetour;
    // The runs waiting to be carried on, by metres so far and, among equals, the order they were added.
    const runMeters: number[] = [];
    const runAt: number[] = [];
    const runPrev: number[] = [];
    const runFrom = (from: number, turns: boolean): Map<number, number> => {
      const best = new Map<number, number>();
      const seen = new Map<number, number>();
      const heap = new MinHeap();
      runMeters.length = 0;
      runAt.length = 0;
      runPrev.length = 0;
      for (const [o, m] of links.get(from) ?? []) {
        runMeters.push(m);
        runAt.push(o);
        runPrev.push(from);
        heap.push(runMeters.length - 1, m);
      }
      for (let top = heap.popId(); top >= 0; top = heap.popId()) {
        const m = runMeters[top]!;
        const at = runAt[top]!;
        const prev = runPrev[top]!;
        const key = at * idSpan.now + prev;
        if ((seen.get(key) ?? Infinity) <= m) continue;
        seen.set(key, m);
        if (m < (best.get(at) ?? Infinity)) best.set(at, m);
        if (m > farLimit) continue;
        const inSide = side(at, prev);
        const free = turns && turnsAt(at);
        const list = links.get(at);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const o = list[i]![0];
          if (o === prev) continue;
          const outSide = side(at, o);
          if (!free && inSide !== 0 && outSide !== 0 && inSide === outSide) continue;
          const nm = m + list[i]![1];
          runMeters.push(nm);
          runAt.push(o);
          runPrev.push(at);
          heap.push(runMeters.length - 1, nm);
        }
      }
      return best;
    };
    // In the major places' second pass the drawn network is checked for journeys far round instead
    // (see generateEngineeredRailRoutes): the plan's reading of station sides refused seats it need not.
    for (const from of ringsAreNoJourney.now && !collect ? [] : touched) {
      const me = settlementById.get(from)!;
      // Pairs a train links without reversing, measured along the shortest run journeys take.
      const linked = runFrom(from, false);
      const shortest = runFrom(from, true);
      const best = new Map([...linked.keys()].map((o) => [o, Math.min(linked.get(o)!, shortest.get(o) ?? Infinity)]));
      // The search above stops at the far-round limit; a station linked only beyond it is further
      // round than any limit allows. Reachability without reversing, unbounded, finds those.
      const reach = new Set<number>();
      const seenR = new Set<number>();
      const queue: Array<[number, number]> = (links.get(from) ?? []).map(([o]) => [o, from]);
      while (queue.length > 0) {
        const [at, prev] = queue.pop()!;
        const key = at * idSpan.now + prev;
        if (seenR.has(key)) continue;
        seenR.add(key);
        reach.add(at);
        const inSide = side(at, prev);
        for (const [o] of links.get(at) ?? []) {
          if (o === prev) continue;
          const outSide = side(at, o);
          if (inSide !== 0 && outSide !== 0 && inSide === outSide) continue;
          queue.push([o, at]);
        }
      }
      for (const o of reach) {
        if (o === from || best.has(o)) continue;
        const d = dist(me, settlementById.get(o)!);
        const m = shortest.get(o);
        if (m !== undefined && !((d < RULES.neighbourKm * 1000 && m > RULES.neighbourDetour * d) || m > RULES.farDetour * d)) continue;
        if (d < RULES.farKm * 1000) {
          if (collect) {
            collect.add(`${Math.min(from, o)}~${Math.max(from, o)}`);
            continue;
          }
          neighboursWhy.now = `${me.name}~${settlementById.get(o)!.name} over ${Math.round((RULES.farKm * RULES.farDetour))} km by rail without reversing, ${Math.round(d / 1000)} km straight`;
          return false;
        }
      }
      for (const [o, m] of best) {
        // A run round a ring back to the station itself is no journey (read so where a seat or major
        // place still lacking rail is joined: Perrak, Ata and Verva were refused for rings).
        if (o === from && ringsAreNoJourney.now) continue;
        const d = dist(me, settlementById.get(o)!);
        // A line run on to a station it pointed at holds a town it gives its first rail only to the
        // far-round limit: rail round by a neighbour beats none (owner, 2026-11-22: Kurosladogda on the
        // coast line on to Ugano, Pinsk on its spur from Ugano, 202 km round for 98 km straight).
        const fresh = runningOn.now && (!stations.has(me.id) || !stations.has(o));
        if ((!fresh && d < RULES.neighbourKm * 1000 && m > RULES.neighbourDetour * d) || (d < RULES.farKm * 1000 && m > RULES.farDetour * d)) {
          if (collect) {
            collect.add(`${Math.min(from, o)}~${Math.max(from, o)}`);
            continue;
          }
          neighboursWhy.now = `${me.name}~${settlementById.get(o)!.name} ${Math.round(m / 1000)} km by rail without reversing, ${Math.round(d / 1000)} km straight`;
          farApart.now = [me.id, o];
          return false;
        }
      }
    }
    // Lines that stop short: every station with one track, near the path.
    for (const [id, list] of links) {
      if (list.length !== 1) continue;
      const me = settlementById.get(id)!;
      if (!touched.some((t) => dist(settlementById.get(t)!, me) < RULES.farKm * 1000 * 2)) continue;
      // Only an end this path makes: a path only shortens rail distances, so a stop-short at an end
      // it leaves alone is not its doing (and one excused below must not block every later line
      // near it: Changzi's end at Natchillicoo cost Kang, Quang and Pakanaskia their rail).
      if (!path.includes(me.cellId)) continue;
      const nb = list[0]![0];
      const pc = pathSide.has(id * idSpan.now + nb) ? splitAtStations(path).find((seg) => seg[0] === me.cellId || seg[seg.length - 1] === me.cellId) : undefined;
      let first: number;
      if (pc) first = pc[0] === me.cellId ? pc[1]! : pc[pc.length - 2]!;
      else {
        const chain = chainByPair.get(pairKeyOf(id, nb))!;
        first = (id < nb ? chain : chain.slice().reverse())[1]!;
      }
      const ahead = dirOf(first, me.cellId);
      const by = railMetersOver(links, id).meters;
      for (const [o, m] of by) {
        if (o === id) continue;
        const so = settlementById.get(o)!;
        const d = dist(me, so);
        if (d >= RULES.farKm * 1000 || m <= RULES.farDetour * d) continue;
        // A station this path makes (it had no track): the line pointed at it runs on to it once it
        // is laid (the run-on step); refusing would block the link that lets it (owner, 2026-11-20:
        // Hedelkovara–Ederva refused for Yanovgorskol's end, Yanovgorskol–Ederva for Grod's).
        if (!railGraph.now.nodeNeighbors.has(so.cellId) && path.includes(so.cellId)) continue;
        if (dot(ahead, dirOf(me.cellId, so.cellId)) >= detCos((RULES.stopShortConeDeg * Math.PI) / 180)) {
          // In the second pass a station no line within the rules can reach from this end is no stop:
          // the line cannot run on to it (Luxor pointed at Shirenna, past ground no leg crosses).
          if (ringsAreNoJourney.now && !collect) {
            const key = `${id}>${o}`;
            let reach = reachableAhead.get(key);
            if (reach === undefined) {
              reach = !!routeLine([me, so], null).path;
              reachableAhead.set(key, reach);
              sideKept.clear();
              turnsKept.clear();
            }
            if (!reach) {
              (report.unreachableAhead ??= []).push(key, `${o}>${id}`);
              continue;
            }
          }
          if (collect) {
            collect.add(`${id}>${o}`);
            continue;
          }
          neighboursWhy.now = `${me.name} ends heading at ${so.name}`;
          stopsShort.now = { at: id, to: so };
          return false;
        }
      }
    }
    return true;
  };
  /** A line's own train runs through each station between its ends without reversing. */
  const runsThrough = (path: ReadonlyArray<number>): string => {
    const segs = splitAtStations(path);
    for (let i = 0; i + 1 < segs.length; i++) {
      const at = segs[i]![segs[i]!.length - 1]!;
      const inFirst = segs[i]![segs[i]!.length - 2]!;
      const outFirst = segs[i + 1]![1]!;
      const back = dirOf(at, inFirst);
      const on = dirOf(at, outFirst);
      // Leaving on the side it came in by: the line turns back on itself here.
      const sIn = railGraph.now.sideOf(at, inFirst);
      const sOut = railGraph.now.sideOf(at, outFirst);
      if ((sIn !== 0 && sOut !== 0 && sIn === sOut) || dot(back, on) > 0) return `turns back on itself at ${settlementByCell.get(at)!.name}`;
    }
    return '';
  };
  const rulesHold = (path: ReadonlyArray<number>, crowdingIn = true, sideBySideIn = true): string => {
    // A seat joined in the major places' second pass is held as a home line is (neither the crowding
    // limit nor two tracks leaving a station close together holds it back); the drawn network is
    // checked for journeys made far round afterwards (see generateEngineeredRailRoutes).
    const crowding = crowdingIn && !ringsAreNoJourney.now;
    const sideBySide = sideBySideIn && !ringsAreNoJourney.now;
    stopsShort.now = null;
    farApart.now = null;
    const back = runsThrough(path);
    if (back) return back;
    if (ringClosedBy(path) < RULES.minRingKm * 1000) return 'closes a short ring';
    // The three checks below read the same links (none of them lays track or changes them).
    let links: Map<number, Array<[number, number]>> | null = null;
    const linksOf = (): Map<number, Array<[number, number]>> => (links ??= railLinks(splitAtStations(path)));
    if (sideBySide && !sideBySideOk(path, linksOf())) return neighboursWhy.now;
    if (crowding && !densityOk(path, linksOf())) return neighboursWhy.now;
    if (!throughRunningOk(path, undefined, linksOf())) return neighboursWhy.now;
    return '';
  };
  // Straight track: each stretch pulled tight into straight runs of cells wherever the straight
  // line is open ground (owner, 2026-11-19: rail runs straight; arcs are a defect).
  /** The cells the straight line from cell a to cell b crosses, in order (null if they are not a chain of neighbours). */
  const rasterLine = (a: number, b: number, _maxSteps: number): number[] | null => {
    const key = a * mesh.cellCount + b;
    let line = memo.raster.get(key);
    if (line === undefined) memo.raster.set(key, (line = rasterLineOf(a, b)));
    return line;
  };
  const rasterLineOf = (a: number, b: number): number[] | null => {
    const [lonA, latA] = lonLatOf(a);
    const [lonB, latB] = lonLatOf(b);
    const km = haversineMeters(lonA, latA, lonB, latB, R) / 1000;
    const n = Math.max(8, Math.ceil((km / cellKm) * 24));
    const out = [a];
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const c = i === n ? b : findNearestCell(mesh, lonA + (lonB - lonA) * t, latA + (latB - latA) * t, out[out.length - 1]!);
      if (c === out[out.length - 1]) continue;
      if (halfEdgeOf(out[out.length - 1]!, c) < 0) return null;
      // Drop any grazing corner cell when the previous and next cells are already direct neighbors.
      if (out.length >= 2 && halfEdgeOf(out[out.length - 2]!, c) >= 0) out.pop();
      out.push(c);
    }
    return out[out.length - 1] === b ? out : null;
  };
  const stationCellsAll = { now: new Set<number>() };
  return { rasterLine, rulesHold, stationCellsAll, throughRunningOk };
}

export type PlanThroughRunning = ReturnType<typeof planThroughRunning>;
