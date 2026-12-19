import type { TileCoord } from '@fantasy-maps/core';
import { tileKey } from '../tile-cache.js';
import type { GpuTileEntry } from './extract-symbol-boxes.js';
import type { MapRenderer } from './map-renderer.js';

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

export interface PreparedFrameTiles {
  resolvedSlots: PreparedSlot[];
  resolvedSymbols: PreparedSymbolTile[];
  fallbackSymbolSlots: PreparedSlot[];
}

function getOrComputeTileMatrix(
  self: MapRenderer,
  cache: Map<string, Float32Array>,
  coord: TileCoord,
): Float32Array {
  const key = tileKey(coord);
  let mat = cache.get(key);
  if (!mat) {
    mat = self.camera.computeTileMatrix(coord, 4096);
    cache.set(key, mat);
  }
  return mat;
}

function requestTileIfStale(self: MapRenderer, coord: TileCoord): void {
  if (self.tileCache.hasFresh(coord)) return;
  const key = tileKey(coord);
  if (self.pendingTiles.has(key)) return;
  self.pendingTiles.add(key);
  self.options.onRequestTile?.(coord);
}

/** Requests any missing visible tiles and prepares scissored render slots and symbol tiles. */
export function prepareFrameTiles(
  self: MapRenderer,
  width: number,
  height: number,
): PreparedFrameTiles {
  const visibleCoords = self.camera.visibleTiles(20);
  const resolvedSlots: PreparedSlot[] = [];
  const resolvedSymbols: PreparedSymbolTile[] = [];
  const fallbackSymbolSlots: PreparedSlot[] = [];
  const seenSymbolKeys = new Set<string>();
  const matrixByDataKey = new Map<string, Float32Array>();

  for (const coord of visibleCoords) {
    requestTileIfStale(self, coord);
    const coverage = self.tileCache.resolveCoverage(coord, 3);
    for (let ci = 0; ci < coverage.length; ci++) {
      const slot = coverage[ci]!;
      const [sx, sy, sw, sh] = self.camera.computeTileScissorRect(slot.slotCoord, width, height);
      if (sw <= 0 || sh <= 0) continue;
      const mat = getOrComputeTileMatrix(self, matrixByDataKey, slot.dataCoord);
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

  return { resolvedSlots, resolvedSymbols, fallbackSymbolSlots };
}
