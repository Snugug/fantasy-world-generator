// `layoutTileSymbols`.
import type { VtLikeFeature } from '../polygon-buffer.js';
import type { SdfGlyphAtlas } from '../sdf-atlas.js';
import { layoutTileSymbolsEmitCenteredText } from './emit-centered-text.js';
import type { LayoutTileSymbolsArgs } from './layout-tile-symbols-args.js';
import { layoutTileSymbolsStep2 } from './step2.js';
import type { SymbolGpuBuffers } from './symbol-gpu-buffers.js';

export function layoutTileSymbols(
  features: ReadonlyArray<VtLikeFeature>,
  atlas: SdfGlyphAtlas,
  tileZoom: number = 6,
): SymbolGpuBuffers {
  const args: LayoutTileSymbolsArgs = { features, atlas, tileZoom };
  const emitCenteredTextPart = layoutTileSymbolsEmitCenteredText(args);
  const step2Part = layoutTileSymbolsStep2(args, emitCenteredTextPart);
  const { indices, verts } = emitCenteredTextPart;
  return {
    vertices: Float32Array.from(verts),
    indices: Uint32Array.from(indices),
  };
}
