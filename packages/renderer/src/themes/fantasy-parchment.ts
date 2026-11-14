import type { MapStyleSpec } from '../style-spec.js';

const PARCHMENT_TERRAIN_FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_terrainTex;
uniform vec2 u_sunDir;
in vec2 v_texUv;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float ridgeMicro(vec2 p) {
  float n = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 3; i++) {
    float v = 1.0 - abs(valueNoise(p) * 2.0 - 1.0);
    n += v * v * amp;
    p = p * 2.13 + vec2(17.1, -11.4);
    amp *= 0.5;
  }
  return n;
}

void main() {
  vec2 texDim = vec2(textureSize(u_terrainTex, 0));
  float stepUv = 1.0 / max(texDim.x, 2.0);
  float h = max(0.0, texture(u_terrainTex, v_texUv).r);
  float hL = max(0.0, texture(u_terrainTex, v_texUv - vec2(stepUv, 0.0)).r);
  float hR = max(0.0, texture(u_terrainTex, v_texUv + vec2(stepUv, 0.0)).r);
  float hD = max(0.0, texture(u_terrainTex, v_texUv - vec2(0.0, stepUv)).r);
  float hU = max(0.0, texture(u_terrainTex, v_texUv + vec2(0.0, stepUv)).r);

  float tileZ = u_tileCoord.x;
  float zoomScale = exp2(max(0.0, tileZ - 4.5));
  vec2 tileUv = (v_texUv * texDim - 1.0) / max(texDim - 2.0, vec2(1.0));
  vec2 worldUv = (u_tileCoord.yz + tileUv) / exp2(tileZ);

  // Leave lowland plains (< 350m) bright warm vellum (#f1e5c6); sculpt sepia ridges only on uplands & mountains!
  float hillMask = smoothstep(350.0, 1150.0, h);
  float microGain = smoothstep(5.0, 10.5, u_zoom) * hillMask * 0.34;
  float eps = 0.00018;
  float mX = (ridgeMicro((worldUv - vec2(eps, 0.0)) * 920.0) - ridgeMicro((worldUv + vec2(eps, 0.0)) * 920.0)) * microGain;
  float mY = (ridgeMicro((worldUv - vec2(0.0, eps)) * 920.0) - ridgeMicro((worldUv + vec2(0.0, eps)) * 920.0)) * microGain;

  vec3 normal = normalize(vec3((hL - hR) * 0.0032 * zoomScale + mX, (hD - hU) * 0.0032 * zoomScale + mY, 1.0));
  float lightDot = dot(normal, normalize(vec3(u_sunDir, 0.65)));
  float slope = 1.0 - normal.z;

  vec3 sunlitVellum = vec3(0.976, 0.937, 0.835);
  vec3 warmSepiaShadow = vec3(0.545, 0.424, 0.286);
  vec3 ridgeInk = vec3(0.322, 0.235, 0.153);

  float litT = clamp(lightDot * 0.85 + 0.5, 0.0, 1.0);
  vec3 hillCol = mix(warmSepiaShadow, sunlitVellum, litT);
  hillCol = mix(hillCol, ridgeInk, clamp(slope * 1.9, 0.0, 0.42));

  float alpha = hillMask * clamp(0.28 + slope * 1.65 + (1.0 - litT) * 0.45, 0.0, 0.88) * u_layerOpacity;
  outColor = vec4(hillCol, alpha);
  outAux = vec4(clamp((h + 4000.0) / 9000.0, 0.0, 1.0), 1.0, slope, 1.0);
}
`;

const PARCHMENT_GRAIN_POSTPROCESS_FRAG = `#version 300 es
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

float sampleLandRing(vec2 uv, vec2 px, float radiusPx) {
  float hit = 0.0;
  for (int i = 0; i < 12; i++) {
    float ang = float(i) * 0.5235987756;
    vec2 dir = vec2(cos(ang), sin(ang));
    hit = max(hit, texture(u_sceneAuxTex, uv + dir * px * radiusPx).g);
  }
  return hit;
}

