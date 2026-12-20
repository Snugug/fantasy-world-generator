import {
  extractSymbolBoxes,
  type GpuMeshEntry,
  type RawIndexedBuffers,
} from './extract-symbol-boxes.js';

export interface VertexAttribSpec {
  size: number;
  offsetBytes: number;
}

export const POLYGON_VERTEX_LAYOUT: ReadonlyArray<VertexAttribSpec> = [
  { size: 2, offsetBytes: 0 },
  { size: 4, offsetBytes: 8 },
];
export const POLYGON_STRIDE_BYTES = 24;

export const LINE_SYMBOL_VERTEX_LAYOUT: ReadonlyArray<VertexAttribSpec> = [
  { size: 2, offsetBytes: 0 },
  { size: 2, offsetBytes: 8 },
  { size: 2, offsetBytes: 16 },
  { size: 4, offsetBytes: 24 },
];
export const LINE_SYMBOL_STRIDE_BYTES = 40;

/** Uploads a single indexed vertex/index buffer pair into a WebGL2 VAO/VBO/IBO bundle. */
export function uploadIndexedMesh(
  gl: WebGL2RenderingContext,
  raw: RawIndexedBuffers,
  layout: ReadonlyArray<VertexAttribSpec>,
  strideBytes: number,
  isSymbol = false,
): GpuMeshEntry {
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
  return {
    vao,
    vbo,
    ibo,
    indexCount: raw.indices.length,
    ...(isSymbol ? { symbolBoxes: extractSymbolBoxes(raw.vertices) } : {}),
  };
}

/** Uploads a dictionary of named indexed meshes into a fresh GPU mesh map. */
export function buildGpuMeshMap(
  gl: WebGL2RenderingContext,
  dict: Record<string, RawIndexedBuffers>,
  layout: ReadonlyArray<VertexAttribSpec>,
  strideBytes: number,
  isSymbol = false,
): Map<string, GpuMeshEntry> {
  const out = new Map<string, GpuMeshEntry>();
  for (const [src, raw] of Object.entries(dict)) {
    if (raw.indices.length === 0) continue;
    out.set(src, uploadIndexedMesh(gl, raw, layout, strideBytes, isSymbol));
  }
  return out;
}

/** Replaces or inserts patched meshes in an existing GPU mesh map, disposing replaced buffers. */
export function upsertGpuMeshMap(
  gl: WebGL2RenderingContext,
  target: Map<string, GpuMeshEntry>,
  dict: Record<string, RawIndexedBuffers> | undefined,
  layout: ReadonlyArray<VertexAttribSpec>,
  strideBytes: number,
  isSymbol = false,
): void {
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
    target.set(source, uploadIndexedMesh(gl, raw, layout, strideBytes, isSymbol));
  }
}

/** Uploads a tile's packed RGBA32F terrain height/climate field into a 2D texture. */
export function uploadTerrainFieldTexture(
  gl: WebGL2RenderingContext,
  terrainField: Float32Array,
): WebGLTexture {
  const side = Math.round(Math.sqrt(terrainField.length / 4)) || 66;
  const terrainTex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, terrainTex);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA32F,
    side,
    side,
    0,
    gl.RGBA,
    gl.FLOAT,
    terrainField,
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return terrainTex;
}
