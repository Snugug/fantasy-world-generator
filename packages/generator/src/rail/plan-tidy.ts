import { detCos } from '../det-math.js';
import { THROUGH_RUNNING_MAX_TURN_DEG } from '../rail-services.js';
import { unitVec } from './dry-land.js';
import { PlanarRailGraphState } from './graph.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanBranches } from './plan-branches.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanEconomy } from './plan-economy.js';
import type { PlanGaps } from './plan-gaps.js';
import type { PlanLegs } from './plan-legs.js';
import type { PlanRelay } from './plan-relay.js';
import type { PlanRouteLine } from './plan-route-line.js';
import type { PlanThroughRunning } from './plan-through-running.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import { BRANCH_REATTACH_SHARE, COS_LINE_CARRY_ON, DEG_TO_RAD, SEAT_CALL_SHARE } from './rules.js';
import type { Settlement } from '@fantasy-maps/core';

/** Dead-end branches moved to a better station, and stretches no line needs taken up. */
export function planTidy(
  args: RailPlanArgs, reportPart: PlanReport, worldPart: PlanWorld, economyPart: PlanEconomy, callsPart: PlanCalls, legsPart: PlanLegs,
  routeLinePart: PlanRouteLine, throughRunningPart: PlanThroughRunning, branchesPart: PlanBranches, gapsPart: PlanGaps,
  relayPart: PlanRelay,
) {
  const { crowdingLines, existingPinnedRailRoutes, lateBanned, noHomeSeats, seatsFirst, state } = args;
  const { report } = reportPart;
  const {
    capitalCells, dist, landComp, nodeNx, nodeNy, pairKeyOf, railGraph, ringCache, settlementByCell, settlementCells, stationable,
    stations,
  } = worldPart;
  const { pathMeters } = economyPart;
  const { RULES, gapCorridor, isLineEnd } = callsPart;
  const { dirOf, dot, lands } = legsPart;
  const { crossingTangent, linePaths, routeLine, stopsOn } = routeLinePart;
  const { stationCellsAll } = throughRunningPart;
  const { majorPlaces } = branchesPart;
  const { roundabout } = gapsPart;
  const { reattached } = relayPart;
  // ---- Branches that jog: a dead-end stretch hung off a station with two tracks, at an angle that
  // carries straight on from neither, makes the line jog through that station. Such a branch is
  // laid again from its dead end to a station near it where it does carry straight on, within
  // BRANCH_REATTACH_SHARE times its length, and taken off the station it jogged through (owner,
  // 2026-11-23: Grov joins Ugano, not Kremenezhere; Kremenezhere joins Ugano, not Izbov). Every
  // station keeps its rail: a branch moves only where its new way is found.
  {
    /** Station cells joined by one stretch, from the lines and the pinned routes as they stand. */
    const stretchesNow = (): Map<number, Set<number>> => {
      const nb = new Map<number, Set<number>>();
      const add = (p: ReadonlyArray<number>): void => {
        const st = p.filter((c) => settlementCells.has(c));
        for (let k = 1; k < st.length; k++) {
          if (st[k] === st[k - 1]) continue;
          (nb.get(st[k - 1]!) ?? nb.set(st[k - 1]!, new Set()).get(st[k - 1]!)!).add(st[k]!);
          (nb.get(st[k]!) ?? nb.set(st[k]!, new Set()).get(st[k]!)!).add(st[k - 1]!);
        }
      };
      for (const r of existingPinnedRailRoutes) add(Array.from(r.cellPath));
      for (const l of linePaths) add(l.path);
      return nb;
    };
    const bearing = (from: number, to: number): [number, number] => {
      const a = settlementByCell.get(from)!;
      const b = settlementByCell.get(to)!;
      return unitVec((b.lon - a.lon) * detCos(a.lat * DEG_TO_RAD), b.lat - a.lat);
    };
    /** Whether a track from `at` towards `to` carries straight on from one of `others` there. */
    const carriesOn = (at: number, to: number, others: Iterable<number>): boolean => {
      for (const o of others) if (o !== to && -dot(bearing(at, o), bearing(at, to)) >= COS_LINE_CARRY_ON) return true;
      return false;
    };
    const tried = new Set<number>();
    for (let round = 0; round < 64; round++) {
      const nb = stretchesNow();
      let moved = false;
      const ends = [...nb.keys()].filter((t) => nb.get(t)!.size === 1).sort((a, b) => a - b);
      for (const T of ends) {
        const J = [...nb.get(T)!][0]!;
        const atJ = nb.get(J)!;
        if (atJ.size !== 2 || carriesOn(J, T, atJ)) continue;
        // Detaching T from a degree-2 station J turns J into a line end: only where J may end a line.
        if (!isLineEnd(settlementByCell.get(J)!)) continue;
        // Each dead end is moved at most once (it never swings back).
        if (tried.has(T)) continue;
        tried.add(T);
        // The line the branch ends: T is the first or last cell of its path, and the stretch to J
        // its end. Branches on pinned routes stay.
        // Only a branch one line runs on (a line sharing its track would keep it).
        if (linePaths.filter((l) => l.path.includes(T)).length !== 1) continue;
        const li = linePaths.findIndex((l) => l.path[0] === T || l.path[l.path.length - 1] === T);
        if (li < 0) continue;
        const line = linePaths[li]!;
        const fwd = line.path[line.path.length - 1] === T;
        const p0 = fwd ? line.path.slice() : line.path.slice().reverse();
        const jAt = p0.lastIndexOf(J);
        if (jAt < 0 || p0.slice(jAt + 1, -1).some((c) => settlementCells.has(c))) continue;
        const rest = p0.slice(0, jAt + 1);
        const oldMeters = pathMeters(p0.slice(jAt));
        // The network without the branch, to route the new one against.
        const g = new PlanarRailGraphState(state, nodeNx, nodeNy, capitalCells, ringCache);
        for (const r of existingPinnedRailRoutes) g.addPath(Array.from(r.cellPath));
        const others = linePaths.filter((_, k) => k !== li).map((l) => l.path);
        if (rest.length > 1) others.push(rest);
        for (const p of others) {
          g.addPath(p);
          for (const c of p) if (settlementCells.has(c)) g.markStation(c);
        }
        for (const [cell, axis] of railGraph.now.stationAxis) if (cell !== J && cell !== T) g.stationAxis.set(cell, axis);
        for (const [cell, t] of railGraph.now.pinnedTangent) g.pinnedTangent.set(cell, t);
        for (const cell of railGraph.now.headOn) g.headOn.add(cell);
        g.startCos = railGraph.now.startCos;
        const tS = settlementByCell.get(T)!;
        const land = landComp[T]!;
        const near = [...nb.keys()]
          .filter((x) => x !== T && x !== J && landComp[x] === land && carriesOn(x, T, nb.get(x)!))
          // Not to a station a seat's second-pass line or barred main/bulk line was barred from.
          .filter((x) => !lateBanned.has(`${tS.id}>${settlementByCell.get(x)!.id}`) && !lateBanned.has(`${settlementByCell.get(x)!.id}>${tS.id}`) && !crowdingLines.has(pairKeyOf(tS.id, settlementByCell.get(x)!.id)))
          .map((x) => settlementByCell.get(x)!)
          .filter((x) => dist(tS, x) <= BRANCH_REATTACH_SHARE * oldMeters)
          .sort((x, y) => dist(tS, x) - dist(tS, y) || x.id - y.id)
          .slice(0, RULES.joinTries);
        const held = railGraph.now;
        railGraph.now = g;
        let found: number[] | null = null;
        for (const x of near) {
          // It keeps clear of every other station: a branch of its own, not a line through them.
          const clear = [...nb.keys()].filter((c) => c !== T && c !== x.cellId).map((c) => settlementByCell.get(c)!.id);
          let r = routeLine([tS, x], gapCorridor(tS, x), { clear });
          if (!r.path) r = routeLine([tS, x], null, { clear });
          const p = r.path;
          if (!p || pathMeters(p) > BRANCH_REATTACH_SHARE * oldMeters) continue;
          // A branch of its own: it calls nowhere on the way, and leaves X carrying straight on.
          if (p.slice(1, -1).some((c) => settlementCells.has(c))) continue;
          const X = p[p.length - 1]!;
          const out = dirOf(X, p[p.length - 2]!);
          let straight = false;
          for (const o of g.nodeNeighbors.get(X) ?? []) if (-dot(dirOf(X, o), out) >= COS_LINE_CARRY_ON) straight = true;
          if (!straight) continue;
          // Nothing near the branch's two ends or X left far round by rail that was not before.
          const othersNow = linePaths.filter((_, k) => k !== li).map((l) => l.path);
          const before = roundabout([...othersNow, p0, ...existingPinnedRailRoutes.map((r) => Array.from(r.cellPath))], [T, J, X]);
          const after = roundabout([...othersNow, ...(rest.length > 1 ? [rest] : []), p, ...existingPinnedRailRoutes.map((r) => Array.from(r.cellPath))], [T, J, X]);
          if ([...after].some((k) => !before.has(k))) continue;
          found = fwd ? p.slice().reverse() : p;
          break;
        }
        railGraph.now = held;
        if (!found) continue;
        // Moved: the line keeps its way to J, and the branch is a line of its own.
        if (rest.length > 1) line.path = fwd ? rest : rest.slice().reverse();
        else linePaths.splice(li, 1);
        linePaths.push({ path: found, kind: line.kind, trunk: false, land, ...(line.seat !== undefined ? { seat: line.seat } : {}) });
        reattached.add(linePaths[linePaths.length - 1]!);
        (report.movedBranches ??= []).push({ endId: tS.id, fromId: settlementByCell.get(J)!.id, toId: settlementByCell.get(found[0] === T ? found[found.length - 1]! : found[0]!)!.id });
        g.addPath(found);
        g.stationAxis.delete(T);
        for (const c of found) if (settlementCells.has(c)) g.settleAxis(c);
        crossingTangent.delete(J);
        railGraph.now = g;
        moved = true;
        break;
      }
      if (!moved) break;
    }
  }
  // ---- Seats called at by a stretch passing them. A seat still without rail, a smaller place of its
  // own having been put before it (or a major place), where every branch to it made a journey far
  // round (Perrak between Atheb and Tjen, already joined: a branch to either leaves it far round from
  // the other), is called at instead by a stretch passing it: the stretch between two stations either
  // side of it is laid again through it, at most SEAT_CALL_SHARE times as long, the train running
  // through it within the through-running limit. The drawn network is checked as a late line's is.
  {
    const carry = -detCos((THROUGH_RUNNING_MAX_TURN_DEG * Math.PI) / 180);
    const onLines = new Set<number>();
    for (const l of linePaths) for (const c of l.path) if (settlementCells.has(c)) onLines.add(c);
    const seats = stationable
      .filter((x) => !onLines.has(x.cellId) && !noHomeSeats.has(x.id) && (seatsFirst.has(x.id) || majorPlaces.includes(x)) && lands.includes(landComp[x.cellId]!))
      .sort((a, b) => b.population - a.population || a.id - b.id);
    for (const m of seats) {
      type Option = { li: number; ia: number; ib: number; a: Settlement; b: Settlement; extra: number; beside: boolean };
      const options: Option[] = [];
      linePaths.forEach((l, li) => {
        let prev = -1;
        for (let k = 0; k < l.path.length; k++) {
          if (!settlementCells.has(l.path[k]!)) continue;
          if (prev >= 0) {
            const a = settlementByCell.get(l.path[prev]!)!;
            const b = settlementByCell.get(l.path[k]!)!;
            const ab = dist(a, b);
            const via = dist(a, m) + dist(m, b);
            if (
              landComp[a.cellId] === landComp[m.cellId] &&
              dist(a, m) <= RULES.farKm * 1000 &&
              dist(m, b) <= RULES.farKm * 1000 &&
              via <= SEAT_CALL_SHARE * ab &&
              !lateBanned.has(`${m.id}>${Math.min(a.id, b.id)}+${Math.max(a.id, b.id)}+beside`)
            ) {
              // Laid again through the seat; where that was barred, a line through the seat beside it.
              const beside = lateBanned.has(`${m.id}>${Math.min(a.id, b.id)}+${Math.max(a.id, b.id)}`);
              options.push({ li, ia: prev, ib: k, a, b, extra: via - ab, beside });
            }
          }
          prev = k;
        }
      });
      options.sort((x, y) => x.extra - y.extra || x.a.id - y.a.id || x.b.id - y.b.id);
      for (const o of options.slice(0, RULES.joinTries)) {
        const line = linePaths[o.li]!;
        const before = line.path.slice(0, o.ia + 1);
        const after = line.path.slice(o.ib);
        const g = new PlanarRailGraphState(state, nodeNx, nodeNy, capitalCells, ringCache);
        for (const r of existingPinnedRailRoutes) g.addPath(Array.from(r.cellPath));
        const others = linePaths.filter((_, k) => k !== o.li).map((l) => l.path);
        for (const p of o.beside ? linePaths.map((l) => l.path) : [...others, before, after]) {
          if (p.length < 2) continue;
          g.addPath(p);
          for (const c of p) if (settlementCells.has(c)) g.markStation(c);
        }
        for (const [cell, axis] of railGraph.now.stationAxis) g.stationAxis.set(cell, axis);
        for (const [cell, t] of railGraph.now.pinnedTangent) g.pinnedTangent.set(cell, t);
        for (const cell of railGraph.now.headOn) g.headOn.add(cell);
        g.startCos = railGraph.now.startCos;
        const held = railGraph.now;
        railGraph.now = g;
        const clear = [...onLines].map((c) => settlementByCell.get(c)!.id).filter((id) => id !== o.a.id && id !== o.b.id);
        let r = routeLine([o.a, m, o.b], gapCorridor(o.a, o.b), { clear, fixed: new Set([m.id]) });
        if (!r.path) r = routeLine([o.a, m, o.b], null, { clear, fixed: new Set([m.id]) });
        railGraph.now = held;
        const p = r.path;
        if (!p) continue;
        const stopIds = stopsOn(p).map((x) => x.id);
        if (stopIds.length !== 3 || stopIds[1] !== m.id) continue;
        if (pathMeters(p) > SEAT_CALL_SHARE * pathMeters(line.path.slice(o.ia, o.ib + 1))) continue;
        // Beside the stretch, the ring it closes is no shorter than any ring may be.
        if (o.beside && pathMeters(p) + pathMeters(line.path.slice(o.ia, o.ib + 1)) < RULES.minRingKm * 1000) continue;
        const im = p.indexOf(m.cellId);
        if (im <= 0 || im >= p.length - 1 || dot(dirOf(m.cellId, p[im - 1]!), dirOf(m.cellId, p[im + 1]!)) > carry) continue;
        const forward = p[0] === o.a.cellId ? p : p.slice().reverse();
        if (o.beside) linePaths.push({ path: forward, kind: 'late', trunk: false, land: landComp[m.cellId]!, seat: m.id });
        else line.path = [...before.slice(0, -1), ...forward, ...after.slice(1)];
        g.addPath(forward);
        g.markStation(m.cellId);
        g.settleAxis(m.cellId);
        railGraph.now = g;
        stations.add(m.id);
        onLines.add(m.cellId);
        if (!o.beside) (report.seatCalls ??= []).push({ seatId: m.id, stationIds: [o.a.id, m.id, o.b.id] });
        break;
      }
    }
  }
  // ---- Straight track: with the network and its stations laid out, each line is pulled tight
  // against every other line as it stands, keeping every station's layout.
  stationCellsAll.now = new Set<number>();
}

export type PlanTidy = ReturnType<typeof planTidy>;
