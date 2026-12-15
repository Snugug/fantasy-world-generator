// `mapRendererInitSharedGpuResources`, `mapRendererGetOrCompileProgram`, `mapRendererCompileActiveStyle`, `mapRendererGetUniformLocationCached`, `mapRendererPatchTileLayers`, `mapRendererUploadGlyphAtlas`.
import { getDefaultShadersForPrimitive, POSTPROCESS_PASSTHROUGH_FRAGMENT_GLSL, POSTPROCESS_VERTEX_GLSL } from '../default-shaders.js';
import { compileGuardedProgram } from '../shader-compiler.js';
import type { PostProcessPassSpec, ShaderDiagnostic, StyleLayerSpec } from '../style-spec.js';
import { tileKey } from '../tile-cache.js';
import { extractSymbolBoxes, type GlyphAtlasUpload, type GpuMeshEntry, type RawIndexedBuffers } from './extract-symbol-boxes.js';
import type { MapRenderer } from './map-renderer.js';
import type { TileCoord } from '@fantasy-maps/core';

/** `MapRenderer.initSharedGpuResources`. */
export function mapRendererInitSharedGpuResources(self: MapRenderer): void {
  const { gl } = self;
  gl.getExtension('EXT_color_buffer_float');
  gl.getExtension('OES_texture_float_linear');

  const quad = new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]);
  self.unitQuadVao = gl.createVertexArray();
  self.unitQuadVbo = gl.createBuffer();
  gl.bindVertexArray(self.unitQuadVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, self.unitQuadVbo);
  gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
  gl.bindVertexArray(null);
}

/** `MapRenderer.getOrCompileProgram`. */
export function mapRendererGetOrCompileProgram(self: MapRenderer, passId: string, vertexSrc: string, fragmentSrc: string, fallbackVertexSrc: string, fallbackFragmentSrc: string): { program: WebGLProgram; diagnostic: ShaderDiagnostic | null } {
  const cacheKey = `${vertexSrc}\0${fragmentSrc}\0${fallbackVertexSrc}\0${fallbackFragmentSrc}`;
  const cached = self.programCache.get(cacheKey);
  if (cached) {
    return {
      program: cached.program,
      diagnostic: cached.diagnostic ? { ...cached.diagnostic, passId } : null,
    };
  }
  const res = compileGuardedProgram(
    self.gl,
    passId,
    vertexSrc,
    fragmentSrc,
    fallbackVertexSrc,
    fallbackFragmentSrc,
  );
  self.programCache.set(cacheKey, { program: res.program, diagnostic: res.diagnostic });
  return { program: res.program, diagnostic: res.diagnostic };
}

/** Lazily compiles a single deferred layer shader program on first use. */
export function mapRendererEnsureLayerProgram(self: MapRenderer, layer: StyleLayerSpec): WebGLProgram {
  const existing = self.layerPrograms.get(layer.id);
  if (existing) return existing;
  const defaults = getDefaultShadersForPrimitive(layer.primitive);
  const res = self.getOrCompileProgram(
    layer.id,
    layer.vertexShader ?? defaults.vertex,
    layer.fragmentShader ?? defaults.fragment,
    defaults.vertex,
    defaults.fragment,
  );
  self.layerPrograms.set(layer.id, res.program);
  return res.program;
}

/** Lazily compiles a single deferred post-process pass program on first use. */
export function mapRendererEnsurePostProgram(self: MapRenderer, pass: PostProcessPassSpec): WebGLProgram {
  const existing = self.postPrograms.get(pass.id);
  if (existing) return existing;
  const res = self.getOrCompileProgram(
    pass.id,
    POSTPROCESS_VERTEX_GLSL,
    pass.fragmentShader,
    POSTPROCESS_VERTEX_GLSL,
    POSTPROCESS_PASSTHROUGH_FRAGMENT_GLSL,
  );
  self.postPrograms.set(pass.id, res.program);
  return res.program;
}

/** `MapRenderer.compileActiveStyle`. */
export function mapRendererCompileActiveStyle(self: MapRenderer): ShaderDiagnostic[] {
  self.layerPrograms.clear();
  self.postPrograms.clear();

  const diagnostics: ShaderDiagnostic[] = [];
  const eagerAll = Boolean(self.options.onShaderDiagnostics);
  for (const layer of self.style.layers) {
    // Defer hidden overlays and z7+ street-level city shaders until first drawn unless a shader
    // diagnostic listener requested eager validation of every pass.
    if (!eagerAll && (layer.visible === false || (layer.minZoom !== undefined && layer.minZoom >= 6.5))) {
      continue;
    }
    const defaults = getDefaultShadersForPrimitive(layer.primitive);
    const res = self.getOrCompileProgram(
      layer.id,
      layer.vertexShader ?? defaults.vertex,
      layer.fragmentShader ?? defaults.fragment,
      defaults.vertex,
      defaults.fragment,
    );
    self.layerPrograms.set(layer.id, res.program);
    if (res.diagnostic) diagnostics.push(res.diagnostic);
  }

  for (const pass of self.style.postProcess ?? []) {
    if (!eagerAll && pass.enabled === false) continue;
    const res = self.getOrCompileProgram(
      pass.id,
      POSTPROCESS_VERTEX_GLSL,
      pass.fragmentShader,
      POSTPROCESS_VERTEX_GLSL,
      POSTPROCESS_PASSTHROUGH_FRAGMENT_GLSL,
    );
    self.postPrograms.set(pass.id, res.program);
    if (res.diagnostic) diagnostics.push(res.diagnostic);
  }

  return diagnostics;
}

