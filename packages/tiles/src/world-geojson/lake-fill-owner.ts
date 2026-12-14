import type { WorldState } from '@fantasy-maps/core';

const lakeFillOwnerCache = new WeakMap<WorldState, Int32Array>();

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

  const queue = new Int32Array(n);
  let qHead = 0;
  let qTail = 0;

  for (let c = 0; c < n; c++) {
    if (cells.waterbodyId[c] === -1 && cells.elevationMeters[c]! >= 0) {
      owner[c] = c;
    }
  }

  for (let c = 0; c < n; c++) {
    if (cells.waterbodyId[c]! < 1) continue;
    const cx = mesh.cellLon[c]!;
    const cy = mesh.cellLat[c]!;
    const cosLat = Math.max(0.15, Math.cos((cy * Math.PI) / 180));
    const ns = mesh.cellNeighborOffsets[c]!;
    const ne = mesh.cellNeighborOffsets[c + 1]!;
    let bestLand = -1;
    let bestD2 = Infinity;
    for (let i = ns; i < ne; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (owner[nb] !== nb) continue;
      const dx = (mesh.cellLon[nb]! - cx) * cosLat;
      const dy = mesh.cellLat[nb]! - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2 || (d2 === bestD2 && (bestLand < 0 || nb < bestLand))) {
        bestD2 = d2;
        bestLand = nb;
      }
    }
    if (bestLand >= 0) {
      owner[c] = bestLand;
      queue[qTail++] = c;
    }
  }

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
        const nx = mesh.cellLon[nb]!;
        const ny = mesh.cellLat[nb]!;
        const cosLat = Math.max(0.15, Math.cos((ny * Math.PI) / 180));
        const bns = mesh.cellNeighborOffsets[nb]!;
        const bne = mesh.cellNeighborOffsets[nb + 1]!;
        let bestOwner = src;
        let bestD2 = Infinity;
        for (let j = bns; j < bne; j++) {
          const adj = mesh.cellNeighborIds[j]!;
          const cand = owner[adj]!;
          if (cand < 0) continue;
          const dx = (mesh.cellLon[cand]! - nx) * cosLat;
          const dy = mesh.cellLat[cand]! - ny;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestD2 || (d2 === bestD2 && cand < bestOwner)) {
            bestD2 = d2;
            bestOwner = cand;
          }
        }
        owner[nb] = bestOwner;
        queue[qTail++] = nb;
      }
    }
    qHead = ringEnd;
  }

  lakeFillOwnerCache.set(state, owner);
  return owner;
}
