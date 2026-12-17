import './init-worldgen.js';
import { setPolygonFiller, setLabelAnchorAccelerator, setTileBundleAccelerator } from '@fantasy-maps/tiles';
import { compileTileBundleWasm, fillPolygonsWasm, labelAnchorsWasm } from '@fantasy-maps/worldgen';
import './world.worker/handle-tile-request.js';
import './world.worker/misc.js';

setPolygonFiller(fillPolygonsWasm);
setTileBundleAccelerator(compileTileBundleWasm);
setLabelAnchorAccelerator(labelAnchorsWasm);
