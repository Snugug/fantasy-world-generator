import type { MapStyleSpec } from '../style-spec.js';

const HYPSOMETRIC_OCEAN_FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_terrainTex;
in vec2 v_texUv;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

void main() {
  float h = min(0.0, texture(u_terrainTex, v_texUv).r);
  // Subtle near-shore continental shelf brightening (< 450m depth) fading smoothly into backgroundColor
  float nearShore = 1.0 - smoothstep(0.0, 480.0, -h);
  vec3 abyss = vec3(0.22, 0.39, 0.62);
  vec3 shelf = vec3(0.34, 0.56, 0.78);
  vec3 col = mix(abyss, shelf, nearShore * 0.65);

  outColor = vec4(col, u_layerOpacity);
  outAux = vec4(0.0, 0.0, 0.0, 0.0);
}
`;

const HYPSOMETRIC_LAND_FRAG = `#version 300 es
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
    p = p * 2.15 + vec2(9.3, -14.1);
    amp *= 0.5;
  }
  return n;
}

vec3 hypsometricRamp(float h) {
  vec3 c0 = vec3(0.420, 0.749, 0.451); // emerald coastal lowlands (0m)
  vec3 c1 = vec3(0.678, 0.835, 0.494); // lush plains (220m)
  vec3 c2 = vec3(0.898, 0.859, 0.569); // warm olive/straw plains (650m)
  vec3 c3 = vec3(0.835, 0.675, 0.431); // warm ochre uplands (1350m)
  vec3 c4 = vec3(0.643, 0.447, 0.310); // sienna mountain ridges (2350m)
  vec3 c5 = vec3(0.955, 0.960, 0.972); // snow-white alpine summits (> 3000m)

  if (h < 220.0) return mix(c0, c1, clamp(h / 220.0, 0.0, 1.0));
  if (h < 650.0) return mix(c1, c2, (h - 220.0) / 430.0);
  if (h < 1350.0) return mix(c2, c3, (h - 650.0) / 700.0);
  if (h < 2350.0) return mix(c3, c4, (h - 1350.0) / 1000.0);
  return mix(c4, c5, clamp((h - 2350.0) / 750.0, 0.0, 1.0));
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

  float microGain = smoothstep(5.0, 10.5, u_zoom) * smoothstep(120.0, 1000.0, h) * 0.30;
  float eps = 0.00018;
  float mX = (ridgeMicro((worldUv - vec2(eps, 0.0)) * 900.0) - ridgeMicro((worldUv + vec2(eps, 0.0)) * 900.0)) * microGain;
  float mY = (ridgeMicro((worldUv - vec2(0.0, eps)) * 900.0) - ridgeMicro((worldUv + vec2(0.0, eps)) * 900.0)) * microGain;

  vec3 normal = normalize(vec3((hL - hR) * 0.0030 * zoomScale + mX, (hD - hU) * 0.0030 * zoomScale + mY, 1.0));
  float lightDot = dot(normal, normalize(vec3(u_sunDir, 0.72)));
  float shade = mix(1.0, clamp(lightDot * 0.56 + 0.58, 0.52, 1.18), smoothstep(40.0, 450.0, h));
  float slope = 1.0 - normal.z;

  vec3 col = hypsometricRamp(h) * shade;
  outColor = vec4(col, u_layerOpacity);
  outAux = vec4(clamp((h + 4000.0) / 9000.0, 0.0, 1.0), 1.0, slope, 1.0);
}
`;

const HYPSOMETRIC_COASTAL_POST_FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_sceneColorTex;
uniform sampler2D u_sceneAuxTex;
in vec2 v_uv;
out vec4 fragColor;

float sampleLandRing(vec2 uv, vec2 px, float radiusPx) {
  float hit = 0.0;
  for (int i = 0; i < 12; i++) {
    float ang = float(i) * 0.5235987756;
    hit = max(hit, texture(u_sceneAuxTex, uv + vec2(cos(ang), sin(ang)) * px * radiusPx).g);
  }
  return hit;
}

void main() {
  vec4 scene = texture(u_sceneColorTex, v_uv);
  vec4 aux = texture(u_sceneAuxTex, v_uv);
  vec3 col = scene.rgb;

  if (aux.g < 0.5) {
    // Concentric FMG bathymetric coastal shelf bands hugging actual vector coastlines & islands
    float dpr = max(u_pixelRatio, 1.0);
    vec2 px = 1.0 / max(u_viewportSize, vec2(1.0));
    float r1 = sampleLandRing(v_uv, px, 3.5 * dpr);
    float r2 = sampleLandRing(v_uv, px, 9.0 * dpr);
    float r3 = sampleLandRing(v_uv, px, 17.0 * dpr);
    float r4 = sampleLandRing(v_uv, px, 27.0 * dpr);
    float waterMask = smoothstep(0.15, 0.45, col.b - col.r * 0.5);
    float shelfFactor = (r1 * 0.30 + r2 * 0.22 + r3 * 0.14 + r4 * 0.08) * waterMask;
    col = mix(col, vec3(0.60, 0.82, 0.95), clamp(shelfFactor, 0.0, 0.72));
  }

  fragColor = vec4(col, 1.0);
}
`;

