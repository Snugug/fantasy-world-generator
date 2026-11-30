import type { RailPlanArgs } from './plan-args.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanCorridor } from './plan-corridor.js';
import type { PlanCrowding } from './plan-crowding.js';
import type { PlanEconomy } from './plan-economy.js';
import type { PlanHours } from './plan-hours.js';
import type { PlanLegs } from './plan-legs.js';
import type { PlanRouteLine } from './plan-route-line.js';
import type { PlanThroughRunning } from './plan-through-running.js';
import type { PlanTrunks } from './plan-trunks.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import type { Settlement } from '@fantasy-maps/core';

/** Seats still without rail joined in a second pass, and capitals joined to their neighbours. */
export function planSeats(
  args: RailPlanArgs, reportPart: PlanReport, worldPart: PlanWorld, economyPart: PlanEconomy, callsPart: PlanCalls,
  corridorPart: PlanCorridor, legsPart: PlanLegs, routeLinePart: PlanRouteLine, hoursPart: PlanHours, crowdingPart: PlanCrowding,
  throughRunningPart: PlanThroughRunning, trunksPart: PlanTrunks,
) {
  const { crowdingLines, lateBanned } = args;
  const { report } = reportPart;
  const { capitals, dist, find, landComp, pairKeyOf, railGraph, settlementByCell, settlementById, splitAtStations, stations } = worldPart;
  const { pathMeters } = economyPart;
  const { RULES, gapCorridor, isCallingPlace, isLineEnd, placesPassed, settlementsOnLand } = callsPart;
  const { onLandStations } = corridorPart;
  const { dirOf, dot, headOnLeft, villagesPassedAsLastResort, villagesToPass } = legsPart;
  const { routeLine, stopsOn } = routeLinePart;
  const { lineTo } = hoursPart;
  const { ringsAreNoJourney } = crowdingPart;
  const { rulesHold } = throughRunningPart;
  const { borders, candidates, estimate, layBestWhere, layLine, route } = trunksPart;
  for (let round = 0; round < 40; round++) {
    let joined = false;
    for (const p of capitals) {
      for (const q of capitals) {
        if (p.id >= q.id || landComp[p.cellId] !== landComp[q.cellId] || !borders(p.polityId, q.polityId)) continue;
        if (!stations.has(p.id) || !stations.has(q.id) || find(p.id) === find(q.id)) continue;
        const P = find(p.id);
        const Q = find(q.id);
        if (layBestWhere((c) => (find(c.a.id) === P && find(c.b.id) === Q) || (find(c.a.id) === Q && find(c.b.id) === P), 'link')) {
          joined = true;
          continue;
        }
        // A line across from the nearest stations of one piece to the other.
        const land = landComp[p.cellId]!;
        const pieceQ = onLandStations(land).filter((s) => find(s.id) === Q);
        const starts = onLandStations(land)
          .filter((s) => find(s.id) === P)
          .sort((x, y) => Math.min(...pieceQ.map((b) => dist(x, b))) - Math.min(...pieceQ.map((b) => dist(y, b))) || x.id - y.id)
          .slice(0, RULES.joinTries);
        for (const a of starts) {
          const r = lineTo(a, pieceQ, 2000, new Set(), true);
          if (!r.path) continue;
          const path = r.path;
          if (rulesHold(path)) continue;
          layLine(path, 'link');
          joined = true;
          break;
        }
        // A second try held as a seat's late line is (bordering capitals are joined: research rec. 10),
        // checked on the drawn network after (a join that breaks a rule there is barred).
        if (!joined && find(p.id) !== find(q.id)) {
          ringsAreNoJourney.now = true;
          for (const a of starts) {
            if (lateBanned.has(`${p.id}>${a.id}`)) continue;
            const r = lineTo(a, pieceQ, 2000, new Set(), true);
            if (!r.path || rulesHold(r.path)) continue;
            layLine(r.path, 'link', p.id);
            (report.relaxedJoins ??= []).push({ seatId: p.id, stationIds: stopsOn(r.path).map((x) => x.id) });
            joined = true;
            break;
          }
          ringsAreNoJourney.now = false;
        }
        // Last, where neither try joined them: the same lines, each allowed to pass a village it
        // cannot call at without calling there (owner, 2026-11-27, Magderfurg: a village beside the
        // only way through does not keep two networks apart). A line that could call at a village
        // only by winding round to come in from its far side passes that village too: no railway
        // swung round in open country just to enter a town from the far side, and no train reverses
        // mid-line (owner, 2026-11-27, Erburt). Laid only within every other rule, passing no seat or
        // town and no village that has a station.
        if (!joined && find(p.id) !== find(q.id)) {
          villagesPassedAsLastResort.now = true;
          // Held as the second try's join is: as a seat's late line, checked on the drawn network after.
          ringsAreNoJourney.now = true;
          const passedOf = (path: ReadonlyArray<number>): Settlement[] => placesPassed(path).map((n) => n.s);
          const windingVillages = (path: ReadonlyArray<number>): Settlement[] => {
            const out: Settlement[] = [];
            const lineEnds = new Set([path[0]!, path[path.length - 1]!]);
            for (const seg of splitAtStations(path)) {
              const a = settlementByCell.get(seg[0]!)!;
              const b = settlementByCell.get(seg[seg.length - 1]!)!;
              if (pathMeters(seg) <= 1.33 * dist(a, b)) continue;
              for (const x of [a, b]) if (!lineEnds.has(x.cellId) && !stations.has(x.id) && !isCallingPlace(x) && !out.includes(x)) out.push(x);
            }
            return out;
          };
          const tries: Array<() => number[] | null> = [
            ...candidates
              .filter((c) => (find(c.a.id) === P && find(c.b.id) === Q) || (find(c.a.id) === Q && find(c.b.id) === P))
              .sort((x, y) => estimate(y) - estimate(x))
              .map((c) => () => route(c)),
            ...starts.map((a) => () => lineTo(a, pieceQ, 2000, new Set(), true).path),
          ];
          for (const attempt of tries) {
            villagesToPass.clear();
            let path = attempt();
            // A stretch that winds into a village: tried again passing that village.
            for (let more = 0; path && more < RULES.lastResortPassTries; more++) {
              const wind = windingVillages(path).filter((x) => !villagesToPass.has(x.id));
              if (wind.length === 0) break;
              for (const x of wind) villagesToPass.add(x.id);
              path = attempt();
            }
            const tag = `join ${p.name}–${q.name} as a last resort${villagesToPass.size ? ` passing ${[...villagesToPass].map((id) => settlementById.get(id)!.name).join(', ')}` : ''}`;
            if (!path) {
              report.skipped.push({ targetId: p.id, why: `${tag}: no line`, score: 0 });
              continue;
            }
            const broken = rulesHold(path);
            if (broken) {
              report.skipped.push({ targetId: p.id, why: `${tag}: ${broken}`, score: 0 });
              continue;
            }
            const passed = passedOf(path);
            // Villages passed, and nothing else: no seat or town, and no village with a station.
            if (passed.length === 0 || passed.length > RULES.lastResortPassTries || passed.some((x) => isCallingPlace(x) || stations.has(x.id))) {
              report.skipped.push({ targetId: p.id, why: `${tag}: passes ${passed.map((x) => x.name).join(', ') || 'nothing'}`, score: 0 });
              continue;
            }
            // No stretch of it winds (the limit routeLine straightens to).
            const winds = splitAtStations(path).some((seg) => pathMeters(seg) > 1.33 * dist(settlementByCell.get(seg[0]!)!, settlementByCell.get(seg[seg.length - 1]!)!));
            if (winds) {
              report.skipped.push({ targetId: p.id, why: `join ${p.name}–${q.name} passing ${passed.map((x) => x.name).join(', ')}: a stretch winds`, score: 0 });
              continue;
            }
            layLine(path, 'link', p.id);
            (report.relaxedJoins ??= []).push({ seatId: p.id, stationIds: stopsOn(path).map((x) => x.id) });
            (report.villagesPassed ??= []).push({ capitalIds: [p.id, q.id], villageIds: passed.map((x) => x.id), stationIds: stopsOn(path).map((x) => x.id) });
            joined = true;
            break;
          }
          villagesToPass.clear();
          villagesPassedAsLastResort.now = false;
          ringsAreNoJourney.now = false;
        }
        if (!joined) report.skipped.push({ targetId: p.id, why: `join ${p.name}–${q.name}: no line within the rules`, score: 0 });
      }
    }
    if (!joined) break;
  }
  // Capitals at the end of a line run on through: a line carrying straight on from the capital to
  // a place beyond it, or, where none runs straight on, a head-on terminus (one capital in six).
  for (const c of capitals) {
    const land = landComp[c.cellId]!;
    const nbs = railGraph.now.nodeNeighbors.get(c.cellId);
    if (!nbs || nbs.size !== 1) continue;
    const back = dirOf(c.cellId, [...nbs][0]!);
    const goals = new Map<number, number>();
    for (const t of settlementsOnLand.get(land) ?? []) {
      if (t.id === c.id || !(isLineEnd(t) || stations.has(t.id))) continue;
      if (crowdingLines.has(pairKeyOf(c.id, t.id))) continue;
      const d = dist(c, t);
      if (d < 40_000 || d > 300_000 || dot(dirOf(c.cellId, t.cellId), back) > -0.2) continue;
      goals.set(t.cellId, d * 0.3);
    }
    let laid = false;
    if (goals.size > 0) {
      const byNear = [...goals.keys()].map((x) => settlementByCell.get(x)!).sort((x, y) => dist(x, c) - dist(y, c) || x.id - y.id);
      const r = routeLine([c, byNear[0]!], gapCorridor(c, byNear[byNear.length - 1]!), { endGoals: goals });
      if (r.path) {
        const path = r.path;
        const endStops = stopsOn(path);
        const endPair = endStops.length >= 2 ? pairKeyOf(endStops[0]!.id, endStops[endStops.length - 1]!.id) : '';
        if (!rulesHold(path) && !crowdingLines.has(endPair)) {
          layLine(path, 'main');
          laid = true;
        }
      }
    }
    if (laid || headOnLeft.now <= 0) continue;
    railGraph.now.headOn.add(c.cellId);
    const wide = new Map<number, number>();
    for (const t of settlementsOnLand.get(land) ?? []) {
      if (t.id === c.id || !(isLineEnd(t) || stations.has(t.id))) continue;
      if (crowdingLines.has(pairKeyOf(c.id, t.id))) continue;
      const d = dist(c, t);
      if (d < 40_000 || d > 300_000 || dot(dirOf(c.cellId, t.cellId), back) > 0.5) continue;
      wide.set(t.cellId, d * 0.3);
    }
    const near2 = [...wide.keys()].map((x) => settlementByCell.get(x)!).sort((x, y) => dist(x, c) - dist(y, c) || x.id - y.id);
    const r = near2.length ? routeLine([c, near2[0]!], gapCorridor(c, near2[near2.length - 1]!), { endGoals: wide }) : null;
    const path = r?.path ?? null;
    const wideStops = path ? stopsOn(path) : [];
    const widePair = wideStops.length >= 2 ? pairKeyOf(wideStops[0]!.id, wideStops[wideStops.length - 1]!.id) : '';
    if (path && !rulesHold(path) && !crowdingLines.has(widePair)) {
      layLine(path, 'main');
      headOnLeft.now--;
    } else railGraph.now.headOn.delete(c.cellId);
  }
}

export type PlanSeats = ReturnType<typeof planSeats>;