/** `MapRenderer.getUniformLocationCached`. */
export function mapRendererGetUniformLocationCached(self: MapRenderer, prog: WebGLProgram, name: string): WebGLUniformLocation | null {
  let map = self.uniformLocCache.get(prog);
  if (!map) {
    map = new Map();
    self.uniformLocCache.set(prog, map);
  }
  if (map.has(name)) return map.get(name)!;
  const loc = self.gl.getUniformLocation(prog, name);
  map.set(name, loc);
  return loc;
}

/**
 * Patches lazy polygon, line, and/or symbol GPU buffers onto an already-cached tile without
 * discarding or re-uploading any other layer geometry. Returns `true` if the tile was cached.
 */
export function mapRendererPatchTileLayers(self: MapRenderer, coord: TileCoord, patch: {
      polygons?: Record<string, RawIndexedBuffers>;
      lines?: Record<string, RawIndexedBuffers>;
      symbols?: Record<string, RawIndexedBuffers>;
    }): boolean {
  const entry = self.tileCache.peek(coord);
  if (!entry) return false;
  const key = tileKey(coord);
  const retained = self.rawTileRetention.get(key);
  if (retained) {
    if (patch.polygons) {
      for (const [src, raw] of Object.entries(patch.polygons)) {
        retained.tile.polygons[src] = raw;
      }
    }
    if (patch.lines) {
      for (const [src, raw] of Object.entries(patch.lines)) {
        retained.tile.lines[src] = raw;
      }
    }
    if (patch.symbols) {
      for (const [src, raw] of Object.entries(patch.symbols)) {
        retained.tile.symbols[src] = raw;
      }
    }
  }
  if (self.contextLost) return true;

  const { gl } = self;
  const upsertMap = (
    target: Map<string, GpuMeshEntry>,
    dict: Record<string, RawIndexedBuffers> | undefined,
    layout: ReadonlyArray<{ size: number; offsetBytes: number }>,
    strideBytes: number,
    isSymbol = false,
  ) => {
    if (!dict) return;
    for (const [source, raw] of Object.entries(dict)) {
      const prev = target.get(source);
      if (prev) {
        gl.deleteVertexArray(prev.vao);
        gl.deleteBuffer(prev.vbo);
        gl.deleteBuffer(prev.ibo);
        target.delete(source);
      }
      if (raw.indices.length === 0) continue;

      const vao = gl.createVertexArray()!;
      const vbo = gl.createBuffer()!;
      const ibo = gl.createBuffer()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, raw.vertices, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, raw.indices, gl.STATIC_DRAW);
      layout.forEach((attr, loc) => {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, attr.size, gl.FLOAT, false, strideBytes, attr.offsetBytes);
      });
      gl.bindVertexArray(null);
      target.set(source, {
        vao,
        vbo,
        ibo,
        indexCount: raw.indices.length,
        ...(isSymbol ? { symbolBoxes: extractSymbolBoxes(raw.vertices) } : {}),
      });
    }
  };

  upsertMap(
    entry.polygons,
    patch.polygons,
    [
      { size: 2, offsetBytes: 0 },
      { size: 4, offsetBytes: 8 },
    ],
    24,
  );
  upsertMap(
    entry.lines,
    patch.lines,
    [
      { size: 2, offsetBytes: 0 },
      { size: 2, offsetBytes: 8 },
      { size: 2, offsetBytes: 16 },
      { size: 4, offsetBytes: 24 },
    ],
    40,
  );
  upsertMap(
    entry.symbols,
    patch.symbols,
    [
      { size: 2, offsetBytes: 0 },
      { size: 2, offsetBytes: 8 },
      { size: 2, offsetBytes: 16 },
      { size: 4, offsetBytes: 24 },
    ],
    40,
    true,
  );

  return true;
}

/** `MapRenderer.uploadGlyphAtlas`. */
export function mapRendererUploadGlyphAtlas(self: MapRenderer, atlas: GlyphAtlasUpload): void {
  self.lastAtlas = atlas;
  if (self.contextLost) return;
  const { gl } = self;
  if (self.glyphAtlasTex) gl.deleteTexture(self.glyphAtlasTex);
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.R8,
    atlas.width,
    atlas.height,
    0,
    gl.RED,
    gl.UNSIGNED_BYTE,
    atlas.alphaTexels,
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  self.glyphAtlasTex = tex;
}
