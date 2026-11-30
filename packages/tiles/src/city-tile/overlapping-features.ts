import type { IndexedMacroLineFeature } from './clip-polyline-outside-convex.js';
import type { CompileCityAdjustedMacroLinesArgs } from './compile-city-adjusted-macro-lines-args.js';
import { degToRad, radToDeg, tileXYToBounds } from '@fantasy-maps/core';

/**
 * Part of `compileCityAdjustedMacroLines`: `bounds`, `radiusM`, `midLat`, `cosMid`, `searchPadLat`, `searchPadLon` and what goes with them.
 */
export function cityAdjustedMacroLinesOverlappingFeatures(args: CompileCityAdjustedMacroLinesArgs) {
  const { coord, indexedFeatures, state } = args;
  const bounds = tileXYToBounds(coord);
  const radiusM = state.meta.planetRadiusMeters;
  const midLat = (bounds.minLat + bounds.maxLat) * 0.5;
  const cosMid = Math.max(0.05, Math.cos(degToRad(midLat)));
  const searchPadLat = radToDeg(10_500 / radiusM);
  const searchPadLon = radToDeg(10_500 / (radiusM * cosMid));
  const qMinLon = bounds.minLon - searchPadLon;
  const qMaxLon = bounds.maxLon + searchPadLon;
  const qMinLat = bounds.minLat - searchPadLat;
  const qMaxLat = bounds.maxLat + searchPadLat;
  // Check if any feature of this macro transit source overlaps this tile BEFORE resolving cities.
  const overlappingFeatures: IndexedMacroLineFeature[] = [];
  for (let fi = 0; fi < indexedFeatures.length; fi++) {
    const f = indexedFeatures[fi]!;
    if (f.maxLon < qMinLon || f.minLon > qMaxLon || f.maxLat < qMinLat || f.minLat > qMaxLat) {
      continue;
    }
    overlappingFeatures.push(f);
  }
  return { overlappingFeatures, qMaxLat, qMaxLon, qMinLat, qMinLon, radiusM };
}

export type CityAdjustedMacroLinesOverlappingFeatures = ReturnType<typeof cityAdjustedMacroLinesOverlappingFeatures>;
