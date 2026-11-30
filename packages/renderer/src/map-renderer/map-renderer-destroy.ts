// `mapRendererHandleContextRestored`, `mapRendererDisposeGpuTile`, `mapRendererDestroy`.
import type { GpuTileEntry } from './extract-symbol-boxes.js';
import { mapRendererCompileActiveStyle, mapRendererInitSharedGpuResources } from './map-renderer-patch-tile-layers.js';
import type { MapRenderer } from './map-renderer.js';

/** Handles `webglcontextrestored` by rebuilding WebGL resources and re-uploading retained tiles. */
export function mapRendererHandleContextRestored(self: MapRenderer): void {
  const retained = [...self.rawTileRetention.values()];
  self.rawTileRetention.clear();
  self.tileCache.clear();
  self.layerPrograms.clear();
  self.postPrograms.clear();
  self.programCache.clear();
  self.glyphAtlasTex = null;
  self.mrtFbo = null;
  self.mrtColorTex = null;
  self.mrtAuxTex = null;
  self.mrtDepthStencilRb = null;
  self.pingPongFbo = null;
  self.pingPongColorTex = null;
  self.mrtWidth = 0;
  self.mrtHeight = 0;
  self.highlightProgram = null;
  self.highlightVao = null;
  self.highlightVbo = null;
  self.contextLost = false;
  self.gl = self.canvas.getContext('webgl2', {
    antialias: true,
    stencil: true,
    premultipliedAlpha: false,
  })!;
  mapRendererInitSharedGpuResources(self);
  self.htmlOverlayPass?.onContextRestored(self.gl);
  const restoredDiags = mapRendererCompileActiveStyle(self);
  self.options.onShaderDiagnostics?.(restoredDiags);
  if (self.lastAtlas) self.uploadGlyphAtlas(self.lastAtlas);
  for (const { tile, pinned } of retained) {
    self.uploadTile(tile, { pinned });
  }
}

/** Disposes WebGL textures, VAOs, and VBOs/IBOs for a single evicted tile. */
export function mapRendererDisposeGpuTile(self: MapRenderer, entry: GpuTileEntry): void {
  if (self.contextLost) return;
  const { gl } = self;
  gl.deleteTexture(entry.terrainTex);
  for (const dict of [entry.polygons, entry.lines, entry.symbols]) {
    for (const m of dict.values()) {
      gl.deleteVertexArray(m.vao);
      gl.deleteBuffer(m.vbo);
      gl.deleteBuffer(m.ibo);
    }
  }
}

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
  if (self.highlightVao) gl.deleteVertexArray(self.highlightVao);
  if (self.highlightVbo) gl.deleteBuffer(self.highlightVbo);
  self.highlightProgram = null;
  self.highlightVao = null;
  self.highlightVbo = null;
  if (self.mrtFbo) gl.deleteFramebuffer(self.mrtFbo);
  if (self.mrtColorTex) gl.deleteTexture(self.mrtColorTex);
  if (self.mrtAuxTex) gl.deleteTexture(self.mrtAuxTex);
  if (self.mrtDepthStencilRb) gl.deleteRenderbuffer?.(self.mrtDepthStencilRb);
  if (self.pingPongFbo) gl.deleteFramebuffer(self.pingPongFbo);
  if (self.pingPongColorTex) gl.deleteTexture(self.pingPongColorTex);
  self.htmlOverlayPass?.destroy();
  self.htmlOverlayPass = null;
}
