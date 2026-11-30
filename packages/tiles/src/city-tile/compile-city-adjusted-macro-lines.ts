// `compileCityAdjustedMacroLines`.
import type { VtLikeFeature } from '../polygon-buffer.js';
import { cityAdjustedMacroLinesActiveCityHub } from './active-city-hub.js';
import { cityAdjustedMacroLinesCandidates } from './candidates.js';
import type { SettlementBBoxIndex } from './clip-polygon-to-rect.js';
import type { IndexedMacroLineFeature, MacroTransitSource } from './clip-polyline-outside-convex.js';
import type { CompileCityAdjustedMacroLinesArgs } from './compile-city-adjusted-macro-lines-args.js';
import { cityAdjustedMacroLinesDrawnFor } from './drawn-for.js';
import { cityAdjustedMacroLinesOverlappingFeatures } from './overlapping-features.js';
import type { SettlementGeometryResolver, TileCoord, WorldState } from '@fantasy-maps/core';

/**
 * Adjusts macro regional transit polylines (`routes`, `rails`, `rail-services`, `airships`,
 * `teleportation`) at city-emergence zooms (`z >= 7`) so they integrate seamlessly with each city's
 * physical gates & distinct transit hubs instead of converging on `(0, 0)`.
 * Returns `null` when `coord.z < 7` or no city affects this tile (fast fallback to `geojson-vt`).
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
  const overlappingFeaturesPart = cityAdjustedMacroLinesOverlappingFeatures(args);
  const { overlappingFeatures } = overlappingFeaturesPart;
  if (overlappingFeatures.length === 0) return [];
  const candidatesPart = cityAdjustedMacroLinesCandidates(args, overlappingFeaturesPart);
  const { candidates } = candidatesPart;
  if (candidates.length === 0 && source !== 'teleportation') return null;
  const activeCityHubPart = cityAdjustedMacroLinesActiveCityHub(args, overlappingFeaturesPart, candidatesPart);
  const { activeCities } = activeCityHubPart;
  if (activeCities.length === 0 && source !== 'teleportation') return null;
  const drawnForPart = cityAdjustedMacroLinesDrawnFor(args, overlappingFeaturesPart, activeCityHubPart);
  const { out } = drawnForPart;
  return out;
}
