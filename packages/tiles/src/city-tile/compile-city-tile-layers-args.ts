import type { SdfGlyphAtlas } from '../sdf-atlas.js';
import type { RuralSiteBBoxIndex, SettlementBBoxIndex } from './clip-polygon-to-rect.js';
import type { RuralSiteGeometryResolver, SettlementGeometryResolver, TileCoord, WorldState } from '@fantasy-maps/core';

/** The arguments of `compileCityTileLayers`, as its parts take them. */
export interface CompileCityTileLayersArgs {
  state: WorldState;
  coord: TileCoord;
  bboxIndex: SettlementBBoxIndex;
  atlas: SdfGlyphAtlas;
  resolveSettlementGeometry?: SettlementGeometryResolver;
  ruralSiteBboxIndex?: RuralSiteBBoxIndex;
  resolveRuralSiteGeometry?: RuralSiteGeometryResolver;
}
