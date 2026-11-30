// `assignGreedyTintIndices`, `BIOME_MULT_TABLE`.
import { BIOMES, SUBDIVISION_TINT_COUNT } from '@fantasy-maps/core';

export const BIOME_MULT_TABLE: Float32Array = (() => {
  const arr = new Float32Array(BIOMES.length);
  for (let i = 0; i < BIOMES.length; i++) {
    const b = BIOMES[i]!;
    if (
      b === 'temperate-grassland' ||
      b === 'temperate-deciduous-forest' ||
      b === 'mediterranean-scrub' ||
      b === 'savanna'
    ) {
      arr[i] = 0.9;
    } else if (b === 'desert' || b === 'tundra' || b === 'wetland') {
      arr[i] = 1.75;
    } else if (b === 'ice' || b === 'alpine') {
      arr[i] = 3.2;
    } else {
      arr[i] = 1.0;
    }
  }
  return arr;
})();

export function assignGreedyTintIndices<T extends { id: number; tintIndex: number; pinned: boolean }>(
  entities: readonly T[],
  adjacency: ReadonlyMap<number, ReadonlySet<number>>,
  anchorEntityId: number | null,
): void {
  const tintById = new Map<number, number>();
  for (const e of entities) {
    if (e.pinned) {
      tintById.set(e.id, e.tintIndex);
    }
  }
  if (anchorEntityId !== null && !tintById.has(anchorEntityId)) {
    const anchor = entities.find((e) => e.id === anchorEntityId);
    if (anchor) {
      anchor.tintIndex = 0;
      tintById.set(anchor.id, 0);
    }
  }

  const uncolored = entities
    .filter((e) => !tintById.has(e.id))
    .sort((a, b) => {
      const degDiff = (adjacency.get(b.id)?.size ?? 0) - (adjacency.get(a.id)?.size ?? 0);
      return degDiff !== 0 ? degDiff : a.id - b.id;
    });

  const neighborCounts = new Uint16Array(SUBDIVISION_TINT_COUNT);
  for (const e of uncolored) {
    neighborCounts.fill(0);
    const nbs = adjacency.get(e.id);
    if (nbs) {
      for (const nbId of nbs) {
        const nbTint = tintById.get(nbId);
        if (nbTint !== undefined && nbTint >= 0 && nbTint < SUBDIVISION_TINT_COUNT) {
          neighborCounts[nbTint] = neighborCounts[nbTint]! + 1;
        }
      }
    }

    let bestSlot = 0;
    let bestCount = neighborCounts[0]!;
    for (let slot = 0; slot < SUBDIVISION_TINT_COUNT; slot++) {
      const cnt = neighborCounts[slot]!;
      if (cnt === 0) {
        bestSlot = slot;
        break;
      }
      if (cnt < bestCount) {
        bestCount = cnt;
        bestSlot = slot;
      }
    }
    e.tintIndex = bestSlot;
    tintById.set(e.id, bestSlot);
  }
}
