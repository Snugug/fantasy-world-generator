import type { CompileCityAdjustedMacroLinesArgs } from './compile-city-adjusted-macro-lines-args.js';
import type { CityAdjustedMacroLinesOverlappingFeatures } from './overlapping-features.js';

/** Part of `compileCityAdjustedMacroLines`: `candidates`. */
export function cityAdjustedMacroLinesCandidates(
  args: CompileCityAdjustedMacroLinesArgs, overlappingFeaturesPart: CityAdjustedMacroLinesOverlappingFeatures,
) {
  const { bboxIndex } = args;
  const { qMaxLat, qMaxLon, qMinLat, qMinLon } = overlappingFeaturesPart;
  const candidates = bboxIndex.searchBounds(qMinLon, qMinLat, qMaxLon, qMaxLat);
  return { candidates };
}

export type CityAdjustedMacroLinesCandidates = ReturnType<typeof cityAdjustedMacroLinesCandidates>;
