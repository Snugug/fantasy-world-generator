import { tileKey } from '../tile-cache.js';
import { AUX_CLEAR_ZERO, type GpuTileEntry } from './extract-symbol-boxes.js';
import type { MapRendererRenderFrameArgs } from './map-renderer-render-frame-args.js';
import { mapRendererEnsureLayerProgram, mapRendererEnsurePostProgram } from './map-renderer-patch-tile-layers.js';
import { mapRendererResolveMrtFramebuffer } from './mrt-framebuffer.js';
import { isRailCompositeLayer, renderRailLayerGroup } from './render-rail-group.js';
import type { TileCoord } from '@fantasy-maps/core';

export interface PreparedSlot {
  slotCoord: TileCoord;
  dataCoord: TileCoord;
  gpu: GpuTileEntry;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  mat: Float32Array;
}
export interface PreparedSymbolTile {
  coord: TileCoord;
  gpu: GpuTileEntry;
  mat: Float32Array;
}
/** Part of `mapRendererRenderFrame`: `gl`, `width`, `height`, `dpr`, `visibleCoords`, `PreparedSlot` and what goes with them. */
export function mapRendererRenderFrameGetTileMat(args: MapRendererRenderFrameArgs) {
  const { nowMs, self } = args;
  const { gl } = self;
  const width = self.canvas.width || 800;
  const height = self.canvas.height || 600;
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  const visibleCoords = self.camera.visibleTiles(20);
  const resolvedSlots: PreparedSlot[] = [];
  const resolvedSymbols: PreparedSymbolTile[] = [];
  const fallbackSymbolSlots: PreparedSlot[] = [];
  const seenSymbolKeys = new Set<string>();
  const matrixByDataKey = new Map<string, Float32Array>();
  const getTileMat = (c: TileCoord): Float32Array => {
    const k = tileKey(c);
    let m = matrixByDataKey.get(k);
    if (!m) {
      m = self.camera.computeTileMatrix(c, 4096);
      matrixByDataKey.set(k, m);
    }
    return m;
  };
  for (const coord of visibleCoords) {
    if (!self.tileCache.hasFresh(coord)) {
      const k = tileKey(coord);
      if (!self.pendingTiles.has(k)) {
        self.pendingTiles.add(k);
        self.options.onRequestTile?.(coord);
      }
    }
    const coverage = self.tileCache.resolveCoverage(coord, 3);
    for (let ci = 0; ci < coverage.length; ci++) {
      const slot = coverage[ci]!;
      const [sx, sy, sw, sh] = self.camera.computeTileScissorRect(slot.slotCoord, width, height);
      if (sw <= 0 || sh <= 0) continue;
      const mat = getTileMat(slot.dataCoord);
      const prepared: PreparedSlot = {
        slotCoord: slot.slotCoord,
        dataCoord: slot.dataCoord,
        gpu: slot.entry,
        sx,
        sy,
        sw,
        sh,
        mat,
      };
      resolvedSlots.push(prepared);
      if (slot.isExact) {
        const rk = tileKey(slot.dataCoord);
        if (!seenSymbolKeys.has(rk)) {
          seenSymbolKeys.add(rk);
          resolvedSymbols.push({ coord: slot.dataCoord, gpu: slot.entry, mat });
        }
      } else {
        fallbackSymbolSlots.push(prepared);
      }
    }
  }
  const activePostPasses = (self.style.postProcess ?? []).filter((p) => p.enabled !== false);
  if (activePostPasses.length > 0) {
    self.ensureMrtFramebuffer(width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, self.mrtMsaaFbo ?? self.mrtFbo);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
  } else {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  gl.viewport(0, 0, width, height);
  const bg = self.style.backgroundColor;
  gl.stencilMask?.(0xff);
  gl.clearStencil?.(0);
  gl.clearColor(bg[0], bg[1], bg[2], bg[3]);
  gl.clear(gl.COLOR_BUFFER_BIT | (gl.STENCIL_BUFFER_BIT ?? 0x0400));
  if (activePostPasses.length > 0) {
    gl.clearBufferfv?.(gl.COLOR ?? 0x1800, 1, AUX_CLEAR_ZERO);
  }
  gl.enable(gl.BLEND);
  if (typeof gl.blendFuncSeparate === 'function') {
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE ?? 1, gl.ONE_MINUS_SRC_ALPHA);
  } else {
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }
  const cosLat = Math.max(0.15, Math.cos((self.camera.centerLat * Math.PI) / 180));
  const pxPerMeter =
    (512 * 2 ** self.camera.zoom) / (2 * Math.PI * self.planetRadiusMeters * cosLat);
  const scissorCap = gl.SCISSOR_TEST ?? 0x0c11;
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
      renderRailLayerGroup(self, group, resolvedSlots, nowMs, dpr, pxPerMeter, scissorCap);
      continue;
    }
    if (layer.visible === false) continue;
    if (layer.minZoom !== undefined && self.camera.zoom < layer.minZoom) continue;
    if (layer.maxZoom !== undefined && self.camera.zoom > layer.maxZoom) continue;

    const prog = self.layerPrograms.get(layer.id) ?? mapRendererEnsureLayerProgram(self, layer);
    if (!prog) continue;

    // Skip binding program & uniforms when no visible tile has geometry for this layer
    if (layer.primitive === 'symbol') {
      if (!self.glyphAtlasTex) continue;
      let hasAny = false;
      for (let i = 0; i < resolvedSymbols.length; i++) {
        if (resolvedSymbols[i]!.gpu.symbols.has(layer.source)) {
          hasAny = true;
          break;
        }
      }
      if (!hasAny) {
        for (let i = 0; i < fallbackSymbolSlots.length; i++) {
          if (fallbackSymbolSlots[i]!.gpu.symbols.has(layer.source)) {
            hasAny = true;
            break;
          }
        }
      }
      if (!hasAny) continue;
      if (!highlightDrawn && self.highlightRing) {
        self.drawHighlightRing(gl);
        highlightDrawn = true;
      }
    } else if (layer.primitive === 'terrain-field') {
      if (resolvedSlots.length === 0) continue;
    } else {
      let hasAny = false;
      const isPoly = layer.primitive === 'polygon';
      for (let i = 0; i < resolvedSlots.length; i++) {
        const dict = isPoly ? resolvedSlots[i]!.gpu.polygons : resolvedSlots[i]!.gpu.lines;
        if (dict.has(layer.source)) {
          hasAny = true;
          break;
        }
      }
      if (!hasAny) continue;
    }

    self.applyStencilMode(layer.stencilMode);
    gl.useProgram(prog);
    gl.uniform1f(self.getUniformLocationCached(prog, 'u_zoom'), self.camera.zoom);
    gl.uniform2f(
      self.getUniformLocationCached(prog, 'u_viewportSize'),
      self.camera.widthPx,
      self.camera.heightPx,
    );
    gl.uniform1f(self.getUniformLocationCached(prog, 'u_pixelRatio'), dpr);
    gl.uniform1f(self.getUniformLocationCached(prog, 'u_time'), nowMs * 0.001);
    gl.uniform1f(self.getUniformLocationCached(prog, 'u_layerOpacity'), layer.opacity ?? 1.0);
    gl.uniform1f(self.getUniformLocationCached(prog, 'u_pxPerMeter'), pxPerMeter);
    self.applyProgramUniforms(prog, self.style.globals, layer.uniforms);

    const uTileMatrixLoc = self.getUniformLocationCached(prog, 'u_tileMatrix');
    const uTileCoordLoc = self.getUniformLocationCached(prog, 'u_tileCoord');

    if (layer.primitive === 'symbol') {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, self.glyphAtlasTex);
      gl.uniform1i(self.getUniformLocationCached(prog, 'u_glyphAtlasTex'), 0);

      const drawSymbolPass = () => {
        gl.disable?.(scissorCap);
        for (let i = 0; i < resolvedSymbols.length; i++) {
          const { coord, gpu, mat } = resolvedSymbols[i]!;
          const mesh = gpu.symbols.get(layer.source);
          if (!mesh) continue;
          gl.uniformMatrix4fv(uTileMatrixLoc, false, mat);
          gl.uniform3f(uTileCoordLoc, coord.z, coord.x, coord.y);
          gl.bindVertexArray(mesh.vao);
          gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_INT, 0);
          gl.bindVertexArray(null);
        }
        if (fallbackSymbolSlots.length > 0) {
          gl.enable?.(scissorCap);
          for (let i = 0; i < fallbackSymbolSlots.length; i++) {
            const { dataCoord, gpu, sx, sy, sw, sh, mat } = fallbackSymbolSlots[i]!;
            const mesh = gpu.symbols.get(layer.source);
            if (!mesh) continue;
            gl.scissor?.(sx, sy, sw, sh);
            gl.uniformMatrix4fv(uTileMatrixLoc, false, mat);
            gl.uniform3f(uTileCoordLoc, dataCoord.z, dataCoord.x, dataCoord.y);
            gl.bindVertexArray(mesh.vao);
            gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_INT, 0);
            gl.bindVertexArray(null);
          }
        }
      };

      const uClearOceanAuxLoc = self.getUniformLocationCached(prog, 'u_clearOceanAux');
      if (activePostPasses.length > 0 && (!layer.stencilMode || layer.stencilMode === 'none') && uClearOceanAuxLoc) {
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
        drawSymbolPass();
        // Land pixels (bit 0 == 1): disable aux write so dryLandMask (aux.g) stays 100% intact.
        gl.stencilFunc?.(equal, 0x01, 0x01);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.NONE ?? 0]);
        gl.uniform1f(uClearOceanAuxLoc, 0.0);
        drawSymbolPass();
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
        gl.disable?.(stencilCap);
      } else {
        if (uClearOceanAuxLoc) gl.uniform1f(uClearOceanAuxLoc, 0.0);
        drawSymbolPass();
      }
    } else if (layer.primitive === 'terrain-field') {
      const uTerrainLoc = self.getUniformLocationCached(prog, 'u_terrainTex');
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(uTerrainLoc, 0);
      gl.enable?.(scissorCap);
      gl.bindVertexArray(self.unitQuadVao);
      for (let i = 0; i < resolvedSlots.length; i++) {
        const { dataCoord, gpu, sx, sy, sw, sh, mat } = resolvedSlots[i]!;
        gl.scissor?.(sx, sy, sw, sh);
        gl.uniformMatrix4fv(uTileMatrixLoc, false, mat);
        gl.uniform3f(uTileCoordLoc, dataCoord.z, dataCoord.x, dataCoord.y);
        gl.bindTexture(gl.TEXTURE_2D, gpu.terrainTex);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
      gl.bindVertexArray(null);
    } else {
      const isPoly = layer.primitive === 'polygon';
      const roadPassLoc = !isPoly ? self.getUniformLocationCached(prog, 'u_roadPass') : null;
      const multiPassRoads =
        !isPoly && roadPassLoc !== null && (layer.id === 'city-streets' || layer.id === 'routes');
      const roadPasses =
        layer.id === 'city-streets' ? [1.0, 2.0, 3.0] : layer.id === 'routes' ? [1.0, 2.0] : null;
      if (!multiPassRoads && roadPassLoc !== null) {
        gl.uniform1f(roadPassLoc, 0.0);
      }
      gl.enable?.(scissorCap);
      for (let i = 0; i < resolvedSlots.length; i++) {
        const { dataCoord, gpu, sx, sy, sw, sh, mat } = resolvedSlots[i]!;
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
  }
  if (!highlightDrawn && self.highlightRing) {
    self.drawHighlightRing(gl);
  }
  gl.disable?.(scissorCap);
  gl.disable?.(gl.STENCIL_TEST ?? 0x0b90);
  if (activePostPasses.length > 0) {
    mapRendererResolveMrtFramebuffer(self, width, height);
    gl.disable?.(gl.BLEND);
    let inputColorTex = self.mrtColorTex;
    for (let i = 0; i < activePostPasses.length; i++) {
      const pass = activePostPasses[i]!;
      const isLast = i === activePostPasses.length - 1;
      const prog = self.postPrograms.get(pass.id) ?? mapRendererEnsurePostProgram(self, pass);

      if (isLast) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      } else {
        const targetFbo = inputColorTex === self.mrtColorTex ? self.pingPongFbo : self.mrtFbo;
        gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      }

      gl.viewport(0, 0, width, height);
      gl.useProgram(prog);
      gl.uniform2f(self.getUniformLocationCached(prog, 'u_viewportSize'), width, height);
      gl.uniform1f(self.getUniformLocationCached(prog, 'u_pixelRatio'), dpr);
      gl.uniform1f(self.getUniformLocationCached(prog, 'u_zoom'), self.camera.zoom);
      gl.uniform1f(self.getUniformLocationCached(prog, 'u_time'), nowMs * 0.001);
      self.applyProgramUniforms(prog, undefined, pass.uniforms);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, inputColorTex);
      gl.uniform1i(self.getUniformLocationCached(prog, 'u_sceneColorTex'), 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, self.mrtAuxTex);
      gl.uniform1i(self.getUniformLocationCached(prog, 'u_sceneAuxTex'), 1);

      gl.bindVertexArray(self.unitQuadVao);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.bindVertexArray(null);

      inputColorTex =
        inputColorTex === self.mrtColorTex ? self.pingPongColorTex : self.mrtColorTex;
    }
  }
  return { gl, height, width };
}

export type MapRendererRenderFrameGetTileMat = ReturnType<typeof mapRendererRenderFrameGetTileMat>;
