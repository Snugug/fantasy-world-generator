import { railJourneyCost, shareByRail } from '../rail-economics.js';
import { PlanarRailGraphState } from './graph.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanCorridor } from './plan-corridor.js';
import type { PlanEconomy } from './plan-economy.js';
import type { PlanLegs } from './plan-legs.js';
import type { PlanPaths } from './plan-paths.js';
import type { PlanRelay } from './plan-relay.js';
import type { PlanRouteLine } from './plan-route-line.js';
import type { PlanSquareEnds } from './plan-square-ends.js';
import type { PlanStraighten } from './plan-straighten.js';
import type { PlanThroughRunning } from './plan-through-running.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import { railFeederTonnes } from './report.js';

/** The network as built: its charged length by land, the built graph and the axis of each station. */
export function planBuilt(
  args: RailPlanArgs, reportPart: PlanReport, worldPart: PlanWorld, pathsPart: PlanPaths, economyPart: PlanEconomy,
  corridorPart: PlanCorridor, legsPart: PlanLegs, routeLinePart: PlanRouteLine, throughRunningPart: PlanThroughRunning,
  straightenPart: PlanStraighten, squareEndsPart: PlanSquareEnds, relayPart: PlanRelay,
) {
  const { existingPinnedRailRoutes, state } = args;
  const { report } = reportPart;
  const {
    capitalCells, chainByPair, chainList, joinedOf, nodeNx, nodeNy, railGraph, registerPath, ringCache, settlementByCell,
    settlementCells,
  } = worldPart;
  const { cellMeters } = pathsPart;
  const { economy, pathMeters, railLinks, railMetersOver, trafficOver } = economyPart;
  const { kmOnLand } = corridorPart;
  const { dirOf } = legsPart;
  const { linePaths } = routeLinePart;
  const { stationCellsAll } = throughRunningPart;
  const { pullTight, skipDetours } = straightenPart;
  const { squareEnds } = squareEndsPart;
  const { reattached } = relayPart;
  for (const l of linePaths) for (const c of l.path) if (settlementCells.has(c)) stationCellsAll.now.add(c);
  for (let li = 0; li < linePaths.length; li++) {
    const g = new PlanarRailGraphState(state, nodeNx, nodeNy, capitalCells, ringCache);
    for (const c of linePaths[li]!.path) if (settlementCells.has(c)) g.markStation(c);
    for (const r of existingPinnedRailRoutes) g.addPath(Array.from(r.cellPath));
    for (let k = 0; k < linePaths.length; k++) {
      if (k === li) continue;
      for (const c of linePaths[k]!.path) if (settlementCells.has(c)) g.markStation(c);
      g.addPath(linePaths[k]!.path);
    }
    for (const [cell, axis] of railGraph.now.stationAxis) g.stationAxis.set(cell, axis);
    for (const cell of railGraph.now.headOn) g.headOn.add(cell);
    g.startCos = railGraph.now.startCos;
    linePaths[li]!.path = pullTight(skipDetours(linePaths[li]!.path, g), g);
    // (Its own path is in `linePaths` by now, so the station check skips it.)
    // A branch laid again keeps the station it was laid to (it may not run on to a line's end instead).
    linePaths[li]!.path = squareEnds(linePaths[li]!.path, g, !reattached.has(linePaths[li]!));
  }
  // ---- What is built: the whole plan (one network; maturity is parked).
  const builtItems: Array<{ path: number[] }> = linePaths.map((l) => ({ path: l.path }));
  for (const l of linePaths) {
    const ids2 = l.path.filter((c) => settlementCells.has(c)).map((c) => settlementByCell.get(c)!.id);
    const km = pathMeters(l.path) / 1000;
    report.lines.push({ kind: l.kind, stationIds: ids2, km, costKm: km, tonnes: 0, score: 0, ...(l.seat !== undefined ? { seatId: l.seat } : {}), ...(l.originEnds ? { originEnds: l.originEnds } : {}) });
    if (l.kind === 'bulk') report.bulkStationIds.push(ids2[0]!, ids2[ids2.length - 1]!);
  }
  for (const [land, km] of kmOnLand) report.chargedKm[String(land)] = km;
  // The built network: its own graph, with the station layouts of the mature plan.
  const builtGraph = new PlanarRailGraphState(state, nodeNx, nodeNy, capitalCells, ringCache);
  chainByPair.clear();
  chainList.length = 0;
  joinedOf.clear();
  for (const r of existingPinnedRailRoutes) {
    const path = Array.from(r.cellPath);
    builtGraph.addPath(path);
    registerPath(path);
  }
  for (const it of builtItems) {
    builtGraph.addPath(it.path);
    registerPath(it.path);
  }
  for (const [cell, tangent] of railGraph.now.pinnedTangent) builtGraph.pinnedTangent.set(cell, tangent);
  // A station two tracks run through lies along the line through it as finally laid: the way each
  // track heads some way out. Its axis was set while the lines were planned, and straightening moves
  // their cells, so the drawn line left along the old axis and jogged back at every station (owner,
  // 2026-11-22: "the rail wiggles at each of the stations", Chee–Natchillicoo–Abilley).
  const THROUGH_SIGHT_M = 20_000;
  const throughAxis = new Map<number, [number, number]>();
  {
    const sights = new Map<number, Array<[number, number]>>();
    for (const it of builtItems) {
      const p = it.path;
      for (let i = 0; i < p.length; i++) {
        const st = p[i]!;
        if (!settlementCells.has(st)) continue;
        for (const way of [p.slice(i + 1), p.slice(0, i).reverse()]) {
          if (way.length === 0) continue;
          const far = way.find((c) => settlementCells.has(c) || cellMeters(st, c) >= THROUGH_SIGHT_M) ?? way[way.length - 1]!;
          (sights.get(st) ?? sights.set(st, []).get(st)!).push(dirOf(st, far));
        }
      }
    }
    for (const [st, ds] of sights) {
      if (ds.length !== 2 || railGraph.now.pinnedTangent.has(st)) continue;
      const [d1, d2] = [ds[0]!, ds[1]!];
      if (d1[0] * d2[0] + d1[1] * d2[1] > 0) continue; // the line turns back here: not run through
      const ax = d1[0] - d2[0];
      const ay = d1[1] - d2[1];
      const l = Math.hypot(ax, ay);
      if (l > 0) throughAxis.set(st, [ax / l, ay / l]);
    }
  }
  for (const [cell, nbs] of builtGraph.nodeNeighbors) {
    // A head-on terminus has no axis: each line ends there in its own direction.
    if (!settlementCells.has(cell) || nbs.size < 2 || railGraph.now.headOn.has(cell)) continue;
    const axis = (nbs.size === 2 ? throughAxis.get(cell) : undefined) ?? railGraph.now.stationAxis.get(cell);
    if (axis) builtGraph.stationAxis.set(cell, axis);
    else builtGraph.settleAxis(cell);
  }
  const builtLinks = railLinks();
  const chainTraffic = trafficOver(builtLinks);
  {
    const fromStation = new Map<number, Map<number, number>>();
    railFeederTonnes.set(state, (stationId, settlementId, legCost) => {
      if (!builtLinks.has(stationId)) return 0;
      let by = fromStation.get(stationId);
      if (!by) fromStation.set(stationId, (by = railMetersOver(builtLinks, stationId).meters));
      let tonnes = 0;
      for (const i of economy.pairsOf.get(settlementId) ?? []) {
        const p = economy.pairs[i]!;
        const other = p.a === settlementId ? p.b : p.a;
        const m = other === stationId ? undefined : by.get(other);
        if (m === undefined) continue;
        // Goods whose way today already runs through the station town are on this road already:
        // only those the railway brings onto it count.
        if (legCost + economy.presentCost(stationId, other) <= p.presentCost * 1.02) continue;
        tonnes += p.tonnes * shareByRail(legCost + railJourneyCost(m / 1000), p.presentCost);
      }
      return tonnes;
    });
  }
  return { builtGraph, builtLinks, chainTraffic };
}

export type PlanBuilt = ReturnType<typeof planBuilt>;
