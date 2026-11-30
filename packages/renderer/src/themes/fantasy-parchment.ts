import {
  createCityGroundLayer,
  createCityStreetsLayer,
  createCityStructureLayers,
  createCityWaterLayer,
} from '../city-shaders.js';
import type { MapStyleSpec } from '../style-spec.js';

export const PARCHMENT_TERRAIN_FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_terrainTex;
uniform vec2 u_sunDir;
in vec2 v_texUv;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

void main() {
  vec2 texDim = vec2(textureSize(u_terrainTex, 0));
  float interior = max(texDim.x - 2.0, 1.0);
  // Neighbour samples on texel centres inside the texture (its skirt included), the slope divided by
  // their true spacing: at a tile's edge the outer sample would otherwise clamp half a texel short
  // and the slope read a quarter too gentle, drawing a seam along every tile edge.
  vec2 tcPx = v_texUv * texDim;
  float uL = max(tcPx.x - 1.0, 0.5) / texDim.x;
  float uR = min(tcPx.x + 1.0, texDim.x - 0.5) / texDim.x;
  float vT = max(tcPx.y - 1.0, 0.5) / texDim.y;
  float vB = min(tcPx.y + 1.0, texDim.y - 0.5) / texDim.y;
  float spanX = max((uR - uL) * texDim.x, 1e-3);
  float spanY = max((vB - vT) * texDim.y, 1e-3);

  float hTL = max(0.0, texture(u_terrainTex, vec2(uL, vT)).r);
  float hT  = max(0.0, texture(u_terrainTex, vec2(v_texUv.x, vT)).r);
  float hTR = max(0.0, texture(u_terrainTex, vec2(uR, vT)).r);
  float hL  = max(0.0, texture(u_terrainTex, vec2(uL, v_texUv.y)).r);
  float h   = max(0.0, texture(u_terrainTex, v_texUv).r);
  float hR  = max(0.0, texture(u_terrainTex, vec2(uR, v_texUv.y)).r);
  float hBL = max(0.0, texture(u_terrainTex, vec2(uL, vB)).r);
  float hB  = max(0.0, texture(u_terrainTex, vec2(v_texUv.x, vB)).r);
  float hBR = max(0.0, texture(u_terrainTex, vec2(uR, vB)).r);

  float sobelX = ((hTL + 2.0 * hL + hBL) - (hTR + 2.0 * hR + hBR)) * (0.125 * interior) * (2.0 / spanX);
  float sobelY = ((hTL + 2.0 * hT + hTR) - (hBL + 2.0 * hB + hBR)) * (0.125 * interior) * (2.0 / spanY);

  float tileZ = u_tileCoord.x;
  // Elevation change per texel to slope: texels halve with each zoom, unclamped so the relief is
  // the ground's true steepness at every zoom (owner, 2026-11-20: relief must be accurate).
  float zoomScale = exp2(tileZ - 4.0);

  vec2 demSlope = vec2(sobelX, sobelY) * 0.000012 * zoomScale;

  // Shaded from the elevation alone: relief shows what is there (owner, 2026-11-20: no decorative peaks).
  vec3 normal = normalize(vec3(demSlope, 1.0));
  vec2 sunXY = length(u_sunDir) > 0.001 ? u_sunDir : vec2(-0.65, -0.55);
  vec3 L1 = normalize(vec3(sunXY, 0.58));
  vec3 L2 = normalize(vec3(-sunXY.y, sunXY.x, 0.72));

  float slope = clamp(1.0 - normal.z, 0.0, 1.0);
  float flatRef = L1.z * 0.75 + L2.z * 0.25;
  float illum = dot(normal, L1) * 0.75 + dot(normal, L2) * 0.25 - flatRef;

  float shadow = clamp(-illum * 1.65 + slope * 0.75, 0.0, 1.0) * smoothstep(60.0, 520.0, h);
  float highlight = clamp(illum * 1.45, 0.0, 1.0) * smoothstep(180.0, 950.0, h) * smoothstep(0.03, 0.22, slope);
  float alpine = smoothstep(2450.0, 3250.0, h) * 0.38;

  vec3 shadowCol = vec3(0.165, 0.110, 0.065);
  vec3 sunCol = vec3(1.0, 0.968, 0.882);
  vec3 snowCol = vec3(0.992, 0.976, 0.935);
  vec3 lightCol = mix(sunCol, snowCol, clamp(alpine * 2.4, 0.0, 1.0));

  float shadowA = shadow * 0.68;
  float lightA = clamp(highlight * 0.46 + alpine * (0.42 + 0.58 * clamp(illum + 0.35, 0.0, 1.0)), 0.0, 0.68);

  float totalA = lightA + shadowA * (1.0 - lightA);
  vec3 totalRgb = totalA > 0.0001 ? (lightCol * lightA + shadowCol * shadowA * (1.0 - lightA)) / totalA : shadowCol;

  outColor = vec4(totalRgb, totalA * u_layerOpacity);
  outAux = vec4(0.0, 0.0, 0.0, 0.0);
}
`;

export const PARCHMENT_GRAIN_POSTPROCESS_FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_sceneColorTex;
uniform sampler2D u_sceneAuxTex;
uniform float u_grainStrength;
uniform float u_vignetteStrength;
uniform vec3 u_oceanBaseColor;
in vec2 v_uv;
out vec4 fragColor;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float sampleLandRingAvg(vec2 uv, vec2 px, float radiusPx, float phaseRad) {
  float sum = 0.0;
  for (int i = 0; i < 8; i++) {
    float ang = phaseRad + float(i) * 0.7853981634;
    vec4 s = texture(u_sceneAuxTex, uv + vec2(cos(ang), sin(ang)) * px * radiusPx);
    sum += s.g * s.a;
  }
  return sum * 0.125;
}

void main() {
  vec4 scene = texture(u_sceneColorTex, v_uv);
  vec4 aux = texture(u_sceneAuxTex, v_uv);
  vec3 col = scene.rgb;

  // Strictly gate sepia shoreline wash & smooth ripple contours inside map bounds (aux.a > 0.5) and water (aux.g < 0.5)
  if (aux.a > 0.5 && aux.g < 0.5) {
    float bgMatch = 1.0 - smoothstep(0.05, 0.20, length(col - u_oceanBaseColor));
    if (bgMatch > 0.01) {
      float dpr = max(u_pixelRatio, 1.0);
      vec2 px = 1.0 / max(u_viewportSize, vec2(1.0));

      float c1 = sampleLandRingAvg(v_uv, px, 2.2 * dpr, 0.0);
      float c2 = sampleLandRingAvg(v_uv, px, 6.0 * dpr, 0.3926990817);
      float c3 = sampleLandRingAvg(v_uv, px, 12.5 * dpr, 0.1963495408);

      float coastField = clamp(c1 * 0.52 + c2 * 0.33 + c3 * 0.15, 0.0, 1.0);
      vec3 shallows = vec3(0.898, 0.851, 0.733);
      vec3 waveInk = vec3(0.545, 0.455, 0.333);

      col = mix(col, shallows, smoothstep(0.02, 0.36, coastField) * 0.48 * bgMatch);
      float d1 = (coastField - 0.26) / 0.055;
      float d2 = (coastField - 0.11) / 0.042;
      float ripple = clamp(exp(-d1 * d1) * 0.62 + exp(-d2 * d2) * 0.44, 0.0, 1.0);
      col = mix(col, waveInk, ripple * 0.34 * bgMatch);
    }
  }

  // Apply subtle parchment paper grain & antique vignette inside drawn map sheet; keep outer desk matte clean
  if (aux.a > 0.5) {
    float grain = (hash12(v_uv * u_viewportSize) - 0.5) * u_grainStrength;
    vec2 centered = v_uv - 0.5;
    float vig = 1.0 - dot(centered, centered) * u_vignetteStrength;
    col = clamp((col + grain) * vig, 0.0, 1.0);
  }

  fragColor = vec4(col, 1.0);
}
`;

