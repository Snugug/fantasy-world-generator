import type { VtLikeFeature } from '../polygon-buffer.js';
import type { SdfGlyphAtlas } from '../sdf-atlas.js';

/** The arguments of `layoutTileSymbols`, as its parts take them. */
export interface LayoutTileSymbolsArgs {
  features: ReadonlyArray<VtLikeFeature>;
  atlas: SdfGlyphAtlas;
  tileZoom: number;
}
