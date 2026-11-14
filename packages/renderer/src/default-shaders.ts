import type { PrimitiveKind } from './style-spec.js';

export const TERRAIN_VERTEX_GLSL = `#version 300 es
layout(location = 0) in vec2 a_unitQuad;
out vec2 v_texUv;
void main() {
  // Map [0..1] interior tile across 66x66 skirted texture (texels 1..65 out of 66)
  v_texUv = (a_unitQuad * 64.0 + 1.0) / 66.0;
  gl_Position = u_tileMatrix * vec4(a_unitQuad * 4096.0, 0.0, 1.0);
}
`;

export const TERRAIN_DEFAULT_FRAGMENT_GLSL = `#version 300 es
precision highp float;
uniform sampler2D u_terrainTex;
uniform vec3 u_landLowColor;
uniform vec3 u_landHighColor;
uniform vec3 u_oceanDeepColor;
uniform vec3 u_oceanShallowColor;
uniform vec2 u_sunDir;
in vec2 v_texUv;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

void main() {
  float stepUv = 1.0 / 66.0;
  vec4 c = texture(u_terrainTex, v_texUv);
  float h = c.r;
  float hL = texture(u_terrainTex, v_texUv - vec2(stepUv, 0.0)).r;
  float hR = texture(u_terrainTex, v_texUv + vec2(stepUv, 0.0)).r;
  float hD = texture(u_terrainTex, v_texUv - vec2(0.0, stepUv)).r;
  float hU = texture(u_terrainTex, v_texUv + vec2(0.0, stepUv)).r;

  vec3 normal = normalize(vec3((hL - hR) * 0.004, (hD - hU) * 0.004, 1.0));
  vec3 light = normalize(vec3(u_sunDir, 0.75));
  float shade = clamp(dot(normal, light) * 0.65 + 0.45, 0.35, 1.2);
  float slope = 1.0 - normal.z;

  vec3 col;
  if (h < 0.0) {
    float depthT = clamp(-h / 3200.0, 0.0, 1.0);
    col = mix(u_oceanShallowColor, u_oceanDeepColor, depthT);
  } else {
    float elevT = clamp(h / 2800.0, 0.0, 1.0);
    col = mix(u_landLowColor, u_landHighColor, elevT) * shade;
  }

  outColor = vec4(col, u_layerOpacity);
  outAux = vec4(clamp((h + 4000.0) / 9000.0, 0.0, 1.0), h >= 0.0 ? 1.0 : 0.0, slope, 1.0);
}
`;

export const POLYGON_VERTEX_GLSL = `#version 300 es
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec4 a_meta;
out vec4 v_meta;
void main() {
  v_meta = a_meta;
  gl_Position = u_tileMatrix * vec4(a_pos, 0.0, 1.0);
}
`;

export const POLYGON_DEFAULT_FRAGMENT_GLSL = `#version 300 es
precision highp float;
uniform vec4 u_fillColor;
uniform float u_useCategoryPalette;
in vec4 v_meta;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

vec3 categoryColor(float idx) {
  float h = fract(idx * 0.173 + 0.09);
  vec3 p = abs(fract(vec3(h) + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return mix(vec3(0.75), clamp(p - 1.0, 0.0, 1.0), 0.48);
}

void main() {
  vec3 rgb = u_useCategoryPalette > 0.5 ? categoryColor(v_meta.y) : u_fillColor.rgb;
  outColor = vec4(rgb, u_fillColor.a * u_layerOpacity);
  outAux = vec4(0.0, 0.0, 0.0, 0.0);
}
`;

export const LINE_VERTEX_GLSL = `#version 300 es
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_extrude;
layout(location = 2) in vec2 a_uv;
layout(location = 3) in vec4 a_meta;
uniform float u_lineWidthPx;
uniform float u_taperByScalarA;
out vec2 v_uv;
out vec4 v_meta;
void main() {
  v_uv = a_uv;
  v_meta = a_meta;
  float widthPx = u_lineWidthPx * (u_taperByScalarA > 0.5 ? clamp(sqrt(a_meta.z) * 0.28, 0.65, 3.2) : 1.0);
  // Convert pixel half-width to 0..4096 tile units (512 px per tile at integer zoom)
  float tilePerPx = 4096.0 / (512.0 * pow(2.0, fract(u_zoom)));
  vec2 offsetPos = a_pos + a_extrude * (widthPx * 0.5 * tilePerPx);
  gl_Position = u_tileMatrix * vec4(offsetPos, 0.0, 1.0);
}
`;