export const FANTASY_PARCHMENT_STYLE: MapStyleSpec = {
  id: 'fantasy-parchment',
  name: 'Parchment',
  backgroundColor: [0.133, 0.11, 0.086, 1.0],
  globals: { u_sunDir: [-0.65, -0.55] },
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
        u_fillColor: [0.835, 0.78, 0.639, 1.0],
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
        u_fillColor: [0.945, 0.898, 0.776, 1.0],
      },
    },
    {
      id: 'biomes',
      source: 'biomes',
      primitive: 'polygon',
      stencilMode: 'test-mask',
      visible: false,
      opacity: 0.48,
      uniforms: { u_useBiomePalette: 1, u_useCategoryPalette: 0, u_fillColor: [1, 1, 1, 1] },
    },
    {
      id: 'polities',
      source: 'polities',
      primitive: 'polygon',
      stencilMode: 'test-mask',
      visible: true,
      opacity: 0.3,
      uniforms: { u_useCategoryPalette: 1, u_useBiomePalette: 0, u_fillColor: [1, 1, 1, 1] },
    },
    {
      id: 'provinces',
      source: 'provinces',
      primitive: 'polygon',
      stencilMode: 'test-mask',
      visible: false,
      opacity: 0.22,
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
      opacity: 0.18,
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
      opacity: 0.36,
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
      opacity: 0.36,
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
      opacity: 0.36,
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
      opacity: 0.44,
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
      opacity: 0.36,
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
      opacity: 0.94,
      fragmentShader: PARCHMENT_TERRAIN_FRAG,
    },
    createCityGroundLayer(1),
    {
      id: 'lakes',
      source: 'lakes',
      primitive: 'polygon',
      stencilMode: 'clear-mask',
      visible: true,
      opacity: 0.94,
      uniforms: {
        u_useCategoryPalette: 0,
        u_useBiomePalette: 0,
        u_clearLandAux: 1,
        u_fillColor: [0.604, 0.69, 0.678, 1.0],
      },
    },
    {
      id: 'rivers',
      source: 'rivers',
      primitive: 'line',
      stencilMode: 'test-mask',
      visible: true,
      opacity: 0.9,
      uniforms: {
        u_lineWidthPx: 1.15,
        u_taperByScalarA: 1,
        u_routeMode: 0,
        u_strokeColor: [0.271, 0.412, 0.471, 1.0],
        u_dashPeriod: 0,
      },
    },
    createCityWaterLayer(1),
    {
      id: 'municipality-borders',
      source: 'municipality-borders',
      primitive: 'line',
      stencilMode: 'test-mask',
      visible: false,
      minZoom: 4,
      maxZoom: 13.5,
      opacity: 0.84,
      uniforms: {
        u_lineWidthPx: 2.6,
        u_taperByScalarA: 0,
        u_routeMode: 0,
        u_borderMode: 3,
        u_strokeColor: [0.38, 0.19, 0.21, 0.82],
        u_accentColor: [0.97, 0.93, 0.82, 0.52],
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
      opacity: 0.9,
      uniforms: {
        u_lineWidthPx: 3.2,
        u_taperByScalarA: 0,
        u_routeMode: 0,
        u_borderMode: 2,
        u_strokeColor: [0.35, 0.17, 0.18, 0.90],
        u_accentColor: [0.97, 0.93, 0.82, 0.56],
        u_dashPeriod: 0,
      },
    },
    {
      id: 'borders',
      source: 'borders',
      primitive: 'line',
      stencilMode: 'test-mask',
      visible: true,
      opacity: 0.9,
      uniforms: {
        u_lineWidthPx: 3.4,
        u_taperByScalarA: 0,
        u_routeMode: 0,
        u_borderMode: 1,
        u_strokeColor: [0.32, 0.16, 0.13, 0.92],
        u_accentColor: [0.95, 0.9, 0.78, 0.44],
        u_dashPeriod: 0,
      },
    },
    {
      id: 'fault-lines',
      source: 'fault-lines',
      primitive: 'line',
      visible: false,
      opacity: 0.86,
      uniforms: {
        u_lineWidthPx: 1.65,
        u_taperByScalarA: 0,
        u_routeMode: 0,
        u_strokeColor: [0.58, 0.14, 0.12, 0.9],
        u_dashPeriod: 12,
      },
    },
    createCityStreetsLayer(1),
    {
      id: 'routes',
      source: 'routes',
      primitive: 'line',
      visible: true,
      opacity: 0.85,
      uniforms: {
        u_lineWidthPx: 1.0,
        u_taperByScalarA: 0,
        u_routeMode: 1,
        u_strokeColor: [0.48, 0.27, 0.14, 0.88],
        u_seaStrokeColor: [0.34, 0.25, 0.17, 0.56],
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
        u_lineWidthPx: 1.45,
        u_taperByScalarA: 0,
        u_routeMode: 0,
        u_strokeColor: [0.227, 0.165, 0.102, 1.0],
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
        u_strokeColor: [0.3, 0.22, 0.14, 1.0],
        u_dashPeriod: 0,
      },
    },
    ...createCityStructureLayers(1),
    {
      id: 'municipality-labels',
      source: 'municipality-labels',
      primitive: 'symbol',
      visible: false,
      minZoom: 6,
      opacity: 0.92,
      uniforms: { u_textColor: [0.24, 0.17, 0.11, 0.94], u_haloColor: [0.96, 0.91, 0.8, 0.94] },
    },
    {
      id: 'province-labels',
      source: 'province-labels',
      primitive: 'symbol',
      visible: false,
      minZoom: 4,
      opacity: 0.95,
      uniforms: { u_textColor: [0.22, 0.15, 0.09, 0.96], u_haloColor: [0.96, 0.91, 0.8, 0.95] },
    },
    {
      id: 'natural-landmarks',
      source: 'natural-landmarks',
      primitive: 'symbol',
      visible: true,
      opacity: 1.0,
      uniforms: { u_textColor: [0.18, 0.12, 0.07, 1.0], u_haloColor: [0.96, 0.92, 0.82, 0.94] },
    },
    {
      id: 'volcanoes',
      source: 'volcanoes',
      primitive: 'symbol',
      visible: true,
      opacity: 1.0,
      uniforms: { u_textColor: [0.24, 0.1, 0.07, 1.0], u_haloColor: [0.96, 0.92, 0.82, 0.94] },
    },
    {
      id: 'country-labels',
      source: 'country-labels',
      primitive: 'symbol',
      visible: true,
      opacity: 1.0,
      uniforms: { u_textColor: [0.11, 0.07, 0.03, 1.0], u_haloColor: [0.97, 0.94, 0.85, 0.98] },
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
      uniforms: { u_textColor: [0.11, 0.07, 0.03, 1.0], u_haloColor: [0.97, 0.94, 0.85, 0.98] },
    },
    {
      id: 'city-micro-labels',
      source: 'city-micro-labels',
      primitive: 'symbol',
      minZoom: 14,
      visible: true,
      opacity: 1.0,
      uniforms: { u_textColor: [0.11, 0.07, 0.03, 1.0], u_haloColor: [0.97, 0.94, 0.85, 0.98] },
    },
    {
      id: 'mines-quarries',
      source: 'mines-quarries',
      primitive: 'symbol',
      visible: true,
      opacity: 1.0,
      uniforms: { u_textColor: [0.18, 0.12, 0.07, 1.0], u_haloColor: [0.96, 0.92, 0.82, 0.94] },
    },
    {
      id: 'rural-sites',
      source: 'rural-sites',
      primitive: 'symbol',
      visible: true,
      opacity: 1.0,
      uniforms: { u_textColor: [0.18, 0.12, 0.07, 1.0], u_haloColor: [0.96, 0.92, 0.82, 0.94] },
    },
  ],
  postProcess: [
    {
      id: 'parchment-grain-and-vignette',
      enabled: true,
      uniforms: {
        u_grainStrength: 0.022,
        u_vignetteStrength: 0.26,
        u_oceanBaseColor: [0.835, 0.78, 0.639],
      },
      fragmentShader: PARCHMENT_GRAIN_POSTPROCESS_FRAG,
    },
  ],
};
