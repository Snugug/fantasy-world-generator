// `createCityGroundLayer`, `createCityWaterLayer`, `createCityStreetsLayer`, `createCityStructureLayers`, `createCityLayers`.
import type { StyleLayerSpec } from '../style-spec.js';
import { CITY_LINE_FRAGMENT_GLSL } from './city-line-fragment-glsl.js';
import { CITY_LINE_VERTEX_GLSL } from './city-line-vertex-glsl.js';
import { CITY_POLYGON_VERTEX_GLSL } from './city-palette-fn-glsl.js';
import { CITY_POLYGON_FRAGMENT_GLSL } from './city-polygon-fragment-glsl.js';

export function createCityGroundLayer(themeMode: 0 | 1 | 2 | 3): StyleLayerSpec {
  return {
    id: 'city-ground',
    source: 'city-ground',
    primitive: 'polygon',
    stencilMode: 'test-mask',
    minZoom: 7,
    visible: true,
    opacity: 1.0,
    uniforms: { u_themeMode: themeMode },
    vertexShader: CITY_POLYGON_VERTEX_GLSL,
    fragmentShader: CITY_POLYGON_FRAGMENT_GLSL,
  };
}

export function createCityRailGroundLayer(themeMode: 0 | 1 | 2 | 3, visible = false): StyleLayerSpec {
  return {
    id: 'city-rail-ground',
    source: 'city-rail-ground',
    primitive: 'polygon',
    stencilMode: 'test-mask',
    minZoom: 7,
    visible,
    opacity: 1.0,
    uniforms: { u_themeMode: themeMode },
    vertexShader: CITY_POLYGON_VERTEX_GLSL,
    fragmentShader: CITY_POLYGON_FRAGMENT_GLSL,
  };
}

export function createCityWaterLayer(themeMode: 0 | 1 | 2 | 3): StyleLayerSpec {
  return {
    id: 'city-water',
    source: 'city-water',
    primitive: 'polygon',
    minZoom: 7,
    visible: true,
    opacity: 1.0,
    uniforms: { u_themeMode: themeMode },
    vertexShader: CITY_POLYGON_VERTEX_GLSL,
    fragmentShader: CITY_POLYGON_FRAGMENT_GLSL,
  };
}

export function createCityStreetsLayer(themeMode: 0 | 1 | 2 | 3): StyleLayerSpec {
  return {
    id: 'city-streets',
    source: 'city-streets',
    primitive: 'line',
    minZoom: 7,
    visible: true,
    opacity: 1.0,
    uniforms: { u_themeMode: themeMode },
    vertexShader: CITY_LINE_VERTEX_GLSL,
    fragmentShader: CITY_LINE_FRAGMENT_GLSL,
  };
}

export function createCityRailTracksLayer(themeMode: 0 | 1 | 2 | 3, visible = false): StyleLayerSpec {
  return {
    id: 'city-rail-tracks',
    source: 'city-rail-tracks',
    primitive: 'line',
    minZoom: 7,
    visible,
    opacity: 1.0,
    uniforms: { u_themeMode: themeMode },
    vertexShader: CITY_LINE_VERTEX_GLSL,
    fragmentShader: CITY_LINE_FRAGMENT_GLSL,
  };
}

export function createCityRailDetailsLayer(themeMode: 0 | 1 | 2 | 3, visible = false): StyleLayerSpec {
  return {
    id: 'city-rail-details',
    source: 'city-rail-details',
    primitive: 'line',
    minZoom: 7,
    visible,
    opacity: 1.0,
    uniforms: { u_themeMode: themeMode },
    vertexShader: CITY_LINE_VERTEX_GLSL,
    fragmentShader: CITY_LINE_FRAGMENT_GLSL,
  };
}

export function createCityStructureLayers(themeMode: 0 | 1 | 2 | 3, railVisible = false): StyleLayerSpec[] {
  return [
    {
      id: 'city-walls',
      source: 'city-walls',
      primitive: 'line',
      minZoom: 7,
      visible: true,
      opacity: 1.0,
      uniforms: { u_themeMode: themeMode },
      vertexShader: CITY_LINE_VERTEX_GLSL,
      fragmentShader: CITY_LINE_FRAGMENT_GLSL,
    },
    {
      id: 'city-buildings',
      source: 'city-buildings',
      primitive: 'polygon',
      minZoom: 9,
      visible: true,
      opacity: 1.0,
      uniforms: { u_themeMode: themeMode },
      vertexShader: CITY_POLYGON_VERTEX_GLSL,
      fragmentShader: CITY_POLYGON_FRAGMENT_GLSL,
    },
    {
      id: 'city-details',
      source: 'city-details',
      primitive: 'line',
      minZoom: 7,
      visible: true,
      opacity: 1.0,
      uniforms: { u_themeMode: themeMode },
      vertexShader: CITY_LINE_VERTEX_GLSL,
      fragmentShader: CITY_LINE_FRAGMENT_GLSL,
    },
    createCityRailDetailsLayer(themeMode, railVisible),
  ];
}

/**
 * Builds the street-level city WebGL2 layers (`z7..z20`) parameterized by theme mode:
 * `0` = Clean Atlas, `1` = Fantasy Parchment, `2` = Hypsometric Relief, `3` = Biomes Climate.
 */
export function createCityLayers(themeMode: 0 | 1 | 2 | 3, railVisible = false): StyleLayerSpec[] {
  return [
    createCityGroundLayer(themeMode),
    createCityRailGroundLayer(themeMode, railVisible),
    createCityWaterLayer(themeMode),
    createCityStreetsLayer(themeMode),
    createCityRailTracksLayer(themeMode, railVisible),
    ...createCityStructureLayers(themeMode, railVisible),
  ];
}
