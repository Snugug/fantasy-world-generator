// `mapRendererUploadTile`.
import { tileKey } from '../tile-cache.js';
import { extractSymbolBoxes, type GpuMeshEntry, type RawIndexedBuffers, type TileUploadData } from './extract-symbol-boxes.js';
import type { MapRenderer } from './map-renderer.js';

/** `MapRenderer.uploadTile`. */
export function mapRendererUploadTile(self: MapRenderer, tile: TileUploadData, options?: { pinned?: boolean }): void {
  const key = tileKey(tile.coord);
  const pinned = options?.pinned ?? self.tileCache.isPinned(tile.coord);
  self.pendingTiles.delete(key);
  self.rawTileRetention.set(key, { tile, pinned });
  if (self.rawTileRetention.size > 192) {
    for (const [k, rec] of self.rawTileRetention) {
      if (self.rawTileRetention.size <= 192) break;
      if (rec.pinned) continue;
      self.rawTileRetention.delete(k);
    }
  }
  if (self.contextLost) return;

  const { gl } = self;
  const side = Math.round(Math.sqrt(tile.terrainField.length / 4)) || 66;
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
    tile.terrainField,
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const buildMeshMap = (
    dict: Record<string, RawIndexedBuffers>,
    layout: ReadonlyArray<{ size: number; offsetBytes: number }>,
    strideBytes: number,
    isSymbol = false,
  ) => {
    const out = new Map<string, GpuMeshEntry>();
    for (const [src, raw] of Object.entries(dict)) {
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
      out.set(src, {
        vao,
        vbo,
        ibo,
        indexCount: raw.indices.length,
        ...(isSymbol ? { symbolBoxes: extractSymbolBoxes(raw.vertices) } : {}),
      });
    }
    return out;
  };

  const polygons = buildMeshMap(
    tile.polygons,
    [
      { size: 2, offsetBytes: 0 },
      { size: 4, offsetBytes: 8 },
    ],
    24,
  );
  const lines = buildMeshMap(
    tile.lines,
    [
      { size: 2, offsetBytes: 0 },
      { size: 2, offsetBytes: 8 },
      { size: 2, offsetBytes: 16 },
      { size: 4, offsetBytes: 24 },
    ],
    40,
  );
  const symbols = buildMeshMap(
    tile.symbols,
    [
      { size: 2, offsetBytes: 0 },
      { size: 2, offsetBytes: 8 },
      { size: 2, offsetBytes: 16 },
      { size: 4, offsetBytes: 24 },
    ],
    40,
    true,
  );

  self.tileCache.set(tile.coord, { terrainTex, polygons, lines, symbols }, { pinned });
}
