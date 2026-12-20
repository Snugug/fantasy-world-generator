import type { VtLikeFeature } from '../polygon-buffer.js';
import type { SdfGlyphAtlas } from '../sdf-atlas.js';
import type { BBoxItem } from './symbol-gpu-buffers.js';
import type { BoxCollisionIndex } from '../spatial-index/bbox-index.js';

/** The arguments of `layoutTileSymbols`, as its parts take them. */
export interface LayoutTileSymbolsArgs {
  features: ReadonlyArray<VtLikeFeature>;
  atlas: SdfGlyphAtlas;
  tileZoom: number;
  sharedCollisionTree?: BoxCollisionIndex;
  /** Markers (capital stars) that realm titles move off rather than print over. */
  avoid?: BoxCollisionIndex;
}
