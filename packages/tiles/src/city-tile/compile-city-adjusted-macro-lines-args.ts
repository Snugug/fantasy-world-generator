import type { SettlementBBoxIndex } from './clip-polygon-to-rect.js';
import type { IndexedMacroLineFeature, MacroTransitSource } from './clip-polyline-outside-convex.js';
import type { SettlementGeometryResolver, TileCoord, WorldState } from '@fantasy-maps/core';

/** The arguments of `compileCityAdjustedMacroLines`, as its parts take them. */
export interface CompileCityAdjustedMacroLinesArgs {
  source: MacroTransitSource;
  indexedFeatures: ReadonlyArray<IndexedMacroLineFeature>;
  coord: TileCoord;
  state: WorldState;
  bboxIndex: SettlementBBoxIndex;
  resolveSettlementGeometry?: SettlementGeometryResolver;
}
