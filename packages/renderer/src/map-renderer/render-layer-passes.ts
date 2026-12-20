import type { StyleLayerSpec } from '../style-spec.js';
import { mapRendererEnsureLayerProgram } from './map-renderer-patch-tile-layers.js';
import type { MapRenderer } from './map-renderer.js';
import type { PreparedFrameTiles } from './prepare-frame-slots.js';
import { isRailCompositeLayer, renderRailLayerGroup } from './render-rail-group.js';

export interface FrameRenderContext {
  width: number;
  height: number;
  dpr: number;
  nowMs: number;
  pxPerMeter: number;
  scissorCap: number;
  hasPostPasses: boolean;
}

export function bindLayerCommonUniforms(
  self: MapRenderer,
  prog: WebGLProgram,
  layer: StyleLayerSpec,
  ctx: Pick<FrameRenderContext, 'dpr' | 'nowMs' | 'pxPerMeter'>,
): void {
  const { gl } = self;
  self.applyStencilMode(layer.stencilMode);
  gl.useProgram(prog);
  gl.uniform1f(self.getUniformLocationCached(prog, 'u_zoom'), self.camera.zoom);
  gl.uniform2f(
    self.getUniformLocationCached(prog, 'u_viewportSize'),
    self.camera.widthPx,
    self.camera.heightPx,
  );
  gl.uniform1f(self.getUniformLocationCached(prog, 'u_pixelRatio'), ctx.dpr);
  gl.uniform1f(self.getUniformLocationCached(prog, 'u_time'), ctx.nowMs * 0.001);
  gl.uniform1f(self.getUniformLocationCached(prog, 'u_layerOpacity'), layer.opacity ?? 1.0);
  gl.uniform1f(self.getUniformLocationCached(prog, 'u_pxPerMeter'), ctx.pxPerMeter);
  self.applyProgramUniforms(prog, self.style.globals, layer.uniforms);
}

function hasLayerGeometry(
  self: MapRenderer,
  layer: StyleLayerSpec,
  tiles: PreparedFrameTiles,
): boolean {
  if (layer.primitive === 'symbol') {
    if (!self.glyphAtlasTex) return false;
    for (let i = 0; i < tiles.resolvedSymbols.length; i++) {
      if (tiles.resolvedSymbols[i]!.gpu.symbols.has(layer.source)) return true;
    }
    for (let i = 0; i < tiles.fallbackSymbolSlots.length; i++) {
      if (tiles.fallbackSymbolSlots[i]!.gpu.symbols.has(layer.source)) return true;
    }
    return false;
  }
  if (layer.primitive === 'terrain-field') {
    return tiles.resolvedSlots.length > 0;
  }
  const isPoly = layer.primitive === 'polygon';
  for (let i = 0; i < tiles.resolvedSlots.length; i++) {
    const dict = isPoly ? tiles.resolvedSlots[i]!.gpu.polygons : tiles.resolvedSlots[i]!.gpu.lines;
    if (dict.has(layer.source)) return true;
  }
  return false;
}

function drawSymbolTiles(
  gl: WebGL2RenderingContext,
  source: string,
  uTileMatrixLoc: WebGLUniformLocation | null,
  uTileCoordLoc: WebGLUniformLocation | null,
  tiles: PreparedFrameTiles,
  scissorCap: number,
): void {
  gl.disable?.(scissorCap);
  for (let i = 0; i < tiles.resolvedSymbols.length; i++) {
    const { coord, gpu, mat } = tiles.resolvedSymbols[i]!;
    const mesh = gpu.symbols.get(source);
    if (!mesh) continue;
    gl.uniformMatrix4fv(uTileMatrixLoc, false, mat);
    gl.uniform3f(uTileCoordLoc, coord.z, coord.x, coord.y);
    gl.bindVertexArray(mesh.vao);
    gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_INT, 0);
    gl.bindVertexArray(null);
  }
  if (tiles.fallbackSymbolSlots.length > 0) {
    gl.enable?.(scissorCap);
    for (let i = 0; i < tiles.fallbackSymbolSlots.length; i++) {
      const { dataCoord, gpu, sx, sy, sw, sh, mat } = tiles.fallbackSymbolSlots[i]!;
      const mesh = gpu.symbols.get(source);
      if (!mesh) continue;
      gl.scissor?.(sx, sy, sw, sh);
      gl.uniformMatrix4fv(uTileMatrixLoc, false, mat);
      gl.uniform3f(uTileCoordLoc, dataCoord.z, dataCoord.x, dataCoord.y);
      gl.bindVertexArray(mesh.vao);
      gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_INT, 0);
      gl.bindVertexArray(null);
    }
  }
}

