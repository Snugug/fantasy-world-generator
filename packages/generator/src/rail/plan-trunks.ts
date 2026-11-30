import { MinHeap } from '../min-heap.js';
import { edgeKey } from './dry-land.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanCorridor } from './plan-corridor.js';
import type { PlanEconomy } from './plan-economy.js';
import type { PlanHours } from './plan-hours.js';
import type { PlanLegs } from './plan-legs.js';
import type { PlanRouteLine } from './plan-route-line.js';
import type { PlanThroughRunning } from './plan-through-running.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import type { RailLineKind } from './report.js';
import type { Settlement } from '@fantasy-maps/core';

export interface Candidate {
  a: Settlement;
  b: Settlement;
  land: number;
  path: number[] | null;
  /** Network generation the score was computed at. */
  gen: number;
  score: number;
  dead: boolean;
}
/** The trunks: lines between line ends, best worth first, until each land has its share. */
export function planTrunks(
  args: RailPlanArgs, reportPart: PlanReport, worldPart: PlanWorld, economyPart: PlanEconomy, callsPart: PlanCalls,
  corridorPart: PlanCorridor, legsPart: PlanLegs, routeLinePart: PlanRouteLine, hoursPart: PlanHours,
  throughRunningPart: PlanThroughRunning,
) {
  const { crowdingLines, waterPortIds } = args;
  const { cells, mesh, report } = reportPart;
  const {
    capitals, dist, find, halfEdgeOf, landComp, pairKeyOf, railGraph, settlementById, settlementCells, stationable, stations,
  } = worldPart;
  const { pathMeters } = economyPart;
  const { RULES, bulkIds, gapCorridor, hasPaved, isLineEnd, pavedOnLand } = callsPart;
  const { kmOnLand } = corridorPart;
  const { junctionsAllowed, lands, layPlanned } = legsPart;
  const { linePaths, routeLine } = routeLinePart;
  const { BRANCH_SHARE, RAIL_TARGET_SHARE, SPEED, STOP_HOURS, hoursSaved, legHoursOf, lineTo, takeLine } = hoursPart;
  const { rulesHold } = throughRunningPart;
  // ---- The candidates: lines between places a line may end at, each to its near neighbours.
  const targetKm = new Map<number, number>();
  for (const land of lands) targetKm.set(land, RAIL_TARGET_SHARE * (pavedOnLand.get(land) ?? 0));
  for (const land of lands) report.capKm[String(land)] = targetKm.get(land)!;
  const ends = stationable
    .filter((s) => isLineEnd(s) && lands.includes(landComp[s.cellId]!) && hasPaved(s.polityId, landComp[s.cellId]!))
    .sort((a, b) => a.id - b.id);
  const candidates: Candidate[] = [];
  for (let i = 0; i < ends.length; i++) {
    const a = ends[i]!;
    for (let j = i + 1; j < ends.length; j++) {
      const b = ends[j]!;
      if (landComp[a.cellId] !== landComp[b.cellId]) continue;
      const d = dist(a, b);
      if (d > RULES.maxLineKm * 1000) continue;
      // Near neighbours only: no other line end both nearer to a and nearer to b than they are to each other.
      if (ends.some((c) => c !== a && c !== b && landComp[c.cellId] === landComp[a.cellId] && Math.max(dist(a, c), dist(b, c)) < d)) continue;
      // A line that crowded a station on the drawn track in an earlier plan is not laid (see generateEngineeredRailRoutes).
      if (crowdingLines.has(`${Math.min(a.id, b.id)}:${Math.max(a.id, b.id)}`)) continue;
      candidates.push({ a, b, land: landComp[a.cellId]!, path: null, gen: -1, score: 0, dead: false });
    }
  }
  // Bordering polities: capitals of two of them on one landmass are joined first (research rec. 10:
  // cross-border links came within about a decade of the first trunks).
  const bordering = new Set<string>();
  for (let u = 0; u < mesh.cellCount; u++) {
    const pu = cells.polityId[u]!;
    if (pu <= 0) continue;
    const e = mesh.cellNeighborOffsets[u + 1]!;
    for (let he = mesh.cellNeighborOffsets[u]!; he < e; he++) {
      const pv = cells.polityId[mesh.cellNeighborIds[he]!]!;
      if (pv > 0 && pv !== pu) bordering.add(`${Math.min(pu, pv)}:${Math.max(pu, pv)}`);
    }
  }
  const borders = (p: number, q: number): boolean => bordering.has(`${Math.min(p, q)}:${Math.max(p, q)}`);
  for (const p of ends) {
    for (const q of ends) {
      if (p.id >= q.id || p.administrativeTier !== 'capital' || q.administrativeTier !== 'capital') continue;
      if (landComp[p.cellId] !== landComp[q.cellId] || !borders(p.polityId, q.polityId)) continue;
      if (candidates.some((c) => c.a === p && c.b === q)) continue;
      candidates.push({ a: p, b: q, land: landComp[p.cellId]!, path: null, gen: -1, score: 0, dead: false });
    }
  }
  const gen = { now: 0 };
  const estimate = (c: Candidate): number => {
    if (c.path) {
      const { stops, hours } = legHoursOf(c.path);
      return hoursSaved(stops, hours) / (pathMeters(c.path) / 1000);
    }
    const km = (1.15 * dist(c.a, c.b)) / 1000;
    return hoursSaved([c.a.id, c.b.id], [km / SPEED.rail + STOP_HOURS]) / km;
  };
  const route = (c: Candidate): number[] | null => {
    let res = routeLine([c.a, c.b], gapCorridor(c.a, c.b));
    if (!res.path) res = routeLine([c.a, c.b], null);
    if (!res.path) {
      report.skipped.push({ targetId: c.b.id, why: `line ${c.a.name}–${c.b.name}: ${res.why}`, score: c.score });
      return null;
    }
    let path = res.path;
    let why = rulesHold(path);
    const runsOnTrack = (p: ReadonlyArray<number>): boolean => p.some((cell, i) => i + 1 < p.length && railGraph.now.edges.has(edgeKey(cell, p[i + 1]!)));
    if (why && runsOnTrack(path)) {
      // A junction is a way a line may take, never the reason it is lost: where the line through a
      // junction breaks a rule of the network, it is routed again on track of its own.
      junctionsAllowed.now = false;
      let plain = routeLine([c.a, c.b], gapCorridor(c.a, c.b));
      if (!plain.path) plain = routeLine([c.a, c.b], null);
      junctionsAllowed.now = true;
      if (plain.path) {
        const whyPlain = rulesHold(plain.path);
        if (!whyPlain) (path = plain.path), (why = '');
      }
    }
    if (why) {
      report.skipped.push({ targetId: c.b.id, why: `line ${c.a.name}–${c.b.name}: ${why}`, score: c.score });
      return null;
    }
    return path;
  };
  const layLine = (path: number[], kind: RailLineKind, seat?: number): void => {
    const { stops, hours } = legHoursOf(path);
    layPlanned(path, kind);
    const originEnds = stops.length >= 2 ? pairKeyOf(stops[0]!, stops[stops.length - 1]!) : undefined;
    linePaths.push({ path, kind, trunk: kind === 'main', land: landComp[path[0]!]!, ...(seat !== undefined ? { seat } : {}), ...(originEnds ? { originEnds } : {}) });
    takeLine(stops, hours);
    gen.now++;
  };
  const stillFree = (path: ReadonlyArray<number>): boolean => {
    for (let k = 1; k < path.length; k++) {
      const u = path[k - 1]!;
      const v = path[k]!;
      // Track already laid that the path runs on (out to a junction, or in from one) is no obstacle;
      // whether the junction still holds is checked with the rest of the rules before it is laid.
      if (railGraph.now.edges.has(edgeKey(u, v))) {
        // Where the path leaves (or joins) that track, the junction cell must still be a plain one.
        const leaves = k + 1 < path.length && !railGraph.now.edges.has(edgeKey(v, path[k + 1]!)) && !settlementCells.has(v);
        const joins = k >= 2 && !railGraph.now.edges.has(edgeKey(path[k - 2]!, u)) && !settlementCells.has(u);
        if ((leaves && railGraph.now.nodeNeighbors.get(v)!.size !== 2) || (joins && railGraph.now.nodeNeighbors.get(u)!.size !== 2)) return false;
        continue;
      }
      const he = halfEdgeOf(u, v);
      if (he < 0 || railGraph.now.wouldCrossExisting(he, u, v)) return false;
      const onTrackNext = k < path.length - 1 && railGraph.now.edges.has(edgeKey(v, path[k + 1]!));
      if (k < path.length - 1 && railGraph.now.nodes.has(v) && !settlementCells.has(v) && !onTrackNext) return false;
    }
    return true;
  };
  /** The best candidate still unlaid that `want` accepts, routed and within the rules, laid. */
  const layBestWhere = (want: (c: Candidate) => boolean, kind: RailLineKind = 'main', seat?: number): boolean => {
    const list = candidates
      .map((c, i) => ({ c, i }))
      .filter(({ c }) => !c.dead && (kind === 'link' || !crowdingLines.has(pairKeyOf(c.a.id, c.b.id))) && want(c))
      .map(({ c, i }) => ({ c, i, s: estimate(c) }))
      .sort((p, q) => q.s - p.s || p.i - q.i);
    for (const { c } of list) {
      if (c.path && !stillFree(c.path)) c.path = null;
      const path = c.path ?? route(c);
      if (!path) {
        c.dead = true;
        continue;
      }
      if (rulesHold(path)) {
        c.path = null;
        continue;
      }
      layLine(path, kind, seat);
      c.dead = true;
      return true;
    }
    return false;
  };
  // ---- First the capitals: lines between the pieces holding the capitals of bordering polities,
  // best by hours saved per kilometre, until each such pair is on one network.
  for (let round = 0; round < 200; round++) {
    const apart: Array<[number, number]> = [];
    for (const p of ends) {
      for (const q of ends) {
        if (p.id >= q.id || p.administrativeTier !== 'capital' || q.administrativeTier !== 'capital') continue;
        if (landComp[p.cellId] !== landComp[q.cellId] || !borders(p.polityId, q.polityId) || find(p.id) === find(q.id)) continue;
        apart.push([find(p.id), find(q.id)]);
      }
    }
    if (apart.length === 0) break;
    const joins = (c: Candidate): boolean => {
      const x = find(c.a.id);
      const y = find(c.b.id);
      return apart.some(([P, Q]) => (x === P && y === Q) || (x === Q && y === P));
    };
    // A line joining two such pieces; else, for the nearest pair, a line across from the stations
    // of one nearest the other, searched over the whole landmass.
    // A line joining bordering capitals is a link: laid whatever the trade (research rec. 10).
    if (layBestWhere(joins, 'link')) continue;
    let crossed = false;
    for (const [P, Q] of apart) {
      const pieceOf = (root: number): Settlement[] => {
        const on = ends.filter((s) => find(s.id) === root);
        return on.length > 0 ? on : [settlementById.get(root)!];
      };
      const pp = pieceOf(P);
      const qq = pieceOf(Q);
      const starts = pp
        .slice()
        .sort((x, y) => Math.min(...qq.map((b) => dist(x, b))) - Math.min(...qq.map((b) => dist(y, b))) || x.id - y.id)
        .slice(0, RULES.joinTries);
      for (const a of starts) {
        const r = lineTo(a, qq, 2000, new Set(), true);
        if (!r.path) continue;
        const path = r.path;
        const why = rulesHold(path);
        if (why) {
          report.skipped.push({ targetId: a.id, why: `join from ${a.name}: ${why}`, score: 0 });
          continue;
        }
        layLine(path, 'link');
        crossed = true;
        break;
      }
      if (crossed) break;
      report.skipped.push({ targetId: P, why: `join ${settlementById.get(P)!.name}~${settlementById.get(Q)!.name}: no line within the rules`, score: 0 });
    }
    if (!crossed) break;
  }
  // ---- Lines by hours saved per kilometre, lazily re-scored, until each landmass has its rail:
  // half its paved road, or its capital lines and half again as branches, whichever is more. Where
  // that is more than half the paved road, more road is paved (owner ruling 2026-11-19).
  for (const land of lands) targetKm.set(land, Math.max(targetKm.get(land)!, (1 + BRANCH_SHARE) * (kmOnLand.get(land) ?? 0)));
  const pq = new MinHeap();
  candidates.forEach((c, i) => {
    c.score = estimate(c);
    c.gen = gen.now;
    if (c.score > 0) pq.push(i, -c.score);
  });
  /** Whether a candidate joins the network (a piece with a capital), or is a bulk exporter's own short line to the water. */
  const joinsNetwork = (c: Candidate): boolean => {
    const capRoots = new Set(capitals.filter((x) => stations.has(x.id)).map((x) => find(x.id)));
    if (capRoots.has(find(c.a.id)) || capRoots.has(find(c.b.id))) return true;
    // A lone bulk-to-port line stands as a single two-end line without a capital, never a branching tree.
    if (stations.has(c.a.id) || stations.has(c.b.id)) return false;
    const bulkToPort = (x: Settlement, y: Settlement): boolean => bulkIds.has(x.id) && waterPortIds.has(y.id);
    return (bulkToPort(c.a, c.b) || bulkToPort(c.b, c.a)) && dist(c.a, c.b) <= RULES.maxLoneBulkKm * 1000;
  };
  return { borders, candidates, estimate, gen, joinsNetwork, layBestWhere, layLine, pq, route, stillFree, targetKm };
}

export type PlanTrunks = ReturnType<typeof planTrunks>;
