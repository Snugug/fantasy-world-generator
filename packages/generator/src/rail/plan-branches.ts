import type { RailPlanArgs } from './plan-args.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanCorridor } from './plan-corridor.js';
import type { PlanCrowding } from './plan-crowding.js';
import type { PlanEconomy } from './plan-economy.js';
import type { PlanHours } from './plan-hours.js';
import type { PlanLegs } from './plan-legs.js';
import type { PlanPaths } from './plan-paths.js';
import type { PlanRouteLine } from './plan-route-line.js';
import type { PlanThroughRunning } from './plan-through-running.js';
import type { PlanTrunks } from './plan-trunks.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import type { Settlement } from '@fantasy-maps/core';

/** The branches: places joined to the network they are nearest, capitals and seats first. */
export function planBranches(
  args: RailPlanArgs, reportPart: PlanReport, worldPart: PlanWorld, pathsPart: PlanPaths, economyPart: PlanEconomy, callsPart: PlanCalls,
  corridorPart: PlanCorridor, legsPart: PlanLegs, routeLinePart: PlanRouteLine, hoursPart: PlanHours, crowdingPart: PlanCrowding,
  throughRunningPart: PlanThroughRunning, trunksPart: PlanTrunks,
) {
  const { crowdingLines, lateBanned, noHomeSeats, seatsFirst, waterPortIds } = args;
  const { report } = reportPart;
  const { capitals, dist, find, landComp, pairKeyOf, settlementByCell, settlementById, stationable, stations } = worldPart;
  const { joinedStations } = pathsPart;
  const { pathMeters, railLinks } = economyPart;
  const { RULES, bulkIds, gapCorridor, hasPaved } = callsPart;
  const { farApart, kmOnLand, neighboursWhy, onLandStations, runningOn, stopsShort } = corridorPart;
  const { lands } = legsPart;
  const { routeLine, stopsOn } = routeLinePart;
  const { lineTo } = hoursPart;
  const { ringsAreNoJourney } = crowdingPart;
  const { rulesHold } = throughRunningPart;
  const { candidates, estimate, gen, joinsNetwork, layBestWhere, layLine, pq, route, stillFree, targetKm } = trunksPart;
  let waiting: number[] = [];
  for (let guard = 0; guard < 100_000 && pq.size > 0; guard++) {
    const { id: ci } = pq.pop()!;
    const c = candidates[ci]!;
    if (c.dead) continue;
    if ((kmOnLand.get(c.land) ?? 0) >= targetKm.get(c.land)!) continue;
    if (!joinsNetwork(c)) {
      waiting.push(ci);
      continue;
    }
    if (c.path && !stillFree(c.path)) c.path = null;
    if (c.gen !== gen.now || !c.path) {
      if (!c.path) {
        c.path = route(c);
        if (!c.path) {
          c.dead = true;
          continue;
        }
      }
      c.score = estimate(c);
      c.gen = gen.now;
      if (c.score > 0) pq.push(ci, -c.score);
      continue;
    }
    // Fresh and routed against the network as it stands: the rules are checked again and it is laid.
    const why = rulesHold(c.path);
    if (why) {
      c.path = null;
      c.gen = -1;
      pq.push(ci, -c.score);
      continue;
    }
    // A lone bulk line (touching no capital piece) must stay a single line within maxLoneBulkKm,
    // never joining another lone bulk line into a disconnected multi-branch piece.
    const capRootsNow = new Set(capitals.filter((x) => stations.has(x.id)).map((x) => find(x.id)));
    const touchesCap = stopsOn(c.path).some((s) => capRootsNow.has(find(s.id)));
    if (!touchesCap && (stopsOn(c.path).some((s) => stations.has(s.id)) || pathMeters(c.path) > RULES.maxLoneBulkKm * 1000)) {
      c.dead = true;
      continue;
    }
    layLine(c.path, bulkIds.has(c.a.id) || bulkIds.has(c.b.id) ? 'bulk' : 'main');
    c.dead = true;
    // Lines held back for not touching the network may touch it now.
    for (const w2 of waiting) pq.push(w2, -candidates[w2]!.score);
    waiting = [];
  }
  // ---- Capitals that still lack rail, and bordering capitals still apart.
  for (const cap of capitals.slice().sort((a, b) => b.population - a.population || a.id - b.id)) {
    const land = landComp[cap.cellId]!;
    if (!hasPaved(cap.polityId, land) || stations.has(cap.id)) continue;
    if (layBestWhere((c) => c.a === cap || c.b === cap)) continue;
    // No candidate of its own: a line from the capital to the nearest stations on its landmass.
    const r = lineTo(cap, onLandStations(land), 2000, new Set(), true);
    if (r.path) {
      const path = r.path;
      if (!rulesHold(path)) layLine(path, 'main');
      else report.skipped.push({ targetId: cap.id, why: `capital ${cap.name}: ${neighboursWhy.now}`, score: 0 });
    } else report.skipped.push({ targetId: cap.id, why: `capital ${cap.name}: ${r.why}`, score: 0 });
  }
  // ---- The other major places (RULES.majorPopulation: provincial seats and port towns at least
  // that large are places trunks join) that still lack rail, largest first, the same way.
  const majorPlaces = stationable
    .filter((s) => s.administrativeTier !== 'capital' && s.population >= RULES.majorPopulation && (s.administrativeTier === 'provincial' || waterPortIds.has(s.id)))
    .filter((s) => lands.includes(landComp[s.cellId]!))
    .sort((a, b) => b.population - a.population || a.id - b.id);
  // Then once more for those still without rail, with runs round a ring back to a station left out
  // of the detour limits (they had barred Perrak), held as home lines are (see rulesHold), and with
  // the seats a smaller place of theirs has been put before.
  /**
   * Provincial seats without rail while a place of theirs under 5,000 on their landmass ends a line
   * (a seat comes first: rail economics, largest first), for the second pass.
   */
  const seatsPassedOver = (): Settlement[] =>
    stationable
      .filter((x) => x.administrativeTier === 'provincial' && !stations.has(x.id) && !majorPlaces.includes(x) && lands.includes(landComp[x.cellId]!))
      .filter((x) =>
        seatsFirst.has(x.id) ||
        [...stations].some((id) => {
          const t = settlementById.get(id)!;
          return t.polityId === x.polityId && landComp[t.cellId] === landComp[x.cellId] && t.population < 5_000 && joinedStations(id).length === 1;
        }),
      )
      .sort((a, b) => b.population - a.population || a.id - b.id);
  for (const ringsOk of [false, true]) {
    ringsAreNoJourney.now = ringsOk;
    for (const m of ringsOk ? [...majorPlaces, ...seatsPassedOver()] : majorPlaces) {
      const land = landComp[m.cellId]!;
      if (!hasPaved(m.polityId, land) || stations.has(m.id) || (ringsOk && noHomeSeats.has(m.id))) continue;
      const banned = (x: Settlement): boolean =>
        (ringsOk && lateBanned.has(`${m.id}>${x.id}`)) || (!ringsOk && crowdingLines.has(pairKeyOf(m.id, x.id)));
      if (layBestWhere((c) => (c.a === m || c.b === m) && joinsNetwork(c) && !banned(c.a === m ? c.b : c.a), ringsOk ? 'late' : 'main', ringsOk ? m.id : undefined)) continue;
      // Else a line to the nearest station that takes one within the rules, nearest first.
      let why = 'no station on its landmass';
      // A seat a smaller place of its own was put before tries first to take that place's line on to
      // it (the small place then lies on the line, not at its end), then the nearest stations.
      const smallEnds = ringsOk
        ? onLandStations(land)
            .filter((x) => x.polityId === m.polityId && x.population < 5_000 && joinedStations(x.id).length === 1 && dist(m, x) <= RULES.maxLineKm * 1000)
            .sort((x, y) => dist(m, x) - dist(m, y) || x.id - y.id)
        : [];
      const nearest = onLandStations(land)
        .slice()
        .sort((x, y) => dist(m, x) - dist(m, y) || x.id - y.id)
        .filter((x) => !smallEnds.includes(x))
        .slice(0, RULES.joinTries);
      for (const st of [...smallEnds, ...nearest].filter((x) => !banned(x))) {
        let r = routeLine([m, st], gapCorridor(m, st));
        if (!r.path) r = routeLine([m, st], null);
        if (!r.path) {
          why = r.why;
          report.skipped.push({ targetId: m.id, why: `major place ${m.name} to ${st.name}: ${why}`, score: 0 });
          continue;
        }
        let path = r.path;
        why = rulesHold(path);
        // A line that would stop short, pointed at a station beyond its end, runs on to that station
        // instead of being dropped; one that passes a station too far round by rail calls at it, where
        // it fits best (owner, 2026-11-22: the Term line runs on along the coast through Suzdal and Puts
        // to Kurosladogda, and could go on to Ugano).
        let stops: Settlement[] = [m, st];
        for (let more = 0; why && (stopsShort.now || farApart.now) && more < 3; more++) {
          if (stopsShort.now) {
            const { at, to } = stopsShort.now as { at: number; to: Settlement };
            if (stops.some((x) => x.id === to.id)) break;
            if (stops[0]!.id === at) stops = [to, ...stops];
            else if (stops[stops.length - 1]!.id === at) stops = [...stops, to];
            else break;
          } else {
            const [p, q] = farApart.now as unknown as [number, number];
            if (p === q) break;
            const onLine = new Set(path.map((c) => settlementByCell.get(c)?.id));
            const add = onLine.has(p) && !onLine.has(q) ? q : onLine.has(q) && !onLine.has(p) ? p : -1;
            if (add < 0 || stops.some((x) => x.id === add)) break;
            const t = settlementById.get(add)!;
            let bestAt = -1;
            let bestLen = Infinity;
            for (let k = 0; k <= stops.length; k++) {
              const tryStops = [...stops.slice(0, k), t, ...stops.slice(k)];
              let len = 0;
              for (let i = 0; i + 1 < tryStops.length; i++) len += dist(tryStops[i]!, tryStops[i + 1]!);
              if (len < bestLen) [bestLen, bestAt] = [len, k];
            }
            stops = [...stops.slice(0, bestAt), t, ...stops.slice(bestAt)];
          }
          // An end already joined by track to the stop beside it is reached over that track: the line
          // ends at that stop rather than lay the same way twice.
          const linked = railLinks();
          const joined = (a: Settlement, b: Settlement): boolean => (linked.get(a.id) ?? []).some(([o]) => o === b.id);
          while (stops.length > 2 && joined(stops[stops.length - 1]!, stops[stops.length - 2]!)) stops = stops.slice(0, -1);
          while (stops.length > 2 && joined(stops[0]!, stops[1]!)) stops = stops.slice(1);
          const r2 = routeLine(stops, null);
          if (!r2.path) break;
          path = r2.path;
          runningOn.now = true;
          why = rulesHold(path);
          runningOn.now = false;
        }
        const endStops = stopsOn(path);
        const endPair = endStops.length >= 2 ? pairKeyOf(endStops[0]!.id, endStops[endStops.length - 1]!.id) : '';
        if (!why && (ringsOk || !crowdingLines.has(endPair))) {
          layLine(path, ringsOk ? 'late' : 'main', ringsOk ? m.id : undefined);
          break;
        }
        report.skipped.push({ targetId: m.id, why: `major place ${m.name} to ${st.name}: ${why}`, score: 0 });
      }
    }
  }
  ringsAreNoJourney.now = false;
  return { majorPlaces };
}

export type PlanBranches = ReturnType<typeof planBranches>;
