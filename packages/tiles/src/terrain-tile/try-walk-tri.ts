import type { TerrainFieldTileLoadTri } from './load-tri.js';
import type { GroundCandidates } from '@fantasy-maps/core';

/**
 * Part of `buildTerrainFieldTile`: `tryWalkTri`, `rowStartTri`, `rowStartCell`, `lastCandCell`, `lastCandObj`, `lastCandLon` and what goes with them.
 */
export function terrainFieldTileTryWalkTri(loadTriPart: TerrainFieldTileLoadTri) {
  const { curTri, halfedges, hitWa, hitWb, hitWc, lastCell, loadTri, pts, triangles } = loadTriPart;
  const tryWalkTri = (startTri: number, maxSteps: number, lon: number, lat: number): boolean => {
    let walkTri = startTri;
    let prevTri = -1;
    for (let step = 0; step < maxSteps; step++) {
      const e0 = walkTri * 3;
      const a = triangles[e0]!;
      const b = triangles[e0 + 1]!;
      const c = triangles[e0 + 2]!;
      const ax = pts[a * 2]!;
      const ay = pts[a * 2 + 1]!;
      const v0x = pts[b * 2]! - ax;
      const v0y = pts[b * 2 + 1]! - ay;
      const v1x = pts[c * 2]! - ax;
      const v1y = pts[c * 2 + 1]! - ay;
      const den = v0x * v1y - v1x * v0y;
      let wa = -1;
      let wb = -1;
      let wc = -1;
      if (Math.abs(den) > 1e-18) {
        const v2x = lon - ax;
        const v2y = lat - ay;
        const invDen = 1 / den;
        wb = (v2x * v1y - v1x * v2y) * invDen;
        wc = (v0x * v2y - v2x * v0y) * invDen;
        wa = 1 - wb - wc;
      }
      if (wa >= -1e-6 && wb >= -1e-6 && wc >= -1e-6) {
        if (walkTri !== curTri.now) loadTri(walkTri);
        hitWa.now = wa;
        hitWb.now = wb;
        hitWc.now = wc;
        return true;
      }
      let bestCoord = 0;
      let bestHalfedge = -1;
      if (wa < bestCoord) {
        const opp = halfedges[e0 + 1]!;
        if (opp >= 0 && ((opp / 3) | 0) !== prevTri) {
          bestCoord = wa;
          bestHalfedge = opp;
        }
      }
      if (wb < bestCoord) {
        const opp = halfedges[e0 + 2]!;
        if (opp >= 0 && ((opp / 3) | 0) !== prevTri) {
          bestCoord = wb;
          bestHalfedge = opp;
        }
      }
      if (wc < bestCoord) {
        const opp = halfedges[e0]!;
        if (opp >= 0 && ((opp / 3) | 0) !== prevTri) {
          bestCoord = wc;
          bestHalfedge = opp;
        }
      }
      if (bestHalfedge < 0) {
        if (wa >= -1e-3 && wb >= -1e-3 && wc >= -1e-3) {
          if (walkTri !== curTri.now) loadTri(walkTri);
          hitWa.now = wa;
          hitWb.now = wb;
          hitWc.now = wc;
          return true;
        }
        return false;
      }
      prevTri = walkTri;
      walkTri = (bestHalfedge / 3) | 0;
    }
    return false;
  };
  const rowStartTri = { now: curTri.now };
  const rowStartCell = { now: lastCell.now };
  const lastCandCell = { now: -1 };
  const lastCandObj: { now: GroundCandidates | null } = { now: null };
  const lastCandLon = { now: 0 };
  const lastCandLat = { now: 0 };
  const lastCandElev = { now: 0 };
  return { lastCandCell, lastCandElev, lastCandLat, lastCandLon, lastCandObj, rowStartCell, rowStartTri, tryWalkTri };
}

export type TerrainFieldTileTryWalkTri = ReturnType<typeof terrainFieldTileTryWalkTri>;
