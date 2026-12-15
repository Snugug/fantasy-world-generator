export {
  TERRAIN_VERTEX_GLSL, TERRAIN_DEFAULT_FRAGMENT_GLSL, RELIEF_HILLSHADE_FRAG, COASTAL_SHELF_FRAG, POLYGON_VERTEX_GLSL,
} from './default-shaders/relief-hillshade-frag.js';
export {
  POLYGON_DEFAULT_FRAGMENT_GLSL, SERVICE_BAND_M, SERVICE_BAND_MIN_PX, OPEN_TRACK_CENTRE_M, OPEN_TRACK_HALF_M,
} from './default-shaders/polygon-default-fragment-glsl.js';
export { LINE_VERTEX_GLSL } from './default-shaders/line-vertex-glsl.js';
export {
  LINE_DEFAULT_FRAGMENT_GLSL, SYMBOL_VERTEX_GLSL, SYMBOL_DEFAULT_FRAGMENT_GLSL, POSTPROCESS_VERTEX_GLSL,
} from './default-shaders/symbol-default-fragment-glsl.js';
export {
  RIVER_WATER_VERTEX_GLSL,
  RIVER_WATER_FRAGMENT_GLSL,
  RIVER_BAR_FRAGMENT_GLSL,
  createRiverHydrologyLayers,
  createWaterfallBarLayer,
  createWaterfallLabelLayer,
  type RiverThemePalette,
} from './default-shaders/river-water-shaders.js';
export {
  POSTPROCESS_PASSTHROUGH_FRAGMENT_GLSL, getDefaultShadersForPrimitive,
} from './default-shaders/get-default-shaders-for-primitive.js';
