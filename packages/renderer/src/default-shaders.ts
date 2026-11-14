import type { PrimitiveKind } from './style-spec.js';

export const TERRAIN_VERTEX_GLSL = `#version 300 es
uniform sampler2D u_terrainTex;
layout(location = 0) in vec2 a_unitQuad;
out vec2 v_texUv;
void main() {
  vec2 texDim = vec2(textureSize(u_terrainTex, 0));
  v_texUv = (a_unitQuad * (texDim - 2.0) + 1.0) / max(texDim, vec2(2.0));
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

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float ridgeMicro(vec2 p) {
  float n = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 3; i++) {
    float v = 1.0 - abs(valueNoise(p) * 2.0 - 1.0);
    n += v * v * amp;
    p = p * 2.17 + vec2(13.7, -9.2);
    amp *= 0.5;
  }
  return n;
}

void main() {
  vec2 texDim = vec2(textureSize(u_terrainTex, 0));
  float stepUv = 1.0 / max(texDim.x, 2.0);
  vec4 c = texture(u_terrainTex, v_texUv);
  float h = c.r;
  float hL = texture(u_terrainTex, v_texUv - vec2(stepUv, 0.0)).r;
  float hR = texture(u_terrainTex, v_texUv + vec2(stepUv, 0.0)).r;
  float hD = texture(u_terrainTex, v_texUv - vec2(0.0, stepUv)).r;
  float hU = texture(u_terrainTex, v_texUv + vec2(0.0, stepUv)).r;

  float tileZ = u_tileCoord.x;
  float zoomScale = exp2(max(0.0, tileZ - 4.5));
  vec2 tileUv = (v_texUv * texDim - 1.0) / max(texDim - 2.0, vec2(1.0));
  vec2 worldUv = (u_tileCoord.yz + tileUv) / exp2(tileZ);

  float microGain = smoothstep(5.0, 10.5, u_zoom) * smoothstep(100.0, 900.0, max(h, 0.0)) * 0.28;
  float eps = 0.00018;
  float mX = (ridgeMicro((worldUv - vec2(eps, 0.0)) * 900.0) - ridgeMicro((worldUv + vec2(eps, 0.0)) * 900.0)) * microGain;
  float mY = (ridgeMicro((worldUv - vec2(0.0, eps)) * 900.0) - ridgeMicro((worldUv + vec2(0.0, eps)) * 900.0)) * microGain;

  vec3 normal = normalize(vec3((hL - hR) * 0.0028 * zoomScale + mX, (hD - hU) * 0.0028 * zoomScale + mY, 1.0));
  vec3 light = normalize(vec3(u_sunDir, 0.78));
  float shade = clamp(dot(normal, light) * 0.58 + 0.54, 0.45, 1.18);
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
uniform float u_useBiomePalette;
uniform float u_writeLandAux;
uniform float u_clearLandAux;
in vec4 v_meta;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

vec3 polityColor(float rawIdx) {
  int idx = int(mod(floor(rawIdx + 0.5), 12.0));
  if (idx == 0) return vec3(0.910, 0.612, 0.596);
  if (idx == 1) return vec3(0.573, 0.706, 0.890);
  if (idx == 2) return vec3(0.635, 0.820, 0.600);
  if (idx == 3) return vec3(0.922, 0.816, 0.553);
  if (idx == 4) return vec3(0.749, 0.647, 0.859);
  if (idx == 5) return vec3(0.557, 0.820, 0.776);
  if (idx == 6) return vec3(0.941, 0.702, 0.525);
  if (idx == 7) return vec3(0.620, 0.659, 0.890);
  if (idx == 8) return vec3(0.773, 0.859, 0.549);
  if (idx == 9) return vec3(0.902, 0.620, 0.722);
  if (idx == 10) return vec3(0.561, 0.780, 0.890);
  return vec3(0.875, 0.820, 0.608);
}

vec3 biomeColor(float rawIdx) {
  int b = int(floor(rawIdx + 0.5));
  if (b == 0) return vec3(0.275, 0.431, 0.671); // ocean
  if (b == 1) return vec3(0.357, 0.545, 0.769); // lake
  if (b == 2) return vec3(0.918, 0.953, 0.969); // ice
  if (b == 3) return vec3(0.769, 0.800, 0.690); // tundra
  if (b == 4) return vec3(0.361, 0.541, 0.388); // boreal-forest
  if (b == 5) return vec3(0.251, 0.510, 0.349); // temperate-rainforest
  if (b == 6) return vec3(0.431, 0.690, 0.396); // temperate-deciduous-forest
  if (b == 7) return vec3(0.722, 0.839, 0.529); // temperate-grassland
  if (b == 8) return vec3(0.780, 0.749, 0.490); // mediterranean-scrub
  if (b == 9) return vec3(0.953, 0.890, 0.635); // desert
  if (b == 10) return vec3(0.831, 0.784, 0.463); // savanna
  if (b == 11) return vec3(0.357, 0.659, 0.322); // tropical-seasonal-forest
  if (b == 12) return vec3(0.176, 0.510, 0.259); // tropical-rainforest
  if (b == 13) return vec3(0.286, 0.612, 0.549); // wetland
  return vec3(0.710, 0.686, 0.651); // alpine
}

void main() {
  vec3 rgb = u_useBiomePalette > 0.5
    ? biomeColor(v_meta.y)
    : (u_useCategoryPalette > 0.5 ? polityColor(v_meta.y) : u_fillColor.rgb);
  outColor = vec4(rgb, u_fillColor.a * u_layerOpacity);
  if (u_writeLandAux > 0.5) {
    outAux = vec4(0.5, 1.0, 0.0, 1.0);
  } else if (u_clearLandAux > 0.5) {
    outAux = vec4(0.0, 0.0, 0.0, 1.0);
  } else {
    outAux = vec4(0.0, 0.0, 0.0, 0.0);
  }
}
`;

