import { compileTileBundleWasm, labelAnchorsWasm } from '@fantasy-maps/worldgen';
import { setLabelAnchorAccelerator, setTileBundleAccelerator } from '../src/index.js';

// Tiles are compiled as the app's workers compile them (packages/app/src/worker/tile.worker.ts):
// terrain, the static vector layers and rivers come from the Rust/WASM tile bundle, and label
// anchors from the Rust/WASM world summaries.
setTileBundleAccelerator(compileTileBundleWasm);
setLabelAnchorAccelerator(labelAnchorsWasm);
