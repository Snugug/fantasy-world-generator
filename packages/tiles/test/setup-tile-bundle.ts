import { compileTileBundleWasm } from '@fantasy-maps/worldgen';
import { setTileBundleAccelerator } from '../src/index.js';

// Tiles are compiled as the app's workers compile them (packages/app/src/worker/tile.worker.ts):
// terrain, the static vector layers and rivers come from the Rust/WASM tile bundle.
setTileBundleAccelerator(compileTileBundleWasm);