export const LINE_VERTEX_GLSL = `#version 300 es
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_extrude;
layout(location = 2) in vec2 a_uv;
layout(location = 3) in vec4 a_meta;
uniform float u_lineWidthPx;
uniform float u_taperByScalarA;
uniform float u_routeMode;
out vec2 v_uv;
out vec4 v_meta;
void main() {
  v_uv = a_uv;
  float desiredWidthPx = max(u_lineWidthPx, 0.25);
  float visibility = 1.0;

  if (u_taperByScalarA > 0.5) {
    // FMG river tapering: ~0.30px delicate springs widening smoothly to ~1.8..2.4px estuaries at z4.5
    float baseRiverPx = u_lineWidthPx * clamp(0.18 * pow(max(a_meta.z, 0.05), 0.42), 0.26, 2.35);
    float riverZoom = pow(1.32, clamp(u_zoom - 4.5, -1.5, 8.0));
    desiredWidthPx = baseRiverPx * riverZoom;
  } else if (u_routeMode > 0.5) {
    // Route category widths: 4 = sea lane (0.95px), 3 = major road (1.45px), 2 = unpaved road (1.05px), 1 = trail (0.75px)
    float cat = a_meta.y;
    float catWidth = cat > 3.5 ? 0.95 : (cat > 2.5 ? 1.45 : (cat > 1.5 ? 1.05 : 0.75));
    float routeZoom = pow(1.18, clamp(u_zoom - 5.0, -1.0, 6.0));
    desiredWidthPx = catWidth * max(u_lineWidthPx, 0.5) * routeZoom;
    if (cat < 1.5) {
      visibility = smoothstep(3.8, 5.2, u_zoom);
    }
  }

  // Enforce >= 1.15 physical device pixels so sub-pixel hairlines never drop raster fragments
  float minRasterPx = 1.15 / max(u_pixelRatio, 1.0);
  float geomWidthPx = max(desiredWidthPx, minRasterPx);
  float subpixelAlpha = clamp(desiredWidthPx / max(geomWidthPx, 0.001), 0.0, 1.0) * visibility;
  v_meta = vec4(a_meta.xyz, subpixelAlpha);

  float tilePerPx = 4096.0 / (512.0 * pow(2.0, fract(u_zoom)));
  vec2 offsetPos = a_pos + a_extrude * (geomWidthPx * 0.5 * tilePerPx);
  gl_Position = u_tileMatrix * vec4(offsetPos, 0.0, 1.0);
}
`;

export const LINE_DEFAULT_FRAGMENT_GLSL = `#version 300 es
precision highp float;
uniform vec4 u_strokeColor;
uniform vec4 u_seaStrokeColor;
uniform float u_dashPeriod;
uniform float u_routeMode;
in vec2 v_uv;
in vec4 v_meta;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;
void main() {
  if (v_meta.w < 0.01) discard;
  vec4 stroke = u_strokeColor;

  if (u_routeMode > 0.5) {
    if (v_meta.y > 3.5) {
      // Delicate dashed maritime sea lanes
      stroke = u_seaStrokeColor.a > 0.001 ? u_seaStrokeColor : vec4(0.88, 0.94, 1.0, 0.62);
      if (fract(v_uv.x / 26.0) > 0.48) discard;
    } else if (v_meta.y > 2.5) {
      // Major paved roads: solid (or long dash if u_dashPeriod > 0.5)
      if (u_dashPeriod > 0.5 && fract(v_uv.x / (u_dashPeriod * 1.8)) > 0.78) discard;
    } else if (v_meta.y > 1.5) {
      // Secondary unpaved roads: dashed
      float p = u_dashPeriod > 0.5 ? u_dashPeriod : 26.0;
      if (fract(v_uv.x / p) > 0.62) discard;
    } else {
      // Minor trails: fine dash
      float p = u_dashPeriod > 0.5 ? u_dashPeriod * 0.75 : 18.0;
      if (fract(v_uv.x / p) > 0.50) discard;
    }
  } else if (u_dashPeriod > 0.5 && fract(v_uv.x / u_dashPeriod) > 0.58) {
    discard;
  }

  float aa = 1.0 - smoothstep(0.55, 1.0, abs(v_uv.y));
  float alpha = stroke.a * u_layerOpacity * aa * v_meta.w;
  if (alpha < 0.01) discard;
  outColor = vec4(stroke.rgb, alpha);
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
  float edgeW = clamp(fwidth(dist) * 0.85, 0.022, 0.055);
  float haloEdge = 0.75 - clamp(v_sdfParams.y * 0.115, 0.05, 0.28);
  float fillAlpha = smoothstep(0.75 - edgeW, 0.75 + edgeW, dist);
  float haloAlpha = smoothstep(haloEdge - edgeW * 1.4, haloEdge + edgeW * 1.2, dist);

  // Stately subtle softening for macro Realm titles (category == 5)
  float isRealm = step(4.5, v_sdfParams.w);
  float textOpacity = mix(1.0, 0.86, isRealm);

  vec3 col = mix(u_haloColor.rgb, u_textColor.rgb, fillAlpha);
  float a = max(haloAlpha * u_haloColor.a, fillAlpha * u_textColor.a * textOpacity) * u_layerOpacity;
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