function drawSymbolLayer(
  self: MapRenderer,
  prog: WebGLProgram,
  layer: StyleLayerSpec,
  tiles: PreparedFrameTiles,
  ctx: FrameRenderContext,
  uTileMatrixLoc: WebGLUniformLocation | null,
  uTileCoordLoc: WebGLUniformLocation | null,
): void {
  const { gl } = self;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, self.glyphAtlasTex);
  gl.uniform1i(self.getUniformLocationCached(prog, 'u_glyphAtlasTex'), 0);

  const uClearOceanAuxLoc = self.getUniformLocationCached(prog, 'u_clearOceanAux');
  if (ctx.hasPostPasses && (!layer.stencilMode || layer.stencilMode === 'none') && uClearOceanAuxLoc) {
    const stencilCap = gl.STENCIL_TEST ?? 0x0b90;
    const equal = gl.EQUAL ?? 0x0202;
    const keep = gl.KEEP ?? 0x1e00;
    gl.enable(stencilCap);
    gl.stencilOp?.(keep, keep, keep);
    gl.stencilMask?.(0x00);
    // Ocean/lake pixels (bit 0 == 0): clear aux.r so coastal-shelf post-process never tints labels over coastal ocean.
    gl.stencilFunc?.(equal, 0x00, 0x01);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.uniform1f(uClearOceanAuxLoc, 1.0);
    drawSymbolTiles(gl, layer.source, uTileMatrixLoc, uTileCoordLoc, tiles, ctx.scissorCap);
    // Land pixels (bit 0 == 1): disable aux write so dryLandMask (aux.g) stays 100% intact.
    gl.stencilFunc?.(equal, 0x01, 0x01);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.NONE ?? 0]);
    gl.uniform1f(uClearOceanAuxLoc, 0.0);
    drawSymbolTiles(gl, layer.source, uTileMatrixLoc, uTileCoordLoc, tiles, ctx.scissorCap);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.disable?.(stencilCap);
    return;
  }

  if (uClearOceanAuxLoc) gl.uniform1f(uClearOceanAuxLoc, 0.0);
  drawSymbolTiles(gl, layer.source, uTileMatrixLoc, uTileCoordLoc, tiles, ctx.scissorCap);
}

function drawTerrainFieldLayer(
  self: MapRenderer,
  prog: WebGLProgram,
  tiles: PreparedFrameTiles,
  ctx: FrameRenderContext,
  uTileMatrixLoc: WebGLUniformLocation | null,
  uTileCoordLoc: WebGLUniformLocation | null,
): void {
  const { gl } = self;
  const uTerrainLoc = self.getUniformLocationCached(prog, 'u_terrainTex');
  gl.activeTexture(gl.TEXTURE0);
  gl.uniform1i(uTerrainLoc, 0);
  gl.enable?.(ctx.scissorCap);
  gl.bindVertexArray(self.unitQuadVao);
  for (let i = 0; i < tiles.resolvedSlots.length; i++) {
    const { dataCoord, gpu, sx, sy, sw, sh, mat } = tiles.resolvedSlots[i]!;
    gl.scissor?.(sx, sy, sw, sh);
    gl.uniformMatrix4fv(uTileMatrixLoc, false, mat);
    gl.uniform3f(uTileCoordLoc, dataCoord.z, dataCoord.x, dataCoord.y);
    gl.bindTexture(gl.TEXTURE_2D, gpu.terrainTex);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }
  gl.bindVertexArray(null);
}

