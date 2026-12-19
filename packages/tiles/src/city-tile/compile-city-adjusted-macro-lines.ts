// `compileCityAdjustedMacroLines`.
import type { VtLikeFeature } from '../polygon-buffer.js';
import { adjustMacroLinesToCities } from './adjust-macro-lines-to-cities.js';
import type { SettlementBBoxIndex } from './clip-polygon-to-rect.js';
import type { IndexedMacroLineFeature, MacroTransitSource } from './clip-polyline-outside-convex.js';
import type { CompileCityAdjustedMacroLinesArgs } from './compile-city-adjusted-macro-lines-args.js';
import { createMacroLineAdjustment } from './macro-line-adjustment.js';
import { resolveActiveCityHubs } from './resolve-active-city-hubs.js';
import { degToRad, radToDeg, type SettlementGeometryResolver, type TileCoord, tileXYToBounds, type WorldState } from '@fantasy-maps/core';

/**
 * The features of the source near the tile (within the reach of a city's influence), with the
 * bounds they were sought in and the planet's radius.
 */
function overlappingMacroLineFeatures(args: CompileCityAdjustedMacroLinesArgs) {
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

/**
 * Adjusts macro regional transit polylines (`routes`, `rails`, `rail-services`, `airships`,
 * `teleportation`) at city-emergence zooms (`z >= 7`) so they integrate seamlessly with each city's
 * physical gates & distinct transit hubs instead of converging on `(0, 0)`.
 * Returns `null` when `coord.z < 7` or no city affects this tile (fast fallback to `TileFeatureIndex`).
 */
export function compileCityAdjustedMacroLines(
  source: MacroTransitSource,
  indexedFeatures: ReadonlyArray<IndexedMacroLineFeature>,
  coord: TileCoord,
  state: WorldState,
  bboxIndex: SettlementBBoxIndex,
  resolveSettlementGeometry?: SettlementGeometryResolver,
): VtLikeFeature[] | null {
  const args: CompileCityAdjustedMacroLinesArgs = { source, indexedFeatures, coord, state, bboxIndex, resolveSettlementGeometry };
  if (coord.z < 7 || indexedFeatures.length === 0) return null;
  const { overlappingFeatures, qMaxLat, qMaxLon, qMinLat, qMinLon, radiusM } = overlappingMacroLineFeatures(args);
  if (overlappingFeatures.length === 0) return [];
  const candidates = bboxIndex.searchBounds(qMinLon, qMinLat, qMaxLon, qMaxLat);
  if (candidates.length === 0 && source !== 'teleportation') return null;
  const { activeById, activeCities } = resolveActiveCityHubs(args, radiusM, candidates);
  if (activeCities.length === 0 && source !== 'teleportation') return null;
  return adjustMacroLinesToCities(createMacroLineAdjustment(args, activeCities, activeById), overlappingFeatures);
}
