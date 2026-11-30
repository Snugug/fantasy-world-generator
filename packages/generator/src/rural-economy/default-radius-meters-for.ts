// `defaultRadiusMetersFor`, `coarseClusterHash`.
import type { RuralSiteKind } from '@fantasy-maps/core';

export function defaultRadiusMetersFor(kind: RuralSiteKind): number {
  switch (kind) {
    case 'farmstead':
      return 340;
    case 'orchard-estate':
      return 300;
    case 'pastoral-ranch':
      return 360;
    case 'mine':
      return 240;
    case 'quarry':
      return 230;
    case 'saltworks':
      return 290;
    case 'logging-camp':
      return 250;
    case 'watermill':
      return 190;
    case 'windmill':
      return 200;
    case 'smelter':
      return 210;
    case 'kiln-works':
      return 210;
    case 'brewery-winery':
      return 230;
    case 'tannery-dyeworks':
      return 195;
  }
}

/** Deterministic spatial noise in [0, 1) from cell coordinates for cohesive estate/orchard clusters. */
export function coarseClusterHash(lon: number, lat: number, seed: number, freq: number): number {
  const gx = Math.floor(lon * freq);
  const gy = Math.floor(lat * freq);
  let h = (gx * 374761393 + gy * 668265263 + (seed ^ 0x9e3779b9)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}
