import type { WorldState } from '@fantasy-maps/core';

const lakeFillOwnerCache = new WeakMap<WorldState, Int32Array>();

function findNearestNeighborOwner(
  mesh: WorldState['mesh'],
  owner: Int32Array,
  cellId: number,
  onlySelfOwned: boolean,
  fallbackOwner: number,
): number {
  const cx = mesh.cellLon[cellId]!;
  const cy = mesh.cellLat[cellId]!;
  const cosLat = Math.max(0.15, Math.cos((cy * Math.PI) / 180));
  const ns = mesh.cellNeighborOffsets[cellId]!;
  const ne = mesh.cellNeighborOffsets[cellId + 1]!;
  let bestOwner = fallbackOwner;
  let bestD2 = Infinity;
  for (let i = ns; i < ne; i++) {
    const nb = mesh.cellNeighborIds[i]!;
    const cand = owner[nb]!;
    if (onlySelfOwned ? cand !== nb : cand < 0) continue;
    const dx = (mesh.cellLon[cand]! - cx) * cosLat;
    const dy = mesh.cellLat[cand]! - cy;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2 || (d2 === bestD2 && (bestOwner < 0 || cand < bestOwner))) {
      bestD2 = d2;
      bestOwner = cand;
    }
  }
  return bestOwner;
}

function seedShorelineLakeCells(
  mesh: WorldState['mesh'],
  cells: WorldState['cells'],
  owner: Int32Array,
  queue: Int32Array,
): number {
  let qTail = 0;
  for (let c = 0; c < mesh.cellCount; c++) {
    if (cells.waterbodyId[c]! < 1) continue;
    const bestLand = findNearestNeighborOwner(mesh, owner, c, true, -1);
    if (bestLand >= 0) {
      owner[c] = bestLand;
      queue[qTail++] = c;
    }
  }
  return qTail;
}

function propagateLakeOwnersBfs(
  mesh: WorldState['mesh'],
  cells: WorldState['cells'],
  owner: Int32Array,
  queue: Int32Array,
  initialTail: number,
): void {
  let qHead = 0;
  let qTail = initialTail;
  while (qHead < qTail) {
    const ringEnd = qTail;
    for (let qi = qHead; qi < ringEnd; qi++) {
      const cur = queue[qi]!;
      const src = owner[cur]!;
      const ns = mesh.cellNeighborOffsets[cur]!;
      const ne = mesh.cellNeighborOffsets[cur + 1]!;
      for (let i = ns; i < ne; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (cells.waterbodyId[nb]! < 1 || owner[nb] !== -1) continue;
        owner[nb] = findNearestNeighborOwner(mesh, owner, nb, false, src);
        queue[qTail++] = nb;
      }
    }
    qHead = ringEnd;
  }
}

/**
 * Maps every dry-land cell to itself, every ocean cell to `-1`, and every lake cell
 * (`waterbodyId[c] >= 1`) to its geographically nearest dry-land cell via multi-source BFS.
 *
 * Used strictly for thematic fill polygon continuity (polities, biomes, provinces,
 * municipalities, cultures, languages, religions, land-use) so opaque Marching-Squares `lakes`
 * render cleanly on top with zero exposed cream Voronoi wedges behind curved lake shores.
 * Terrestrial border lines remain gated by `dryL && dryR` so no borders ever draw over lakes.
 */
export function getLakeFillOwner(state: WorldState): Int32Array {
  const cached = lakeFillOwnerCache.get(state);
  if (cached && cached.length === state.mesh.cellCount) return cached;

  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const owner = new Int32Array(n);
  owner.fill(-1);
  if (n === 0) {
    lakeFillOwnerCache.set(state, owner);
    return owner;
  }

  for (let c = 0; c < n; c++) {
    if (cells.waterbodyId[c] === -1 && cells.elevationMeters[c]! >= 0) {
      owner[c] = c;
    }
  }

  const queue = new Int32Array(n);
  const qTail = seedShorelineLakeCells(mesh, cells, owner, queue);
  propagateLakeOwnersBfs(mesh, cells, owner, queue, qTail);

  lakeFillOwnerCache.set(state, owner);
  return owner;
}
