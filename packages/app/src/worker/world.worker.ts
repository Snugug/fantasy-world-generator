import './init-worldgen-mt.js';
import { setEarcutAccelerator, setTileBundleAccelerator } from '@fantasy-maps/tiles';
import {
  compileTileBundleWasm,
  earcutWasm,
  getWasmThreadPoolSize,
  waitForWasmThreadPool,
} from '@fantasy-maps/worldgen';
import './world.worker/handle-tile-request.js';
import './world.worker/misc.js';

setEarcutAccelerator(earcutWasm);
setTileBundleAccelerator(compileTileBundleWasm);
void waitForWasmThreadPool().then(() => {
  console.info(
    `[world.worker] WASM ready (threads=${getWasmThreadPoolSize()}, crossOriginIsolated=${self.crossOriginIsolated})`,
  );
});
