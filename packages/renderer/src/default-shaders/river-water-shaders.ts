import type { StyleLayerSpec } from '../style-spec.js';

export const RIVER_WATER_VERTEX_GLSL = `#version 300 es
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec4 a_meta;
out float v_mouthBlend;
flat out float v_mouthTarget;
flat out float v_cat;
out vec2 v_worldWaterPos;
void main() {
  v_cat = a_meta.y;
  v_mouthBlend = a_meta.z;
  v_mouthTarget = a_meta.w;
  // Continuous z10-referenced world-Mercator coordinates wrapped modulo P = 2^max(0, tileZ - 10)
  // so procedural ripples stay 100% phase-continuous across ALL tile seams and z13.9 -> z14.0!
  float wrapP = exp2(max(0.0, u_tileCoord.x - 10.0));
  float invScale = exp2(10.0 - u_tileCoord.x);
  v_worldWaterPos = (mod(u_tileCoord.yz, wrapP) + a_pos / 4096.0) * invScale * 4096.0;
  gl_Position = u_tileMatrix * vec4(a_pos, 0.0, 1.0);
}
`;

export const RIVER_WATER_FRAGMENT_GLSL = `#version 300 es
precision highp float;
uniform vec4 u_waterColor;
uniform vec4 u_oceanColor;
uniform vec4 u_lakeColor;
uniform vec4 u_saltLakeColor;
uniform vec4 u_shallowTint;
in float v_mouthBlend;
flat in float v_mouthTarget;
flat in float v_cat;
in vec2 v_worldWaterPos;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

float waterOctave(vec2 pRad, float harmA, float harmB, float phase) {
  float w1 = sin(pRad.x * harmA + sin(pRad.y * harmB + phase) * 1.35);
  float w2 = sin(pRad.y * (harmA + harmB) * 0.5 - pRad.x * harmB * 0.5 + phase * 1.7);
  return w1 * 0.58 + w2 * 0.42;
}

void main() {
  float mb = smoothstep(0.0, 1.0, clamp(v_mouthBlend, 0.0, 1.0));
  vec3 targetRgb = v_mouthTarget >= 1.5
    ? (u_saltLakeColor.a > 0.01 ? u_saltLakeColor.rgb : (u_lakeColor.a > 0.01 ? u_lakeColor.rgb : u_waterColor.rgb))
    : (v_mouthTarget >= 0.5
      ? (u_lakeColor.a > 0.01 ? u_lakeColor.rgb : u_waterColor.rgb)
      : (u_oceanColor.a > 0.01 ? u_oceanColor.rgb : u_waterColor.rgb));

  // Unified cohesive water color across main stems, braids, islands, and deltas (zero cyan stamp shift!).
  vec3 col = mix(u_waterColor.rgb, targetRgb, mb);

  // World-continuous, zoom-invariant MIP-filtered multi-octave water ripples (periodic on 4096 z10 units).
  float shimmerVis = smoothstep(9.0, 11.8, u_zoom) * (1.0 - mb * 0.85);
  if (shimmerVis > 0.01) {
    const float TWO_PI_OVER_4096 = 0.0015339807878856412;
    vec2 pRad = v_worldWaterPos * TWO_PI_OVER_4096;
    float fw = max(length(fwidth(v_worldWaterPos)), 1e-4);

    // Integer harmonics ensure exact periodicity across the wrap boundary with zero seam anywhere.
    float p1 = (4096.0 / 40.0) / fw;
    float p2 = (4096.0 / 128.0) / fw;
    float p3 = (4096.0 / 416.0) / fw;
    float p4 = (4096.0 / 1344.0) / fw;

    float k1 = smoothstep(3.5, 9.0, p1) * (1.0 - smoothstep(60.0, 145.0, p1));
    float k2 = smoothstep(3.5, 9.0, p2) * (1.0 - smoothstep(60.0, 145.0, p2));
    float k3 = smoothstep(3.5, 9.0, p3) * (1.0 - smoothstep(60.0, 145.0, p3));
    float k4 = smoothstep(3.5, 9.0, p4);

    float wSum = k1 + k2 + k3 + k4;
    if (wSum > 0.001) {
      float wave = 0.0;
      if (k1 > 0.001) wave += k1 * waterOctave(pRad, 40.0, 32.0, 0.4);
      if (k2 > 0.001) wave += k2 * waterOctave(pRad, 128.0, 96.0, 1.3);
      if (k3 > 0.001) wave += k3 * waterOctave(pRad, 416.0, 320.0, 2.5);
      if (k4 > 0.001) wave += k4 * waterOctave(pRad, 1344.0, 1024.0, 3.7);
      col *= 1.0 + (wave / max(wSum, 1.0)) * 0.045 * shimmerVis;
    }
  }

  outColor = vec4(col, 1.0);
  // Semantic MRT: river water is NEITHER ocean (r=0) NOR dry land (g=0) anywhere!
  // Eliminates 100% of milky-cyan river-mouth glow and lets coastal shelf curve smoothly around headlands.
  outAux = vec4(0.0, 0.0, 0.0, 1.0);
}
`;

