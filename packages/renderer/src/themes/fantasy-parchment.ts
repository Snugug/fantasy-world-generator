import type { MapStyleSpec } from '../style-spec.js';

const PARCHMENT_TERRAIN_FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_terrainTex;
uniform vec2 u_sunDir;
in vec2 v_texUv;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

void main() {
  float stepUv = 1.0 / 66.0;
  vec4 d = texture(u_terrainTex, v_texUv);
  float h = d.r;
  float hL = texture(u_terrainTex, v_texUv - vec2(stepUv, 0.0)).r;
  float hR = texture(u_terrainTex, v_texUv + vec2(stepUv, 0.0)).r;
  float hD = texture(u_terrainTex, v_texUv - vec2(0.0, stepUv)).r;
  float hU = texture(u_terrainTex, v_texUv + vec2(0.0, stepUv)).r;

  vec3 normal = normalize(vec3((hL - hR) * 0.0048, (hD - hU) * 0.0048, 1.0));
  float shade = clamp(dot(normal, normalize(vec3(u_sunDir, 0.68))) * 0.72 + 0.42, 0.35, 1.18);
  float slope = 1.0 - normal.z;

  vec3 col;
  if (h < 0.0) {
    vec3 shallow = vec3(0.76, 0.80, 0.75);
    vec3 deep = vec3(0.58, 0.65, 0.64);
    col = mix(shallow, deep, clamp(-h / 2800.0, 0.0, 1.0));
    // Concentric coastal wave hatching near shoreline (-260m..0m)
    if (h > -260.0) {
      float wave = sin(h * 0.14);
      if (wave > 0.72) col *= 0.86;
    }
  } else {
    vec3 lowParchment = vec3(0.90, 0.84, 0.70);
    vec3 highSepia = vec3(0.68, 0.57, 0.43);
    col = mix(lowParchment, highSepia, clamp(h / 2600.0, 0.0, 1.0)) * shade;
    // Inked cliff hachure accent on steep mountain slopes
    col = mix(col, vec3(0.26, 0.20, 0.14), clamp(slope * 2.4, 0.0, 0.45));
  }

  outColor = vec4(col, u_layerOpacity);
  outAux = vec4(clamp((h + 4000.0) / 9000.0, 0.0, 1.0), h >= 0.0 ? 1.0 : 0.0, slope, 1.0);
}
`;

const PARCHMENT_GRAIN_POSTPROCESS_FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_sceneColorTex;
uniform sampler2D u_sceneAuxTex;
uniform float u_grainStrength;
uniform float u_vignetteStrength;
in vec2 v_uv;
out vec4 fragColor;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec4 scene = texture(u_sceneColorTex, v_uv);
  vec4 aux = texture(u_sceneAuxTex, v_uv);
  float grain = (hash12(v_uv * u_viewportSize) - 0.5) * u_grainStrength;
  vec2 centered = v_uv - 0.5;
  float vig = 1.0 - dot(centered, centered) * u_vignetteStrength;
  // Subtle shoreline ink darkening from landMask edge
  vec2 px = 1.0 / u_viewportSize;
  float maskDiff = abs(aux.g - texture(u_sceneAuxTex, v_uv + vec2(px.x, px.y)).g);
  vec3 col = (scene.rgb + grain) * vig;
  col = mix(col, vec3(0.22, 0.16, 0.11), maskDiff * 0.45);
  fragColor = vec4(col, 1.0);
}
`;

export const FANTASY_PARCHMENT_STYLE: MapStyleSpec = {
  id: 'fantasy-parchment',
  name: 'Fantasy Parchment',
  backgroundColor: [0.68, 0.72, 0.69, 1.0],
  globals: { u_sunDir: [-0.65, -0.55] },
  layers: [
    {
      id: 'terrain',
      source: 'terrain',
      primitive: 'terrain-field',
      visible: true,
      opacity: 1.0,
      fragmentShader: PARCHMENT_TERRAIN_FRAG,
    },
    {
      id: 'biomes',
      source: 'biomes',
      primitive: 'polygon',
      visible: false,
      opacity: 0.35,
      uniforms: { u_useCategoryPalette: 1, u_fillColor: [0.5, 0.7, 0.4, 1.0] },
    },
    {
      id: 'polities',
      source: 'polities',
      primitive: 'polygon',
      visible: true,
      opacity: 0.26,
      uniforms: { u_useCategoryPalette: 1, u_fillColor: [0.8, 0.5, 0.4, 1.0] },
    },
    {
      id: 'lakes',
      source: 'lakes',
      primitive: 'polygon',
      visible: true,
      opacity: 0.92,
      uniforms: { u_useCategoryPalette: 0, u_fillColor: [0.64, 0.72, 0.70, 1.0] },
    },
    {
      id: 'coastlines',
      source: 'coastlines',
      primitive: 'line',
      visible: true,
      opacity: 0.9,
      uniforms: { u_lineWidthPx: 1.8, u_taperByScalarA: 0, u_strokeColor: [0.25, 0.19, 0.13, 1.0], u_dashPeriod: 0 },
    },
    {
      id: 'rivers',
      source: 'rivers',
      primitive: 'line',
      visible: true,
      opacity: 0.9,
      uniforms: { u_lineWidthPx: 1.5, u_taperByScalarA: 1, u_strokeColor: [0.27, 0.43, 0.52, 1.0], u_dashPeriod: 0 },
    },
    {
      id: 'borders',
      source: 'borders',
      primitive: 'line',
      visible: true,
      opacity: 0.82,
      uniforms: { u_lineWidthPx: 2.1, u_taperByScalarA: 0, u_strokeColor: [0.48, 0.18, 0.16, 1.0], u_dashPeriod: 36 },
    },
    {
      id: 'routes',
      source: 'routes',
      primitive: 'line',
      visible: true,
      opacity: 0.85,
      uniforms: { u_lineWidthPx: 1.4, u_taperByScalarA: 0, u_strokeColor: [0.38, 0.24, 0.14, 1.0], u_dashPeriod: 22 },
    },
    {
      id: 'settlements',
      source: 'settlements',
      primitive: 'polygon',
      minZoom: 5,
      visible: true,
      opacity: 0.88,
      uniforms: { u_useCategoryPalette: 0, u_fillColor: [0.34, 0.22, 0.16, 1.0] },
    },
    {
      id: 'labels',
      source: 'labels',
      primitive: 'symbol',
      visible: true,
      opacity: 1.0,
      uniforms: { u_textColor: [0.16, 0.11, 0.07, 1.0], u_haloColor: [0.94, 0.89, 0.78, 0.92] },
    },
  ],
  postProcess: [
    {
      id: 'parchment-grain-and-vignette',
      enabled: true,
      uniforms: { u_grainStrength: 0.035, u_vignetteStrength: 0.42 },
      fragmentShader: PARCHMENT_GRAIN_POSTPROCESS_FRAG,
    },
  ],
};
