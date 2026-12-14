import type { BuildTerrainFieldTileArgs } from './build-terrain-field-tile-args.js';
import type { TerrainFieldTileLonOfCol } from './lon-of-col.js';
import { filterVolcanoSpecsForBox, getGroundCandidatesTable, type GroundCandidates } from '@fantasy-maps/core';

/**
 * Part of `buildTerrainFieldTile`: `fullyInside`, `qBoxMinLon`, `qBoxMaxLon`, `qBoxMinLat`, `qBoxMaxLat`, `realCellCount` and what goes with them.
 */
export function terrainFieldTileLoadTri(args: BuildTerrainFieldTileArgs, lonOfColPart: TerrainFieldTileLonOfCol) {
  const { coord, state } = args;
  const { decayScale, maxLat, maxLon, minLat, minLon, terrain, tileMaxLat, tileMaxLon, tileMinLat, tileMinLon } = lonOfColPart;
  const fullyInside =
    tileMinLon >= minLon &&
    tileMaxLon <= maxLon &&
    tileMinLat >= minLat &&
    tileMaxLat <= maxLat;
  const qBoxMinLon = Math.min(maxLon, Math.max(minLon, tileMinLon));
  const qBoxMaxLon = Math.min(maxLon, Math.max(minLon, tileMaxLon));
  const qBoxMinLat = Math.min(maxLat, Math.max(minLat, tileMinLat));
  const qBoxMaxLat = Math.min(maxLat, Math.max(minLat, tileMaxLat));
  const {
    realCellCount,
    pts,
    elev,
    baseElev,
    volcanoRelief,
    precip,
    temp,
    gradLon,
    gradLat,
    delaunay,
    siteStartTri,
    ground,
    avgSpacing,
    minHalfDistSq,
  } = terrain;
  const tileVolcanoSpecs = filterVolcanoSpecsForBox(
    volcanoRelief,
    qBoxMinLon,
    qBoxMaxLon,
    qBoxMinLat,
    qBoxMaxLat,
  );
  const triangles = delaunay.triangles;
  const halfedges = delaunay.halfedges;
  const triCount = (triangles.length / 3) | 0;
  const landEdgeMaxDist = avgSpacing * 1.65;
  const invDecayScale = 1 / decayScale;
  const cellLon = state.mesh.cellLon;
  const cellLat = state.mesh.cellLat;
  const cellElev = baseElev;
  const candTable = getGroundCandidatesTable(state, ground);
  const useBoxFilter = coord.z >= 5;
  const tileCandMap = useBoxFilter ? new Map<number, GroundCandidates>() : null;
  // Cached active triangle geometry (reused across consecutive pixels inside the same triangle)
  const curTri = { now: terrain.lastTri >= 0 && terrain.lastTri < triCount ? terrain.lastTri : -1 };
  const ta = { now: 0 };
  const tb = { now: 0 };
  const tc = { now: 0 };
  const tax = { now: 0 };
  const tay = { now: 0 };
  const tv0x = { now: 0 };
  const tv0y = { now: 0 };
  const tv1x = { now: 0 };
  const tv1y = { now: 0 };
  const tinvDen = { now: 0 };
  const tValid = { now: false };
  const tpa = { now: 0 };
  const tpb = { now: 0 };
  const tpc = { now: 0 };
  const tta = { now: 0 };
  const ttb = { now: 0 };
  const ttc = { now: 0 };
  const loadTri = (triIdx: number): void => {
    curTri.now = triIdx;
    const e0 = triIdx * 3;
    ta.now = triangles[e0]!;
    tb.now = triangles[e0 + 1]!;
    tc.now = triangles[e0 + 2]!;
    tax.now = pts[ta.now * 2]!;
    tay.now = pts[ta.now * 2 + 1]!;
    tv0x.now = pts[tb.now * 2]! - tax.now;
    tv0y.now = pts[tb.now * 2 + 1]! - tay.now;
    tv1x.now = pts[tc.now * 2]! - tax.now;
    tv1y.now = pts[tc.now * 2 + 1]! - tay.now;
    const den = tv0x.now * tv1y.now - tv1x.now * tv0y.now;
    if (Math.abs(den) <= 1e-18) {
      tValid.now = false;
      tinvDen.now = 0;
    } else {
      tValid.now = true;
      tinvDen.now = 1 / den;
    }
    tpa.now = precip[ta.now]!;
    tpb.now = precip[tb.now]!;
    tpc.now = precip[tc.now]!;
    tta.now = temp[ta.now]!;
    ttb.now = temp[tb.now]!;
    ttc.now = temp[tc.now]!;
  };
  if (curTri.now >= 0) loadTri(curTri.now);
  // Zero-allocation walk matching `findSurfaceTriangle` exactly
  const hitWa = { now: 0 };
  const hitWb = { now: 0 };
  const hitWc = { now: 0 };
  const lastCell = { now: terrain.lastCell };
  return {
    avgSpacing, baseElev, candTable, cellElev, cellLat, cellLon, curTri, delaunay, elev, fullyInside, gradLat, gradLon, ground, halfedges, hitWa,
    hitWb, hitWc, invDecayScale, landEdgeMaxDist, lastCell, loadTri, minHalfDistSq, precip, pts, qBoxMaxLat, qBoxMaxLon, qBoxMinLat,
    qBoxMinLon, realCellCount, siteStartTri, tValid, ta, tax, tay, tb, tc, temp, tileCandMap, tileVolcanoSpecs, tinvDen, tpa, tpb, tpc, triCount,
    triangles, tta, ttb, ttc, tv0x, tv0y, tv1x, tv1y, volcanoRelief,
  };
}

export type TerrainFieldTileLoadTri = ReturnType<typeof terrainFieldTileLoadTri>;
