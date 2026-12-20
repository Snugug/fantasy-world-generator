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

/** All IndexedDB databases used by the production studio app that must be cleared for cold runs. */
export const BAKEOFF_IDB_DATABASES: readonly string[] = [
  'fantasy-maps-tile-cache',
  'fantasy-maps-glyph-atlas-cache',
  'fantasy-maps-world-cache',
] as const;

interface ExtDisjointTimerQueryWebGL2 {
  readonly TIME_ELAPSED_EXT: number;
  readonly GPU_DISJOINT_EXT: number;
}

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

function deleteIdbDatabase(dbName: string): Promise<void> {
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
      const req = indexedDB.deleteDatabase(dbName);
      req.onsuccess = done;
      req.onerror = done;
      req.onblocked = done;
    } catch {
      done();
    }
  });
}

/** Deletes all 3 studio IndexedDB caches (tiles, glyph atlas, world) so Baseline always runs cold. */
export async function clearBakeoffCaches(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await Promise.all(BAKEOFF_IDB_DATABASES.map(deleteIdbDatabase));
}

/** Backward-compatible alias that clears all 3 studio IndexedDB caches. */
export function clearTileCacheDb(): Promise<void> {
  return clearBakeoffCaches();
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

/**
 * Non-blocking WebGL2 hardware GPU timer wrapping `EXT_disjoint_timer_query_webgl2`.
 * Never spins on `QUERY_RESULT_AVAILABLE`; returns the latest completed non-disjoint query in ms.
 */
export class WebGl2GpuTimer {
  private readonly ext: ExtDisjointTimerQueryWebGL2 | null;
  private readonly pending: WebGLQuery[] = [];

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as ExtDisjointTimerQueryWebGL2 | null;
  }

  get supported(): boolean {
    return this.ext !== null;
  }

  begin(): WebGLQuery | null {
    if (!this.ext) return null;
    while (this.pending.length >= 8) {
      const dropped = this.pending.shift();
      if (dropped) this.gl.deleteQuery(dropped);
    }
    const q = this.gl.createQuery();
    if (!q) return null;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    return q;
  }

  end(query: WebGLQuery | null): void {
    if (!this.ext || !query) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending.push(query);
  }

  pollLatestMs(): number | null {
    if (!this.ext || this.pending.length === 0) return null;
    const disjoint = Boolean(this.gl.getParameter(this.ext.GPU_DISJOINT_EXT));
    if (disjoint) {
      this.clear();
      return null;
    }
    let latestMs: number | null = null;
    while (this.pending.length > 0) {
      const q = this.pending[0]!;
      const available = Boolean(this.gl.getQueryParameter(q, this.gl.QUERY_RESULT_AVAILABLE));
      if (!available) break;
      this.pending.shift();
      const ns = this.gl.getQueryParameter(q, this.gl.QUERY_RESULT) as number;
      this.gl.deleteQuery(q);
      if (Number.isFinite(ns) && ns >= 0) latestMs = ns / 1e6;
    }
    return latestMs;
  }

  clear(): void {
    while (this.pending.length > 0) {
      const q = this.pending.shift();
      if (q) this.gl.deleteQuery(q);
    }
  }
}

/** Computes GPU byte footprint and frame stats from `MapRenderer`'s live tile cache & MRT targets. */
export function collectBaselineStats(
  renderer: MapRenderer | null,
  tileGpuBytes: Map<string, number>,
  atlasGpuBytes: number,
  pendingTiles: number,
  drawCalls: number,
  tileSamples: ReadonlyArray<TileTimingSample>,
  wasmMemoryBytes: number,
): BakeoffFrameStats {
  if (!renderer) {
    return {
      pendingTiles: 0,
      cachedTiles: 0,
      drawCalls: 0,
      wasmMemoryBytes,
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
    wasmMemoryBytes,
    trackedGpuBytes: tileBytes + atlasGpuBytes + mrtBytes,
    tileSamples: [...tileSamples],
  };
}
