import { haversineMeters, lonLatToMercatorNormalized } from '../det-geo.js';
import { RAIL_ECONOMICS, tunnelCapMeters, tunnelCostFactor } from '../rail-economics.js';
import type { LayRules } from '../rail-lay.js';
import { computeDryLandComponents } from '../road-graph.js';
import { edgeKey, unitVec } from './dry-land.js';
import { PlanarRailGraphState } from './graph.js';
import { createHalfEdgeGround, precomputeHalfEdgeMetrics } from './half-edge-metrics.js';
import type { RailPlanArgs } from './plan-args.js';
import { EARTHWORKS_METERS, GROUND_PROFILE_OPTS } from './plan-memo.js';
import { type RailPlanReport, railPlanReports } from './report.js';
import { RAILWAY_ENGINEERING_RULES } from './rules.js';
import { createRailSearchScratch } from './search-types.js';
import { elevationPenaltyOf, RAIL_HEIGHT_CUTOFF_METERS, stepStaticMultiplier, type TunnelRules } from './step-ground.js';
import type { Settlement } from '@fantasy-maps/core';

/** The report of this plan, kept beside its world from the start. */
export function planReport(args: RailPlanArgs) {
  const { state } = args;
  const { meta, mesh, cells } = state;
  const report: RailPlanReport = { capKm: {}, chargedKm: {}, planned: [], lines: [], skipped: [], bulkStationIds: [], gapsLeft: [], order: [] };
  railPlanReports.set(state, report);
  return { cells, mesh, meta, report };
}

export type PlanReport = ReturnType<typeof planReport>;

/**
 * The world as the plan reads it: settlements by cell, the ground, tunnels, the graph with pinned track on it, and which stations are joined.
 */
