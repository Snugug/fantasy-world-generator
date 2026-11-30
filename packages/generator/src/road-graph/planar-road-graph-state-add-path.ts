// `planarRoadGraphStateAddPath`, `planarRoadGraphStateCrossesExisting`, `planarRoadGraphStateFindShortExistingSubpath`, `planarRoadGraphStateCollapseShortBypassChords`.
import { haversineMeters } from '../det-geo.js';
import { type PlanarRoadGraphState, ROAD_GRID_SIZE, roadEdgeKey, segmentsProperlyCross2D } from './compute-delaunay-and-urquhart-edges.js';

/** `PlanarRoadGraphState.addPath`. */
export function planarRoadGraphStateAddPath(self: PlanarRoadGraphState, cellPath: ReadonlyArray<number>): void {
  const { mesh } = self.state;
  for (const c of cellPath) {
    if (!self.nodes.has(c)) {
      self.nodes.add(c);
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      for (let k = s; k < e; k++) {
        const nb = mesh.cellNeighborIds[k]!;
        if (self.nearRoadNodeCount[nb]! < 255) self.nearRoadNodeCount[nb]!++;
      }
    }
  }
  for (let i = 0; i < cellPath.length - 1; i++) {
    const u = cellPath[i]!;
    const v = cellPath[i + 1]!;
    if (u === v) continue;
    const key = roadEdgeKey(u, v);
    if (self.edges.has(key)) continue;
    self.edges.add(key);
    self.edgeNumbers.add(u < v ? u * self.state.mesh.cellCount + v : v * self.state.mesh.cellCount + u);
    const ax = self.nodeNx[u]!;
    const ay = self.nodeNy[u]!;
    const bx = self.nodeNx[v]!;
    const by = self.nodeNy[v]!;
    const segIdx = self.segments.length;
    self.segments.push({ u, v, ax, ay, bx, by });
    if (segIdx >= self.segSeenTick.length) {
      const nextTick = new Int32Array(self.segSeenTick.length * 2);
      nextTick.set(self.segSeenTick);
      self.segSeenTick = nextTick;
    }
    const x0 = self.bucketCoordX(ax < bx ? ax : bx);
    const x1 = self.bucketCoordX(ax > bx ? ax : bx);
    const y0 = self.bucketCoordY(ay < by ? ay : by);
    const y1 = self.bucketCoordY(ay > by ? ay : by);
    for (let byCell = y0; byCell <= y1; byCell++) {
      const rowOffset = byCell * ROAD_GRID_SIZE;
      for (let bxCell = x0; bxCell <= x1; bxCell++) {
        self.segBuckets[rowOffset + bxCell]!.push(segIdx);
      }
    }
    let setU = self.nodeNeighbors.get(u);
    if (!setU) {
      setU = new Set<number>();
      self.nodeNeighbors.set(u, setU);
    }
    setU.add(v);
    let setV = self.nodeNeighbors.get(v);
    if (!setV) {
      setV = new Set<number>();
      self.nodeNeighbors.set(v, setV);
    }
    setV.add(u);

    const { mesh, meta } = self.state;
    const edgeDist = haversineMeters(
      mesh.cellLon[u]!,
      mesh.cellLat[u]!,
      mesh.cellLon[v]!,
      mesh.cellLat[v]!,
      meta.planetRadiusMeters,
    );
    let distU = self.nodeNeighborDists.get(u);
    if (!distU) {
      distU = [];
      self.nodeNeighborDists.set(u, distU);
    }
    distU.push({ to: v, dist: edgeDist });
    let distV = self.nodeNeighborDists.get(v);
    if (!distV) {
      distV = [];
      self.nodeNeighborDists.set(v, distV);
    }
    distV.push({ to: u, dist: edgeDist });
  }
}

/** `PlanarRoadGraphState.crossesExisting`. */
export function planarRoadGraphStateCrossesExisting(self: PlanarRoadGraphState, u: number, v: number): boolean {
  if (self.edgeNumbers.has(u < v ? u * self.state.mesh.cellCount + v : v * self.state.mesh.cellCount + u)) return false;
  const ax = self.nodeNx[u]!;
  const ay = self.nodeNy[u]!;
  const bx = self.nodeNx[v]!;
  const by = self.nodeNy[v]!;
  const x0 = self.bucketCoordX(ax < bx ? ax : bx);
  const x1 = self.bucketCoordX(ax > bx ? ax : bx);
  const y0 = self.bucketCoordY(ay < by ? ay : by);
  const y1 = self.bucketCoordY(ay > by ? ay : by);
  const tick = ++self.checkTick;
  for (let byCell = y0; byCell <= y1; byCell++) {
    const rowOffset = byCell * ROAD_GRID_SIZE;
    for (let bxCell = x0; bxCell <= x1; bxCell++) {
      const bucket = self.segBuckets[rowOffset + bxCell]!;
      for (let i = 0; i < bucket.length; i++) {
        const segIdx = bucket[i]!;
        if (self.segSeenTick[segIdx] === tick) continue;
        self.segSeenTick[segIdx] = tick;
        const seg = self.segments[segIdx]!;
        if (seg.u === u || seg.u === v || seg.v === u || seg.v === v) continue;
        if (segmentsProperlyCross2D(ax, ay, bx, by, seg.ax, seg.ay, seg.bx, seg.by)) {
          return true;
        }
      }
    }
  }
  return false;
}

/** `PlanarRoadGraphState.findShortExistingSubpath`. */
export function planarRoadGraphStateFindShortExistingSubpath(self: PlanarRoadGraphState, startC: number, goalC: number, maxHops: number): number[] | null {
  if (!self.nodes.has(startC) || !self.nodes.has(goalC)) return null;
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
    const nbs = self.nodeNeighbors.get(cur);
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

/** `PlanarRoadGraphState.collapseShortBypassChords`. */
export function planarRoadGraphStateCollapseShortBypassChords(self: PlanarRoadGraphState, cellPath: ReadonlyArray<number>, settlementCells: ReadonlySet<number>): number[] {
  if (self.edges.size === 0 || cellPath.length < 3) return cellPath.slice();
  const { mesh, meta } = self.state;
  const out: number[] = [];
  let i = 0;
  while (i < cellPath.length) {
    const u = cellPath[i]!;
    out.push(u);
    if (i === cellPath.length - 1) break;
    if (!self.nodes.has(u) || self.edges.has(roadEdgeKey(u, cellPath[i + 1]!))) {
      i++;
      continue;
    }
    let j = i + 1;
    let hasNewSettlement = false;
    while (j < cellPath.length && !self.nodes.has(cellPath[j]!) && j - i <= 8) {
      if (settlementCells.has(cellPath[j]!)) {
        hasNewSettlement = true;
        break;
      }
      j++;
    }
    if (
      !hasNewSettlement &&
      j < cellPath.length &&
      j - i <= 8 &&
      self.nodes.has(cellPath[j]!)
    ) {
      const existingSub = self.findShortExistingSubpath(u, cellPath[j]!, (j - i) + 2);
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
        if (existLen <= chordLen * 1.32) {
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
