// `layoutTileSymbols`.
import type { VtLikeFeature } from '../polygon-buffer.js';
import type { SdfGlyphAtlas } from '../sdf-atlas.js';
import { layoutTileSymbolsEmitCenteredText } from './emit-centered-text.js';
import type { LayoutTileSymbolsArgs } from './layout-tile-symbols-args.js';
import { layoutTileSymbolsStep2 } from './step2.js';
import type { BBoxItem, SymbolGpuBuffers } from './symbol-gpu-buffers.js';
import type { BoxCollisionIndex } from '../spatial-index/bbox-index.js';

export function layoutTileSymbols(
  features: ReadonlyArray<VtLikeFeature>,
  atlas: SdfGlyphAtlas,
  tileZoom: number = 6,
  sharedCollisionTree?: BoxCollisionIndex,
  avoid?: BoxCollisionIndex,
): SymbolGpuBuffers {
  const args: LayoutTileSymbolsArgs = { features, atlas, tileZoom, sharedCollisionTree, avoid };
  const emitCenteredTextPart = layoutTileSymbolsEmitCenteredText(args);
  layoutTileSymbolsStep2(args, emitCenteredTextPart);
  const { indices, verts } = emitCenteredTextPart;
  return {
    vertices: Float32Array.from(verts),
    indices: Uint32Array.from(indices),
  };
}
