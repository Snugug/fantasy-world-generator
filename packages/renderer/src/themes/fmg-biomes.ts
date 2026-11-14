import type { MapStyleSpec } from '../style-spec.js';

export const FMG_COASTAL_SHELF_FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_sceneColorTex;
uniform sampler2D u_sceneAuxTex;
uniform vec3 u_oceanBgColor;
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

  // Azgaar FMG concentric shallow-water coastal shelf bands around islands, bays, and continents
  if (aux.g < 0.5) {
    float bgMatch = 1.0 - smoothstep(0.04, 0.16, length(col - u_oceanBgColor));
    if (bgMatch > 0.01) {
      float dpr = max(u_pixelRatio, 1.0);
      vec2 px = 1.0 / max(u_viewportSize, vec2(1.0));
      float r2 = sampleLandRing(v_uv, px, 2.0 * dpr);
      float r6 = sampleLandRing(v_uv, px, 6.0 * dpr);
      float r13 = sampleLandRing(v_uv, px, 13.0 * dpr);
      float r22 = sampleLandRing(v_uv, px, 22.0 * dpr);

      vec3 ringOuter = vec3(0.369, 0.510, 0.706); // #5e82b4
      vec3 ringMid = vec3(0.416, 0.557, 0.753);   // #6a8ec0
      vec3 ringInner = vec3(0.510, 0.647, 0.831); // #82a5d4
      vec3 shoreFoam = vec3(0.600, 0.729, 0.886);

      vec3 shelfCol = col;
      shelfCol = mix(shelfCol, ringOuter, r22 * 0.85);
      shelfCol = mix(shelfCol, ringMid, r13 * 0.88);
      shelfCol = mix(shelfCol, ringInner, r6 * 0.90);
      shelfCol = mix(shelfCol, shoreFoam, r2 * 0.55);

      col = mix(col, shelfCol, bgMatch);
    }
  }

  fragColor = vec4(col, 1.0);
}
`;

export const ATLAS_SUBTLE_RELIEF_FRAG = `#version 300 es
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
    p = p * 2.17 + vec2(11.4, -7.8);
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

  // Delicate hillshade & alpine crest tint ONLY on hills/mountains (h > 320m), keeping lowland plains crisp!
  float hillMask = smoothstep(320.0, 1050.0, h);
  float microGain = smoothstep(5.0, 10.5, u_zoom) * hillMask * 0.30;
  float eps = 0.00018;
  float mX = (ridgeMicro((worldUv - vec2(eps, 0.0)) * 900.0) - ridgeMicro((worldUv + vec2(eps, 0.0)) * 900.0)) * microGain;
  float mY = (ridgeMicro((worldUv - vec2(0.0, eps)) * 900.0) - ridgeMicro((worldUv + vec2(0.0, eps)) * 900.0)) * microGain;

  vec3 normal = normalize(vec3((hL - hR) * 0.0030 * zoomScale + mX, (hD - hU) * 0.0030 * zoomScale + mY, 1.0));
  float lightDot = dot(normal, normalize(vec3(u_sunDir, 0.68)));
  float slope = 1.0 - normal.z;

  float litT = clamp(lightDot * 0.85 + 0.5, 0.0, 1.0);
  vec3 shadowSlate = vec3(0.45, 0.44, 0.43);
  vec3 alpineCrest = vec3(0.99, 0.99, 0.98);
  vec3 reliefCol = mix(shadowSlate, alpineCrest, litT);

  float alpha = hillMask * clamp(0.24 + slope * 1.5 + abs(litT - 0.5) * 0.45, 0.0, 0.85) * u_layerOpacity;
  outColor = vec4(reliefCol, alpha);
  outAux = vec4(clamp((h + 4000.0) / 9000.0, 0.0, 1.0), 1.0, slope, 1.0);
}
`;

export const FMG_BIOMES_STYLE: MapStyleSpec = {
  id: 'fmg-biomes',
  name: 'FMG Biomes & Climate',
  backgroundColor: [0.33, 0.47, 0.66, 1.0],
  globals: { u_sunDir: [-0.62, -0.58] },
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
        u_fillColor: [0.94, 0.93, 0.89, 1.0],
      },
    },
    {
      id: 'biomes',
      source: 'biomes',
      primitive: 'polygon',
      stencilMode: 'test-mask',
      visible: true,
      opacity: 0.78,
      uniforms: { u_useBiomePalette: 1, u_useCategoryPalette: 0, u_fillColor: [1, 1, 1, 1] },
    },
    {
      id: 'terrain',
      source: 'terrain',
      primitive: 'terrain-field',
      stencilMode: 'test-mask',
      visible: true,
      opacity: 0.52,
      fragmentShader: ATLAS_SUBTLE_RELIEF_FRAG,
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
        u_fillColor: [0.36, 0.53, 0.74, 1.0],
      },
    },
    {
      id: 'rivers',
      source: 'rivers',
      primitive: 'line',
      stencilMode: 'test-mask',
      visible: true,
      opacity: 0.92,
      uniforms: {
        u_lineWidthPx: 1.15,
        u_taperByScalarA: 1,
        u_routeMode: 0,
        u_strokeColor: [0.2, 0.42, 0.66, 1.0],
        u_dashPeriod: 0,
      },
    },
    {
      id: 'borders',
      source: 'borders',
      primitive: 'line',
      stencilMode: 'test-mask',
      visible: false,
      opacity: 0.82,
      uniforms: {
        u_lineWidthPx: 1.8,
        u_taperByScalarA: 0,
        u_routeMode: 0,
        u_strokeColor: [0.42, 0.18, 0.2, 0.88],
        u_dashPeriod: 20,
      },
    },
    {
      id: 'routes',
      source: 'routes',
      primitive: 'line',
      visible: true,
      opacity: 0.78,
      uniforms: {
        u_lineWidthPx: 1.0,
        u_taperByScalarA: 0,
        u_routeMode: 1,
        u_strokeColor: [0.58, 0.33, 0.15, 0.88],
        u_seaStrokeColor: [0.88, 0.94, 1.0, 0.62],
        u_dashPeriod: 0,
      },
    },
    {
      id: 'coastlines',
      source: 'coastlines',
      primitive: 'line',
      visible: true,
      opacity: 0.95,
      uniforms: {
        u_lineWidthPx: 1.25,
        u_taperByScalarA: 0,
        u_routeMode: 0,
        u_strokeColor: [0.18, 0.27, 0.38, 1.0],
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
      uniforms: { u_useCategoryPalette: 0, u_useBiomePalette: 0, u_fillColor: [0.28, 0.25, 0.22, 1.0] },
    },
    {
      id: 'labels',
      source: 'labels',
      primitive: 'symbol',
      visible: true,
      opacity: 1.0,
      uniforms: { u_textColor: [0.13, 0.15, 0.2, 1.0], u_haloColor: [0.98, 0.97, 0.95, 0.94] },
    },
  ],
  postProcess: [
    {
      id: 'fmg-coastal-shelf',
      enabled: true,
      uniforms: { u_oceanBgColor: [0.33, 0.47, 0.66] },
      fragmentShader: FMG_COASTAL_SHELF_FRAG,
    },
  ],
};