export function planWorld(args: RailPlanArgs, reportPart: PlanReport) {
  const { barred, existingPinnedRailRoutes, memo, orderedSettlements, riverThreshold, state, tech } = args;
  const { cells, mesh, meta } = reportPart;
  // Searches no plan has asked for since the plan before last are let go.
  memo.round++;
  memo.servicesAsked = undefined;
  for (const [key, list] of memo.legs) {
    const kept = list.filter((e) => e.round >= memo.round - 2);
    if (kept.length === 0) memo.legs.delete(key);
    else if (kept.length !== list.length) memo.legs.set(key, kept);
  }
  const R = meta.planetRadiusMeters;
  const settlementByCell = new Map<number, Settlement>();
  for (const s of orderedSettlements) {
    if (!settlementByCell.has(s.cellId)) settlementByCell.set(s.cellId, s);
  }
  const settlementCells = new Set<number>(settlementByCell.keys());
  // Only the settlement that owns its cell can be a station.
  const stationable = orderedSettlements.filter((s) => settlementByCell.get(s.cellId) === s);
  // Where track through each cell runs: the same in every plan (the same settlements on the same mesh), so worked out once; only read.
  const keptNodes = memo.nodes;
  const nodeNx = keptNodes ? keptNodes.nx : new Float64Array(mesh.cellCount);
  const nodeNy = keptNodes ? keptNodes.ny : new Float64Array(mesh.cellCount);
  /** Where track through each cell runs (see `lonLatOf`): its settlement's place, else the cell's centre. */
  const nodeLon = keptNodes ? keptNodes.lon : new Float64Array(mesh.cellCount);
  const nodeLat = keptNodes ? keptNodes.lat : new Float64Array(mesh.cellCount);
  memo.nodes ??= { nx: nodeNx, ny: nodeNy, lon: nodeLon, lat: nodeLat };
  for (let c = keptNodes ? mesh.cellCount : 0; c < mesh.cellCount; c++) {
    const s = settlementByCell.get(c);
    const [nx, ny] = s
      ? lonLatToMercatorNormalized(s.lon, s.lat)
      : lonLatToMercatorNormalized(mesh.cellLon[c]!, mesh.cellLat[c]!);
    nodeNx[c] = nx;
    nodeNy[c] = ny;
    nodeLon[c] = s ? s.lon : mesh.cellLon[c]!;
    nodeLat[c] = s ? s.lat : mesh.cellLat[c]!;
  }
  const capitals = stationable.filter((s) => s.administrativeTier === 'capital');
  const capitalCells = new Set<number>(capitals.map((s) => s.cellId));
  const heMetrics = precomputeHalfEdgeMetrics(state, riverThreshold, barred, (memo.ground ??= createHalfEdgeGround(mesh.cellNeighborIds.length)));
  const settlementById = new Map(orderedSettlements.map((s) => [s.id, s]));
  /** One more than the highest settlement id: two ids `a`, `b` make the one number `a * idSpan + b`. */
  const idSpan = { now: 1 };
  for (const s of orderedSettlements) if (s.id >= idSpan.now) idSpan.now = s.id + 1;
  // Tunnels: a step too steep to climb in the open may be tunnelled. The track holds the tunnel
  // grade from the foot of the step and runs under the part of it the ground has risen past.
  const tunnelGrade = GROUND_PROFILE_OPTS.tunnelGrade;
  const tunnellerCultures = new Set(
    state.cultures
      .filter((c) => (c.status ?? 'living') === 'living' && RAIL_ECONOMICS.tunnellerStyles.includes(c.architecturalStyle))
      .map((c) => c.id),
  );
  const tunnellerPolities = new Set(state.polities.filter((p) => tunnellerCultures.has(p.dominantCultureId)).map((p) => p.id));
  /** Ground a tunnel is driven through: 1 sound rock, 2 wet (heavy rain), 3 water-bearing (a river over it). */
  const groundFactor = (u: number, v: number): number => {
    if (cells.runoffFlux[u]! > riverThreshold || cells.runoffFlux[v]! > riverThreshold) return 3;
    return cells.precipMm[u]! > RAIL_ECONOMICS.wetGroundPrecipMm || cells.precipMm[v]! > RAIL_ECONOMICS.wetGroundPrecipMm ? 2 : 1;
  };
  const tunnelRules: { now: TunnelRules | undefined } = { now: undefined };
  const tunnellerHalfEdge = new Uint8Array(mesh.cellNeighborIds.length);
  if (tech.railTunnels) {
    const total = mesh.cellNeighborIds.length;
    tunnelRules.now = { meters: new Float32Array(total), capMeters: new Float32Array(total), costPerMeter: new Float32Array(total), grade: tunnelGrade };
    const rules = tunnelRules.now;
    heMetrics.onFill = (he: number): void => {
      if (heMetrics.steep[he] !== 1) return;
      const u = heMetrics.origin[he]!;
      const v = mesh.cellNeighborIds[he]!;
      const tunneller = tunnellerPolities.has(cells.polityId[u]!) || tunnellerPolities.has(cells.polityId[v]!);
      rules.meters[he] = heMetrics.tunnelMeters[he]!;
      // The mature network is planned once, with the tunnels of a mature railway age; a maturity builds an item only once its tunnels fit that maturity's cap.
      rules.capMeters[he] = tunnelCapMeters(tech.railMaturity, tunneller) * (1 + RAIL_ECONOMICS.tunnelCapTolerance);
      if (tunneller) tunnellerHalfEdge[he] = 1;
      rules.costPerMeter[he] = tunnelCostFactor(groundFactor(u, v), tunneller);
    };
  }
  const tunnelMetersOfHalfEdge = (u: number, v: number): number => {
    const he = halfEdgeOf(u, v);
    return he >= 0 && tunnelRules.now && heMetrics.ensure(he) > 0 && heMetrics.steep[he] === 1 ? tunnelRules.now.meters[he]! : 0;
  };
  const tunnelCostOfStep = (u: number, v: number): number => {
    const he = halfEdgeOf(u, v);
    return he >= 0 && tunnelRules.now && heMetrics.ensure(he) > 0 ? tunnelRules.now.costPerMeter[he]! : 0;
  };
  /** What laying a line on the ground holds it to: the planner's own rules and prices. */
  const layRules: LayRules = {
    rulingGradient: RAILWAY_ENGINEERING_RULES.rulingGradient,
    steepGradeOnset: RAILWAY_ENGINEERING_RULES.steepGradeOnset,
    climbCostMetersPerMeter: RAILWAY_ENGINEERING_RULES.climbCostMetersPerMeter,
    curveGradeCompensationFactor: RAILWAY_ENGINEERING_RULES.curveGradeCompensationFactor,
    heightCutoffMeters: RAIL_HEIGHT_CUTOFF_METERS,
    bridgeCostFactor: RAILWAY_ENGINEERING_RULES.bridgeCostFactor,
    earthworksMeters: EARTHWORKS_METERS,
    tunnelGrade: tunnelRules.now ? tunnelGrade : null,
    staticMultiplier: (c, highest) => stepStaticMultiplier(state, c, c, riverThreshold, elevationPenaltyOf(highest)),
    tunnelCapMeters: (c) => tunnelCapMeters(tech.railMaturity, tunnellerPolities.has(cells.polityId[c]!)) * (1 + RAIL_ECONOMICS.tunnelCapTolerance),
    tunnelCostPerMeter: (c) => tunnelCostFactor(groundFactor(c, c), tunnellerPolities.has(cells.polityId[c]!)),
  };
  const railScratch = createRailSearchScratch(mesh.cellNeighborIds.length);
  const ringCache = (memo.rings ??= new Map<number, number[]>());
  const railGraph = { now: new PlanarRailGraphState(state, nodeNx, nodeNy, capitalCells, ringCache) };
  const landComp = computeDryLandComponents(state);
  // The straight distance between two settlements is the same whenever it is asked for: kept, by the
  // two settlements in the order given.
  // (By settlement id: `distOf[id]` is the settlement the row `distRows[id]` is for. Ids far beyond
  // the count of settlements would make the rows too long: then nothing is kept.)
  if (!memo.distOf) {
    memo.distOf = [];
    if (idSpan.now <= 4 * orderedSettlements.length + 4096) {
      for (const s of orderedSettlements) if (Number.isInteger(s.id) && s.id >= 0) memo.distOf[s.id] ??= s;
    }
    memo.distRows = [];
  }
  const distOf = memo.distOf;
  const distRows = memo.distRows!;
  const dist = (a: Settlement, b: Settlement): number => {
    const i = a.id;
    const j = b.id;
    if (distOf[i] !== a || distOf[j] !== b) return haversineMeters(a.lon, a.lat, b.lon, b.lat, R);
    let row = distRows[i];
    if (row === undefined) distRows[i] = row = new Float64Array(idSpan.now).fill(NaN);
    let m = row[j]!;
    if (m !== m) row[j] = m = haversineMeters(a.lon, a.lat, b.lon, b.lat, R);
    return m;
  };
  // Stations joined by track: union-find over settlement ids; a piece is "network" once it holds a seed.
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let root = x;
    while ((parent.get(root) ?? root) !== root) root = parent.get(root)!;
    let cur = x;
    while (cur !== root) {
      const next = parent.get(cur) ?? cur;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const seedRoot = new Set<number>();
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    const [keep, drop] = ra < rb ? [ra, rb] : [rb, ra];
    parent.set(drop, keep);
    if (seedRoot.has(drop)) {
      seedRoot.delete(drop);
      seedRoot.add(keep);
    }
  };
  const isNetwork = (id: number): boolean => seedRoot.has(find(id));
  const stations = new Set<number>();
  // Track between two consecutive stations, keyed by unordered station pair, cells low id → high id.
  const chainByPair = new Map<string, number[]>();
  /** The chains of chainByPair in the order laid, each with its two stations (low id, high id) and its length (NaN until asked for). */
  const chainList: Array<{ lo: number; hi: number; chain: number[]; meters: number; /** Its cells' box: least and greatest lon, least and greatest lat (once asked for). */ box?: Float64Array }> = [];
  /** For each station, the stations it has a chain to, in the order the chains were laid (kept with chainByPair). */
  const joinedOf = new Map<number, number[]>();
  const pairKeyOf = (a: number, b: number): string => `${Math.min(a, b)}:${Math.max(a, b)}`;
  const splitAtStations = (path: ReadonlyArray<number>): number[][] => {
    const out: number[][] = [];
    let start = -1;
    for (let i = 0; i < path.length; i++) {
      if (!settlementCells.has(path[i]!)) continue;
      if (start >= 0 && i > start) out.push(path.slice(start, i + 1));
      start = i;
    }
    return out;
  };
  const registerPath = (path: ReadonlyArray<number>): void => {
    for (const c of path) {
      const s = settlementByCell.get(c);
      if (s) {
        stations.add(s.id);
        railGraph.now.markStation(c);
      }
    }
    for (const seg of splitAtStations(path)) {
      const a = settlementByCell.get(seg[0]!)!;
      const b = settlementByCell.get(seg[seg.length - 1]!)!;
      if (a.id === b.id) continue;
      const key = pairKeyOf(a.id, b.id);
      if (!chainByPair.has(key)) {
        const chain = a.id < b.id ? seg.slice() : seg.slice().reverse();
        chainByPair.set(key, chain);
        chainList.push({ lo: Math.min(a.id, b.id), hi: Math.max(a.id, b.id), chain, meters: NaN });
        (joinedOf.get(a.id) ?? joinedOf.set(a.id, []).get(a.id)!).push(b.id);
        (joinedOf.get(b.id) ?? joinedOf.set(b.id, []).get(b.id)!).push(a.id);
      }
      union(a.id, b.id);
    }
  };
  const pinnedEdges = new Set<number>();
  for (const r of existingPinnedRailRoutes) {
    const path = Array.from(r.cellPath);
    railGraph.now.addPath(path);
    for (let i = 0; i + 1 < path.length; i++) pinnedEdges.add(edgeKey(path[i]!, path[i + 1]!));
    registerPath(path);
    stations.add(r.fromSettlementId);
    stations.add(r.toSettlementId);
    union(r.fromSettlementId, r.toSettlementId);
    // A pinned route keeps its geometry, so the tangent it has at a station is that station's axis.
    const n = r.coordinates.length;
    if (path.length >= 2 && n >= 4) {
      const ends: Array<[number, number, number]> = [
        [path[0]!, 0, 2],
        [path[path.length - 1]!, n - 2, n - 4],
      ];
      for (const [cell, at, next] of ends) {
        if (!settlementCells.has(cell) || railGraph.now.pinnedTangent.has(cell)) continue;
        const [x0, y0] = lonLatToMercatorNormalized(r.coordinates[at]!, r.coordinates[at + 1]!);
        const [x1, y1] = lonLatToMercatorNormalized(r.coordinates[next]!, r.coordinates[next + 1]!);
        if (Math.hypot(x1 - x0, y1 - y0) > 1e-12) railGraph.now.pinnedTangent.set(cell, unitVec(x1 - x0, y1 - y0));
      }
    }
  }
  for (const r of existingPinnedRailRoutes) for (const c of r.cellPath) if (settlementCells.has(c)) railGraph.now.settleAxis(c);
  const halfEdgeOf = (u: number, v: number): number => {
    const e = mesh.cellNeighborOffsets[u + 1]!;
    for (let he = mesh.cellNeighborOffsets[u]!; he < e; he++) {
      if (mesh.cellNeighborIds[he] === v) return he;
    }
    return -1;
  };
  const isNeighbour = (u: number, v: number): boolean => halfEdgeOf(u, v) >= 0;
  const avoid = new Uint8Array(mesh.cellCount);
  /**
   * Towns a line could neither run straight through nor keep clear of (a town in a strait the
   * only way lies through): there, and only there, new track may run through the station at up to
   * the open-country limit, and wind as the ground makes it, rather than lose the line.
   */
  const bentThrough = new Set<number>();
  return {
    R, avoid, bentThrough, capitalCells, capitals, chainByPair, chainList, dist, find, halfEdgeOf, heMetrics, idSpan, isNeighbour,
    joinedOf, landComp, layRules, nodeLat, nodeLon, nodeNx, nodeNy, pairKeyOf, pinnedEdges, railGraph, railScratch, registerPath,
    ringCache, settlementByCell, settlementById, settlementCells, splitAtStations, stationable, stations, tunnelCostOfStep, tunnelGrade,
    tunnelMetersOfHalfEdge, tunnelRules,
  };
}

export type PlanWorld = ReturnType<typeof planWorld>;