void main() {
  vec4 scene = texture(u_sceneColorTex, v_uv);
  vec4 aux = texture(u_sceneAuxTex, v_uv);
  vec3 col = scene.rgb;

  // Delicate engraved sepia shoreline ripple rings in ocean pixels
  if (aux.g < 0.5) {
    float bgMatch = 1.0 - smoothstep(0.05, 0.18, length(col - u_oceanBaseColor));
    if (bgMatch > 0.01) {
      float dpr = max(u_pixelRatio, 1.0);
      vec2 px = 1.0 / max(u_viewportSize, vec2(1.0));
      float r1 = sampleLandRing(v_uv, px, 2.5 * dpr);
      float r2 = sampleLandRing(v_uv, px, 5.5 * dpr);
      float r3 = sampleLandRing(v_uv, px, 10.5 * dpr);
      float r4 = sampleLandRing(v_uv, px, 16.5 * dpr);

      // Subtle light coastal wash + fine concentric sepia wave lines
      vec3 shallows = vec3(0.882, 0.835, 0.714);
      vec3 waveInk = vec3(0.565, 0.478, 0.357);
      col = mix(col, shallows, r3 * 0.42 * bgMatch);
      float rippleLine = clamp((r1 - r2) * 0.55 + (r2 - r3) * 0.38 + (r3 - r4) * 0.25, 0.0, 1.0);
      col = mix(col, waveInk, rippleLine * 0.42 * bgMatch);
    }
  }

  float grain = (hash12(v_uv * u_viewportSize) - 0.5) * u_grainStrength;
  vec2 centered = v_uv - 0.5;
  float vig = 1.0 - dot(centered, centered) * u_vignetteStrength;
  col = clamp((col + grain) * vig, 0.0, 1.0);
  fragColor = vec4(col, 1.0);
}
`;

export const FANTASY_PARCHMENT_STYLE: MapStyleSpec = {
  id: 'fantasy-parchment',
  name: 'FMG Ancient Parchment',
  backgroundColor: [0.835, 0.78, 0.639, 1.0],
  globals: { u_sunDir: [-0.65, -0.55] },
  layers: [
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
        u_fillColor: [0.945, 0.898, 0.776, 1.0],
      },
    },
    {
      id: 'terrain',
      source: 'terrain',
      primitive: 'terrain-field',
      stencilMode: 'test-mask',
      visible: true,
      opacity: 0.82,
      fragmentShader: PARCHMENT_TERRAIN_FRAG,
    },
    {
      id: 'biomes',
      source: 'biomes',
      primitive: 'polygon',
      stencilMode: 'test-mask',
      visible: false,
      opacity: 0.45,
      uniforms: { u_useBiomePalette: 1, u_useCategoryPalette: 0, u_fillColor: [1, 1, 1, 1] },
    },
    {
      id: 'polities',
      source: 'polities',
      primitive: 'polygon',
      stencilMode: 'test-mask',
      visible: true,
      opacity: 0.28,
      uniforms: { u_useCategoryPalette: 1, u_useBiomePalette: 0, u_fillColor: [1, 1, 1, 1] },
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
      opacity: 0.82,
      uniforms: {
        u_lineWidthPx: 1.85,
        u_taperByScalarA: 0,
        u_routeMode: 0,
        u_strokeColor: [0.5, 0.2, 0.17, 0.88],
        u_dashPeriod: 24,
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
      id: 'settlements',
      source: 'settlements',
      primitive: 'polygon',
      minZoom: 7,
      visible: true,
      opacity: 0.88,
      uniforms: { u_useCategoryPalette: 0, u_useBiomePalette: 0, u_fillColor: [0.29, 0.2, 0.14, 1.0] },
    },
    {
      id: 'labels',
      source: 'labels',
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
        u_vignetteStrength: 0.28,
        u_oceanBaseColor: [0.835, 0.78, 0.639],
      },
      fragmentShader: PARCHMENT_GRAIN_POSTPROCESS_FRAG,
    },
  ],
};
