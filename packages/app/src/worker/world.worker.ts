import './init-worldgen-mt.js';
import { setEarcutAccelerator, setLabelAnchorAccelerator, setTileBundleAccelerator } from '@fantasy-maps/tiles';
import {
  compileTileBundleWasm,
  earcutWasm,
  getWasmThreadPoolSize,
  labelAnchorsWasm,
  waitForWasmThreadPool,
} from '@fantasy-maps/worldgen';
import './world.worker/handle-tile-request.js';
import './world.worker/misc.js';

setEarcutAccelerator(earcutWasm);
setTileBundleAccelerator(compileTileBundleWasm);
setLabelAnchorAccelerator(labelAnchorsWasm);
void waitForWasmThreadPool().then(() => {
  console.info(
    `[world.worker] WASM ready (threads=${getWasmThreadPoolSize()}, crossOriginIsolated=${self.crossOriginIsolated})`,
  );
});
