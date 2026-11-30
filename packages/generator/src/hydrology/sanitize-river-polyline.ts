// `isDryLandAtFloat32`, `cleanRiverCellChain`, `computeSegmentIntersectionParam`, `sanitizeRiverPolyline`.
import { findNearestCell, getSharedVoronoiEdge } from '../voronoi-geom.js';
import { clamp } from './fractal-displace-chain.js';
import type { MeshGraph, WorldState } from '@fantasy-maps/core';

export function isDryLandAtFloat32(
  state: WorldState,
  lon: number,
  lat: number,
  hintCell: number,
): boolean {
  const fx = Math.fround(lon);
  const fy = Math.fround(lat);
  const owner = findNearestCell(state.mesh, fx, fy, hintCell);
  return state.cells.waterbodyId[owner] === -1 && state.cells.elevationMeters[owner]! >= 0;
}

export function cleanRiverCellChain(
  mesh: MeshGraph,
  rawChain: number[],
  inRiverCount: Uint8Array,
  previouslyVisited: Uint8Array,
  visitedRiverCell: Uint8Array,
): number[] {
  // 1. Excise any repeated cell cycles
  const chain: number[] = [];
  const indexByCell = new Map<number, number>();
  for (const cid of rawChain) {
    const prevIdx = indexByCell.get(cid);
    if (prevIdx !== undefined) {
      for (let k = prevIdx + 1; k < chain.length; k++) {
        const dropped = chain[k]!;
        indexByCell.delete(dropped);
        if (previouslyVisited[dropped] === 0) visitedRiverCell[dropped] = 0;
      }
      chain.length = prevIdx + 1;
    } else {
      indexByCell.set(cid, chain.length);
      chain.push(cid);
    }
  }

  // 2. Shortcut acute 1-cell Voronoi triangle detours (dot < -0.15) unless confluence cell
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    let i = 1;
    while (i < chain.length - 1) {
      const prev = chain[i - 1]!;
      const curr = chain[i]!;
      const next = chain[i + 1]!;
      if (inRiverCount[curr]! < 2 && getSharedVoronoiEdge(mesh, prev, next) !== null) {
        const ux = mesh.cellLon[curr]! - mesh.cellLon[prev]!;
        const uy = mesh.cellLat[curr]! - mesh.cellLat[prev]!;
        const vx = mesh.cellLon[next]! - mesh.cellLon[curr]!;
        const vy = mesh.cellLat[next]! - mesh.cellLat[curr]!;
        const lu = Math.hypot(ux, uy);
        const lv = Math.hypot(vx, vy);
        if (lu > 1e-7 && lv > 1e-7) {
          const dot = (ux * vx + uy * vy) / (lu * lv);
          if (dot < -0.15) {
            chain.splice(i, 1);
            if (previouslyVisited[curr] === 0) visitedRiverCell[curr] = 0;
            changed = true;
            continue;
          }
        }
      }
      i++;
    }
    if (!changed) break;
  }

  return chain;
}

function computeSegmentIntersectionParam(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): number | null {
  const rX = bx - ax;
  const rY = by - ay;
  const sX = dx - cx;
  const sY = dy - cy;
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) <= 1e-12) return null;
  const qpX = cx - ax;
  const qpY = cy - ay;
  const t = (qpX * sY - qpY * sX) / denom;
  const u = (qpX * rY - qpY * rX) / denom;
  if (t > -1e-7 && t < 1 + 1e-7 && u > -1e-7 && u < 1 + 1e-7) {
    return clamp(t, 0, 1);
  }
  return null;
}

export function sanitizeRiverPolyline(
  state: WorldState,
  coords: number[],
  discharges: number[],
  hintCell: number,
): { coords: number[]; discharges: number[] } {
  const pts: Array<[number, number]> = [];
  const flux: number[] = [];
  for (let i = 0; i < discharges.length; i++) {
    const x = coords[i * 2]!;
    const y = coords[i * 2 + 1]!;
    if (pts.length > 0) {
      const prev = pts[pts.length - 1]!;
      if (Math.hypot(x - prev[0], y - prev[1]) < 1e-7) {
        flux[flux.length - 1] = Math.max(flux[flux.length - 1]!, discharges[i]!);
        continue;
      }
    }
    pts.push([x, y]);
    flux.push(discharges[i]!);
  }

  // 1. Excise any 2D self-intersecting loops
  for (let pass = 0; pass < 4; pass++) {
    let excised = false;
    for (let i = 0; i < pts.length - 3 && !excised; i++) {
      for (let j = i + 2; j < pts.length - 1; j++) {
        const t = computeSegmentIntersectionParam(
          pts[i]![0],
          pts[i]![1],
          pts[i + 1]![0],
          pts[i + 1]![1],
          pts[j]![0],
          pts[j]![1],
          pts[j + 1]![0],
          pts[j + 1]![1],
        );
        if (t !== null) {
          const ix = Math.fround(pts[i]![0] + (pts[i + 1]![0] - pts[i]![0]) * t);
          const iy = Math.fround(pts[i]![1] + (pts[i + 1]![1] - pts[i]![1]) * t);
          if (isDryLandAtFloat32(state, ix, iy, hintCell)) {
            pts.splice(i + 1, j - i, [ix, iy]);
            flux.splice(i + 1, j - i, flux[j]!);
          } else {
            pts.splice(i + 1, j - i);
            flux.splice(i + 1, j - i);
          }
          excised = true;
          break;
        }
      }
    }
    if (!excised) break;
  }

  // 2. Remove sharp backward reversal folds (dot <= -0.82)
  for (let pass = 0; pass < 4; pass++) {
    let folded = false;
    let i = 1;
    while (i < pts.length - 1) {
      const ux = pts[i]![0] - pts[i - 1]![0];
      const uy = pts[i]![1] - pts[i - 1]![1];
      const vx = pts[i + 1]![0] - pts[i]![0];
      const vy = pts[i + 1]![1] - pts[i]![1];
      const lu = Math.hypot(ux, uy);
      const lv = Math.hypot(vx, vy);
      if (lu < 1e-7 || (lv > 1e-7 && (ux * vx + uy * vy) / (lu * lv) <= -0.82)) {
        pts.splice(i, 1);
        flux.splice(i, 1);
        folded = true;
        continue;
      }
      i++;
    }
    if (!folded) break;
  }

  // Ensure monotonic discharge and >= 5 vertices when valid dry-land span exists
  for (let i = 1; i < flux.length; i++) {
    if (flux[i]! < flux[i - 1]!) flux[i] = flux[i - 1]!;
  }

  while (pts.length >= 2 && pts.length < 5) {
    let inserted = false;
    for (let i = 0; i < pts.length - 1; i++) {
      const mx = Math.fround((pts[i]![0] + pts[i + 1]![0]) * 0.5);
      const my = Math.fround((pts[i]![1] + pts[i + 1]![1]) * 0.5);
      if (isDryLandAtFloat32(state, mx, my, hintCell)) {
        pts.splice(i + 1, 0, [mx, my]);
        flux.splice(i + 1, 0, (flux[i]! + flux[i + 1]!) * 0.5);
        inserted = true;
        break;
      }
    }
    if (!inserted) break;
  }

  const outCoords: number[] = [];
  for (const [x, y] of pts) outCoords.push(x, y);
  return { coords: outCoords, discharges: flux };
}
