import './init-worldgen-mt.js';
import {
  setEarcutAccelerator,
  setRiverLineTileAccelerator,
  setRiverTriangulateAccelerator,
  setRiverWaterTileAccelerator,
  setStaticVectorTileAccelerator,
  setTerrainTileAccelerator,
  setTileBundleAccelerator,
} from '@fantasy-maps/tiles';
import {
  buildTerrainFieldTileWasm,
  compileRiverLinesTileWasm,
  compileRiverWaterTileWasm,
  compileStaticVectorTileWasm,
  compileTileBundleWasm,
  earcutWasm,
  getWasmThreadPoolSize,
  preTriangulateRiversWasm,
  waitForWasmThreadPool,
} from '@fantasy-maps/worldgen';
import './world.worker/handle-tile-request.js';
import './world.worker/misc.js';

setTerrainTileAccelerator(buildTerrainFieldTileWasm);
setEarcutAccelerator(earcutWasm);
setRiverTriangulateAccelerator(preTriangulateRiversWasm);
setRiverWaterTileAccelerator(compileRiverWaterTileWasm);
setRiverLineTileAccelerator(compileRiverLinesTileWasm);
setStaticVectorTileAccelerator(compileStaticVectorTileWasm);
setTileBundleAccelerator(compileTileBundleWasm);
void waitForWasmThreadPool().then(() => {
  console.info(
    `[world.worker] WASM ready (threads=${getWasmThreadPoolSize()}, crossOriginIsolated=${self.crossOriginIsolated})`,
  );
});
