import './init-worldgen.js';
import { setEarcutAccelerator, setLabelAnchorAccelerator, setTileBundleAccelerator } from '@fantasy-maps/tiles';
import { compileTileBundleWasm, earcutWasm, labelAnchorsWasm } from '@fantasy-maps/worldgen';
import './world.worker/handle-tile-request.js';
import './world.worker/misc.js';

setEarcutAccelerator(earcutWasm);
setTileBundleAccelerator(compileTileBundleWasm);
setLabelAnchorAccelerator(labelAnchorsWasm);
