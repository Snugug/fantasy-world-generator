import { compileTileBundleWasm, getWasmThreadPoolSize } from '@fantasy-maps/worldgen';
import initWasm from '../../../../worldgen/wasm/fmg_wasm.js';
import type { WorkerResponse } from '../protocol.js';
import type { HandleRequestArgs } from './handle-request-args.js';
import {
  currentState,
  poolMaxWorkersOverride,
  poolSlots,
} from './resolve-rural-site-geometry.js';

let localWasmMemory: WebAssembly.Memory | null = null;

async function readWorldWasmMemoryBytes(): Promise<number> {
  if (localWasmMemory) return localWasmMemory.buffer.byteLength;
  if (getWasmThreadPoolSize() === 0) return 0;
  try {
    localWasmMemory = (await initWasm()).memory;
    return localWasmMemory.buffer.byteLength;
  } catch {
    return 0;
  }
}

/** Reports total live WASM linear memory across `world.worker` and all active `tile.worker` slots. */
export function handleRequestGetWasmMemory({ msg }: HandleRequestArgs): void {
  if (msg.type !== 'getWasmMemory') return;
  const { requestId } = msg;
  void readWorldWasmMemoryBytes().then((worldBytes) => {
    let tilePoolBytes = 0;
    for (const slot of poolSlots.now) {
      tilePoolBytes += slot.wasmMemoryBytes;
    }
    const response: WorkerResponse = {
      type: 'wasmMemory',
      requestId,
      worldBytes,
      tilePoolBytes,
      totalBytes: worldBytes + tilePoolBytes,
    };
    self.postMessage(response);
  });
}

/**
 * Bake-off fairness hook: triggers `ensure_tile_caches()` inside WASM (without touching city
 * synthesis) by compiling a single empty out-of-world pole tile, and optionally caps tile pool size.
 */
export function handleRequestPrewarmTileCaches({ msg }: HandleRequestArgs): void {
  if (msg.type !== 'prewarmTileCaches') return;
  if (typeof msg.maxTileWorkers === 'number' && Number.isFinite(msg.maxTileWorkers)) {
    poolMaxWorkersOverride.now = Math.max(1, Math.floor(msg.maxTileWorkers));
  }
  if (currentState.now) {
    // Out-of-bounds north-pole tile: initializes `ensure_tile_caches()` with ~0 ms clip/raster work.
    compileTileBundleWasm(currentState.now, { z: 20, x: 0, y: 0 });
  }
  const response: WorkerResponse = { type: 'tileCachesPrewarmed', requestId: msg.requestId };
  self.postMessage(response);
}
