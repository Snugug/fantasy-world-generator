import { compileTileBundleWasm, fillPolygonsWasm, labelAnchorsWasm } from '@fantasy-maps/worldgen';
import { setLabelAnchorAccelerator, setPolygonFiller, setTileBundleAccelerator } from '../src/index.js';

// Tiles are compiled as the app's workers compile them (packages/app/src/worker/tile.worker.ts):
// terrain, the static vector layers and rivers come from the Rust/WASM tile bundle, label anchors
// from the Rust/WASM world summaries, and polygon fills from the Rust/WASM polygon filler.
setTileBundleAccelerator(compileTileBundleWasm);
setLabelAnchorAccelerator(labelAnchorsWasm);
setPolygonFiller(fillPolygonsWasm);
