import type { Point2D } from '../spline.js';
import { getSharedVoronoiEdge } from '../voronoi-geom.js';
import { extractContourPolygons } from './extract-contour-polygons.js';
import type { GenerateHydrologyArgs } from './generate-hydrology-args.js';
import type { HydrologyMajorBasins, LakeRecord } from './major-basins.js';
import { isDryLandAtFloat32 } from './sanitize-river-polyline.js';
import { deriveSeed, type River } from '@fantasy-maps/core';

export type DrainItem =
  | { kind: 'cell'; id: number; key: number }
  | { kind: 'lake'; lake: LakeRecord; key: number };
/**
 * Part of `generateHydrology`: `downhill`, `areaScale`, `cellRunoff`, `DrainItem`, `drainOrder`, `lakeInflow` and what goes with them.
 */
export function hydrologyCellRunoff(args: GenerateHydrologyArgs, majorBasinsPart: HydrologyMajorBasins) {
  const { state } = args;
  const { cells, filled, floodParent, hydroSeed, lakeRecords, mesh, n, waterbodies } = majorBasinsPart;
  // Find true lowest spill sill `(pourLakeCell, pourExteriorCell)` for each lake
  for (const lake of lakeRecords) {
    let bestExtElev = Infinity;
    let bestLakeC = -1;
    let bestExtC = -1;
    for (const lc of lake.cellIds) {
      const s = mesh.cellNeighborOffsets[lc]!;
      const e = mesh.cellNeighborOffsets[lc + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (cells.waterbodyId[nb] === lake.wid) continue;
        if (!getSharedVoronoiEdge(mesh, lc, nb)) continue;
        const candElev = filled[nb]! - (floodParent[lc] === nb ? 1e-3 : 0);
        if (candElev < bestExtElev) {
          bestExtElev = candElev;
          bestLakeC = lc;
          bestExtC = nb;
        }
      }
    }
    lake.pourLakeCell = bestLakeC;
    lake.pourExteriorCell = bestExtC;
  }
  // 4. Steepest-gradient downhill routing (strictly decreasing `filled`, guaranteed DAG) & lake water balance
  const downhill = new Int32Array(n);
  downhill.fill(-1);
  for (let c = 0; c < n; c++) {
    if (cells.waterbodyId[c] !== -1) continue;
    const hC = filled[c]!;
    const lonC = mesh.cellLon[c]!;
    const latC = mesh.cellLat[c]!;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    let bestNb = -1;
    let bestSlope = -1;

    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (filled[nb]! < hC && getSharedVoronoiEdge(mesh, c, nb) !== null) {
        const drop = hC - filled[nb]!;
        const d = Math.max(1e-5, Math.hypot(mesh.cellLon[nb]! - lonC, mesh.cellLat[nb]! - latC));
        const slope = drop / d;
        if (slope > bestSlope) {
          bestSlope = slope;
          bestNb = nb;
        }
      }
    }
    if (bestNb < 0) {
      const fp = floodParent[c]!;
      if (fp >= 0 && filled[fp]! < hC) {
        bestNb = fp;
      } else {
        let bestH = hC;
        for (let i = s; i < e; i++) {
          const nb = mesh.cellNeighborIds[i]!;
          if (filled[nb]! < bestH) {
            bestH = filled[nb]!;
            bestNb = nb;
          }
        }
      }
    }
    downhill[c] = bestNb;
  }
  const areaScale = 4000 / Math.max(400, n);
  const cellRunoff = (c: number): number =>
    Math.max(0.06, cells.precipMm[c]! * 0.0048 * areaScale);
  const drainOrder: DrainItem[] = [];
  for (let c = 0; c < n; c++) {
    if (cells.waterbodyId[c] === -1) {
      drainOrder.push({ kind: 'cell', id: c, key: filled[c]! });
    }
  }
  for (const lake of lakeRecords) {
    drainOrder.push({ kind: 'lake', lake, key: lake.minFilled });
  }
  drainOrder.sort((a, b) => b.key - a.key);
  const lakeInflow = new Float64Array(lakeRecords.length + 1);
  const lakeOutletStartPt = new Map<number, Point2D>();
  for (const item of drainOrder) {
    if (item.kind === 'cell') {
      const c = item.id;
      cells.runoffFlux[c] = cells.runoffFlux[c]! + cellRunoff(c);
      const dst = downhill[c]!;
      if (dst >= 0) {
        const dstWid = cells.waterbodyId[dst]!;
        if (dstWid === -1) {
          cells.runoffFlux[dst] = cells.runoffFlux[dst]! + cells.runoffFlux[c]!;
        } else if (dstWid >= 1) {
          lakeInflow[dstWid] = lakeInflow[dstWid]! + cells.runoffFlux[c]!;
        }
      }
    } else {
      const lake = item.lake;
      let tempSum = 0;
      for (const lc of lake.cellIds) {
        lakeInflow[lake.wid] = lakeInflow[lake.wid]! + cellRunoff(lc);
        tempSum += cells.tempMeanC[lc]!;
      }
      const meanTemp = tempSum / Math.max(1, lake.cellIds.length);
      const evapPerCell = Math.max(0.25, (14 + Math.max(0, meanTemp)) * 0.14) * areaScale;
      const totalEvap = lake.cellIds.length * evapPerCell;
      const inflow = lakeInflow[lake.wid]!;

      for (const lc of lake.cellIds) {
        cells.runoffFlux[lc] = inflow;
      }

      if (inflow <= totalEvap || lake.pourExteriorCell < 0) {
        lake.kind = 'saltwater-lake';
      } else {
        lake.kind = 'freshwater-lake';
        const netOutflow = inflow - totalEvap;
        const outCell = lake.pourExteriorCell;
        const outWid = cells.waterbodyId[outCell]!;
        if (outWid === -1) {
          cells.runoffFlux[outCell] = cells.runoffFlux[outCell]! + netOutflow;
          if (lake.pourLakeCell >= 0) {
            const sillEdge = getSharedVoronoiEdge(mesh, lake.pourLakeCell, outCell);
            if (sillEdge) {
              const candLon = sillEdge.midpoint[0] * 0.88 + mesh.cellLon[outCell]! * 0.12;
              const candLat = sillEdge.midpoint[1] * 0.88 + mesh.cellLat[outCell]! * 0.12;
              if (isDryLandAtFloat32(state, candLon, candLat, outCell)) {
                lakeOutletStartPt.set(outCell, [candLon, candLat]);
              }
            }
          }
        } else if (outWid >= 1) {
          lakeInflow[outWid] = lakeInflow[outWid]! + netOutflow;
        }
      }
    }
  }
  for (const lake of lakeRecords) {
    waterbodies.push({
      id: lake.wid,
      kind: lake.kind,
      surfaceElevationMeters: lake.surfaceElev,
      polygonRings: extractContourPolygons(
        state,
        (id) => cells.waterbodyId[id] === lake.wid,
        deriveSeed(hydroSeed, `lake:${lake.wid}`),
      ),
    });
  }
  // 5. Extract meandering Catmull-Rom spline river polylines strictly on dry land (waterbodyId === -1)
  const fluxThreshold = Math.min(26, Math.max(11.5, 13.5 * Math.pow(n / 4000, -0.10)));
  const inRiverCount = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (cells.waterbodyId[c] !== -1 || cells.elevationMeters[c]! < 0) continue;
    if (cells.runoffFlux[c]! < fluxThreshold) continue;
    const dst = downhill[c]!;
    if (dst >= 0 && cells.waterbodyId[dst] === -1 && cells.runoffFlux[dst]! >= fluxThreshold) {
      inRiverCount[dst] = Math.min(255, inRiverCount[dst]! + 1);
    }
  }
  const sources: number[] = [];
  for (let c = 0; c < n; c++) {
    if (
      cells.waterbodyId[c] === -1 &&
      cells.elevationMeters[c]! >= 0 &&
      cells.runoffFlux[c]! >= fluxThreshold &&
      inRiverCount[c] === 0
    ) {
      sources.push(c);
    }
  }
  sources.sort((a, b) => filled[b]! - filled[a]!);
  const rivers: River[] = state.rivers.filter((r) => r.pinned);
  const visitedRiverCell = new Uint8Array(n);
  const previouslyVisited = new Uint8Array(n);
  const nextRiverId = { now: rivers.reduce((m, r) => Math.max(m, r.id), 0) + 1 };
  return { downhill, inRiverCount, lakeOutletStartPt, nextRiverId, previouslyVisited, rivers, sources, visitedRiverCell };
}

export type HydrologyCellRunoff = ReturnType<typeof hydrologyCellRunoff>;
