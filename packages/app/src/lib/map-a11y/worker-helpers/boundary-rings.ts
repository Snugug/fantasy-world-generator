// Voronoi cell boundary ring extraction, bounds, and spherical surface area helpers.
import type { GeoBounds, WorldState } from '@fantasy-maps/core';

/**
 * Extracts closed, 1-pass Chaikin-smoothed geographic boundary rings (`[lon0, lat0, ...]`) for
 * a set of contiguous or disjoint Voronoi cells (canceling interior half-edges, preserving holes).
 */
export function extractCellsBoundaryRings(
  mesh: Pick<WorldState['mesh'], 'cellVertexOffsets' | 'cellVertexIds' | 'vertexLon' | 'vertexLat'>,
  cellIds: readonly number[],
  mapBounds?: GeoBounds,
): number[][] {
  if (!mesh.cellVertexOffsets || !mesh.cellVertexIds || cellIds.length === 0) return [];

  const outEdges = new Map<number, number[]>();
  const addHalfEdge = (u: number, v: number) => {
    const rev = outEdges.get(v);
    if (rev) {
      const idx = rev.indexOf(u);
      if (idx !== -1) {
        rev.splice(idx, 1);
        if (rev.length === 0) outEdges.delete(v);
        return;
      }
    }
    const list = outEdges.get(u);
    if (list) list.push(v);
    else outEdges.set(u, [v]);
  };

  for (const c of cellIds) {
    const s = mesh.cellVertexOffsets[c];
    const e = mesh.cellVertexOffsets[c + 1];
    if (s === undefined || e === undefined || e - s < 3) continue;

    const vids: number[] = [];
    for (let i = s; i < e; i++) {
      const vid = mesh.cellVertexIds[i]!;
      if (vids.length === 0 || vids[vids.length - 1] !== vid) {
        vids.push(vid);
      }
    }
    while (vids.length >= 2 && vids[0] === vids[vids.length - 1]) {
      vids.pop();
    }
    if (vids.length < 3) continue;

    let area2 = 0;
    for (let i = 0, len = vids.length, j = len - 1; i < len; j = i++) {
      const vj = vids[j]!;
      const vi = vids[i]!;
      area2 +=
        mesh.vertexLon[vj]! * mesh.vertexLat[vi]! - mesh.vertexLon[vi]! * mesh.vertexLat[vj]!;
    }
    if (area2 < 0) vids.reverse();

    for (let k = 0; k < vids.length; k++) {
      const u = vids[k]!;
      const v = vids[(k + 1) % vids.length]!;
      if (u !== v) addHalfEdge(u, v);
    }
  }

  const rawLoops: number[][] = [];
  while (outEdges.size > 0) {
    const iter = outEdges.entries().next();
    if (iter.done) break;
    const [startU, firstList] = iter.value;
    if (firstList.length === 0) {
      outEdges.delete(startU);
      continue;
    }

    const loop: number[] = [startU];
    let cur = firstList.pop()!;
    if (firstList.length === 0) outEdges.delete(startU);

    let closed = false;
    let safety = 0;
    const maxSteps = 50_000;
    while (safety++ < maxSteps) {
      if (cur === startU) {
        closed = true;
        break;
      }
      loop.push(cur);
      const nextList = outEdges.get(cur);
      if (!nextList || nextList.length === 0) {
        outEdges.delete(cur);
        break;
      }
      const next = nextList.pop()!;
      if (nextList.length === 0) outEdges.delete(cur);
      cur = next;
    }

    if (closed && loop.length >= 3) {
      rawLoops.push(loop);
    }
  }

  const clampLon = (x: number) =>
    mapBounds ? Math.max(mapBounds.minLon, Math.min(mapBounds.maxLon, x)) : x;
  const clampLat = (y: number) =>
    mapBounds ? Math.max(mapBounds.minLat, Math.min(mapBounds.maxLat, y)) : y;

  const rings: number[][] = [];
  for (const loop of rawLoops) {
    const n = loop.length;
    const flat: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = loop[i]!;
      const b = loop[(i + 1) % n]!;
      const ax = mesh.vertexLon[a]!;
      const ay = mesh.vertexLat[a]!;
      const bx = mesh.vertexLon[b]!;
      const by = mesh.vertexLat[b]!;
      flat.push(
        clampLon(0.75 * ax + 0.25 * bx),
        clampLat(0.75 * ay + 0.25 * by),
        clampLon(0.25 * ax + 0.75 * bx),
        clampLat(0.25 * ay + 0.75 * by),
      );
    }
    if (flat.length >= 6) rings.push(flat);
  }
  return rings;
}

/** Computes the geographic bounding box enclosing one or more flattened rings `[lon0, lat0, ...]`. */
export function computeRingsBounds(outlines: readonly number[][]): GeoBounds | undefined {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  let hasPoint = false;
  for (const ring of outlines) {
    for (let i = 0; i + 1 < ring.length; i += 2) {
      const x = ring[i]!;
      const y = ring[i + 1]!;
      if (x < minLon) minLon = x;
      if (x > maxLon) maxLon = x;
      if (y < minLat) minLat = y;
      if (y > maxLat) maxLat = y;
      hasPoint = true;
    }
  }
  return hasPoint ? { minLon, minLat, maxLon, maxLat } : undefined;
}

/**
 * Computes the spherical surface area (km²) enclosed by one or more flattened `[lon0, lat0, ...]` rings
 * (CCW outer rings contribute positive area and CW interior holes subtract automatically).
 */
export function computeRingsAreaKm2(
  outlines: readonly number[][],
  planetRadiusMeters: number,
): number {
  if (outlines.length === 0 || planetRadiusMeters <= 0) return 0;
  const rKm = planetRadiusMeters / 1000;
  const deg2Rad = Math.PI / 180;
  let signedTotal = 0;
  for (const ring of outlines) {
    const n = ring.length >> 1;
    if (n < 3) continue;
    let ringSum = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const lon1 = ring[i * 2]! * deg2Rad;
      const lat1 = ring[i * 2 + 1]! * deg2Rad;
      const lon2 = ring[j * 2]! * deg2Rad;
      const lat2 = ring[j * 2 + 1]! * deg2Rad;
      ringSum += (lon2 - lon1) * (Math.sin(lat1) + Math.sin(lat2));
    }
    signedTotal += -0.5 * rKm * rKm * ringSum;
  }
  return Math.abs(signedTotal);
}
