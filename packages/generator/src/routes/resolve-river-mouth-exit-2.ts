import { detCos } from '../det-math.js';
import { isOceanCell } from '../road-graph.js';
import type { Point2D } from '../spline.js';
import { findNearestCell, getSharedVoronoiEdge } from '../voronoi-geom.js';
import { getAdjacentOceanCells } from './build-safe-sea-coordinates.js';
import { findNearestDrawnCoastPoint } from './find-nearest-drawn-coast-point.js';
import { DEG_TO_RAD } from './land-clearance-at.js';
import { landmassIndexOf } from './landmass-index-of.js';
import type { RoutesResolveRiverMouthExitArgs } from './routes-resolve-river-mouth-exit-args.js';
import { isPointInDrawnOcean, pickSafeHarborPoint, segmentStaysOcean } from './segment-stays-ocean.js';

/**
 * Part of `routesResolveRiverMouthExit`: `state`, `connectedPairs`, `existingSeaEdges`, `harborCache`, `harborIdSet`, `harbors` and what goes with them.
 */
export function routesResolveRiverMouthExitResolveRiverMouthExit(given: RoutesResolveRiverMouthExitArgs) {
  const { args, diagMetersPart, emitSeaRoutePart } = given;
  const { state } = args;
  const {
    connectedPairs, existingSeaEdges, harborCache, harborIdSet, harbors, mesh, meta, nextRouteId, orderedSettlements, pairKeyFor,
    riverThreshold, routeScratch, routes,
  } = emitSeaRoutePart;
  const { diagMeters } = diagMetersPart;
  const avgCellSpanMeters = diagMeters / Math.max(12, Math.sqrt(mesh.cellCount));
  const maxRiverBankSnapMeters = Math.max(1200, avgCellSpanMeters * 0.22);
  const maxCrossCellRiverSnapMeters = Math.min(1200, avgCellSpanMeters * 0.12);
  const maxMouthPortSnapMeters = Math.max(1500, avgCellSpanMeters * 0.25);
  const landIdx = landmassIndexOf(state);
  /**
   * Resolves the exact ocean exit of an ocean-draining river: finds the dry-land mouth cell,
   * the drawn coastline exit along the final river tangent, and the single ocean cell the river
   * actually empties into (never an ocean cell on the opposite side of a peninsula).
   */
  const resolveRiverMouthExit = (
    rv: (typeof state.rivers)[number],
    hintCell: number,
  ): { mouthCell: number; mouthOceanCell: number; mouthSeaPt: Point2D; riverEndIdx: number } | null => {
    const vc = rv.coordinates.length / 2;
    if (vc < 3) return null;
    const mouthLon = rv.coordinates[(vc - 1) * 2]!;
    const mouthLat = rv.coordinates[(vc - 1) * 2 + 1]!;
    const preLon = rv.coordinates[(vc - 2) * 2]!;
    const preLat = rv.coordinates[(vc - 2) * 2 + 1]!;

    // Find the last dry-land cell along the river's final vertices
    let mouthCell = findNearestCell(mesh, preLon, preLat, hintCell);
    if (isOceanCell(state, mouthCell)) {
      for (let vi = vc - 3; vi >= Math.max(0, vc - 6); vi--) {
        const cid = findNearestCell(mesh, rv.coordinates[vi * 2]!, rv.coordinates[vi * 2 + 1]!, mouthCell);
        if (!isOceanCell(state, cid)) {
          mouthCell = cid;
          break;
        }
      }
    }
    const adjOceans = getAdjacentOceanCells(state, mouthCell);
    if (adjOceans.length === 0) return null;

    // Identify the exact ocean cell that shares the mouth's Voronoi edge
    let bestMouthOc = adjOceans[0]!;
    let bestEdgeDist = Infinity;
    for (const oc of adjOceans) {
      const edge = getSharedVoronoiEdge(mesh, mouthCell, oc);
      if (!edge) continue;
      const d = Math.hypot(edge.midpoint[0] - mouthLon, edge.midpoint[1] - mouthLat);
      if (d < bestEdgeDist) {
        bestEdgeDist = d;
        bestMouthOc = oc;
      }
    }

    // Compute final downstream tangent in metric-scaled degrees
    const cosLat = Math.max(0.15, detCos(mouthLat * DEG_TO_RAD));
    const tDx = (mouthLon - preLon) * cosLat;
    const tDy = mouthLat - preLat;
    const tLen = Math.hypot(tDx, tDy);
    if (tLen < 1e-9) return null;
    const uLon = (tDx / tLen) / cosLat;
    const uLat = tDy / tLen;
    const metersToDegLat = 180 / (Math.PI * meta.planetRadiusMeters);

    // Trim any trailing river vertices that already lie past the drawn coastline in ocean water
    let riverEndIdx = vc - 1;
    if (!landIdx.empty) {
      while (
        riverEndIdx > 1 &&
        isPointInDrawnOcean(
          state,
          [rv.coordinates[riverEndIdx * 2]!, rv.coordinates[riverEndIdx * 2 + 1]!],
          bestMouthOc,
        )
      ) {
        riverEndIdx--;
      }
    }

    const tryOceanExitCandidate = (
      cand: Point2D,
    ): { mouthCell: number; mouthOceanCell: number; mouthSeaPt: Point2D; riverEndIdx: number } | null => {
      if (!isPointInDrawnOcean(state, cand, bestMouthOc)) return null;
      const ocAtCand = findNearestCell(mesh, cand[0], cand[1], bestMouthOc);
      if (!isOceanCell(state, ocAtCand)) return null;
      const ocCenter: Point2D = [mesh.cellLon[ocAtCand]!, mesh.cellLat[ocAtCand]!];
      const edge = getSharedVoronoiEdge(mesh, mouthCell, ocAtCand);
      const hPt = pickSafeHarborPoint(state, ocAtCand, edge);
      if (
        segmentStaysOcean(state, cand, ocCenter, ocAtCand) ||
        (segmentStaysOcean(state, cand, hPt, ocAtCand) && segmentStaysOcean(state, hPt, ocCenter, ocAtCand))
      ) {
        return { mouthCell, mouthOceanCell: ocAtCand, mouthSeaPt: cand, riverEndIdx };
      }
      return null;
    };

    // If the river polyline itself already crossed into drawn ocean, try that exact exit vertex first
    if (riverEndIdx + 1 < vc) {
      const directExit = tryOceanExitCandidate([
        Math.fround(rv.coordinates[(riverEndIdx + 1) * 2]!),
        Math.fround(rv.coordinates[(riverEndIdx + 1) * 2 + 1]!),
      ]);
      if (directExit) return directExit;
    }

    // Walk forward from the river mouth along its downstream tangent until strictly in drawn ocean
    // with shoreline clearance so the transition stays inside the river estuary at any map scale.
    const stepM = Math.max(40, avgCellSpanMeters * 0.004);
    const maxSteps = 40;
    for (let step = 0; step <= maxSteps; step++) {
      const distDeg = step * stepM * metersToDegLat;
      const cand: Point2D = [
        Math.fround(mouthLon + uLon * distDeg),
        Math.fround(mouthLat + uLat * distDeg),
      ];
      const found = tryOceanExitCandidate(cand);
      if (found) return found;
    }

    // Fallback when coastline bends right at the mouth: step offshore from nearest coast point
    // near the river mouth.
    if (!landIdx.empty) {
      const maxDeg = Math.max(1200, avgCellSpanMeters * 0.15) * metersToDegLat;
      const coast = findNearestDrawnCoastPoint(landIdx, mouthLon, mouthLat, maxDeg, meta.bounds);
      if (coast) {
        const [nx, ny] = coast.outwardNormal;
        for (const distM of [65, 120, 220, 400]) {
          const cand: Point2D = [
            Math.fround(coast.pt[0] + (nx * distM * metersToDegLat) / cosLat),
            Math.fround(coast.pt[1] + ny * distM * metersToDegLat),
          ];
          const found = tryOceanExitCandidate(cand);
          if (found) return found;
        }
      }
    } else {
      const hPt = pickSafeHarborPoint(state, bestMouthOc, getSharedVoronoiEdge(mesh, mouthCell, bestMouthOc));
      return { mouthCell, mouthOceanCell: bestMouthOc, mouthSeaPt: hPt, riverEndIdx };
    }

    return null;
  };
  return {
    connectedPairs, diagMeters, existingSeaEdges, harborCache, harborIdSet, harbors, maxCrossCellRiverSnapMeters, maxMouthPortSnapMeters,
    maxRiverBankSnapMeters, mesh, meta, nextRouteId, orderedSettlements, pairKeyFor, resolveRiverMouthExit, riverThreshold, routeScratch,
    routes, state,
  };
}

export type RoutesResolveRiverMouthExitResolveRiverMouthExit = ReturnType<typeof routesResolveRiverMouthExitResolveRiverMouthExit>;
