import type { MapRendererRenderFrameGetTileMat } from './get-tile-mat.js';
import type { MapRendererRenderFrameArgs } from './map-renderer-render-frame-args.js';

/** Part of `mapRendererRenderFrame`: Set-up. */
export function mapRendererRenderFrameMapRendererRenderFramePart2(
  args: MapRendererRenderFrameArgs, getTileMatPart: MapRendererRenderFrameGetTileMat,
) {
  const { self } = args;
  const { gl, height, width } = getTileMatPart;
  if (self.htmlFocusPlacement && self.htmlOverlayPass?.hasTexture()) {
    gl.viewport(0, 0, width, height);
    self.htmlOverlayPass.draw(
      self.htmlFocusPlacement,
      self.camera.widthPx,
      self.camera.heightPx,
    );
  }
}

export type MapRendererRenderFrameMapRendererRenderFramePart2 = ReturnType<typeof mapRendererRenderFrameMapRendererRenderFramePart2>;