function drawMeshLayer(
  self: MapRenderer,
  prog: WebGLProgram,
  layer: StyleLayerSpec,
  tiles: PreparedFrameTiles,
  ctx: FrameRenderContext,
  uTileMatrixLoc: WebGLUniformLocation | null,
  uTileCoordLoc: WebGLUniformLocation | null,
): void {
  const { gl } = self;
  const isPoly = layer.primitive === 'polygon';
  const roadPassLoc = !isPoly ? self.getUniformLocationCached(prog, 'u_roadPass') : null;
  const multiPassRoads =
    !isPoly && roadPassLoc !== null && (layer.id === 'city-streets' || layer.id === 'routes');
  const roadPasses =
    layer.id === 'city-streets' ? [1.0, 2.0, 3.0] : layer.id === 'routes' ? [1.0, 2.0] : null;
  if (!multiPassRoads && roadPassLoc !== null) {
    gl.uniform1f(roadPassLoc, 0.0);
  }
  gl.enable?.(ctx.scissorCap);
  for (let i = 0; i < tiles.resolvedSlots.length; i++) {
    const { dataCoord, gpu, sx, sy, sw, sh, mat } = tiles.resolvedSlots[i]!;
    const mesh = (isPoly ? gpu.polygons : gpu.lines).get(layer.source);
    if (!mesh) continue;
    gl.scissor?.(sx, sy, sw, sh);
    gl.uniformMatrix4fv(uTileMatrixLoc, false, mat);
    gl.uniform3f(uTileCoordLoc, dataCoord.z, dataCoord.x, dataCoord.y);
    gl.bindVertexArray(mesh.vao);
    if (multiPassRoads && roadPasses) {
      for (let pi = 0; pi < roadPasses.length; pi++) {
        gl.uniform1f(roadPassLoc, roadPasses[pi]!);
        gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_INT, 0);
      }
    } else {
      gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_INT, 0);
    }
    gl.bindVertexArray(null);
  }
}

/** Draws all visible style layers (including rail composite groups and highlight rings). */
export function renderStyleLayers(
  self: MapRenderer,
  tiles: PreparedFrameTiles,
  ctx: FrameRenderContext,
): void {
  let highlightDrawn = false;
  for (let layerIdx = 0; layerIdx < self.style.layers.length; layerIdx++) {
    const layer = self.style.layers[layerIdx]!;
    if (isRailCompositeLayer(layer)) {
      const group = [layer];
      while (
        layerIdx + 1 < self.style.layers.length &&
        isRailCompositeLayer(self.style.layers[layerIdx + 1]!)
      ) {
        group.push(self.style.layers[++layerIdx]!);
      }
      renderRailLayerGroup(self, group, tiles.resolvedSlots, ctx);
      continue;
    }
    if (layer.visible === false) continue;
    if (layer.minZoom !== undefined && self.camera.zoom < layer.minZoom) continue;
    if (layer.maxZoom !== undefined && self.camera.zoom > layer.maxZoom) continue;

    const prog = self.layerPrograms.get(layer.id) ?? mapRendererEnsureLayerProgram(self, layer);
    if (!prog || !hasLayerGeometry(self, layer, tiles)) continue;

    if (layer.primitive === 'symbol' && !highlightDrawn && self.highlightRing) {
      self.drawHighlightRing(self.gl);
      highlightDrawn = true;
    }

    bindLayerCommonUniforms(self, prog, layer, ctx);
    const uTileMatrixLoc = self.getUniformLocationCached(prog, 'u_tileMatrix');
    const uTileCoordLoc = self.getUniformLocationCached(prog, 'u_tileCoord');

    if (layer.primitive === 'symbol') {
      drawSymbolLayer(self, prog, layer, tiles, ctx, uTileMatrixLoc, uTileCoordLoc);
    } else if (layer.primitive === 'terrain-field') {
      drawTerrainFieldLayer(self, prog, tiles, ctx, uTileMatrixLoc, uTileCoordLoc);
    } else {
      drawMeshLayer(self, prog, layer, tiles, ctx, uTileMatrixLoc, uTileCoordLoc);
    }
  }
  if (!highlightDrawn && self.highlightRing) {
    self.drawHighlightRing(self.gl);
  }
}
