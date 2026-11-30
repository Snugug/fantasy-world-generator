// `resolveSettlementHarbor`.
import { haversineMeters } from '../det-geo.js';
import { detCos } from '../det-math.js';
import { isOceanCell } from '../road-graph.js';
import type { Point2D } from '../spline.js';
import { findNearestCell, getSharedVoronoiEdge } from '../voronoi-geom.js';
import { getAdjacentOceanCells } from './build-safe-sea-coordinates.js';
import { findNearestDrawnCoastPoint } from './find-nearest-drawn-coast-point.js';
import { DEG_TO_RAD } from './land-clearance-at.js';
import { landmassIndexOf } from './landmass-index-of.js';
import { isPointInDrawnOcean, pickSafeHarborPoint, type ResolvedHarbor, segmentStaysOcean } from './segment-stays-ocean.js';
import type { Settlement, WorldState } from '@fantasy-maps/core';

export function resolveSettlementHarbor(
  state: WorldState,
  settlement: Settlement,
  cache?: Map<number, ResolvedHarbor | null>,
): ResolvedHarbor | null {
  if (cache && cache.has(settlement.id)) {
    return cache.get(settlement.id)!;
  }
  const { meta, mesh } = state;
  const adjOceans = getAdjacentOceanCells(state, settlement.cellId);
  if (adjOceans.length === 0) {
    cache?.set(settlement.id, null);
    return null;
  }

  // Sort adjacent ocean cells by distance from the settlement anchor to their shared Voronoi edge.
  const rankedAdj = adjOceans
    .map((oc) => {
      const edge = getSharedVoronoiEdge(mesh, settlement.cellId, oc);
      const tx = edge ? edge.midpoint[0] : mesh.cellLon[oc]!;
      const ty = edge ? edge.midpoint[1] : mesh.cellLat[oc]!;
      const d = haversineMeters(settlement.lon, settlement.lat, tx, ty, meta.planetRadiusMeters);
      return { oc, edge, d };
    })
    .sort((a, b) => a.d - b.d);

  const landIdx = landmassIndexOf(state);
  const cosLat = Math.max(0.15, detCos(settlement.lat * DEG_TO_RAD));
  const metersToDegLat = 180 / (Math.PI * meta.planetRadiusMeters);
  const metersToDegLon = metersToDegLat / cosLat;

  const canReachOceanCell = (seaPt: Point2D, oc: number, edge: ReturnType<typeof getSharedVoronoiEdge>): boolean => {
    const center: Point2D = [mesh.cellLon[oc]!, mesh.cellLat[oc]!];
    if (segmentStaysOcean(state, seaPt, center, oc)) return true;
    if (edge) {
      const harborPt = pickSafeHarborPoint(state, oc, edge);
      if (segmentStaysOcean(state, seaPt, harborPt, oc) && segmentStaysOcean(state, harborPt, center, oc)) {
        return true;
      }
    }
    return false;
  };

  if (!landIdx.empty) {
    let maxSearchDeg = 0.05;
    for (const { oc } of rankedAdj) {
      const dDeg = Math.hypot(mesh.cellLon[oc]! - settlement.lon, mesh.cellLat[oc]! - settlement.lat);
      if (dDeg > maxSearchDeg) maxSearchDeg = dDeg;
    }
    const coast = findNearestDrawnCoastPoint(landIdx, settlement.lon, settlement.lat, maxSearchDeg, meta.bounds);
    if (coast) {
      const [nx, ny] = coast.outwardNormal;
      const angles = [0, 0.35, -0.35, 0.7, -0.7];
      const distsM = [65, 110, 180, 320, 600, 1200];
      let chosenSeaPt: Point2D | null = null;
      let reachableOceans: number[] = [];

      for (const distM of distsM) {
        for (const ang of angles) {
          const ca = Math.cos(ang);
          const sa = Math.sin(ang);
          const dx = nx * ca - ny * sa;
          const dy = nx * sa + ny * ca;
          const cand: Point2D = [
            Math.fround(coast.pt[0] + dx * distM * metersToDegLon),
            Math.fround(coast.pt[1] + dy * distM * metersToDegLat),
          ];
          if (!isPointInDrawnOcean(state, cand, rankedAdj[0]!.oc)) continue;
          const ocAtCand = findNearestCell(mesh, cand[0], cand[1], rankedAdj[0]!.oc);
          const valid: number[] = [];
          for (const { oc, edge } of rankedAdj) {
            if (canReachOceanCell(cand, oc, edge)) valid.push(oc);
          }
          if (valid.length === 0 && isOceanCell(state, ocAtCand) && canReachOceanCell(cand, ocAtCand, null)) {
            valid.push(ocAtCand);
          }
          if (valid.length > 0) {
            chosenSeaPt = cand;
            reachableOceans = valid;
            break;
          }
        }
        if (chosenSeaPt) break;
      }

      if (chosenSeaPt && reachableOceans.length > 0) {
        const res: ResolvedHarbor = { seaPt: chosenSeaPt, oceanCells: reachableOceans };
        cache?.set(settlement.id, res);
        return res;
      }
    }
  }

  // Fallback (no landmass polygons or ultra-tight cove): anchor at the nearest adjacent ocean cell's
  // safe harbor point, and allow only ocean cells reachable from it in open water.
  const primary = rankedAdj[0]!;
  const fallbackPt = pickSafeHarborPoint(state, primary.oc, primary.edge);
  const validFallback: number[] = [];
  for (const { oc, edge } of rankedAdj) {
    if (canReachOceanCell(fallbackPt, oc, edge)) validFallback.push(oc);
  }
  const res: ResolvedHarbor = {
    seaPt: fallbackPt,
    oceanCells: validFallback.length > 0 ? validFallback : [primary.oc],
  };
  cache?.set(settlement.id, res);
  return res;
}
