// `HYPSOMETRIC_TINT_FRAG`, `HYPSOMETRIC_RELIEF_STYLE_LAYERS_1`.
import { createCityGroundLayer, createCityRailGroundLayer, createCityWaterLayer } from '../../city-shaders.js';
import {
  createRiverHydrologyLayers,
  createWaterfallBarLayer,
  RELIEF_HILLSHADE_FRAG,
  type RiverThemePalette,
} from '../../default-shaders.js';
import type { MapStyleSpec } from '../../style-spec.js';

const HYPSOMETRIC_RIVER_PALETTE: RiverThemePalette = {
  riverColor: [0.19, 0.43, 0.70, 1.0],
  oceanColor: [0.24, 0.42, 0.64, 1.0],
  lakeColor: [0.32, 0.54, 0.78, 1.0],
  saltLakeColor: [0.47, 0.73, 0.72, 1.0],
  shallowTint: [0.42, 0.66, 0.82, 1.0],
  gravelBarColor: [0.76, 0.73, 0.65, 1.0],
  waterfallShadowColor: [0.13, 0.31, 0.54, 0.96],
  waterfallFoamColor: [0.97, 0.99, 1.0, 1.0],
  riverOpacity: 0.95,
};

export const HYPSOMETRIC_TINT_FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_terrainTex;
in vec2 v_texUv;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

vec3 hypsometricRamp(float h) {
  vec3 c0 = vec3(0.396, 0.686, 0.439); // coastal emerald lowlands (0m)
  vec3 c1 = vec3(0.620, 0.788, 0.478); // lush plains (200m)
  vec3 c2 = vec3(0.878, 0.847, 0.565); // warm straw/buff plateaus (600m)
  vec3 c3 = vec3(0.824, 0.659, 0.427); // ochre uplands (1250m)
  vec3 c4 = vec3(0.655, 0.467, 0.337); // sienna mountain ridges (2200m)
  vec3 c5 = vec3(0.925, 0.933, 0.949); // alpine summit ivory (> 3100m)

  if (h < 200.0) return mix(c0, c1, clamp(h / 200.0, 0.0, 1.0));
  if (h < 600.0) return mix(c1, c2, (h - 200.0) / 400.0);
  if (h < 1250.0) return mix(c2, c3, (h - 600.0) / 650.0);
  if (h < 2200.0) return mix(c3, c4, (h - 1250.0) / 950.0);
  return mix(c4, c5, clamp((h - 2200.0) / 900.0, 0.0, 1.0));
}

