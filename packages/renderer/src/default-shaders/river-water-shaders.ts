import type { StyleLayerSpec } from '../style-spec.js';

export const RIVER_WATER_VERTEX_GLSL = `#version 300 es
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec4 a_meta;
out float v_mouthBlend;
flat out float v_mouthTarget;
flat out float v_cat;
out vec2 v_tilePos;
void main() {
  v_cat = a_meta.y;
  v_mouthBlend = a_meta.z;
  v_mouthTarget = a_meta.w;
  v_tilePos = a_pos;
  gl_Position = u_tileMatrix * vec4(a_pos, 0.0, 1.0);
}
`;

export const RIVER_WATER_FRAGMENT_GLSL = `#version 300 es
precision highp float;
uniform vec4 u_waterColor;
uniform vec4 u_oceanColor;
uniform vec4 u_lakeColor;
uniform vec4 u_shallowTint;
in float v_mouthBlend;
flat in float v_mouthTarget;
flat in float v_cat;
in vec2 v_tilePos;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;
void main() {
  float mb = smoothstep(0.0, 1.0, clamp(v_mouthBlend, 0.0, 1.0));
  vec3 targetRgb = v_mouthTarget >= 0.5
    ? (u_lakeColor.a > 0.01 ? u_lakeColor.rgb : u_waterColor.rgb)
    : (u_oceanColor.a > 0.01 ? u_oceanColor.rgb : u_waterColor.rgb);

  // Subtle sunlit shallow tint in braided/gravel-bar corridors (v_cat > 1.5), fading out into mouths
  vec3 baseRgb = u_waterColor.rgb;
  if (v_cat > 1.5 && u_shallowTint.a > 0.01) {
    baseRgb = mix(baseRgb, u_shallowTint.rgb, 0.22 * (1.0 - mb));
  }

  vec3 col = mix(baseRgb, targetRgb, mb);

  // Delicate high-zoom current shimmer that dissipates smoothly at ocean/lake mouths
  float shimmerVis = smoothstep(9.2, 12.2, u_zoom) * (1.0 - mb * 0.85);
  if (shimmerVis > 0.01) {
    float w1 = sin(v_tilePos.x * 0.055 + sin(v_tilePos.y * 0.042) * 1.4);
    float w2 = sin(v_tilePos.y * 0.078 - v_tilePos.x * 0.025);
    col *= 1.0 + (w1 * 0.55 + w2 * 0.45) * 0.028 * shimmerVis;
  }

  // Always opaque so river polygons cleanly cover centerline transitions with zero bleed.
  outColor = vec4(col, 1.0);

  // For ocean mouths (v_mouthTarget < 0.5), release aux.g ONLY across the open outer mouth exit
  // (mb 0.72..0.98) so narrow land-flanked estuaries never get over-brightened by 360-deg coastal
  // shelf sampling while the mouth exit blends seamlessly into nearshore coastal shallows.
  if (v_mouthTarget < 0.5 && mb > 0.68) {
    float landMask = 1.0 - smoothstep(0.72, 0.98, mb);
    outAux = vec4(0.0, landMask, 0.0, 1.0);
  } else {
    outAux = vec4(0.0);
  }
}
`;

export const RIVER_BAR_FRAGMENT_GLSL = `#version 300 es
precision highp float;
uniform vec4 u_fillColor;
in float v_mouthBlend;
flat in float v_mouthTarget;
flat in float v_cat;
in vec2 v_tilePos;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;
void main() {
  vec3 col = u_fillColor.rgb;
  float detail = smoothstep(8.5, 11.5, u_zoom);
  if (detail > 0.01) {
    float grain = sin(v_tilePos.x * 0.14 + v_tilePos.y * 0.11) * cos(v_tilePos.y * 0.17 - v_tilePos.x * 0.09);
    col *= 1.0 + grain * 0.035 * detail;
  }
  outColor = vec4(col, u_fillColor.a * u_layerOpacity);
  outAux = vec4(0.0);
}
`;

export interface RiverThemePalette {
  riverColor: [number, number, number, number];
  oceanColor: [number, number, number, number];
  lakeColor: [number, number, number, number];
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
      stencilMode: 'test-mask',
      visible: true,
      opacity: palette.riverOpacity ?? 0.94,
      uniforms: {
        u_lineWidthPx: 1.15,
        u_taperByScalarA: 1,
        u_routeMode: 0,
        u_strokeColor: palette.riverColor,
        u_oceanColor: palette.oceanColor,
        u_lakeColor: palette.lakeColor,
        u_dashPeriod: 0,
      },
    },
    {
      id: 'river-water',
      source: 'river-water',
      primitive: 'polygon',
      stencilMode: 'test-mask',
      visible: true,
      opacity: 1.0,
      vertexShader: RIVER_WATER_VERTEX_GLSL,
      fragmentShader: RIVER_WATER_FRAGMENT_GLSL,
      uniforms: {
        u_waterColor: palette.riverColor,
        u_oceanColor: palette.oceanColor,
        u_lakeColor: palette.lakeColor,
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

/** Builds the cartographic waterfall cascade bars layer (placed after `city-water`). */
export function createWaterfallBarLayer(palette: RiverThemePalette): StyleLayerSpec {
  return {
    id: 'waterfalls',
    source: 'waterfalls',
    primitive: 'line',
    stencilMode: 'test-mask',
    visible: true,
    minZoom: 4.5,
    opacity: 0.96,
    uniforms: {
      u_lineWidthPx: 2.0,
      u_taperByScalarA: 0,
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
