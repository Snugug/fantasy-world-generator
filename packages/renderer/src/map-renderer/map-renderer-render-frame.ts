// `mapRendererRenderFrame`.
import { mapRendererRenderFrameGetTileMat } from './get-tile-mat.js';
import type { MapRendererRenderFrameArgs } from './map-renderer-render-frame-args.js';
import { mapRendererRenderFrameMapRendererRenderFramePart2 } from './map-renderer-render-frame-part2.js';
import type { MapRenderer } from './map-renderer.js';

/** `MapRenderer.renderFrame`. */
export function mapRendererRenderFrame(self: MapRenderer, nowMs: number): void {
  const args: MapRendererRenderFrameArgs = { self, nowMs };
  if (self.contextLost) return;
  const getTileMatPart = mapRendererRenderFrameGetTileMat(args);
  const mapRendererRenderFramePart2Part = mapRendererRenderFrameMapRendererRenderFramePart2(args, getTileMatPart);
}