void main() {
  float h = max(0.0, texture(u_terrainTex, v_texUv).r);
  float dh = max(fwidth(h), 0.5);
  float interval = u_zoom > 7.5 ? 100.0 : 250.0;
  float phase = abs(fract(h / interval + 0.5) - 0.5) * interval;
  float spacingFade = smoothstep(2.5, 6.0, interval / dh);
  float contour = (1.0 - smoothstep(0.35 * dh, 1.35 * dh, phase)) * spacingFade * smoothstep(30.0, 140.0, h);

  vec3 col = hypsometricRamp(h);
  col = mix(col, col * 0.78, contour * 0.28);

  outColor = vec4(col, u_layerOpacity);
  outAux = vec4(0.0, 0.0, 0.0, 0.0);
}
`;

export const HYPSOMETRIC_RELIEF_STYLE_LAYERS_1: NonNullable<(MapStyleSpec)["layers"]> = [
  {
    id: 'map-ocean',
    source: 'map-ocean',
    primitive: 'polygon',
    stencilMode: 'none',
    visible: true,
    opacity: 1.0,
    uniforms: {
      u_useCategoryPalette: 0,
      u_useBiomePalette: 0,
      u_writeOceanAux: 1,
      u_writeLandAux: 0,
      u_clearLandAux: 0,
      u_fillColor: [0.24, 0.42, 0.64, 1.0],
    },
  },
  {
    id: 'landmass',
    source: 'landmass',
    primitive: 'polygon',
    stencilMode: 'write-mask',
    visible: true,
    opacity: 1.0,
    uniforms: {
      u_useCategoryPalette: 0,
      u_useBiomePalette: 0,
      u_writeLandAux: 1,
      u_clearLandAux: 0,
      u_fillColor: [0.396, 0.686, 0.439, 1.0],
    },
  },
  {
    id: 'hypsometric-tint',
    source: 'terrain',
    primitive: 'terrain-field',
    stencilMode: 'test-mask',
    visible: true,
    opacity: 1.0,
    fragmentShader: HYPSOMETRIC_TINT_FRAG,
  },
  {
    id: 'biomes',
    source: 'biomes',
    primitive: 'polygon',
    stencilMode: 'test-mask',
    visible: false,
    opacity: 0.65,
    uniforms: { u_useBiomePalette: 1, u_useCategoryPalette: 0, u_fillColor: [1, 1, 1, 1] },
  },
  {
    id: 'polities',
    source: 'polities',
    primitive: 'polygon',
    stencilMode: 'test-mask',
    visible: false,
    opacity: 0.34,
    uniforms: { u_useCategoryPalette: 1, u_useBiomePalette: 0, u_fillColor: [1, 1, 1, 1] },
  },
  {
    id: 'provinces',
    source: 'provinces',
    primitive: 'polygon',
    stencilMode: 'test-mask',
    visible: false,
    opacity: 0.34,
    uniforms: {
      u_useSubdivisionTint: 1,
      u_useCategoryPalette: 0,
      u_useBiomePalette: 0,
      u_useReligionPalette: 0,
      u_useLanguagePalette: 0,
      u_fillColor: [1, 1, 1, 1],
    },
  },
  {
    id: 'municipalities',
    source: 'municipalities',
    primitive: 'polygon',
    stencilMode: 'test-mask',
    visible: false,
    opacity: 0.26,
    uniforms: {
      u_useSubdivisionTint: 2,
      u_useCategoryPalette: 0,
      u_useBiomePalette: 0,
      u_useReligionPalette: 0,
      u_useLanguagePalette: 0,
      u_fillColor: [1, 1, 1, 1],
    },
  },
  {
    id: 'religions',
    source: 'religions',
    primitive: 'polygon',
    stencilMode: 'test-mask',
    visible: false,
    opacity: 0.4,
    uniforms: {
      u_useReligionPalette: 1,
      u_useLanguagePalette: 0,
      u_useCulturePalette: 0,
      u_useCategoryPalette: 0,
      u_useBiomePalette: 0,
      u_fillColor: [1, 1, 1, 1],
    },
  },
  {
    id: 'languages',
    source: 'languages',
    primitive: 'polygon',
    stencilMode: 'test-mask',
    visible: false,
    opacity: 0.4,
    uniforms: {
      u_useLanguagePalette: 1,
      u_useReligionPalette: 0,
      u_useCulturePalette: 0,
      u_useCategoryPalette: 0,
      u_useBiomePalette: 0,
      u_fillColor: [1, 1, 1, 1],
    },
  },
  {
    id: 'cultures',
    source: 'cultures',
    primitive: 'polygon',
    stencilMode: 'test-mask',
    visible: false,
    opacity: 0.4,
    uniforms: {
      u_useCulturePalette: 1,
      u_useLanguagePalette: 0,
      u_useReligionPalette: 0,
      u_useCategoryPalette: 0,
      u_useBiomePalette: 0,
      u_fillColor: [1, 1, 1, 1],
    },
  },
  {
    id: 'land-use',
    source: 'land-use',
    primitive: 'polygon',
    stencilMode: 'test-mask',
    maxZoom: 12.5,
    visible: false,
    opacity: 0.48,
    uniforms: {
      u_useLandUsePalette: 1,
      u_useCulturePalette: 0,
      u_useLanguagePalette: 0,
      u_useReligionPalette: 0,
      u_useCategoryPalette: 0,
      u_useBiomePalette: 0,
      u_fillColor: [1, 1, 1, 1],
    },
  },
  {
    id: 'seismic-zones',
    source: 'seismic-zones',
    primitive: 'polygon',
    stencilMode: 'none',
    visible: false,
    opacity: 0.42,
    uniforms: {
      u_useSeismicPalette: 1,
      u_useReligionPalette: 0,
      u_useCategoryPalette: 0,
      u_useBiomePalette: 0,
      u_fillColor: [1, 1, 1, 1],
    },
  },
  {
    id: 'terrain',
    source: 'terrain',
    primitive: 'terrain-field',
    stencilMode: 'test-mask',
    visible: true,
    opacity: 0.96,
    fragmentShader: RELIEF_HILLSHADE_FRAG,
  },
  createCityGroundLayer(2),
  createCityRailGroundLayer(2),
  {
    id: 'lakes',
    source: 'lakes',
    primitive: 'polygon',
    stencilMode: 'clear-mask',
    visible: true,
    opacity: 1.0,
    uniforms: {
      u_useCategoryPalette: 0,
      u_useBiomePalette: 0,
      u_useLakeSalinity: 1,
      u_clearLandAux: 1,
      u_fillColor: [0.32, 0.54, 0.78, 1.0],
      u_saltLakeColor: [0.47, 0.73, 0.72, 1.0],
    },
  },
  ...createRiverHydrologyLayers(HYPSOMETRIC_RIVER_PALETTE),
  createCityWaterLayer(2),
  createWaterfallBarLayer(HYPSOMETRIC_RIVER_PALETTE),
  {
    id: 'municipality-borders',
    source: 'municipality-borders',
    primitive: 'line',
    stencilMode: 'test-mask',
    visible: false,
    minZoom: 4,
    maxZoom: 13.5,
    opacity: 0.88,
    uniforms: {
      u_lineWidthPx: 2.6,
      u_taperByScalarA: 0,
      u_routeMode: 0,
      u_borderMode: 3,
      u_strokeColor: [0.25, 0.15, 0.24, 0.84],
      u_accentColor: [0.96, 0.95, 0.92, 0.54],
      u_dashPeriod: 0,
    },
  },
];
