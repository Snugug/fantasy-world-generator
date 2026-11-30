import { detCos } from '../det-math.js';
import { THROUGH_RUNNING_MAX_TURN_DEG } from '../rail-services.js';
import { PlanarRailGraphState } from './graph.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanCorridor } from './plan-corridor.js';
import type { PlanGaps } from './plan-gaps.js';
import type { PlanLegs } from './plan-legs.js';
import type { PlanPaths } from './plan-paths.js';
import type { PlanRouteLine } from './plan-route-line.js';
import type { PlanStraighten } from './plan-straighten.js';
import type { PlanThroughRunning } from './plan-through-running.js';
import type { PlanReport, PlanWorld } from './plan-world.js';

/** Lines laid again where a better way opened once the network stood. */
export function planRelay(
  args: RailPlanArgs, reportPart: PlanReport, worldPart: PlanWorld, pathsPart: PlanPaths, callsPart: PlanCalls,
  corridorPart: PlanCorridor, legsPart: PlanLegs, routeLinePart: PlanRouteLine, throughRunningPart: PlanThroughRunning,
  straightenPart: PlanStraighten, gapsPart: PlanGaps,
) {
  const { crowdingLines, existingPinnedRailRoutes, state, waterPortIds } = args;
  const { mesh, report } = reportPart;
  const { capitalCells, dist, landComp, nodeNx, nodeNy, pairKeyOf, railGraph, ringCache, settlementByCell, settlementCells } = worldPart;
  const { cellMeters } = pathsPart;
  const { RULES, gapCorridor, isLineEnd } = callsPart;
  const { onLandStations } = corridorPart;
  const { MAX_STATION_TURN_COS, dirOf, dot, junctionsAllowed } = legsPart;
  const { crossingTangent, linePaths, routeLine } = routeLinePart;
  const { rasterLine, stationCellsAll } = throughRunningPart;
  const { pieceOk, pieceWhy } = straightenPart;
  const { homeLines } = gapsPart;
  // ---- Straight through a sharp meeting (owner, 2026-11-19: remove Feixianshan–Jingxianyuji; run
  // Feixianshan–Huashan–Bixian–Yingzixiangz straight, crossing Jingxianyuji–Bixian–Tianming at
  // Bixian). Where two lines meet end to end at a station J and a train would turn back there (by
  // where the stations stand), the leg from the station before, A, into J is taken up, and a line
  // runs straight from A to the station beyond, C, calling at the towns it passes and carrying on
  // straight to the station it then points at, crossing any line at a station on its way. Laid only
  // where every piece keeps the track rules against every other line.
  {
    const graphWithout = (skip: number, cutPath: number[] | null): PlanarRailGraphState => {
      const g = new PlanarRailGraphState(state, nodeNx, nodeNy, capitalCells, ringCache);
      for (const r of existingPinnedRailRoutes) g.addPath(Array.from(r.cellPath));
      linePaths.forEach((l, k) => {
        const path = k === skip ? cutPath : l.path;
        if (!path || path.length < 2) return;
        for (const c of path) if (settlementCells.has(c)) g.markStation(c);
        g.addPath(path);
      });
      for (const [cell, axis] of railGraph.now.stationAxis) g.stationAxis.set(cell, axis);
      for (const cell of railGraph.now.headOn) g.headOn.add(cell);
      g.startCos = railGraph.now.startCos;
      return g;
    };
    const stationsOfPath = (path: ReadonlyArray<number>): number[] => path.filter((c) => settlementCells.has(c));
    const endsAt = new Map<number, Array<{ line: number; prev: number }>>();
    linePaths.forEach((l, li) => {
      const st = stationsOfPath(l.path);
      if (st.length < 2) return;
      (endsAt.get(st[0]!) ?? endsAt.set(st[0]!, []).get(st[0]!)!).push({ line: li, prev: st[1]! });
      (endsAt.get(st[st.length - 1]!) ?? endsAt.set(st[st.length - 1]!, []).get(st[st.length - 1]!)!).push({ line: li, prev: st[st.length - 2]! });
    });
    const coneCos = detCos((RULES.stopShortConeDeg * Math.PI) / 180);
    const turnCos = MAX_STATION_TURN_COS;
    for (const [j, list] of [...endsAt].sort((x, y) => x[0] - y[0])) {
      // A capital or other major place is where lines meet and passengers change: its legs stay.
      const sj = settlementByCell.get(j)!;
      if (sj.administrativeTier === 'capital' || (sj.population >= RULES.majorPopulation && (sj.administrativeTier === 'provincial' || waterPortIds.has(sj.id)))) continue;
      let done = false;
      for (let p = 0; p < list.length && !done; p++) {
        for (let q = 0; q < list.length && !done; q++) {
          if (p === q || list[p]!.line === list[q]!.line) continue;
          if (homeLines.has(linePaths[list[p]!.line]!)) continue;
          const A = list[p]!.prev;
          const C = list[q]!.prev;
          // A turn no train carries on through (over the through-running limit).
          if (A === C || dot(dirOf(A, j), dirOf(j, C)) >= detCos((THROUGH_RUNNING_MAX_TURN_DEG * Math.PI) / 180)) continue;
          // The leg A–J is the end of line p: taken up, line p ends at A, which it runs on through.
          const line = linePaths[list[p]!.line]!;
          const st = stationsOfPath(line.path);
          if (st.length < 3) continue;
          const atStart = st[0] === j;
          const iA = line.path.indexOf(A);
          const cut = atStart ? line.path.slice(iA) : line.path.slice(0, iA + 1);
          const beforeA = atStart ? cut[1]! : cut[cut.length - 2]!;
          const g = graphWithout(list[p]!.line, cut);
          const land = landComp[A]!;
          /** The nearest station straight ahead of `from` heading `dir`, other than `skip`. */
          const aheadOf = (from: number, dir: [number, number], skip: number[]): number | null =>
            onLandStations(land)
              .filter((t) => !skip.includes(t.cellId) && t.cellId !== from && dist(settlementByCell.get(from)!, t) < RULES.farKm * 1000 && dot(dir, dirOf(from, t.cellId)) >= coneCos)
              .sort((x, y) => dist(settlementByCell.get(from)!, x) - dist(settlementByCell.get(from)!, y) || x.id - y.id)[0]?.cellId ?? null;
          // Two straight ways: where the lines turn back, A runs straight to C past J (carrying on
          // past C to the station it points at); where they meet at about a right angle, C's line
          // runs on through J to the station straight ahead, and on again (owner, 2026-11-20:
          // Orcus–Derdahlingk–Dewlemagnol–Petara, the black line ending at Elvanthorcu).
          const tries: Array<{ start: number; before: number; stops: number[] }> = [];
          if (dot(dirOf(A, j), dirOf(j, C)) < 0) {
            const beyond = aheadOf(C, dirOf(A, C), [j, A]);
            if (beyond !== null) tries.push({ start: A, before: beforeA, stops: [A, C, beyond] });
            tries.push({ start: A, before: beforeA, stops: [A, C] });
          }
          {
            // Cutting line p back to A leaves A as a line end if the replacement starts at j instead of A:
            // only allow that where A is a valid line end (or already has other tracks).
            const aOkAsEnd = isLineEnd(settlementByCell.get(A)!) || (g.nodeNeighbors.get(A)?.size ?? 0) >= 2;
            const lq = linePaths[list[q]!.line]!.path;
            const ij = lq.indexOf(j);
            const beforeJ = lq[ij === 0 ? 1 : ij - 1]!;
            const t1 = aOkAsEnd ? aheadOf(j, dirOf(C, j), [A, C]) : null;
            if (t1 !== null) {
              const t2 = aheadOf(t1, dirOf(j, t1), [A, C, j]);
              if (t2 !== null) tries.push({ start: j, before: beforeJ, stops: [j, t1, t2] });
              tries.push({ start: j, before: beforeJ, stops: [j, t1] });
            }
          }
          for (const { start, before, stops: stopsTry } of tries) {
            const stops = stopsTry.slice();
            let path: number[] | null = null;
            let lastWhy = 'no straight run';
            for (let guard = 0; guard < 8 && !path; guard++) {
              const pieces: number[][] = [];
              let blocked: number | null = null;
              let failed = false;
              for (let k = 0; k + 1 < stops.length && !failed && blocked === null; k++) {
                const r = rasterLine(stops[k]!, stops[k + 1]!, 0);
                if (!r) {
                  failed = true;
                  break;
                }
                // A town the straight run passes through or beside becomes a call.
                for (let i = 1; i + 1 < r.length && blocked === null; i++) {
                  if (settlementCells.has(r[i]!) && !stationCellsAll.now.has(r[i]!)) blocked = r[i]!;
                  for (let he = mesh.cellNeighborOffsets[r[i]!]!; he < mesh.cellNeighborOffsets[r[i]! + 1]! && blocked === null; he++) {
                    const nb = mesh.cellNeighborIds[he]!;
                    if (settlementCells.has(nb) && !stationCellsAll.now.has(nb) && !stops.includes(nb)) blocked = nb;
                  }
                }
                pieces.push(r);
              }
              if (failed) break;
              if (blocked !== null) {
                // Insert the town between the stops either side of it, by distance along A→end.
                const along = (c: number): number => dot(dirOf(start, c), dirOf(start, stops[stops.length - 1]!)) * cellMeters(start, c);
                const at = stops.findIndex((x, k) => k > 0 && along(x) > along(blocked!));
                stops.splice(at < 0 ? stops.length - 1 : at, 0, blocked);
                continue;
              }
              const full = [stops[0]!];
              for (const r of pieces) full.push(...r.slice(1));
              if (new Set(full).size !== full.length) break;
              const own = new Set<number>();
              let why = '';
              // The line's calls are its stations (a town beside it is a call, not an obstacle).
              const added = stops.filter((c) => !stationCellsAll.now.has(c));
              for (const c of added) stationCellsAll.now.add(c);
              pieces.forEach((r, k) => {
                if (why) return;
                const own0 = new Set(own);
                if (pieceOk(r, own, land, g)) return;
                // The straight cells collide (a crossing station's approach cell is another line's):
                // the planner's own route for the piece, held to the same rules.
                const a = settlementByCell.get(stops[k]!)!;
                const b = settlementByCell.get(stops[k + 1]!)!;
                // Reshaping lines already laid: the piece is new track of its own, not a junction.
                junctionsAllowed.now = false;
                let alt = routeLine([a, b], gapCorridor(a, b)).path;
                if (!alt) alt = routeLine([a, b], null).path;
                junctionsAllowed.now = true;
                own.clear();
                for (const c of own0) own.add(c);
                if (alt && pieceOk(alt, own, land, g)) {
                  pieces[k] = alt;
                  return;
                }
                own.clear();
                for (const c of own0) own.add(c);
                pieceOk(r, own, land, g);
                why = `piece ${a.name}–${b.name}: ${pieceWhy(r, own0, land, g)}`;
              });
              if (!why) {
                full.length = 1;
                for (const r of pieces) full.push(...r.slice(1));
                if (new Set(full).size !== full.length) why = 'runs over itself';
              }
              // Straight on from line p through A, and straight through every call and crossing.
              const st2 = stationsOfPath(full);
              const via = (c: number): number => full.indexOf(c);
              if (!why && dot(dirOf(before, start), dirOf(start, full[1]!)) < turnCos) why = `turns at ${settlementByCell.get(start)!.name}`;
              for (let k = 1; !why && k + 1 < st2.length; k++) {
                const c = st2[k]!;
                if (dot(dirOf(full[via(c) - 1]!, c), dirOf(c, full[via(c) + 1]!)) < turnCos) why = `turns at ${settlementByCell.get(c)!.name}`;
              }
              if (!why) path = full;
              else {
                for (const c of added) stationCellsAll.now.delete(c);
                lastWhy = why;
                break;
              }
            }
            if (!path) {
              report.skipped.push({ targetId: settlementByCell.get(C)!.id, why: `straight through ${settlementByCell.get(j)!.name}: ${stops.map((c) => settlementByCell.get(c)!.name).join('–')}: ${lastWhy}`, score: 0 });
              continue;
            }
            const st3 = stationsOfPath(path);
            if (st3.length >= 2 && crowdingLines.has(pairKeyOf(settlementByCell.get(st3[0]!)!.id, settlementByCell.get(st3[st3.length - 1]!)!.id))) {
              continue;
            }
            line.path = cut;
            linePaths.push({ path, kind: 'main', trunk: false, land });
            for (const c of path) if (settlementCells.has(c)) stationCellsAll.now.add(c);
            // A station the line crosses: its tracks leave along the line, not the station's axis.
            for (let k = 1; k + 1 < st3.length; k++) {
              const c = st3[k]!;
              (crossingTangent.get(c) ?? crossingTangent.set(c, []).get(c)!).push({ far: st3[k + 1]!, dir: dirOf(c, st3[k + 1]!) }, { far: st3[k - 1]!, dir: dirOf(c, st3[k - 1]!) });
            }
            done = true;
            break;
          }
        }
      }
    }
  }
  /** Branches laid again below: they keep the station they were laid to (see squareEnds' runOn). */
  const reattached = new Set<(typeof linePaths)[number]>();
  return { reattached };
}

export type PlanRelay = ReturnType<typeof planRelay>;
