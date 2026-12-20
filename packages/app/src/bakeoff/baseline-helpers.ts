import {
  CLEAN_ATLAS_STYLE,
  FANTASY_PARCHMENT_STYLE,
  type MapRenderer,
  type MapStyleSpec,
} from '@fantasy-maps/renderer';
import { tileCoordKey } from '../lib/tile-scheduler.js';
import {
  SLICE_LAYER_IDS,
  type BakeoffFrameStats,
  type BakeoffStyleId,
  type TileTimingSample,
} from './types.js';

const SLICE_LAYER_SET: ReadonlySet<string> = new Set(SLICE_LAYER_IDS);
const TILE_CACHE_DB_NAME = 'fantasy-maps-tile-cache';

/** Filters a `MapStyleSpec` to ONLY the 23 representative-slice layers (all visible). */
export function filterStyleToSlice(style: MapStyleSpec): MapStyleSpec {
  const cloned = structuredClone(style);
  cloned.layers = cloned.layers
    .filter((layer) => SLICE_LAYER_SET.has(layer.id))
    .map((layer) => ({ ...layer, visible: true }));
  return cloned;
}

/** Builds the representative-slice style for `clean-atlas` or `fantasy-parchment`. */
export function buildSliceStyle(styleId: BakeoffStyleId): MapStyleSpec {
  const base = styleId === 'fantasy-parchment' ? FANTASY_PARCHMENT_STYLE : CLEAN_ATLAS_STYLE;
  return filterStyleToSlice(base);
}

/** Deletes IndexedDB tile/city cache so Baseline runs always measure cold compilation. */
export function clearTileCacheDb(): Promise<void> {
  if (typeof indexedDB === 'undefined') return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, 1500);
    try {
      const req = indexedDB.deleteDatabase(TILE_CACHE_DB_NAME);
      req.onsuccess = done;
      req.onerror = done;
      req.onblocked = done;
    } catch {
      done();
    }
  });
}

/** Wraps `gl.drawElements` and `gl.drawArrays` to count exact WebGL2 draw calls per frame. */
export function installDrawCallCounter(
  gl: WebGL2RenderingContext,
  onDraw: () => void,
): () => void {
  const origElements = gl.drawElements.bind(gl);
  const origArrays = gl.drawArrays.bind(gl);
  gl.drawElements = (...args: Parameters<WebGL2RenderingContext['drawElements']>) => {
    onDraw();
    return origElements(...args);
  };
  gl.drawArrays = (...args: Parameters<WebGL2RenderingContext['drawArrays']>) => {
    onDraw();
    return origArrays(...args);
  };
  return () => {
    gl.drawElements = origElements;
    gl.drawArrays = origArrays;
  };
}

/** Computes GPU byte footprint and frame stats from `MapRenderer`'s live tile cache & MRT targets. */
export function collectBaselineStats(
  renderer: MapRenderer | null,
  tileGpuBytes: Map<string, number>,
  atlasGpuBytes: number,
  pendingTiles: number,
  drawCalls: number,
  tileSamples: ReadonlyArray<TileTimingSample>,
): BakeoffFrameStats {
  if (!renderer) {
    return {
      pendingTiles: 0,
      cachedTiles: 0,
      drawCalls: 0,
      wasmMemoryBytes: 0,
      trackedGpuBytes: 0,
      tileSamples: [],
    };
  }
  const cachedCoords = renderer.getCachedTileCoords();
  const cachedSet = new Set(cachedCoords.map(tileCoordKey));
  let tileBytes = 0;
  for (const [k, b] of tileGpuBytes.entries()) {
    if (cachedSet.has(k)) tileBytes += b;
    else tileGpuBytes.delete(k);
  }
  // 4x MSAA (color + aux + depth/stencil = 48 B/px) + resolve/ping-pong (12 B/px).
  const mrtBytes = renderer.mrtWidth * renderer.mrtHeight * 60;
  return {
    pendingTiles,
    cachedTiles: cachedCoords.length,
    drawCalls,
    wasmMemoryBytes: 0,
    trackedGpuBytes: tileBytes + atlasGpuBytes + mrtBytes,
    tileSamples: [...tileSamples],
  };
}