export const FMG_HEIGHTMAP_STYLE: MapStyleSpec = {
  id: 'fmg-heightmap',
  name: 'FMG Hypsometric Relief',
  backgroundColor: [0.22, 0.39, 0.62, 1.0],
  globals: { u_sunDir: [-0.62, -0.58] },
  layers: [
    {
      id: 'ocean',
      source: 'terrain',
      primitive: 'terrain-field',
      stencilMode: 'none',
      visible: true,
      opacity: 1.0,
      fragmentShader: HYPSOMETRIC_OCEAN_FRAG,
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
        u_fillColor: [0.42, 0.75, 0.45, 1.0],
      },
    },
    {
      id: 'terrain',
      source: 'terrain',
      primitive: 'terrain-field',
      stencilMode: 'test-mask',
      visible: true,
      opacity: 1.0,
      fragmentShader: HYPSOMETRIC_LAND_FRAG,
    },
    {
      id: 'biomes',
      source: 'biomes',
      primitive: 'polygon',
      stencilMode: 'test-mask',
      visible: false,
      opacity: 0.6,
      uniforms: { u_useBiomePalette: 1, u_useCategoryPalette: 0, u_fillColor: [1, 1, 1, 1] },
    },
    {
      id: 'polities',
      source: 'polities',
      primitive: 'polygon',
      stencilMode: 'test-mask',
      visible: false,
      opacity: 0.32,
      uniforms: { u_useCategoryPalette: 1, u_useBiomePalette: 0, u_fillColor: [1, 1, 1, 1] },
    },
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
        u_fillColor: [0.36, 0.58, 0.8, 1.0],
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
    {
      id: 'borders',
      source: 'borders',
      primitive: 'line',
      stencilMode: 'test-mask',
      visible: false,
      opacity: 0.78,
      uniforms: {
        u_lineWidthPx: 1.7,
        u_taperByScalarA: 0,
        u_routeMode: 0,
        u_strokeColor: [0.42, 0.18, 0.2, 0.85],
        u_dashPeriod: 20,
      },
    },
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
      id: 'settlements',
      source: 'settlements',
      primitive: 'polygon',
      minZoom: 7,
      visible: true,
      opacity: 0.85,
      uniforms: { u_useCategoryPalette: 0, u_useBiomePalette: 0, u_fillColor: [0.25, 0.23, 0.22, 1.0] },
    },
    {
      id: 'labels',
      source: 'labels',
      primitive: 'symbol',
      visible: true,
      opacity: 1.0,
      uniforms: { u_textColor: [0.11, 0.13, 0.18, 1.0], u_haloColor: [0.98, 0.98, 0.96, 0.94] },
    },
  ],
  postProcess: [
    {
      id: 'hypsometric-coastal-glow',
      enabled: true,
      fragmentShader: HYPSOMETRIC_COASTAL_POST_FRAG,
    },
  ],
};
