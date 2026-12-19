// `mapRendererUploadTile`.
import { tileKey } from '../tile-cache.js';
import type { TileUploadData } from './extract-symbol-boxes.js';
import {
  buildGpuMeshMap,
  LINE_SYMBOL_STRIDE_BYTES,
  LINE_SYMBOL_VERTEX_LAYOUT,
  POLYGON_STRIDE_BYTES,
  POLYGON_VERTEX_LAYOUT,
  uploadTerrainFieldTexture,
} from './gpu-mesh-upload.js';
import type { MapRenderer } from './map-renderer.js';

/** `MapRenderer.uploadTile`. */
export function mapRendererUploadTile(
  self: MapRenderer,
  tile: TileUploadData,
  options?: { pinned?: boolean },
): void {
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
  const terrainTex = uploadTerrainFieldTexture(gl, tile.terrainField);
  const polygons = buildGpuMeshMap(gl, tile.polygons, POLYGON_VERTEX_LAYOUT, POLYGON_STRIDE_BYTES);
  const lines = buildGpuMeshMap(gl, tile.lines, LINE_SYMBOL_VERTEX_LAYOUT, LINE_SYMBOL_STRIDE_BYTES);
  const symbols = buildGpuMeshMap(
    gl,
    tile.symbols,
    LINE_SYMBOL_VERTEX_LAYOUT,
    LINE_SYMBOL_STRIDE_BYTES,
    true,
  );

  self.tileCache.set(tile.coord, { terrainTex, polygons, lines, symbols }, { pinned });
}