export const RIVER_BAR_FRAGMENT_GLSL = `#version 300 es
precision highp float;
uniform vec4 u_fillColor;
in float v_mouthBlend;
flat in float v_mouthTarget;
flat in float v_cat;
in vec2 v_worldWaterPos;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;
void main() {
  vec3 col = u_fillColor.rgb;
  float detail = smoothstep(8.5, 11.5, u_zoom);
  if (detail > 0.01) {
    const float TWO_PI_OVER_4096 = 0.0015339807878856412;
    vec2 pRad = v_worldWaterPos * TWO_PI_OVER_4096;
    float fw = max(length(fwidth(v_worldWaterPos)), 1e-4);
    float pMid = (4096.0 / 320.0) / fw;
    float pFine = (4096.0 / 1024.0) / fw;
    float wMid = smoothstep(3.0, 8.0, pMid) * (1.0 - smoothstep(50.0, 120.0, pMid));
    float wFine = smoothstep(3.0, 8.0, pFine);
    float gMid = sin(pRad.x * 320.0 + pRad.y * 256.0) * cos(pRad.y * 384.0 - pRad.x * 192.0);
    float gFine = sin(pRad.x * 1024.0 - pRad.y * 768.0) * cos(pRad.y * 1152.0 + pRad.x * 640.0);
    float wSum = max(wMid + wFine, 1.0);
    float grain = (gMid * wMid + gFine * wFine) / wSum;
    col *= 1.0 + grain * 0.038 * detail;
  }
  outColor = vec4(col, u_fillColor.a * u_layerOpacity);
  outAux = vec4(0.0);
}
`;

export interface RiverThemePalette {
  riverColor: [number, number, number, number];
  oceanColor: [number, number, number, number];
  lakeColor: [number, number, number, number];
  saltLakeColor: [number, number, number, number];
  shallowTint: [number, number, number, number];
  gravelBarColor: [number, number, number, number];
  waterfallShadowColor: [number, number, number, number];
  waterfallFoamColor: [number, number, number, number];
  riverOpacity?: number;
}

/**
 * Builds the coordinated hydrography layers (`rivers`, `river-water`, `river-bars`) for a map theme,
 * placed directly after `lakes` and before `city-water` so stone quays/piers render over riverbanks.
 */
export function createRiverHydrologyLayers(palette: RiverThemePalette): StyleLayerSpec[] {
  return [
    {
      id: 'rivers',
      source: 'rivers',
      primitive: 'line',
      stencilMode: 'write-water-mask',
      visible: true,
      opacity: palette.riverOpacity ?? 0.94,
      uniforms: {
        u_lineWidthPx: 1.15,
        u_taperByScalarA: 1,
        u_routeMode: 0,
        u_strokeColor: palette.riverColor,
        u_oceanColor: palette.oceanColor,
        u_lakeColor: palette.lakeColor,
        u_saltLakeColor: palette.saltLakeColor,
        u_dashPeriod: 0,
      },
    },
    {
      id: 'river-water',
      source: 'river-water',
      primitive: 'polygon',
      stencilMode: 'write-water-mask',
      visible: true,
      opacity: 1.0,
      vertexShader: RIVER_WATER_VERTEX_GLSL,
      fragmentShader: RIVER_WATER_FRAGMENT_GLSL,
      uniforms: {
        u_waterColor: palette.riverColor,
        u_oceanColor: palette.oceanColor,
        u_lakeColor: palette.lakeColor,
        u_saltLakeColor: palette.saltLakeColor,
        u_shallowTint: palette.shallowTint,
      },
    },
    {
      id: 'river-bars',
      source: 'river-bars',
      primitive: 'polygon',
      stencilMode: 'test-mask',
      visible: true,
      minZoom: 6.2,
      opacity: 0.94,
      vertexShader: RIVER_WATER_VERTEX_GLSL,
      fragmentShader: RIVER_BAR_FRAGMENT_GLSL,
      uniforms: {
        u_fillColor: palette.gravelBarColor,
      },
    },
  ];
}

/** Builds the in-water waterfall whitewater cascade layer (clipped strictly to river water via stencil 0x03). */
export function createWaterfallBarLayer(palette: RiverThemePalette): StyleLayerSpec {
  return {
    id: 'waterfalls',
    source: 'waterfalls',
    primitive: 'line',
    stencilMode: 'test-water-mask',
    visible: true,
    minZoom: 5.0,
    opacity: 0.96,
    uniforms: {
      u_lineWidthPx: 1.4,
      u_taperByScalarA: 1,
      u_routeMode: 6,
      u_strokeColor: palette.waterfallShadowColor,
      u_accentColor: palette.waterfallFoamColor,
      u_dashPeriod: 0,
    },
  };
}

/** Builds the SDF hydrography waterfall label layer. */
export function createWaterfallLabelLayer(
  textColor: [number, number, number, number],
  haloColor: [number, number, number, number],
): StyleLayerSpec {
  return {
    id: 'waterfall-labels',
    source: 'waterfall-labels',
    primitive: 'symbol',
    visible: true,
    minZoom: 5.5,
    opacity: 1.0,
    uniforms: {
      u_textColor: textColor,
      u_haloColor: haloColor,
    },
  };
}
