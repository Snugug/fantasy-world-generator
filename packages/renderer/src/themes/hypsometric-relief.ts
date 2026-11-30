import {
  createCityGroundLayer,
  createCityStreetsLayer,
  createCityStructureLayers,
  createCityWaterLayer,
} from '../city-shaders.js';
import { COASTAL_SHELF_FRAG, RELIEF_HILLSHADE_FRAG } from '../default-shaders.js';
import type { MapStyleSpec } from '../style-spec.js';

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

export const HYPSOMETRIC_RELIEF_STYLE: MapStyleSpec = {
  id: 'hypsometric-relief',
  name: 'Topographic',
  backgroundColor: [0.082, 0.098, 0.125, 1.0],
  globals: { u_sunDir: [-0.62, -0.58] },
  layers: [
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
        u_writeLandAux: 0,
        u_clearLandAux: 1,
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
    {
      id: 'lakes',
      source: 'lakes',
      primitive: 'polygon',
      stencilMode: 'clear-mask',
      visible: true,
      opacity: 0.96,
      uniforms: {
        u_useCategoryPalette: 0,
        u_useBiomePalette: 0,
        u_clearLandAux: 1,
        u_fillColor: [0.32, 0.54, 0.78, 1.0],
      },
    },
    {
      id: 'rivers',
      source: 'rivers',
      primitive: 'line',
      stencilMode: 'test-mask',
      visible: true,
      opacity: 0.94,
      uniforms: {
        u_lineWidthPx: 1.15,
        u_taperByScalarA: 1,
        u_routeMode: 0,
        u_strokeColor: [0.16, 0.4, 0.68, 1.0],
        u_dashPeriod: 0,
      },
    },
    createCityWaterLayer(2),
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
    {
      id: 'province-borders',
      source: 'province-borders',
      primitive: 'line',
      stencilMode: 'test-mask',
      visible: false,
      maxZoom: 13.5,
      opacity: 0.93,
      uniforms: {
        u_lineWidthPx: 3.2,
        u_taperByScalarA: 0,
        u_routeMode: 0,
        u_borderMode: 2,
        u_strokeColor: [0.21, 0.12, 0.20, 0.92],
        u_accentColor: [0.96, 0.95, 0.92, 0.60],
        u_dashPeriod: 0,
      },
    },
    {
      id: 'borders',
      source: 'borders',
      primitive: 'line',
      stencilMode: 'test-mask',
      visible: false,
      opacity: 0.94,
      uniforms: {
        u_lineWidthPx: 3.4,
        u_taperByScalarA: 0,
        u_routeMode: 0,
        u_borderMode: 1,
        u_strokeColor: [0.24, 0.13, 0.2, 0.95],
        u_accentColor: [0.97, 0.96, 0.93, 0.54],
        u_dashPeriod: 0,
      },
    },
    {
      id: 'fault-lines',
      source: 'fault-lines',
      primitive: 'line',
      visible: false,
      opacity: 0.88,
      uniforms: {
        u_lineWidthPx: 1.65,
        u_taperByScalarA: 0,
        u_routeMode: 0,
        u_strokeColor: [0.66, 0.12, 0.16, 0.92],
        u_dashPeriod: 12,
      },
    },
    createCityStreetsLayer(2),
    {
      id: 'routes',
      source: 'routes',
      primitive: 'line',
      visible: false,
      opacity: 0.8,
      uniforms: {
        u_lineWidthPx: 1.0,
        u_taperByScalarA: 0,
        u_routeMode: 1,
        u_strokeColor: [0.58, 0.32, 0.14, 0.88],
        u_seaStrokeColor: [0.88, 0.94, 1.0, 0.6],
        u_dashPeriod: 0,
      },
    },
    {
      id: 'rails',
      source: 'rails',
      primitive: 'line',
      visible: false,
      opacity: 0.96,
      uniforms: {
        u_lineWidthPx: 3.8,
        u_taperByScalarA: 0,
        u_routeMode: 2,
        u_strokeColor: [0.07, 0.09, 0.12, 0.98],
        u_accentColor: [0.98, 0.99, 1.0, 0.98],
        u_dashPeriod: 10.5,
      },
    },
    {
      id: 'rail-services',
      source: 'rail-services',
      primitive: 'line',
      visible: false,
      opacity: 0.95,
      uniforms: {
        u_lineWidthPx: 3.0,
        u_taperByScalarA: 0,
        u_routeMode: 5,
        u_strokeColor: [0.1, 0.1, 0.1, 1.0],
        u_dashPeriod: 0,
      },
    },
    {
      id: 'airships',
      source: 'airships',
      primitive: 'line',
      visible: false,
      opacity: 0.96,
      uniforms: {
        u_lineWidthPx: 3.8,
        u_taperByScalarA: 0,
        u_routeMode: 3,
        u_strokeColor: [0.0, 0.35, 0.74, 0.98],
        u_accentColor: [0.97, 0.99, 1.0, 0.98],
        u_dashPeriod: 24,
      },
    },
    {
      id: 'teleportation',
      source: 'teleportation',
      primitive: 'line',
      visible: false,
      opacity: 0.96,
      uniforms: {
        u_lineWidthPx: 4.2,
        u_taperByScalarA: 0,
        u_routeMode: 4,
        u_strokeColor: [0.72, 0.0, 0.45, 0.98],
        u_accentColor: [1.0, 0.96, 0.76, 0.98],
        u_dashPeriod: 18,
      },
    },
    {
      id: 'coastlines',
      source: 'coastlines',
      primitive: 'line',
      visible: true,
      opacity: 0.94,
      uniforms: {
        u_lineWidthPx: 1.2,
        u_taperByScalarA: 0,
        u_routeMode: 0,
        u_strokeColor: [0.15, 0.26, 0.38, 1.0],
        u_dashPeriod: 0,
      },
    },
    {
      id: 'map-frame',
      source: 'map-frame',
      primitive: 'line',
      visible: true,
      opacity: 0.95,
      uniforms: {
        u_lineWidthPx: 2.2,
        u_taperByScalarA: 0,
        u_routeMode: 0,
        u_strokeColor: [0.24, 0.3, 0.38, 1.0],
        u_dashPeriod: 0,
      },
    },
    ...createCityStructureLayers(2),
    {
      id: 'municipality-labels',
      source: 'municipality-labels',
      primitive: 'symbol',
      visible: false,
      minZoom: 6,
      opacity: 0.92,
      uniforms: { u_textColor: [0.16, 0.19, 0.24, 0.94], u_haloColor: [0.99, 0.99, 0.97, 0.95] },
    },
    {
      id: 'province-labels',
      source: 'province-labels',
      primitive: 'symbol',
      visible: false,
      minZoom: 4,
      opacity: 0.95,
      uniforms: { u_textColor: [0.14, 0.17, 0.22, 0.96], u_haloColor: [0.99, 0.99, 0.97, 0.96] },
    },
    {
      id: 'natural-landmarks',
      source: 'natural-landmarks',
      primitive: 'symbol',
      visible: true,
      opacity: 1.0,
      uniforms: { u_textColor: [0.14, 0.13, 0.11, 1.0], u_haloColor: [0.99, 0.98, 0.95, 0.95] },
    },
    {
      id: 'volcanoes',
      source: 'volcanoes',
      primitive: 'symbol',
      visible: true,
      opacity: 1.0,
      uniforms: { u_textColor: [0.24, 0.12, 0.1, 1.0], u_haloColor: [0.99, 0.98, 0.95, 0.95] },
    },
    {
      id: 'country-labels',
      source: 'country-labels',
      primitive: 'symbol',
      visible: true,
      opacity: 1.0,
      uniforms: { u_textColor: [0.07, 0.09, 0.13, 1.0], u_haloColor: [0.99, 0.99, 0.97, 0.98] },
    },
    {
      id: 'cells',
      source: 'cells',
      primitive: 'line',
      visible: false,
      minZoom: 6,
      opacity: 0.85,
      uniforms: {
        u_lineWidthPx: 1.0,
        u_taperByScalarA: 0,
        u_routeMode: 0,
        u_strokeColor: [0.55, 0.12, 0.45, 1.0],
        u_dashPeriod: 0,
      },
    },
    {
      id: 'city-labels',
      source: 'city-labels',
      primitive: 'symbol',
      visible: true,
      opacity: 1.0,
      uniforms: { u_textColor: [0.07, 0.09, 0.13, 1.0], u_haloColor: [0.99, 0.99, 0.97, 0.98] },
    },
    {
      id: 'city-micro-labels',
      source: 'city-micro-labels',
      primitive: 'symbol',
      minZoom: 14,
      visible: true,
      opacity: 1.0,
      uniforms: { u_textColor: [0.07, 0.09, 0.13, 1.0], u_haloColor: [0.99, 0.99, 0.97, 0.98] },
    },
    {
      id: 'mines-quarries',
      source: 'mines-quarries',
      primitive: 'symbol',
      visible: true,
      opacity: 1.0,
      uniforms: { u_textColor: [0.14, 0.13, 0.11, 1.0], u_haloColor: [0.99, 0.98, 0.95, 0.95] },
    },
    {
      id: 'rural-sites',
      source: 'rural-sites',
      primitive: 'symbol',
      visible: true,
      opacity: 1.0,
      uniforms: { u_textColor: [0.14, 0.13, 0.11, 1.0], u_haloColor: [0.99, 0.98, 0.95, 0.95] },
    },
  ],
  postProcess: [
    {
      id: 'coastal-shelf',
      enabled: true,
      uniforms: { u_oceanBgColor: [0.24, 0.42, 0.64] },
      fragmentShader: COASTAL_SHELF_FRAG,
    },
  ],
};