export const LINE_DEFAULT_FRAGMENT_GLSL = `#version 300 es
precision highp float;
uniform vec4 u_strokeColor;
uniform float u_dashPeriod;
in vec2 v_uv;
in vec4 v_meta;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;
void main() {
  if (u_dashPeriod > 0.5 && fract(v_uv.x / u_dashPeriod) > 0.58) discard;
  float aa = 1.0 - smoothstep(0.68, 1.0, abs(v_uv.y));
  outColor = vec4(u_strokeColor.rgb, u_strokeColor.a * u_layerOpacity * aa);
  outAux = vec4(0.0);
}
`;

export const SYMBOL_VERTEX_GLSL = `#version 300 es
layout(location = 0) in vec2 a_anchor;
layout(location = 1) in vec2 a_offset;
layout(location = 2) in vec2 a_uv;
layout(location = 3) in vec4 a_sdfParams;
out vec2 v_uv;
out vec4 v_sdfParams;
void main() {
  v_uv = a_uv;
  v_sdfParams = a_sdfParams;
  vec4 anchorClip = u_tileMatrix * vec4(a_anchor, 0.0, 1.0);
  vec2 ndcOffset = vec2(a_offset.x * 2.0 / u_viewportSize.x, -a_offset.y * 2.0 / u_viewportSize.y);
  gl_Position = vec4(anchorClip.xy + ndcOffset * anchorClip.w, 0.0, anchorClip.w);
}
`;

export const SYMBOL_DEFAULT_FRAGMENT_GLSL = `#version 300 es
precision highp float;
uniform sampler2D u_glyphAtlasTex;
uniform vec4 u_textColor;
uniform vec4 u_haloColor;
in vec2 v_uv;
in vec4 v_sdfParams;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;
void main() {
  float dist = texture(u_glyphAtlasTex, v_uv).r;
  float haloEdge = 0.75 - clamp(v_sdfParams.y * 0.12, 0.05, 0.3);
  float fillAlpha = smoothstep(0.72, 0.78, dist);
  float haloAlpha = smoothstep(haloEdge - 0.06, haloEdge + 0.04, dist);
  vec3 col = mix(u_haloColor.rgb, u_textColor.rgb, fillAlpha);
  float a = max(haloAlpha * u_haloColor.a, fillAlpha * u_textColor.a) * u_layerOpacity;
  if (a < 0.02) discard;
  outColor = vec4(col, a);
  outAux = vec4(0.0);
}
`;

export const POSTPROCESS_VERTEX_GLSL = `#version 300 es
layout(location = 0) in vec2 a_unitQuad;
out vec2 v_uv;
void main() {
  v_uv = a_unitQuad;
  gl_Position = vec4(a_unitQuad * 2.0 - 1.0, 0.0, 1.0);
}
`;

export const POSTPROCESS_PASSTHROUGH_FRAGMENT_GLSL = `#version 300 es
precision highp float;
uniform sampler2D u_sceneColorTex;
uniform sampler2D u_sceneAuxTex;
in vec2 v_uv;
out vec4 fragColor;
void main() {
  fragColor = texture(u_sceneColorTex, v_uv);
}
`;

export function getDefaultShadersForPrimitive(primitive: PrimitiveKind): { vertex: string; fragment: string } {
  switch (primitive) {
    case 'terrain-field':
      return { vertex: TERRAIN_VERTEX_GLSL, fragment: TERRAIN_DEFAULT_FRAGMENT_GLSL };
    case 'polygon':
      return { vertex: POLYGON_VERTEX_GLSL, fragment: POLYGON_DEFAULT_FRAGMENT_GLSL };
    case 'line':
      return { vertex: LINE_VERTEX_GLSL, fragment: LINE_DEFAULT_FRAGMENT_GLSL };
    case 'symbol':
      return { vertex: SYMBOL_VERTEX_GLSL, fragment: SYMBOL_DEFAULT_FRAGMENT_GLSL };
  }
}
