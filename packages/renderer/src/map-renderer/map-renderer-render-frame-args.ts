import type { MapRenderer } from './map-renderer.js';

/** The arguments of `mapRendererRenderFrame`, as its parts take them. */
export interface MapRendererRenderFrameArgs {
  self: MapRenderer;
  nowMs: number;
}
