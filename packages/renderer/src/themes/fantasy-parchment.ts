import type { MapStyleSpec } from '../style-spec.js';

export const PARCHMENT_TERRAIN_FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_terrainTex;
uniform vec2 u_sunDir;
in vec2 v_texUv;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

const mat2 OCT_ROT = mat2(0.80, 0.60, -0.60, 0.80);
const mat2 OCT_ROT_T = mat2(0.80, -0.60, 0.60, 0.80);

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 valueNoiseD(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);

  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));

  float k0 = a;
  float k1 = b - a;
  float k2 = c - a;
  float k3 = a - b - c + d;

  return vec3(
    k0 + k1 * u.x + k2 * u.y + k3 * u.x * u.y,
    du * (vec2(k1, k2) + k3 * u.yx)
  );
}

vec3 ridgeOctave(vec2 q) {
  vec3 nd = valueNoiseD(q);
  float s = nd.x * 2.0 - 1.0;
  float absS = sqrt(s * s + 0.014);
  float r = 1.0 - absS;
  float ridge = r * r;
  vec2 outTilt = (4.0 * r * s / absS) * nd.yz;
  return vec3(ridge, outTilt);
}

vec3 erodedRidge(vec2 worldUv, vec2 demDir, float zoom) {
  vec2 warpedUv = worldUv + demDir * 0.0015;

  vec2 q0 = OCT_ROT * (warpedUv * 140.0);
  vec3 o0 = ridgeOctave(q0);
  vec2 t0 = OCT_ROT_T * o0.yz;

  float valleyDamp1 = 0.38 + 0.62 * o0.x;
  vec2 q1 = OCT_ROT * (q0 * 2.42857 + vec2(17.3, -11.8) + demDir * 0.28);
  vec3 o1 = ridgeOctave(q1);
  vec2 t1 = OCT_ROT_T * (OCT_ROT_T * o1.yz);

  float valleyDamp2 = valleyDamp1 * (0.42 + 0.58 * o1.x);
  vec2 q2 = OCT_ROT * (q1 * 2.41176 + vec2(-23.1, 19.4));
  vec3 o2 = ridgeOctave(q2);
  vec2 t2 = OCT_ROT_T * (OCT_ROT_T * (OCT_ROT_T * o2.yz));

  float fineFade = smoothstep(2.2, 4.2, zoom);
  vec2 q3 = OCT_ROT * (q2 * 2.29268 + vec2(31.7, 14.2));
  vec3 o3 = ridgeOctave(q3);
  vec2 t3 = OCT_ROT_T * (OCT_ROT_T * (OCT_ROT_T * (OCT_ROT_T * o3.yz)));

  float val = o0.x * 0.45 + o1.x * 0.28 * valleyDamp1 + o2.x * 0.18 * valleyDamp2 + o3.x * 0.09 * valleyDamp2 * fineFade;
  vec2 tilt = t0 * 0.36 + t1 * 0.27 * valleyDamp1 + t2 * 0.20 * valleyDamp2 + t3 * 0.13 * valleyDamp2 * fineFade;
  return vec3(val, tilt);
}

void main() {
  vec2 texDim = vec2(textureSize(u_terrainTex, 0));
  float stepUv = 1.0 / max(texDim.x, 2.0);
  float interior = max(texDim.x - 2.0, 1.0);

  float hTL = max(0.0, texture(u_terrainTex, v_texUv + vec2(-stepUv, -stepUv)).r);
  float hT  = max(0.0, texture(u_terrainTex, v_texUv + vec2(0.0, -stepUv)).r);
  float hTR = max(0.0, texture(u_terrainTex, v_texUv + vec2(stepUv, -stepUv)).r);
  float hL  = max(0.0, texture(u_terrainTex, v_texUv + vec2(-stepUv, 0.0)).r);
  float h   = max(0.0, texture(u_terrainTex, v_texUv).r);
  float hR  = max(0.0, texture(u_terrainTex, v_texUv + vec2(stepUv, 0.0)).r);
  float hBL = max(0.0, texture(u_terrainTex, v_texUv + vec2(-stepUv, stepUv)).r);
  float hB  = max(0.0, texture(u_terrainTex, v_texUv + vec2(0.0, stepUv)).r);
  float hBR = max(0.0, texture(u_terrainTex, v_texUv + vec2(stepUv, stepUv)).r);

  float sobelX = ((hTL + 2.0 * hL + hBL) - (hTR + 2.0 * hR + hBR)) * (0.125 * interior);
  float sobelY = ((hTL + 2.0 * hT + hTR) - (hBL + 2.0 * hB + hBR)) * (0.125 * interior);

  float tileZ = u_tileCoord.x;
  float zoomScale = exp2(clamp(tileZ - 4.0, -2.5, 5.5));
  vec2 tileUv = (v_texUv * texDim - 1.0) / max(texDim - 2.0, vec2(1.0));
  vec2 worldUv = (u_tileCoord.yz + tileUv) / exp2(tileZ);

  float hillProminence = smoothstep(90.0, 850.0, h);
  vec2 demSlope = vec2(sobelX, sobelY) * 0.000012 * zoomScale;
  vec2 demDir = demSlope / (length(demSlope) + 0.35);
  vec3 ridge = erodedRidge(worldUv, demDir, u_zoom);

  vec3 normal = normalize(vec3(demSlope + ridge.yz * hillProminence * 0.95, 1.0));
  vec2 sunXY = length(u_sunDir) > 0.001 ? u_sunDir : vec2(-0.65, -0.55);
  vec3 L1 = normalize(vec3(sunXY, 0.58));
  vec3 L2 = normalize(vec3(-sunXY.y, sunXY.x, 0.72));

  float slope = clamp(1.0 - normal.z, 0.0, 1.0);
  float flatRef = L1.z * 0.75 + L2.z * 0.25;
  float illum = dot(normal, L1) * 0.75 + dot(normal, L2) * 0.25 - flatRef;

  float shadow = clamp(-illum * 1.65 + slope * 0.75, 0.0, 1.0) * smoothstep(60.0, 520.0, h);
  float highlight = clamp(illum * 1.45, 0.0, 1.0) * smoothstep(180.0, 950.0, h) * smoothstep(0.03, 0.22, slope);
  float alpine = smoothstep(2450.0, 3250.0, h) * 0.38 * (0.35 + 0.65 * ridge.x);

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
      id: 'terrain',
      source: 'terrain',
      primitive: 'terrain-field',
      stencilMode: 'test-mask',
      visible: true,
      opacity: 0.94,
      fragmentShader: PARCHMENT_TERRAIN_FRAG,
    },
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
    {
      id: 'settlements',
      source: 'settlements',
      primitive: 'polygon',
      minZoom: 7,
      visible: true,
      opacity: 0.88,
      uniforms: { u_useCategoryPalette: 0, u_useBiomePalette: 0, u_fillColor: [0.29, 0.2, 0.14, 1.0] },
    },
    {
      id: 'country-labels',
      source: 'country-labels',
      primitive: 'symbol',
      visible: true,
      opacity: 1.0,
      uniforms: { u_textColor: [0.16, 0.11, 0.07, 1.0], u_haloColor: [0.96, 0.92, 0.82, 0.94] },
    },
    {
      id: 'city-labels',
      source: 'city-labels',
      primitive: 'symbol',
      visible: true,
      opacity: 1.0,
      uniforms: { u_textColor: [0.16, 0.11, 0.07, 1.0], u_haloColor: [0.96, 0.92, 0.82, 0.94] },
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
