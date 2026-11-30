// `mapRendererDestroy`.
import type { MapRenderer } from './map-renderer.js';

/** `MapRenderer.destroy`. */
export function mapRendererDestroy(self: MapRenderer): void {
  self.clearTiles();
  self.canvas.removeEventListener('webglcontextlost', self.onContextLost);
  self.canvas.removeEventListener('webglcontextrestored', self.onContextRestored);
  const { gl } = self;
  const deleted = new Set<WebGLProgram>();
  for (const entry of self.programCache.values()) {
    if (!deleted.has(entry.program)) {
      deleted.add(entry.program);
      gl.deleteProgram(entry.program);
    }
  }
  self.programCache.clear();
  self.layerPrograms.clear();
  self.postPrograms.clear();
  if (self.glyphAtlasTex) gl.deleteTexture(self.glyphAtlasTex);
  if (self.unitQuadVao) gl.deleteVertexArray(self.unitQuadVao);
  if (self.unitQuadVbo) gl.deleteBuffer(self.unitQuadVbo);
  if (self.mrtFbo) gl.deleteFramebuffer(self.mrtFbo);
  if (self.mrtColorTex) gl.deleteTexture(self.mrtColorTex);
  if (self.mrtAuxTex) gl.deleteTexture(self.mrtAuxTex);
  if (self.mrtDepthStencilRb) gl.deleteRenderbuffer?.(self.mrtDepthStencilRb);
  if (self.pingPongFbo) gl.deleteFramebuffer(self.pingPongFbo);
  if (self.pingPongColorTex) gl.deleteTexture(self.pingPongColorTex);
  self.htmlOverlayPass?.destroy();
  self.htmlOverlayPass = null;
}
