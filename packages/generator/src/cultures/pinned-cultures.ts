import type { GenerateCulturesArgs } from './generate-cultures-args.js';
import { createPrng, type Culture, deriveSeed, PIN_CULTURE } from '@fantasy-maps/core';

/** Part of `generateCultures`: `meta`, `mesh`, `cells`, `n`, `sphereRng`, `epochRng` and what goes with them. */
export function culturesPinnedCultures(args: GenerateCulturesArgs) {
  const { state } = args;
  const { meta, mesh, cells } = state;
  const n = mesh.cellCount;
  const sphereRng = createPrng(deriveSeed(meta.worldSeed, 'stage:cultures:spheres'));
  const epochRng = createPrng(deriveSeed(meta.worldSeed, 'stage:cultures:epochs'));
  const nameRng = createPrng(deriveSeed(meta.worldSeed, 'stage:cultures:names'));
  const pinnedCultures: Culture[] = state.cultures
    .filter((c) => c.pinned)
    .map((c) => ({ ...c, status: c.status ?? 'living' }));
  const reservedIds = new Set<number>(pinnedCultures.map((c) => c.id));
  const dryLandMask = new Uint8Array(n);
  const dryLandCount = { now: 0 };
  for (let c = 0; c < n; c++) {
    const isDryLand = cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1;
    if (!isDryLand) {
      cells.cultureId[c] = 0;
      cells.substrateCultureId[c] = 0;
      cells.substrateStrength[c] = 0;
      continue;
    }
    dryLandMask[c] = 1;
    dryLandCount.now++;
    if ((cells.pinnedMask[c]! & PIN_CULTURE) === 0) {
      cells.cultureId[c] = 0;
      cells.substrateCultureId[c] = 0;
      cells.substrateStrength[c] = 0;
    } else if (cells.cultureId[c]! > 0) {
      reservedIds.add(cells.cultureId[c]!);
    }
  }
  return { cells, dryLandCount, dryLandMask, epochRng, mesh, meta, n, nameRng, pinnedCultures, reservedIds, sphereRng };
}

export type CulturesPinnedCultures = ReturnType<typeof culturesPinnedCultures>;
