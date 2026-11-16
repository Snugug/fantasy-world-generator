import {
  haversineMeters,
  lonLatToMercatorNormalized,
  mercatorNormalizedToLonLat,
  type Route,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { MinHeap } from './min-heap.js';
import { scoreCellHabitability } from './polities.js';
import type { Point2D } from './spline.js';
import { findNearestCell, getSharedVoronoiEdge } from './voronoi-geom.js';

/**
 * Codified civil-engineering alignment & network topology rules for mainland railways:
 * 1. Vertical alignment: strict ruling gradient (2.2%) with flange curve-grade compensation
 *    and summit-tunnel capping so trunk lines thread valleys and pierce mountain passes.
 * 2. Political neutrality: zero border penalty (1.0x) — continental trunk MST connects all
 *    polity capitals sharing a landmass across political frontiers.
 * 3. Track sharing & anti-parallel right-of-way: 0.08x marginal cost on existing rail edges,
 *    4.2x penalty on redundant adjacent parallel corridors, 52° minimum station divergence
 *    sector, and strict planarity (zero mid-span crossings).
 * 4. Horizontal kinematics: edge-based turn-constrained A*, continuous station platform
 *    throat tangents, sweeping tangent-continuous cubic Bezier wyes (Δ) at countryside
 *    junctions, and dry-land-verified corner-cutting spline fairing with zero angled corners.
 */
export const RAILWAY_ENGINEERING_RULES = {
  rulingGradient: 0.022,
  curveGradeCompensationFactor: 0.85,
  summitTunnelCapElevMeters: 1850,
  politicalBorderPenalty: 1.0,
  sharedTrackCostMultiplier: 0.08,
  parallelCorridorPenalty: 22.0,
  minStationDivergenceDeg: 52,
  maxRunningDeflectionDeg: 80,
  maxJunctionTurnoutDeflectionDeg: 112,
  maxRenderedVertexDeflectionDeg: 12,
} as const;

const DEG_TO_RAD = Math.PI / 180;
const COS_MAX_RUNNING = Math.cos(RAILWAY_ENGINEERING_RULES.maxRunningDeflectionDeg * DEG_TO_RAD);
const COS_MAX_JUNCTION = Math.cos(
  RAILWAY_ENGINEERING_RULES.maxJunctionTurnoutDeflectionDeg * DEG_TO_RAD,
);
const COS_MIN_STATION_SECTOR = Math.cos(
  RAILWAY_ENGINEERING_RULES.minStationDivergenceDeg * DEG_TO_RAD,
);

function isDryLandCell(state: WorldState, c: number): boolean {
  return state.cells.elevationMeters[c]! >= 0 && state.cells.waterbodyId[c] === -1;
}

function edgeKey(u: number, v: number): string {
  return u < v ? `${u}:${v}` : `${v}:${u}`;
}

function unitVec(dx: number, dy: number): [number, number] {
  const len = Math.hypot(dx, dy);
  return len > 1e-12 ? [dx / len, dy / len] : [1, 0];
}

function deflectionDeg3(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): number {
  const v1x = bx - ax;
  const v1y = by - ay;
  const v2x = cx - bx;
  const v2y = cy - by;
  const l1 = Math.hypot(v1x, v1y);
  const l2 = Math.hypot(v2x, v2y);
  if (l1 < 1e-11 || l2 < 1e-11) return 0;
  const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
  return Math.acos(cos) / DEG_TO_RAD;
}

function mercPointDryCell(
  state: WorldState,
  mx: number,
  my: number,
  hintCell: number,
): number {
  const [lon, lat] = mercatorNormalizedToLonLat(mx, my);
  const c = findNearestCell(state.mesh, Math.fround(lon), Math.fround(lat), hintCell);
  return isDryLandCell(state, c) ? c : -1;
}

function mercSegmentStaysDryLand(
  state: WorldState,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  hintCell: number,
  samples: number = 14,
): boolean {
  let hint = hintCell;
  for (let s = 0; s <= samples; s++) {
    const t = s / samples;
    const [lon, lat] = mercatorNormalizedToLonLat(ax + (bx - ax) * t, ay + (by - ay) * t);
    hint = findNearestCell(state.mesh, Math.fround(lon), Math.fround(lat), hint);
    if (!isDryLandCell(state, hint)) return false;
  }
  return true;
}

function segmentsProperlyCross2D(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const minABx = ax < bx ? ax : bx;
  const maxABx = ax > bx ? ax : bx;
  const minCDx = cx < dx ? cx : dx;
  const maxCDx = cx > dx ? cx : dx;
  if (maxABx < minCDx || maxCDx < minABx) return false;

  const minABy = ay < by ? ay : by;
  const maxABy = ay > by ? ay : by;
  const minCDy = cy < dy ? cy : dy;
  const maxCDy = cy > dy ? cy : dy;
  if (maxABy < minCDy || maxCDy < minABy) return false;

  const eps = 1e-8;
  if (
    (Math.abs(ax - cx) < eps && Math.abs(ay - cy) < eps) ||
    (Math.abs(ax - dx) < eps && Math.abs(ay - dy) < eps) ||
    (Math.abs(bx - cx) < eps && Math.abs(by - cy) < eps) ||
    (Math.abs(bx - dx) < eps && Math.abs(by - dy) < eps)
  ) {
    return false;
  }

  const d1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  if ((d1 >= -1e-13 && d2 >= -1e-13) || (d1 <= 1e-13 && d2 <= 1e-13)) return false;

  const d3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  if ((d3 >= -1e-13 && d4 >= -1e-13) || (d3 <= 1e-13 && d4 <= 1e-13)) return false;

  return true;
}

interface HalfEdgeMetrics {
  origin: Int32Array;
  validDry: Uint8Array;
  distMeters: Float32Array;
  staticMultiplier: Float32Array;
  rawSlope: Float32Array;
}

function precomputeHalfEdgeMetrics(
  state: WorldState,
  riverThreshold: number,
): HalfEdgeMetrics {
  const { meta, mesh, cells } = state;
  const total = mesh.cellNeighborIds.length;
  const origin = new Int32Array(total);
  const validDry = new Uint8Array(total);
  const distMeters = new Float32Array(total);
  const staticMultiplier = new Float32Array(total);
  const rawSlope = new Float32Array(total);

  for (let u = 0; u < mesh.cellCount; u++) {
    const uDry = isDryLandCell(state, u);
    const s = mesh.cellNeighborOffsets[u]!;
    const e = mesh.cellNeighborOffsets[u + 1]!;
    for (let he = s; he < e; he++) {
      origin[he] = u;
      const v = mesh.cellNeighborIds[he]!;
      if (!uDry || !isDryLandCell(state, v)) continue;
      if (!getSharedVoronoiEdge(mesh, u, v)) continue;
      validDry[he] = 1;

      const dist = haversineMeters(
        mesh.cellLon[u]!,
        mesh.cellLat[u]!,
        mesh.cellLon[v]!,
        mesh.cellLat[v]!,
        meta.planetRadiusMeters,
      );
      distMeters[he] = dist;
      rawSlope[he] =
        Math.abs(cells.elevationMeters[v]! - cells.elevationMeters[u]!) / Math.max(120, dist);

      const rawElev = Math.max(cells.elevationMeters[u]!, cells.elevationMeters[v]!);
      const cappedElev = Math.min(rawElev, RAILWAY_ENGINEERING_RULES.summitTunnelCapElevMeters);
      const tunnelSurcharge =
        rawElev > RAILWAY_ENGINEERING_RULES.summitTunnelCapElevMeters
          ? (rawElev - RAILWAY_ENGINEERING_RULES.summitTunnelCapElevMeters) * 0.0012
          : 0;
      const elevPenalty =
        cappedElev > 600 ? 1 + Math.pow((cappedElev - 600) / 340, 2.0) + tunnelSurcharge : 1.0;

      const valleyBonus =
        cells.runoffFlux[v]! > 3.0 && cells.runoffFlux[v]! <= riverThreshold ? 0.8 : 1.0;
      const bridgePenalty = cells.runoffFlux[v]! > riverThreshold ? 2.15 : 1.0;

      staticMultiplier[he] =
        elevPenalty *
        valleyBonus *
        bridgePenalty *
        RAILWAY_ENGINEERING_RULES.politicalBorderPenalty;
    }
  }

  return { origin, validDry, distMeters, staticMultiplier, rawSlope };
}

interface RailSegmentMerc {
  u: number;
  v: number;
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

class PlanarRailGraphState {
  readonly edges = new Set<string>();
  readonly nodes = new Set<number>();
  readonly nearRailCell: Uint8Array;
  readonly nearRailNodeCount: Uint8Array;
  readonly segments: RailSegmentMerc[] = [];
  readonly nodeNeighbors = new Map<number, Set<number>>();

  constructor(
    private readonly state: WorldState,
    readonly nodeNx: Float64Array,
    readonly nodeNy: Float64Array,
  ) {
    this.nearRailCell = new Uint8Array(state.mesh.cellCount);
    this.nearRailNodeCount = new Uint8Array(state.mesh.cellCount);
  }

  addPath(cellPath: ReadonlyArray<number>): void {
    const { mesh } = this.state;
    for (let i = 0; i < cellPath.length; i++) {
      const c = cellPath[i]!;
      const isNewNode = !this.nodes.has(c);
      this.nodes.add(c);
      this.nearRailCell[c] = 1;
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      for (let k = s; k < e; k++) {
        const nb = mesh.cellNeighborIds[k]!;
        this.nearRailCell[nb] = 1;
        if (isNewNode && this.nearRailNodeCount[nb]! < 255) {
          this.nearRailNodeCount[nb]!++;
        }
      }
    }
    for (let i = 0; i < cellPath.length - 1; i++) {
      const u = cellPath[i]!;
      const v = cellPath[i + 1]!;
      if (u === v) continue;
      const key = edgeKey(u, v);
      if (this.edges.has(key)) continue;
      this.edges.add(key);
      this.segments.push({
        u,
        v,
        ax: this.nodeNx[u]!,
        ay: this.nodeNy[u]!,
        bx: this.nodeNx[v]!,
        by: this.nodeNy[v]!,
      });
      let setU = this.nodeNeighbors.get(u);
      if (!setU) {
        setU = new Set<number>();
        this.nodeNeighbors.set(u, setU);
      }
      setU.add(v);
      let setV = this.nodeNeighbors.get(v);
      if (!setV) {
        setV = new Set<number>();
        this.nodeNeighbors.set(v, setV);
      }
      setV.add(u);
    }
  }

  wouldCrossExisting(u: number, v: number): boolean {
    if (this.edges.has(edgeKey(u, v))) return false;
    const ax = this.nodeNx[u]!;
    const ay = this.nodeNy[u]!;
    const bx = this.nodeNx[v]!;
    const by = this.nodeNy[v]!;
    for (let i = 0; i < this.segments.length; i++) {
      const seg = this.segments[i]!;
      if (seg.u === u || seg.u === v || seg.v === u || seg.v === v) continue;
      if (segmentsProperlyCross2D(ax, ay, bx, by, seg.ax, seg.ay, seg.bx, seg.by)) {
        return true;
      }
    }
    return false;
  }

  violatesStationSector(stationCell: number, targetNeighborCell: number): boolean {
    if (this.edges.has(edgeKey(stationCell, targetNeighborCell))) return false;
    const existing = this.nodeNeighbors.get(stationCell);
    if (!existing || existing.size === 0) return false;
    const sx = this.nodeNx[stationCell]!;
    const sy = this.nodeNy[stationCell]!;
    const dx = this.nodeNx[targetNeighborCell]! - sx;
    const dy = this.nodeNy[targetNeighborCell]! - sy;
    const dLen = Math.hypot(dx, dy);
    if (dLen < 1e-12) return false;

    for (const nb of existing) {
      const ex = this.nodeNx[nb]! - sx;
      const ey = this.nodeNy[nb]! - sy;
      const eLen = Math.hypot(ex, ey);
      if (eLen < 1e-12) continue;
      const cos = (dx * ex + dy * ey) / (dLen * eLen);
      if (cos > COS_MIN_STATION_SECTOR) {
        return true;
      }
    }
    return false;
  }

  private findShortExistingSubpath(startC: number, goalC: number, maxHops: number): number[] | null {
    if (!this.nodes.has(startC) || !this.nodes.has(goalC)) return null;
    const prevMap = new Map<number, number>([[startC, -1]]);
    const depthMap = new Map<number, number>([[startC, 0]]);
    const queue: number[] = [startC];
    for (let q = 0; q < queue.length; q++) {
      const cur = queue[q]!;
      const depth = depthMap.get(cur)!;
      if (cur === goalC) {
        const rev: number[] = [goalC];
        let p = prevMap.get(goalC)!;
        while (p !== -1) {
          rev.push(p);
          p = prevMap.get(p)!;
        }
        rev.reverse();
        return rev;
      }
      if (depth >= maxHops) continue;
      const nbs = this.nodeNeighbors.get(cur);
      if (!nbs) continue;
      for (const nb of nbs) {
        if (!prevMap.has(nb)) {
          prevMap.set(nb, cur);
          depthMap.set(nb, depth + 1);
          queue.push(nb);
        }
      }
    }
    return null;
  }

  collapseShortBypassChords(
    cellPath: ReadonlyArray<number>,
    settlementCells: ReadonlySet<number>,
  ): number[] {
    if (this.edges.size === 0 || cellPath.length < 3) return cellPath.slice();
    const { mesh, meta } = this.state;
    const out: number[] = [];
    let i = 0;
    while (i < cellPath.length) {
      const u = cellPath[i]!;
      out.push(u);
      if (i === cellPath.length - 1) break;
      if (!this.nodes.has(u) || this.edges.has(edgeKey(u, cellPath[i + 1]!))) {
        i++;
        continue;
      }
      // Scan forward along unbuilt interior cells until we hit another existing rail node (up to 7 hops)
      let j = i + 1;
      let hasNewSettlement = false;
      while (j < cellPath.length && !this.nodes.has(cellPath[j]!) && j - i <= 7) {
        if (settlementCells.has(cellPath[j]!)) {
          hasNewSettlement = true;
          break;
        }
        j++;
      }
      if (
        !hasNewSettlement &&
        j < cellPath.length &&
        j - i <= 7 &&
        this.nodes.has(cellPath[j]!)
      ) {
        const existingSub = this.findShortExistingSubpath(u, cellPath[j]!, (j - i) + 3);
        if (existingSub && existingSub.length >= 2) {
          let chordLen = 0;
          for (let k = i; k < j; k++) {
            chordLen += haversineMeters(
              mesh.cellLon[cellPath[k]!]!,
              mesh.cellLat[cellPath[k]!]!,
              mesh.cellLon[cellPath[k + 1]!]!,
              mesh.cellLat[cellPath[k + 1]!]!,
              meta.planetRadiusMeters,
            );
          }
          let existLen = 0;
          for (let k = 0; k < existingSub.length - 1; k++) {
            existLen += haversineMeters(
              mesh.cellLon[existingSub[k]!]!,
              mesh.cellLat[existingSub[k]!]!,
              mesh.cellLon[existingSub[k + 1]!]!,
              mesh.cellLat[existingSub[k + 1]!]!,
              meta.planetRadiusMeters,
            );
          }
          if (existLen <= chordLen * 1.95) {
            for (let k = 1; k < existingSub.length - 1; k++) {
              out.push(existingSub[k]!);
            }
            i = j;
            continue;
          }
        }
      }
      i++;
    }
    return out;
  }
}

interface EngineeredPathResult {
  path: number[];
  cost: number;
}

function findEngineeredRailPath(
  state: WorldState,
  heMetrics: HalfEdgeMetrics,
  startCell: number,
  goalCell: number,
  railState: PlanarRailGraphState,
  settlementCells: Set<number>,
  relaxedTurnPass: boolean = false,
): EngineeredPathResult | null {
  const { meta, mesh } = state;
  if (startCell === goalCell) return null;
  if (!isDryLandCell(state, startCell) || !isDryLandCell(state, goalCell)) return null;

  const totalHalfEdges = mesh.cellNeighborIds.length;
  const gScore = new Float64Array(totalHalfEdges).fill(Infinity);
  const cameFrom = new Int32Array(totalHalfEdges).fill(-1);
  const closed = new Uint8Array(totalHalfEdges);
  const { origin, validDry, distMeters, staticMultiplier, rawSlope } = heMetrics;

  const open = new MinHeap();
  const goalLon = mesh.cellLon[goalCell]!;
  const goalLat = mesh.cellLat[goalCell]!;
  const { nodeNx, nodeNy } = railState;
  const heuristicScale =
    railState.edges.size > 0 ? RAILWAY_ENGINEERING_RULES.sharedTrackCostMultiplier : 0.62;

  const computeStepCost = (he: number, u: number, v: number, turnAngleRad: number): number => {
    const compSlope =
      rawSlope[he]! *
      (1 + RAILWAY_ENGINEERING_RULES.curveGradeCompensationFactor * Math.sin(turnAngleRad * 0.5));
    const overRuling = Math.max(0, compSlope - RAILWAY_ENGINEERING_RULES.rulingGradient);
    const gradePenalty =
      1 + Math.pow(compSlope / 0.015, 2.0) + Math.pow(overRuling / 0.009, 3.0) * 0.42;

    const isSharedEdge = railState.edges.has(edgeKey(u, v));
    if (isSharedEdge) {
      // Track, bridges, and earthworks are already built — pay operational haulage cost only!
      return (
        distMeters[he]! *
        (1 + compSlope * 6.0) *
        RAILWAY_ENGINEERING_RULES.sharedTrackCostMultiplier
      );
    }

    const curvePenalty =
      turnAngleRad > 0
        ? 1 +
          2.5 * Math.pow(turnAngleRad / (Math.PI / 3), 2.5) +
          (turnAngleRad > RAILWAY_ENGINEERING_RULES.maxRunningDeflectionDeg * DEG_TO_RAD ? 9.0 : 0)
        : 1.0;

    let corridorFactor = 1.0;
    if (railState.nodes.has(u) && railState.nodes.has(v)) {
      corridorFactor = 36.0;
    } else if (
      (!railState.nodes.has(v) && railState.nearRailNodeCount[v]! >= 2) ||
      (!railState.nodes.has(u) && railState.nearRailNodeCount[u]! >= 2) ||
      (railState.nearRailCell[u] === 1 &&
        railState.nearRailCell[v] === 1 &&
        !railState.nodes.has(u) &&
        !railState.nodes.has(v))
    ) {
      corridorFactor = RAILWAY_ENGINEERING_RULES.parallelCorridorPenalty;
    }

    const throughStation =
      (settlementCells.has(v) && v !== goalCell) || (settlementCells.has(u) && u !== startCell);
    const stationSnap = throughStation ? 0.52 : 1.0;
    return (
      distMeters[he]! *
      staticMultiplier[he]! *
      gradePenalty *
      curvePenalty *
      corridorFactor *
      stationSnap
    );
  };

  const s0 = mesh.cellNeighborOffsets[startCell]!;
  const e0 = mesh.cellNeighborOffsets[startCell + 1]!;
  for (let he = s0; he < e0; he++) {
    if (!validDry[he]) continue;
    const nb = mesh.cellNeighborIds[he]!;
    if (railState.violatesStationSector(startCell, nb)) continue;
    if (railState.wouldCrossExisting(startCell, nb)) continue;
    if (nb === goalCell && railState.violatesStationSector(goalCell, startCell)) continue;

    const stepCost = computeStepCost(he, startCell, nb, 0);
    gScore[he] = stepCost;
    const h =
      haversineMeters(
        mesh.cellLon[nb]!,
        mesh.cellLat[nb]!,
        goalLon,
        goalLat,
        meta.planetRadiusMeters,
      ) * heuristicScale;
    open.push(he, stepCost + h);
  }

  const cosRelaxedLimit = Math.cos(124 * DEG_TO_RAD);

  while (open.size > 0) {
    const top = open.pop()!;
    const heIn = top.id;
    if (closed[heIn]) continue;
    closed[heIn] = 1;

    const prev = origin[heIn]!;
    const cur = mesh.cellNeighborIds[heIn]!;
    const curG = gScore[heIn]!;

    if (cur === goalCell) {
      const rev: number[] = [goalCell];
      let stepHe = heIn;
      while (stepHe !== -1) {
        rev.push(origin[stepHe]!);
        stepHe = cameFrom[stepHe]!;
      }
      rev.reverse();
      return { path: rev, cost: curG };
    }

    const v1x = nodeNx[cur]! - nodeNx[prev]!;
    const v1y = nodeNy[cur]! - nodeNy[prev]!;
    const l1 = Math.hypot(v1x, v1y);
    const inShared = railState.edges.has(edgeKey(prev, cur));

    const s = mesh.cellNeighborOffsets[cur]!;
    const e = mesh.cellNeighborOffsets[cur + 1]!;
    for (let heOut = s; heOut < e; heOut++) {
      if (!validDry[heOut] || closed[heOut]) continue;
      const nb = mesh.cellNeighborIds[heOut]!;
      if (nb === prev) continue;

      const v2x = nodeNx[nb]! - nodeNx[cur]!;
      const v2y = nodeNy[nb]! - nodeNy[cur]!;
      const l2 = Math.hypot(v2x, v2y);
      let cosTurn = 1;
      if (l1 > 1e-12 && l2 > 1e-12) {
        cosTurn = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
      }

      const outShared = railState.edges.has(edgeKey(cur, nb));
      const bothShared = inShared && outShared;
      const isTurnoutTransition = inShared !== outShared && railState.nodes.has(cur);
      const minCos =
        bothShared || relaxedTurnPass
          ? cosRelaxedLimit
          : isTurnoutTransition
            ? COS_MAX_JUNCTION
            : COS_MAX_RUNNING;

      if (cosTurn < minCos) continue;

      if (settlementCells.has(cur) && !outShared && railState.violatesStationSector(cur, nb)) {
        continue;
      }
      if (nb === goalCell && !outShared && railState.violatesStationSector(goalCell, cur)) {
        continue;
      }
      if (railState.wouldCrossExisting(cur, nb)) continue;

      const turnAngleRad = Math.acos(cosTurn);
      const tentativeG = curG + computeStepCost(heOut, cur, nb, turnAngleRad);
      if (tentativeG < gScore[heOut]!) {
        cameFrom[heOut] = heIn;
        gScore[heOut] = tentativeG;
        const h =
          haversineMeters(
            mesh.cellLon[nb]!,
            mesh.cellLat[nb]!,
            goalLon,
            goalLat,
            meta.planetRadiusMeters,
          ) * heuristicScale;
        open.push(heOut, tentativeG + h);
      }
    }
  }

  if (!relaxedTurnPass) {
    return findEngineeredRailPath(
      state,
      heMetrics,
      startCell,
      goalCell,
      railState,
      settlementCells,
      true,
    );
  }
  return null;
}

function computeDryLandComponents(state: WorldState): Int32Array {
  const { mesh } = state;
  const n = mesh.cellCount;
  const comp = new Int32Array(n).fill(-1);
  let nextComp = 0;

  for (let c = 0; c < n; c++) {
    if (comp[c] !== -1 || !isDryLandCell(state, c)) continue;
    const id = nextComp++;
    comp[c] = id;
    const queue = [c];
    for (let q = 0; q < queue.length; q++) {
      const cur = queue[q]!;
      const s = mesh.cellNeighborOffsets[cur]!;
      const e = mesh.cellNeighborOffsets[cur + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (comp[nb] === -1 && isDryLandCell(state, nb) && getSharedVoronoiEdge(mesh, cur, nb)) {
          comp[nb] = id;
          queue.push(nb);
        }
      }
    }
  }
  return comp;
}

interface MercPoint {
  x: number;
  y: number;
  hintCell: number;
}

interface CurveSeg {
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

function crossesBuiltCurves(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  built: ReadonlyArray<CurveSeg>,
): boolean {
  for (let i = 0; i < built.length; i++) {
    const s = built[i]!;
    if (segmentsProperlyCross2D(ax, ay, bx, by, s.ax, s.ay, s.bx, s.by)) return true;
  }
  return false;
}

function appendCurveSegs(pts: ReadonlyArray<MercPoint>, out: CurveSeg[]): void {
  for (let i = 0; i < pts.length - 1; i++) {
    out.push({
      ax: pts[i]!.x,
      ay: pts[i]!.y,
      bx: pts[i + 1]!.x,
      by: pts[i + 1]!.y,
    });
  }
}

function dryLandChaikinSmooth(
  state: WorldState,
  anchors: ReadonlyArray<MercPoint>,
  passes: number = 4,
  builtSegs: ReadonlyArray<CurveSeg> = [],
): MercPoint[] {
  if (anchors.length <= 2) return anchors.map((p) => ({ ...p }));
  let cur: MercPoint[] = anchors.map((p) => ({ ...p }));

  for (let pass = 0; pass < passes; pass++) {
    const m = cur.length;
    if (m <= 2) break;

    const alphaAtVertex = new Float64Array(m).fill(0.25);
    const cellR = new Int32Array(m).fill(-1);
    const cellQ = new Int32Array(m).fill(-1);

    for (let i = 1; i < m - 1; i++) {
      const prev = cur[i - 1]!;
      const mid = cur[i]!;
      const next = cur[i + 1]!;
      let chosenAlpha = 0.02;
      let chosenCR = mid.hintCell;
      let chosenCQ = mid.hintCell;

      for (const candAlpha of [0.25, 0.17, 0.11, 0.06, 0.03, 0.015]) {
        const rx = mid.x + (prev.x - mid.x) * candAlpha;
        const ry = mid.y + (prev.y - mid.y) * candAlpha;
        const qx = mid.x + (next.x - mid.x) * candAlpha;
        const qy = mid.y + (next.y - mid.y) * candAlpha;
        const cR = mercPointDryCell(state, rx, ry, mid.hintCell);
        const cQ = mercPointDryCell(state, qx, qy, mid.hintCell);
        if (
          cR >= 0 &&
          cQ >= 0 &&
          !crossesBuiltCurves(rx, ry, qx, qy, builtSegs) &&
          mercSegmentStaysDryLand(state, rx, ry, qx, qy, cR, 12)
        ) {
          chosenAlpha = candAlpha;
          chosenCR = cR;
          chosenCQ = cQ;
          break;
        }
      }
      alphaAtVertex[i] = chosenAlpha;
      cellR[i] = chosenCR;
      cellQ[i] = chosenCQ;
    }

    const nextPts: MercPoint[] = [{ ...cur[0]! }];
    for (let i = 0; i < m - 1; i++) {
      const p0 = cur[i]!;
      const p1 = cur[i + 1]!;
      if (i > 0) {
        const a0 = alphaAtVertex[i]!;
        nextPts.push({
          x: p0.x + (p1.x - p0.x) * a0,
          y: p0.y + (p1.y - p0.y) * a0,
          hintCell: cellQ[i]! >= 0 ? cellQ[i]! : p0.hintCell,
        });
      }
      if (i < m - 2) {
        const a1 = alphaAtVertex[i + 1]!;
        nextPts.push({
          x: p1.x + (p0.x - p1.x) * a1,
          y: p1.y + (p0.y - p1.y) * a1,
          hintCell: cellR[i + 1]! >= 0 ? cellR[i + 1]! : p1.hintCell,
        });
      }
    }
    nextPts.push({ ...cur[m - 1]! });
    cur = nextPts;
  }

  return cur;
}

function roundResidualCornersMercator(
  state: WorldState,
  pts: ReadonlyArray<MercPoint>,
  maxAllowedDeg: number = 9.8,
  builtSegs: ReadonlyArray<CurveSeg> = [],
): MercPoint[] {
  let smoothed = pts.slice();
  for (let pass = 0; pass < 6; pass++) {
    let hadSharp = false;
    const refined: MercPoint[] = [smoothed[0]!];
    for (let i = 1; i < smoothed.length - 1; i++) {
      const a = smoothed[i - 1]!;
      const b = smoothed[i]!;
      const c = smoothed[i + 1]!;
      const deflDeg = deflectionDeg3(a.x, a.y, b.x, b.y, c.x, c.y);
      if (deflDeg > maxAllowedDeg) {
        let rounded = false;
        for (const alpha of [0.32, 0.22, 0.14, 0.08, 0.04, 0.015]) {
          const q1x = b.x + (a.x - b.x) * alpha;
          const q1y = b.y + (a.y - b.y) * alpha;
          const q2x = b.x + (c.x - b.x) * alpha;
          const q2y = b.y + (c.y - b.y) * alpha;
          const c1 = mercPointDryCell(state, q1x, q1y, b.hintCell);
          const c2 = mercPointDryCell(state, q2x, q2y, b.hintCell);
          if (
            c1 >= 0 &&
            c2 >= 0 &&
            !crossesBuiltCurves(q1x, q1y, q2x, q2y, builtSegs) &&
            mercSegmentStaysDryLand(state, q1x, q1y, q2x, q2y, c1, 8)
          ) {
            refined.push(
              { x: q1x, y: q1y, hintCell: c1 },
              { x: q2x, y: q2y, hintCell: c2 },
            );
            rounded = true;
            hadSharp = true;
            break;
          }
        }
        if (!rounded) {
          refined.push(b);
        }
      } else {
        refined.push(b);
      }
    }
    refined.push(smoothed[smoothed.length - 1]!);
    smoothed = refined;
    if (!hadSharp) break;
  }
  return smoothed;
}

function buildSmoothChainMercator(
  state: WorldState,
  cellChain: ReadonlyArray<number>,
  nodeNx: Float64Array,
  nodeNy: Float64Array,
  startTangent: [number, number] | null,
  endTangent: [number, number] | null,
  builtSegs: ReadonlyArray<CurveSeg> = [],
): MercPoint[] {
  const { mesh } = state;
  const raw: MercPoint[] = [];

  for (let i = 0; i < cellChain.length; i++) {
    const c = cellChain[i]!;
    const pCurr: MercPoint = { x: nodeNx[c]!, y: nodeNy[c]!, hintCell: c };
    if (i > 0) {
      const prev = raw[raw.length - 1]!;
      if (!mercSegmentStaysDryLand(state, prev.x, prev.y, pCurr.x, pCurr.y, prev.hintCell, 12)) {
        const edge = getSharedVoronoiEdge(mesh, cellChain[i - 1]!, c);
        if (edge) {
          for (const alpha of [0.5, 0.35, 0.65, 0.2, 0.8]) {
            const ex = edge.v0[0] + (edge.v1[0] - edge.v0[0]) * alpha;
            const ey = edge.v0[1] + (edge.v1[1] - edge.v0[1]) * alpha;
            const [mx, my] = lonLatToMercatorNormalized(ex, ey);
            const cMid = mercPointDryCell(state, mx, my, prev.hintCell);
            if (
              cMid >= 0 &&
              mercSegmentStaysDryLand(state, prev.x, prev.y, mx, my, prev.hintCell, 10) &&
              mercSegmentStaysDryLand(state, mx, my, pCurr.x, pCurr.y, c, 10)
            ) {
              raw.push({ x: mx, y: my, hintCell: cMid });
              break;
            }
          }
        }
      }
    }
    raw.push(pCurr);
  }

  for (let pass = 0; pass < 3; pass++) {
    for (let i = 1; i < raw.length - 1; i++) {
      const prev = raw[i - 1]!;
      const curr = raw[i]!;
      const next = raw[i + 1]!;
      const rx = curr.x * 0.44 + (prev.x + next.x) * 0.28;
      const ry = curr.y * 0.44 + (prev.y + next.y) * 0.28;
      const cR = mercPointDryCell(state, rx, ry, curr.hintCell);
      if (
        cR >= 0 &&
        !crossesBuiltCurves(prev.x, prev.y, rx, ry, builtSegs) &&
        !crossesBuiltCurves(rx, ry, next.x, next.y, builtSegs) &&
        mercSegmentStaysDryLand(state, prev.x, prev.y, rx, ry, prev.hintCell, 10) &&
        mercSegmentStaysDryLand(state, rx, ry, next.x, next.y, cR, 10)
      ) {
        curr.x = rx;
        curr.y = ry;
        curr.hintCell = cR;
      }
    }
  }

  const withHandles: MercPoint[] = [raw[0]!];
  if (startTangent && raw.length >= 2) {
    const p0 = raw[0]!;
    const p1 = raw[1]!;
    const segLen = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    let addedStart = false;
    for (const frac of [0.34, 0.22, 0.13, 0.07, 0.035, 0.016, 0.007, 0.003]) {
      const hx = p0.x + startTangent[0] * segLen * frac;
      const hy = p0.y + startTangent[1] * segLen * frac;
      const cH = mercPointDryCell(state, hx, hy, p0.hintCell);
      if (
        cH >= 0 &&
        !crossesBuiltCurves(p0.x, p0.y, hx, hy, builtSegs) &&
        !crossesBuiltCurves(hx, hy, p1.x, p1.y, builtSegs) &&
        mercSegmentStaysDryLand(state, p0.x, p0.y, hx, hy, p0.hintCell, 8) &&
        mercSegmentStaysDryLand(state, hx, hy, p1.x, p1.y, cH, 10)
      ) {
        withHandles.push({ x: hx, y: hy, hintCell: cH });
        addedStart = true;
        break;
      }
    }
    if (!addedStart) {
      withHandles.push({
        x: p0.x + startTangent[0] * segLen * 0.002,
        y: p0.y + startTangent[1] * segLen * 0.002,
        hintCell: p0.hintCell,
      });
    }
  }

  for (let i = 1; i < raw.length - 1; i++) {
    withHandles.push(raw[i]!);
  }

  if (endTangent && raw.length >= 2) {
    const pPrev = withHandles[withHandles.length - 1]!;
    const pLast = raw[raw.length - 1]!;
    const segLen = Math.hypot(pLast.x - pPrev.x, pLast.y - pPrev.y);
    let addedEnd = false;
    for (const frac of [0.34, 0.22, 0.13, 0.07, 0.035, 0.016, 0.007, 0.003]) {
      const hx = pLast.x - endTangent[0] * segLen * frac;
      const hy = pLast.y - endTangent[1] * segLen * frac;
      const cH = mercPointDryCell(state, hx, hy, pLast.hintCell);
      if (
        cH >= 0 &&
        !crossesBuiltCurves(pPrev.x, pPrev.y, hx, hy, builtSegs) &&
        !crossesBuiltCurves(hx, hy, pLast.x, pLast.y, builtSegs) &&
        mercSegmentStaysDryLand(state, pPrev.x, pPrev.y, hx, hy, pPrev.hintCell, 10) &&
        mercSegmentStaysDryLand(state, hx, hy, pLast.x, pLast.y, pLast.hintCell, 8)
      ) {
        withHandles.push({ x: hx, y: hy, hintCell: cH });
        addedEnd = true;
        break;
      }
    }
    if (!addedEnd) {
      withHandles.push({
        x: pLast.x - endTangent[0] * segLen * 0.002,
        y: pLast.y - endTangent[1] * segLen * 0.002,
        hintCell: pLast.hintCell,
      });
    }
  }
  withHandles.push(raw[raw.length - 1]!);

  const smoothed = roundResidualCornersMercator(
    state,
    dryLandChaikinSmooth(state, withHandles, 4, builtSegs),
    9.8,
    builtSegs,
  );

  const minTargetCount = Math.max(8, (cellChain.length - 1) * 5 + 2);
  let result =
    smoothed.length <= minTargetCount * 2
      ? smoothed
      : (() => {
          const stride = Math.max(1, Math.floor(smoothed.length / (minTargetCount * 1.6)));
          const compact: MercPoint[] = [smoothed[0]!, smoothed[1]!];
          for (let i = 2; i < smoothed.length - 2; i++) {
            const prev = compact[compact.length - 1]!;
            const curr = smoothed[i]!;
            const next = smoothed[i + 1]!;
            const defl = deflectionDeg3(prev.x, prev.y, curr.x, curr.y, next.x, next.y);
            if (i % stride === 0 || defl > 2.0) {
              compact.push(curr);
            }
          }
          compact.push(smoothed[smoothed.length - 2]!, smoothed[smoothed.length - 1]!);
          return roundResidualCornersMercator(state, compact, 9.8);
        })();

  while (result.length < minTargetCount && result.length >= 2) {
    const expanded: MercPoint[] = [result[0]!];
    for (let i = 0; i < result.length - 1; i++) {
      const a = result[i]!;
      const b = result[i + 1]!;
      expanded.push({ x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5, hintCell: a.hintCell }, b);
    }
    result = expanded;
  }
  return result;
}

function buildCubicTurnoutArcMercator(
  state: WorldState,
  prevBeforeP0: MercPoint,
  p0: MercPoint,
  dir0: [number, number],
  junctionPt: MercPoint,
  p1: MercPoint,
  dir1: [number, number],
  nextAfterP1: MercPoint,
  steps: number = 28,
  builtSegs: ReadonlyArray<CurveSeg> = [],
): MercPoint[] | null {
  const leg0 = Math.hypot(junctionPt.x - p0.x, junctionPt.y - p0.y);
  const leg1 = Math.hypot(p1.x - junctionPt.x, p1.y - junctionPt.y);
  const chord = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  if (chord < 1e-9 || leg0 < 1e-9 || leg1 < 1e-9) return null;

  for (const scale of [0.58, 0.45, 0.34, 0.24, 0.16]) {
    const h0 = leg0 * scale;
    const h1 = leg1 * scale;
    const c1x = p0.x + dir0[0] * h0;
    const c1y = p0.y + dir0[1] * h0;
    const c2x = p1.x - dir1[0] * h1;
    const c2y = p1.y - dir1[1] * h1;

    const pts: MercPoint[] = [{ ...p0 }];
    let allDry = true;

    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const u = 1 - t;
      const x =
        u * u * u * p0.x +
        3 * u * u * t * c1x +
        3 * u * t * t * c2x +
        t * t * t * p1.x;
      const y =
        u * u * u * p0.y +
        3 * u * u * t * c1y +
        3 * u * t * t * c2y +
        t * t * t * p1.y;
      const prev = pts[pts.length - 1]!;
      const cPt = mercPointDryCell(state, x, y, prev.hintCell);
      if (
        cPt < 0 ||
        crossesBuiltCurves(prev.x, prev.y, x, y, builtSegs) ||
        !mercSegmentStaysDryLand(state, prev.x, prev.y, x, y, prev.hintCell, 6)
      ) {
        allDry = false;
        break;
      }
      pts.push({ x, y, hintCell: cPt });
    }

    if (!allDry) continue;

    // Check EVERY vertex including switch heels at p0 and p1!
    let maxDefl = Math.max(
      deflectionDeg3(prevBeforeP0.x, prevBeforeP0.y, p0.x, p0.y, pts[1]!.x, pts[1]!.y),
      deflectionDeg3(
        pts[pts.length - 2]!.x,
        pts[pts.length - 2]!.y,
        p1.x,
        p1.y,
        nextAfterP1.x,
        nextAfterP1.y,
      ),
    );
    for (let i = 1; i < pts.length - 1; i++) {
      const defl = deflectionDeg3(
        pts[i - 1]!.x,
        pts[i - 1]!.y,
        pts[i]!.x,
        pts[i]!.y,
        pts[i + 1]!.x,
        pts[i + 1]!.y,
      );
      if (defl > maxDefl) maxDefl = defl;
    }
    if (maxDefl <= 10.5) return pts;
    const locallyRounded = roundResidualCornersMercator(
      state,
      [prevBeforeP0, ...pts, nextAfterP1],
      9.8,
      builtSegs,
    );
    if (locallyRounded.length >= 4) {
      let roundedMax = 0;
      for (let i = 1; i < locallyRounded.length - 1; i++) {
        const d = deflectionDeg3(
          locallyRounded[i - 1]!.x,
          locallyRounded[i - 1]!.y,
          locallyRounded[i]!.x,
          locallyRounded[i]!.y,
          locallyRounded[i + 1]!.x,
          locallyRounded[i + 1]!.y,
        );
        if (d > roundedMax) roundedMax = d;
      }
      if (roundedMax <= 12.5) {
        return locallyRounded.slice(1, locallyRounded.length - 1);
      }
    }
  }

  return null;
}

function spliceSmoothTurnoutMercator(
  state: WorldState,
  ptsToJunction: ReadonlyArray<MercPoint>,
  ptsFromJunction: ReadonlyArray<MercPoint>,
  builtSegs: ReadonlyArray<CurveSeg> = [],
): MercPoint[] | null {
  if (ptsToJunction.length < 4 || ptsFromJunction.length < 4) return null;
  const jPt = ptsFromJunction[0]!;

  let totalToLen = 0;
  for (let i = 0; i < ptsToJunction.length - 1; i++) {
    totalToLen += Math.hypot(
      ptsToJunction[i + 1]!.x - ptsToJunction[i]!.x,
      ptsToJunction[i + 1]!.y - ptsToJunction[i]!.y,
    );
  }
  let totalFromLen = 0;
  for (let i = 0; i < ptsFromJunction.length - 1; i++) {
    totalFromLen += Math.hypot(
      ptsFromJunction[i + 1]!.x - ptsFromJunction[i]!.x,
      ptsFromJunction[i + 1]!.y - ptsFromJunction[i]!.y,
    );
  }
  const maxArm = Math.min(totalToLen * 0.44, totalFromLen * 0.44, 0.018);

  const pickIndexBackByArc = (targetDist: number): number => {
    let acc = 0;
    for (let i = ptsToJunction.length - 1; i >= 2; i--) {
      acc += Math.hypot(
        ptsToJunction[i]!.x - ptsToJunction[i - 1]!.x,
        ptsToJunction[i]!.y - ptsToJunction[i - 1]!.y,
      );
      if (acc >= targetDist) return i - 1;
    }
    return Math.max(1, ptsToJunction.length - 2);
  };

  const pickIndexFwdByArc = (targetDist: number): number => {
    let acc = 0;
    for (let i = 0; i < ptsFromJunction.length - 2; i++) {
      acc += Math.hypot(
        ptsFromJunction[i + 1]!.x - ptsFromJunction[i]!.x,
        ptsFromJunction[i + 1]!.y - ptsFromJunction[i]!.y,
      );
      if (acc >= targetDist) return i + 1;
    }
    return Math.min(ptsFromJunction.length - 2, 1);
  };

  for (const armScale of [1.0, 0.72, 0.48, 0.28]) {
    const targetArm = maxArm * armScale;
    const idxW0 = pickIndexBackByArc(targetArm);
    const fwd = pickIndexFwdByArc(targetArm);
    const w0 = ptsToJunction[idxW0]!;
    const w0Prev = ptsToJunction[idxW0 - 1]!;
    const dirW0 = unitVec(w0.x - w0Prev.x, w0.y - w0Prev.y);

    const w1 = ptsFromJunction[fwd]!;
    const w1Next = ptsFromJunction[fwd + 1]!;
    const dirW1 = unitVec(w1Next.x - w1.x, w1Next.y - w1.y);

    const arc = buildCubicTurnoutArcMercator(
      state,
      w0Prev,
      w0,
      dirW0,
      jPt,
      w1,
      dirW1,
      w1Next,
      28,
      builtSegs,
    );
    if (arc) {
      return [...ptsToJunction.slice(0, idxW0), ...arc, ...ptsFromJunction.slice(fwd + 1)];
    }
  }

  // Tight coastal junction fallback: round only the immediate 3-point junction collar,
  // preserving 100% bit-exact shared trunk & branch endpoints!
  const collar = roundResidualCornersMercator(
    state,
    [
      ptsToJunction[ptsToJunction.length - 3]!,
      ptsToJunction[ptsToJunction.length - 2]!,
      jPt,
      ptsFromJunction[1]!,
      ptsFromJunction[2]!,
    ],
    9.5,
    builtSegs,
  );
  return [
    ...ptsToJunction.slice(0, ptsToJunction.length - 3),
    ...collar,
    ...ptsFromJunction.slice(3),
  ];
}

function mercPointsToLonLatFloat32(
  pts: ReadonlyArray<MercPoint>,
  exactStart: Point2D,
  exactEnd: Point2D,
  minPointCount: number,
): Float32Array {
  let working = pts.slice();
  if (working.length < minPointCount && working.length >= 4) {
    // Subdivide ONLY interior mid-span points (never touching endpoint neighbor [1] or [last-2]!)
    while (working.length < minPointCount) {
      const expanded: MercPoint[] = [working[0]!, working[1]!];
      for (let i = 1; i < working.length - 2; i++) {
        const a = working[i]!;
        const b = working[i + 1]!;
        expanded.push({ x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5, hintCell: a.hintCell }, b);
      }
      expanded.push(working[working.length - 1]!);
      working = expanded;
    }
  }

  const out = new Float32Array(working.length * 2);
  for (let i = 0; i < working.length; i++) {
    if (i === 0) {
      out[0] = Math.fround(exactStart[0]);
      out[1] = Math.fround(exactStart[1]);
    } else if (i === working.length - 1) {
      out[i * 2] = Math.fround(exactEnd[0]);
      out[i * 2 + 1] = Math.fround(exactEnd[1]);
    } else {
      const [lon, lat] = mercatorNormalizedToLonLat(working[i]!.x, working[i]!.y);
      out[i * 2] = Math.fround(lon);
      out[i * 2 + 1] = Math.fround(lat);
    }
  }
  return out;
}

export function generateEngineeredRailRoutes(
  state: WorldState,
  orderedSettlements: ReadonlyArray<Settlement>,
  riverThreshold: number,
  startRouteId: number,
  existingPinnedRailRoutes: ReadonlyArray<Route>,
): Route[] {
  const { meta, mesh, cells } = state;
  if (orderedSettlements.length < 2) return [];

  const settlementByCell = new Map<number, Settlement>();
  for (const s of orderedSettlements) {
    if (!settlementByCell.has(s.cellId)) {
      settlementByCell.set(s.cellId, s);
    }
  }
  const settlementCells = new Set<number>(settlementByCell.keys());

  const nodeNx = new Float64Array(mesh.cellCount);
  const nodeNy = new Float64Array(mesh.cellCount);
  for (let c = 0; c < mesh.cellCount; c++) {
    const s = settlementByCell.get(c);
    const [nx, ny] = s
      ? lonLatToMercatorNormalized(s.lon, s.lat)
      : lonLatToMercatorNormalized(mesh.cellLon[c]!, mesh.cellLat[c]!);
    nodeNx[c] = nx;
    nodeNy[c] = ny;
  }

  const heMetrics = precomputeHalfEdgeMetrics(state, riverThreshold);
  const railGraph = new PlanarRailGraphState(state, nodeNx, nodeNy);
  for (const r of existingPinnedRailRoutes) {
    railGraph.addPath(Array.from(r.cellPath));
  }

  const capitals = orderedSettlements.filter((s) => s.administrativeTier === 'capital');
  const provincials = orderedSettlements.filter((s) => s.administrativeTier === 'provincial');
  const municipalCandidates = orderedSettlements
    .filter((s) => s.administrativeTier === 'municipal')
    .map((s) => {
      const elev = cells.elevationMeters[s.cellId]!;
      const miningBonus = elev > 480 ? 0.38 : 0;
      const riverBonus = Math.min(0.35, cells.runoffFlux[s.cellId]! / 35);
      const popScore = s.population > 500 ? s.population / 18_000 : 0;
      return {
        s,
        score: scoreCellHabitability(state, s.cellId) + miningBonus + riverBonus + popScore,
      };
    })
    .sort((x, y) => y.score - x.score || x.s.id - y.s.id)
    .slice(0, 6)
    .map((x) => x.s);

  const hubIdSet = new Set<number>([
    ...capitals.map((s) => s.id),
    ...provincials.map((s) => s.id),
    ...municipalCandidates.map((s) => s.id),
  ]);
  if (hubIdSet.size < 8) {
    for (const s of orderedSettlements) {
      if (hubIdSet.size >= Math.min(8, orderedSettlements.length)) break;
      hubIdSet.add(s.id);
    }
  }

  const landComp = computeDryLandComponents(state);
  const hubsByComp = new Map<number, Settlement[]>();
  for (const s of orderedSettlements) {
    if (!hubIdSet.has(s.id)) continue;
    const comp = landComp[s.cellId]!;
    if (comp < 0) continue;
    const list = hubsByComp.get(comp) ?? [];
    list.push(s);
    hubsByComp.set(comp, list);
  }

  const rawCorridors: number[][] = [];
  const connectedHubIds = new Set<number>();
  for (const r of existingPinnedRailRoutes) {
    connectedHubIds.add(r.fromSettlementId);
    connectedHubIds.add(r.toSettlementId);
  }

  for (const [, compHubs] of hubsByComp.entries()) {
    if (compHubs.length < 2) continue;

    const compCapitals = compHubs.filter((s) => s.administrativeTier === 'capital');
    const trunkTerminals: Settlement[] = [...compCapitals];
    if (trunkTerminals.length < Math.min(4, compHubs.length)) {
      for (const s of compHubs) {
        if (trunkTerminals.length >= Math.min(5, compHubs.length)) break;
        if (!trunkTerminals.some((t) => t.id === s.id)) {
          trunkTerminals.push(s);
        }
      }
    }

    if (trunkTerminals.length >= 2) {
      const inTree = new Set<number>([trunkTerminals[0]!.id]);
      const markPathSettlements = (path: ReadonlyArray<number>): void => {
        for (const cid of path) {
          const s = settlementByCell.get(cid);
          if (s && trunkTerminals.some((t) => t.id === s.id)) {
            inTree.add(s.id);
          }
          if (s) connectedHubIds.add(s.id);
        }
      };

      let guard = 0;
      while (inTree.size < trunkTerminals.length && guard++ < trunkTerminals.length + 4) {
        // Evaluate top candidate bridge pairs sorted by Euclidean distance first
        const candidateBridges: Array<{ src: Settlement; target: Settlement; geoDist: number }> =
          [];
        for (const target of trunkTerminals) {
          if (inTree.has(target.id)) continue;
          let bestSrc: Settlement | null = null;
          let secondSrc: Settlement | null = null;
          let bestD = Infinity;
          let secondD = Infinity;
          for (const src of trunkTerminals) {
            if (!inTree.has(src.id)) continue;
            const d = haversineMeters(
              src.lon,
              src.lat,
              target.lon,
              target.lat,
              meta.planetRadiusMeters,
            );
            if (d < bestD) {
              secondD = bestD;
              secondSrc = bestSrc;
              bestD = d;
              bestSrc = src;
            } else if (d < secondD) {
              secondD = d;
              secondSrc = src;
            }
          }
          if (bestSrc) candidateBridges.push({ src: bestSrc, target, geoDist: bestD });
          if (secondSrc && secondD < bestD * 1.3) {
            candidateBridges.push({ src: secondSrc, target, geoDist: secondD });
          }
        }
        candidateBridges.sort((a, b) => a.geoDist - b.geoDist);

        let bestRes: EngineeredPathResult | null = null;
        let bestTarget: Settlement | null = null;
        for (const { src, target } of candidateBridges.slice(0, 4)) {
          const res = findEngineeredRailPath(
            state,
            heMetrics,
            src.cellId,
            target.cellId,
            railGraph,
            settlementCells,
          );
          if (res && (!bestRes || res.cost < bestRes.cost)) {
            bestRes = res;
            bestTarget = target;
          }
        }

        // If top-4 geo bridges all failed (rare isthmus), fall back to full scan
        if (!bestRes) {
          for (const { src, target } of candidateBridges.slice(4)) {
            const res = findEngineeredRailPath(
              state,
              heMetrics,
              src.cellId,
              target.cellId,
              railGraph,
              settlementCells,
            );
            if (res) {
              bestRes = res;
              bestTarget = target;
              break;
            }
          }
        }

        if (!bestRes || !bestTarget) break;
        const cleanTrunkPath = railGraph.collapseShortBypassChords(bestRes.path, settlementCells);
        railGraph.addPath(cleanTrunkPath);
        rawCorridors.push(cleanTrunkPath);
        inTree.add(bestTarget.id);
        markPathSettlements(cleanTrunkPath);
      }

      if (compCapitals.length >= 3) {
        const crossPairs: Array<{ a: Settlement; b: Settlement; geoDist: number }> = [];
        for (let i = 0; i < compCapitals.length; i++) {
          for (let j = i + 1; j < compCapitals.length; j++) {
            const a = compCapitals[i]!;
            const b = compCapitals[j]!;
            if (a.polityId === b.polityId) continue;
            crossPairs.push({
              a,
              b,
              geoDist: haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters),
            });
          }
        }
        crossPairs.sort((x, y) => x.geoDist - y.geoDist);

        const currentRailCellDist = (startC: number, goalC: number): number => {
          if (!railGraph.nodes.has(startC) || !railGraph.nodes.has(goalC)) return Infinity;
          const distMap = new Map<number, number>([[startC, 0]]);
          const pq = new MinHeap();
          pq.push(startC, 0);
          while (pq.size > 0) {
            const top = pq.pop()!;
            if (top.id === goalC) return top.key;
            if (top.key > (distMap.get(top.id) ?? Infinity) + 1e-3) continue;
            const nbs = railGraph.nodeNeighbors.get(top.id);
            if (!nbs) continue;
            for (const nb of nbs) {
              const d =
                top.key +
                haversineMeters(
                  mesh.cellLon[top.id]!,
                  mesh.cellLat[top.id]!,
                  mesh.cellLon[nb]!,
                  mesh.cellLat[nb]!,
                  meta.planetRadiusMeters,
                );
              if (d < (distMap.get(nb) ?? Infinity)) {
                distMap.set(nb, d);
                pq.push(nb, d);
              }
            }
          }
          return Infinity;
        };

        let chordsAdded = 0;
        for (const { a, b, geoDist } of crossPairs.slice(0, 4)) {
          if (chordsAdded >= 2) break;
          const existingDist = currentRailCellDist(a.cellId, b.cellId);
          if (existingDist <= geoDist * 1.9) continue;
          const res = findEngineeredRailPath(
            state,
            heMetrics,
            a.cellId,
            b.cellId,
            railGraph,
            settlementCells,
          );
          if (!res) continue;
          const cleanChordPath = railGraph.collapseShortBypassChords(res.path, settlementCells);
          railGraph.addPath(cleanChordPath);
          rawCorridors.push(cleanChordPath);
          markPathSettlements(cleanChordPath);
          chordsAdded++;
        }
      }
    }

    const feederLimit = Math.min(7, Math.max(3, Math.floor(compHubs.length * 0.38)));
    let feedersAdded = 0;
    for (const feeder of compHubs) {
      if (feedersAdded >= feederLimit) break;
      if (connectedHubIds.has(feeder.id) || railGraph.nodes.has(feeder.cellId)) continue;

      const anchorCandidates = compHubs
        .filter(
          (h) => h.id !== feeder.id && (connectedHubIds.has(h.id) || railGraph.nodes.has(h.cellId)),
        )
        .map((h) => ({
          h,
          d: haversineMeters(feeder.lon, feeder.lat, h.lon, h.lat, meta.planetRadiusMeters),
        }))
        .sort((a, b) => a.d - b.d)
        .slice(0, 2);

      let bestFeeder: EngineeredPathResult | null = null;
      for (const { h } of anchorCandidates) {
        const res = findEngineeredRailPath(
          state,
          heMetrics,
          feeder.cellId,
          h.cellId,
          railGraph,
          settlementCells,
        );
        if (res && (!bestFeeder || res.cost < bestFeeder.cost)) {
          bestFeeder = res;
        }
      }
      if (bestFeeder) {
        const cleanFeederPath = railGraph.collapseShortBypassChords(
          bestFeeder.path,
          settlementCells,
        );
        railGraph.addPath(cleanFeederPath);
        rawCorridors.push(cleanFeederPath);
        connectedHubIds.add(feeder.id);
        for (const cid of cleanFeederPath) {
          const s = settlementByCell.get(cid);
          if (s) connectedHubIds.add(s.id);
        }
        feedersAdded++;
      }
    }
  }

  if (railGraph.edges.size === 0) return [];

  const isTopoNode = new Set<number>();
  for (const [cell, nbs] of railGraph.nodeNeighbors.entries()) {
    if (nbs.size !== 2 || settlementByCell.has(cell)) {
      isTopoNode.add(cell);
    }
  }

  interface ElementaryChain {
    id: number;
    u: number;
    v: number;
    cells: number[];
    dirAtU: [number, number];
    dirAtV: [number, number];
    smoothedMerc?: MercPoint[];
  }

  const chains: ElementaryChain[] = [];
  const visitedUndirectedEdges = new Set<string>();
  const incidentChainsByNode = new Map<number, ElementaryChain[]>();

  const sortedTopoNodes = [...isTopoNode].sort((a, b) => a - b);
  for (const startNode of sortedTopoNodes) {
    const nbs = [...(railGraph.nodeNeighbors.get(startNode) ?? [])].sort((a, b) => a - b);
    for (const firstStep of nbs) {
      const firstKey = edgeKey(startNode, firstStep);
      if (visitedUndirectedEdges.has(firstKey)) continue;

      const chainCells: number[] = [startNode, firstStep];
      visitedUndirectedEdges.add(firstKey);
      let prev = startNode;
      let curr = firstStep;

      while (!isTopoNode.has(curr)) {
        const currNbs = railGraph.nodeNeighbors.get(curr);
        if (!currNbs) break;
        let next = -1;
        for (const cand of currNbs) {
          if (cand !== prev && !visitedUndirectedEdges.has(edgeKey(curr, cand))) {
            next = cand;
            break;
          }
        }
        if (next === -1) break;
        visitedUndirectedEdges.add(edgeKey(curr, next));
        chainCells.push(next);
        prev = curr;
        curr = next;
      }

      const endNode = chainCells[chainCells.length - 1]!;
      const c1 = chainCells[1]!;
      const cPenult = chainCells[chainCells.length - 2]!;
      const ch: ElementaryChain = {
        id: chains.length,
        u: startNode,
        v: endNode,
        cells: chainCells,
        dirAtU: unitVec(nodeNx[c1]! - nodeNx[startNode]!, nodeNy[c1]! - nodeNy[startNode]!),
        dirAtV: unitVec(nodeNx[cPenult]! - nodeNx[endNode]!, nodeNy[cPenult]! - nodeNy[endNode]!),
      };
      chains.push(ch);

      const listU = incidentChainsByNode.get(startNode) ?? [];
      listU.push(ch);
      incidentChainsByNode.set(startNode, listU);
      const listV = incidentChainsByNode.get(endNode) ?? [];
      listV.push(ch);
      incidentChainsByNode.set(endNode, listV);
    }
  }

  const outwardDirOfChainAt = (ch: ElementaryChain, node: number): [number, number] =>
    ch.u === node ? ch.dirAtU : ch.dirAtV;

  const chainTangentLeavingNode = new Map<string, [number, number]>();
  const nodeAxisByCell = new Map<number, [number, number]>();
  const mainlinePairByJunction = new Map<number, [ElementaryChain, ElementaryChain]>();

  const resolveStationLeaveTangent = (
    stationCell: number,
    nextCell: number,
  ): [number, number] | null => {
    const axis = nodeAxisByCell.get(stationCell);
    if (!axis) return null;
    const dir = unitVec(nodeNx[nextCell]! - nodeNx[stationCell]!, nodeNy[nextCell]! - nodeNy[stationCell]!);
    const dot = dir[0] * axis[0] + dir[1] * axis[1];
    const sign = dot >= 0 ? 1 : -1;
    return [axis[0] * sign, axis[1] * sign];
  };

  // Map "chainId:stationNode" -> trunk chain whose station throat `chainId` shares at degree>=3 stations
  const stationThroatParent = new Map<string, ElementaryChain>();

  for (const [node, inc] of incidentChainsByNode.entries()) {
    if (inc.length <= 1) continue;

    let bestPair: [ElementaryChain, ElementaryChain] = [inc[0]!, inc[1]!];
    let minDot = Infinity;
    for (let i = 0; i < inc.length; i++) {
      const d1 = outwardDirOfChainAt(inc[i]!, node);
      for (let j = i + 1; j < inc.length; j++) {
        const d2 = outwardDirOfChainAt(inc[j]!, node);
        const dot = d1[0] * d2[0] + d1[1] * d2[1];
        if (dot < minDot) {
          minDot = dot;
          bestPair = [inc[i]!, inc[j]!];
        }
      }
    }

    const [chA, chB] = bestPair;
    const uA = outwardDirOfChainAt(chA, node);
    const uB = outwardDirOfChainAt(chB, node);

    // If all incident tracks at a settlement depart within a single <75.5° sector (acute Y-throat, e.g. coastal/peninsula terminal),
    // share a single station throat along their bisector instead of forcing an S-hook back toward water/hills!
    if (settlementByCell.has(node) && minDot > 0.25) {
      const throatDir = unitVec(uA[0] + uB[0], uA[1] + uB[1]);
      nodeAxisByCell.set(node, throatDir);
      chainTangentLeavingNode.set(`${chA.id}:${node}`, throatDir);
      for (const chOther of inc) {
        if (chOther.id === chA.id) continue;
        chainTangentLeavingNode.set(`${chOther.id}:${node}`, throatDir);
        stationThroatParent.set(`${chOther.id}:${node}`, chA);
      }
      continue;
    }

    let axis = unitVec(uB[0] - uA[0], uB[1] - uA[1]);
    if (Math.hypot(uB[0] - uA[0], uB[1] - uA[1]) < 1e-6) {
      axis = [-uA[1], uA[0]];
    }
    nodeAxisByCell.set(node, axis);

    if (!settlementByCell.has(node) && inc.length >= 3) {
      mainlinePairByJunction.set(node, [chA, chB]);
    }

    const leaveA: [number, number] = [-axis[0], -axis[1]];
    const leaveB: [number, number] = [axis[0], axis[1]];
    chainTangentLeavingNode.set(`${chA.id}:${node}`, leaveA);
    chainTangentLeavingNode.set(`${chB.id}:${node}`, leaveB);

    if (settlementByCell.has(node) && inc.length >= 3) {
      for (const chOther of inc) {
        if (chOther.id === chA.id || chOther.id === chB.id) continue;
        const uO = outwardDirOfChainAt(chOther, node);
        const dotAxis = uO[0] * axis[0] + uO[1] * axis[1];
        const parent = dotAxis >= 0 ? chB : chA;
        const parentLeave = dotAxis >= 0 ? leaveB : leaveA;
        chainTangentLeavingNode.set(`${chOther.id}:${node}`, parentLeave);
        stationThroatParent.set(`${chOther.id}:${node}`, parent);
      }
    }
  }

  const builtCurveSegs: CurveSeg[] = [];
  const spliceSharedStationThroat = (
    parentFromStation: ReadonlyArray<MercPoint>,
    branchFromStation: ReadonlyArray<MercPoint>,
  ): MercPoint[] => {
    if (parentFromStation.length < 6 || branchFromStation.length < 6) {
      return branchFromStation.slice();
    }
    const stationPt = parentFromStation[0]!;
    for (const frac of [0.20, 0.13, 0.08]) {
      const wIdx = Math.max(
        2,
        Math.min(parentFromStation.length - 3, Math.min(10, Math.floor(parentFromStation.length * frac))),
      );
      const fwd = Math.max(
        wIdx + 1,
        Math.min(branchFromStation.length - 3, Math.min(14, Math.floor(branchFromStation.length * (frac + 0.08)))),
      );
      if (fwd >= branchFromStation.length - 1) continue;
      const w0 = parentFromStation[wIdx]!;
      const w0Prev = parentFromStation[wIdx - 1]!;
      const dirW0 = unitVec(w0.x - w0Prev.x, w0.y - w0Prev.y);
      const w1 = branchFromStation[fwd]!;
      const w1Next = branchFromStation[fwd + 1]!;
      const dirW1 = unitVec(w1Next.x - w1.x, w1Next.y - w1.y);
      const arc = buildCubicTurnoutArcMercator(
        state,
        w0Prev,
        w0,
        dirW0,
        stationPt,
        w1,
        dirW1,
        w1Next,
        24,
        builtCurveSegs,
      );
      if (arc) {
        return [...parentFromStation.slice(0, wIdx), ...arc, ...branchFromStation.slice(fwd + 1)];
      }
    }
    // Coastal throat fallback: share exact first 3 throat points, then smoothly round outward
    const collar = roundResidualCornersMercator(
      state,
      [
        parentFromStation[1]!,
        parentFromStation[2]!,
        branchFromStation[3]!,
        branchFromStation[4]!,
      ],
      9.5,
      builtCurveSegs,
    );
    return [
      parentFromStation[0]!,
      ...collar,
      ...branchFromStation.slice(5),
    ];
  };

  const chainVisiting = new Set<number>();
  const ensureChainSmoothed = (ch: ElementaryChain): void => {
    if (ch.smoothedMerc || chainVisiting.has(ch.id)) return;
    chainVisiting.add(ch.id);

    const parentStart = stationThroatParent.get(`${ch.id}:${ch.u}`);
    if (parentStart) ensureChainSmoothed(parentStart);
    const parentEnd = stationThroatParent.get(`${ch.id}:${ch.v}`);
    if (parentEnd) ensureChainSmoothed(parentEnd);

    const startLeave = chainTangentLeavingNode.get(`${ch.id}:${ch.u}`) ?? null;
    const endLeave = chainTangentLeavingNode.get(`${ch.id}:${ch.v}`) ?? null;
    const endInto: [number, number] | null = endLeave ? [-endLeave[0], -endLeave[1]] : null;
    let pts = buildSmoothChainMercator(
      state,
      ch.cells,
      nodeNx,
      nodeNy,
      startLeave,
      endInto,
      builtCurveSegs,
    );

    if (parentStart && parentStart.smoothedMerc) {
      const parentPts =
        parentStart.u === ch.u
          ? parentStart.smoothedMerc
          : parentStart.smoothedMerc.slice().reverse();
      pts = spliceSharedStationThroat(parentPts, pts);
    }

    if (parentEnd && parentEnd.smoothedMerc) {
      const parentPtsFromV =
        parentEnd.u === ch.v
          ? parentEnd.smoothedMerc
          : parentEnd.smoothedMerc.slice().reverse();
      pts = spliceSharedStationThroat(parentPtsFromV, pts.slice().reverse()).reverse();
    }

    ch.smoothedMerc = pts;
    appendCurveSegs(pts, builtCurveSegs);
    chainVisiting.delete(ch.id);
  };

  const primaryChains = chains.filter(
    (ch) => !stationThroatParent.has(`${ch.id}:${ch.u}`) && !stationThroatParent.has(`${ch.id}:${ch.v}`),
  );
  const secondaryChains = chains.filter(
    (ch) => stationThroatParent.has(`${ch.id}:${ch.u}`) || stationThroatParent.has(`${ch.id}:${ch.v}`),
  );
  for (const ch of [...primaryChains, ...secondaryChains]) {
    ensureChainSmoothed(ch);
  }

  const chainByUndirectedEdge = new Map<string, ElementaryChain>();
  for (const ch of chains) {
    for (let i = 0; i < ch.cells.length - 1; i++) {
      chainByUndirectedEdge.set(edgeKey(ch.cells[i]!, ch.cells[i + 1]!), ch);
    }
  }

  const getOrientedChain = (
    ch: ElementaryChain,
    fromNode: number,
  ): { cells: number[]; pts: MercPoint[] } => {
    if (ch.u === fromNode) {
      return { cells: ch.cells.slice(), pts: ch.smoothedMerc!.slice() };
    }
    return { cells: ch.cells.slice().reverse(), pts: ch.smoothedMerc!.slice().reverse() };
  };

  const traceToSettlement = (
    startChain: ElementaryChain,
    fromJunction: number,
  ): { settlement: Settlement; cellsFromJunction: number[]; ptsFromJunction: MercPoint[] } | null => {
    const visitedNodes = new Set<number>([fromJunction]);
    let curChain = startChain;
    let curFrom = fromJunction;
    const accCells: number[] = [fromJunction];
    let accPts: MercPoint[] = [];

    for (let step = 0; step < 12; step++) {
      const oriented = getOrientedChain(curChain, curFrom);
      for (let i = 1; i < oriented.cells.length; i++) accCells.push(oriented.cells[i]!);
      if (accPts.length === 0) {
        accPts = oriented.pts.slice();
      } else {
        // Check if join at curFrom is smooth; if curChain entered a chained junction on a branch, splice turnout!
        const prevPt = accPts[accPts.length - 2]!;
        const joinPt = accPts[accPts.length - 1]!;
        const nextPt = oriented.pts[1]!;
        const joinDefl = deflectionDeg3(
          prevPt.x,
          prevPt.y,
          joinPt.x,
          joinPt.y,
          nextPt.x,
          nextPt.y,
        );
        if (joinDefl <= 10.5) {
          for (let i = 1; i < oriented.pts.length; i++) accPts.push(oriented.pts[i]!);
        } else {
          const spliced = spliceSmoothTurnoutMercator(state, accPts, oriented.pts, builtCurveSegs);
          if (spliced) {
            appendCurveSegs(spliced, builtCurveSegs);
            accPts = spliced;
          } else {
            const startT = resolveStationLeaveTangent(accCells[0]!, accCells[1]!);
            const endLeave = resolveStationLeaveTangent(
              accCells[accCells.length - 1]!,
              accCells[accCells.length - 2]!,
            );
            const endInto: [number, number] | null = endLeave
              ? [-endLeave[0], -endLeave[1]]
              : null;
            accPts = buildSmoothChainMercator(
              state,
              accCells,
              nodeNx,
              nodeNy,
              startT,
              endInto,
              builtCurveSegs,
            );
            appendCurveSegs(accPts, builtCurveSegs);
          }
        }
      }

      const nextNode = curChain.u === curFrom ? curChain.v : curChain.u;
      const s = settlementByCell.get(nextNode);
      if (s) {
        return { settlement: s, cellsFromJunction: accCells, ptsFromJunction: accPts };
      }
      if (visitedNodes.has(nextNode)) break;
      visitedNodes.add(nextNode);

      const mlPair = mainlinePairByJunction.get(nextNode);
      if (!mlPair) break;
      let nextMain: ElementaryChain;
      if (mlPair[0].id === curChain.id) {
        nextMain = mlPair[1];
      } else if (mlPair[1].id === curChain.id) {
        nextMain = mlPair[0];
      } else {
        // Choose whichever mainline leg makes the gentler forward angle with curChain!
        const inDir = outwardDirOfChainAt(curChain, nextNode);
        const d0 = outwardDirOfChainAt(mlPair[0], nextNode);
        const d1 = outwardDirOfChainAt(mlPair[1], nextNode);
        const dot0 = -(inDir[0] * d0[0] + inDir[1] * d0[1]);
        const dot1 = -(inDir[0] * d1[0] + inDir[1] * d1[1]);
        nextMain = dot0 >= dot1 ? mlPair[0] : mlPair[1];
      }
      curChain = nextMain;
      curFrom = nextNode;
    }
    return null;
  };

  interface SynthesizedRailSpec {
    fromSettlement: Settlement;
    toSettlement: Settlement;
    cellPath: number[];
    mercPts: MercPoint[];
  }

  const specs: SynthesizedRailSpec[] = [];
  const emittedPairs = new Set<string>();
  for (const r of existingPinnedRailRoutes) {
    const lo = Math.min(r.fromSettlementId, r.toSettlementId);
    const hi = Math.max(r.fromSettlementId, r.toSettlementId);
    emittedPairs.add(`${lo}:${hi}`);
  }

  const addSpec = (
    sA: Settlement,
    sB: Settlement,
    cellPath: number[],
    mercPts: MercPoint[],
  ): void => {
    if (sA.id === sB.id || cellPath.length < 2 || mercPts.length < 2) return;
    const lo = Math.min(sA.id, sB.id);
    const hi = Math.max(sA.id, sB.id);
    const key = `${lo}:${hi}`;
    if (emittedPairs.has(key)) return;
    emittedPairs.add(key);
    specs.push({ fromSettlement: sA, toSettlement: sB, cellPath, mercPts });
  };

  for (const ch of chains) {
    const sU = settlementByCell.get(ch.u);
    const sV = settlementByCell.get(ch.v);
    if (sU && sV) {
      addSpec(sU, sV, ch.cells, ch.smoothedMerc!);
    }
  }

  for (const [jNode, [mainA, mainB]] of mainlinePairByJunction.entries()) {
    const endA = traceToSettlement(mainA, jNode);
    const endB = traceToSettlement(mainB, jNode);
    if (!endA || !endB) continue;

    const mainCells = [
      ...endA.cellsFromJunction.slice().reverse(),
      ...endB.cellsFromJunction.slice(1),
    ];
    const ptsAtoJ = endA.ptsFromJunction.slice().reverse();
    const ptsJtoB = endB.ptsFromJunction;
    const mainPts = [...ptsAtoJ, ...ptsJtoB.slice(1)];
    addSpec(endA.settlement, endB.settlement, mainCells, mainPts);

    const inc = incidentChainsByNode.get(jNode) ?? [];
    for (const branchCh of inc) {
      if (branchCh.id === mainA.id || branchCh.id === mainB.id) continue;
      const endC = traceToSettlement(branchCh, jNode);
      if (!endC) continue;

      const ptsJtoC = endC.ptsFromJunction;
      const cellsAC = [
        ...endA.cellsFromJunction.slice().reverse(),
        ...endC.cellsFromJunction.slice(1),
      ];
      const wyeAC = spliceSmoothTurnoutMercator(state, ptsAtoJ, ptsJtoC, builtCurveSegs);
      if (wyeAC) {
        appendCurveSegs(wyeAC, builtCurveSegs);
        addSpec(endA.settlement, endC.settlement, cellsAC, wyeAC);
      } else {
        const startT = resolveStationLeaveTangent(cellsAC[0]!, cellsAC[1]!);
        const endLeave = resolveStationLeaveTangent(
          cellsAC[cellsAC.length - 1]!,
          cellsAC[cellsAC.length - 2]!,
        );
        const endInto: [number, number] | null = endLeave ? [-endLeave[0], -endLeave[1]] : null;
        const smoothAC = buildSmoothChainMercator(
          state,
          cellsAC,
          nodeNx,
          nodeNy,
          startT,
          endInto,
          builtCurveSegs,
        );
        appendCurveSegs(smoothAC, builtCurveSegs);
        addSpec(endA.settlement, endC.settlement, cellsAC, smoothAC);
      }

      const ptsBtoJ = ptsJtoB.slice().reverse();
      const cellsBC = [
        ...endB.cellsFromJunction.slice().reverse(),
        ...endC.cellsFromJunction.slice(1),
      ];
      const wyeBC = spliceSmoothTurnoutMercator(state, ptsBtoJ, ptsJtoC, builtCurveSegs);
      if (wyeBC) {
        appendCurveSegs(wyeBC, builtCurveSegs);
        addSpec(endB.settlement, endC.settlement, cellsBC, wyeBC);
      } else {
        const startT = resolveStationLeaveTangent(cellsBC[0]!, cellsBC[1]!);
        const endLeave = resolveStationLeaveTangent(
          cellsBC[cellsBC.length - 1]!,
          cellsBC[cellsBC.length - 2]!,
        );
        const endInto: [number, number] | null = endLeave ? [-endLeave[0], -endLeave[1]] : null;
        const smoothBC = buildSmoothChainMercator(
          state,
          cellsBC,
          nodeNx,
          nodeNy,
          startT,
          endInto,
          builtCurveSegs,
        );
        appendCurveSegs(smoothBC, builtCurveSegs);
        addSpec(endB.settlement, endC.settlement, cellsBC, smoothBC);
      }
    }
  }

  const assemblePathFromBuiltChains = (subCells: ReadonlyArray<number>): MercPoint[] | null => {
    if (subCells.length < 2) return null;
    let accPts: MercPoint[] = [];
    let idx = 0;
    while (idx < subCells.length - 1) {
      const ch = chainByUndirectedEdge.get(edgeKey(subCells[idx]!, subCells[idx + 1]!));
      if (!ch || !ch.smoothedMerc) return null;
      const oriented = getOrientedChain(ch, subCells[idx]!);
      const stepCount = oriented.cells.length - 1;
      if (stepCount < 1 || idx + stepCount >= subCells.length) return null;
      for (let k = 1; k <= stepCount; k++) {
        if (subCells[idx + k] !== oriented.cells[k]) return null;
      }

      if (accPts.length === 0) {
        accPts = oriented.pts.slice();
      } else {
        const prevPt = accPts[accPts.length - 2]!;
        const joinPt = accPts[accPts.length - 1]!;
        const nextPt = oriented.pts[1]!;
        const joinDefl = deflectionDeg3(
          prevPt.x,
          prevPt.y,
          joinPt.x,
          joinPt.y,
          nextPt.x,
          nextPt.y,
        );
        if (joinDefl <= 10.5) {
          for (let i = 1; i < oriented.pts.length; i++) accPts.push(oriented.pts[i]!);
        } else {
          const spliced = spliceSmoothTurnoutMercator(state, accPts, oriented.pts, builtCurveSegs);
          if (!spliced) return null;
          appendCurveSegs(spliced, builtCurveSegs);
          accPts = spliced;
        }
      }
      idx += stepCount;
    }
    return accPts.length >= 2 ? accPts : null;
  };

  for (const corr of rawCorridors) {
    let segStart = 0;
    for (let i = 1; i < corr.length; i++) {
      const sMid = settlementByCell.get(corr[i]!);
      if (sMid || i === corr.length - 1) {
        const subCells = corr.slice(segStart, i + 1);
        const a = settlementByCell.get(subCells[0]!);
        const b = settlementByCell.get(subCells[subCells.length - 1]!);
        if (a && b && a.id !== b.id) {
          const lo = Math.min(a.id, b.id);
          const hi = Math.max(a.id, b.id);
          if (!emittedPairs.has(`${lo}:${hi}`)) {
            const assembled = assemblePathFromBuiltChains(subCells);
            if (assembled) {
              addSpec(a, b, subCells, assembled);
            }
          }
        }
        segStart = i;
      }
    }
  }

  const outRoutes: Route[] = [];
  let nextId = startRouteId;
  for (const spec of specs) {
    const minPts = (spec.cellPath.length - 1) * 3 + 2;
    const coords = mercPointsToLonLatFloat32(
      spec.mercPts,
      [spec.fromSettlement.lon, spec.fromSettlement.lat],
      [spec.toSettlement.lon, spec.toSettlement.lat],
      minPts,
    );
    const samePolity =
      spec.fromSettlement.polityId > 0 &&
      spec.fromSettlement.polityId === spec.toSettlement.polityId;
    outRoutes.push({
      id: nextId++,
      medium: 'rail',
      surface: null,
      cellPath: Uint32Array.from(spec.cellPath),
      coordinates: coords,
      fromSettlementId: spec.fromSettlement.id,
      toSettlementId: spec.toSettlement.id,
      traffic: {
        trade: 0.92,
        administrative: samePolity ? 0.8 : 0.45,
        pilgrimage: 0.25,
        military: 0.65,
      },
      pinned: false,
    });
  }

  return outRoutes;
}
